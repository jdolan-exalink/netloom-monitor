"""IP geolocation using MMDB databases (DB-IP Lite, free, or MaxMind GeoLite2).

Adapted from the AttackMap example (`attackmap/app/geo.py`, same project
owner) so the worker can enrich events before ingestion. DB-IP Lite is
downloaded automatically (no registration, CC-BY 4.0); MaxMind GeoLite2 is
used instead when MAXMIND_LICENSE_KEY is set. Both are optional: without a
database events are stored without location and a warning is logged once.
"""

from __future__ import annotations

import datetime as dt
import gzip
import io
import ipaddress
import logging
import os
import shutil
import tarfile
import time
from functools import lru_cache

log = logging.getLogger("geo")

MAX_AGE_DAYS = 35


def _months_back(n: int = 3):
    d = dt.date.today().replace(day=1)
    for _ in range(n):
        yield d.strftime("%Y-%m")
        d = (d - dt.timedelta(days=1)).replace(day=1)


def _fresh(path: str) -> bool:
    return os.path.exists(path) and (time.time() - os.path.getmtime(path)) < MAX_AGE_DAYS * 86400


def _download_dbip(kind: str, dest: str) -> bool:
    import httpx

    for ym in _months_back():
        url = f"https://download.db-ip.com/free/dbip-{kind}-lite-{ym}.mmdb.gz"
        try:
            r = httpx.get(url, timeout=120, follow_redirects=True)
            if r.status_code == 200:
                with open(dest + ".tmp", "wb") as f:
                    f.write(gzip.decompress(r.content))
                os.replace(dest + ".tmp", dest)
                log.info("downloaded %s", url)
                return True
        except Exception as exc:  # noqa: BLE001 - keep trying older months
            log.warning("cannot download %s: %s", url, exc)
    return False


def _download_maxmind(edition: str, key: str, dest: str) -> bool:
    import httpx

    url = (
        "https://download.maxmind.com/app/geoip_download"
        f"?edition_id={edition}&license_key={key}&suffix=tar.gz"
    )
    try:
        r = httpx.get(url, timeout=180, follow_redirects=True)
        r.raise_for_status()
        with tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz") as tar:
            for member in tar.getmembers():
                if member.name.endswith(".mmdb"):
                    with tar.extractfile(member) as src, open(dest + ".tmp", "wb") as out:
                        shutil.copyfileobj(src, out)
                    os.replace(dest + ".tmp", dest)
                    log.info("downloaded MaxMind %s", edition)
                    return True
    except Exception as exc:  # noqa: BLE001
        log.warning("cannot download MaxMind %s: %s", edition, exc)
    return False


class Geo:
    """Lazy, cached GeoIP resolver. Safe without databases (empty results)."""

    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        self.city_path = os.path.join(data_dir, "city.mmdb")
        self.asn_path = os.path.join(data_dir, "asn.mmdb")
        self.city = None
        self.asn = None

    def ensure(self) -> None:
        """Download/update the databases when missing or older than 35 days."""
        os.makedirs(self.data_dir, exist_ok=True)
        key = os.environ.get("MAXMIND_LICENSE_KEY", "").strip()
        if not _fresh(self.city_path):
            ok = _download_maxmind("GeoLite2-City", key, self.city_path) if key else False
            ok = ok or _download_dbip("city", self.city_path)
        if not _fresh(self.asn_path):
            ok = _download_maxmind("GeoLite2-ASN", key, self.asn_path) if key else False
            ok = ok or _download_dbip("asn", self.asn_path)
        self.reload()

    def reload(self) -> None:
        import maxminddb

        self.lookup.cache_clear()
        self.city = (
            maxminddb.open_database(self.city_path) if os.path.exists(self.city_path) else None
        )
        self.asn = (
            maxminddb.open_database(self.asn_path) if os.path.exists(self.asn_path) else None
        )
        if not self.city:
            log.warning("no GeoIP database: events will be stored without location")

    @staticmethod
    def _name(obj) -> str | None:
        names = (obj or {}).get("names") or {}
        return names.get("es") or names.get("en")

    @lru_cache(maxsize=50000)
    def lookup(self, ip: str) -> dict:
        out: dict = {}
        try:
            if self.city:
                record = self.city.get(ip) or {}
                out["cc"] = (record.get("country") or {}).get("iso_code")
                out["country"] = self._name(record.get("country"))
                out["city"] = self._name(record.get("city"))
                loc = record.get("location") or {}
                out["lat"], out["lon"] = loc.get("latitude"), loc.get("longitude")
            if self.asn:
                record = self.asn.get(ip) or {}
                out["asn"] = record.get("autonomous_system_number")
                out["org"] = record.get("autonomous_system_organization")
        except Exception:  # noqa: BLE001 - invalid IP or record shape
            pass
        return out


def is_public(ip: str) -> bool:
    """Only public source addresses are worth geolocating or displaying."""
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False

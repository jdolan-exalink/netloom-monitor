"""Geolocalización de IPs con bases MMDB (DB-IP Lite gratis o MaxMind GeoLite2).

- DB-IP Lite: se descarga sola (sin registro), licencia CC-BY 4.0.
- MaxMind GeoLite2: si definís MAXMIND_LICENSE_KEY se usa esa en su lugar.
"""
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

import httpx
import maxminddb

log = logging.getLogger("geo")

MAX_AGE_DAYS = 35


def _months_back(n=3):
    d = dt.date.today().replace(day=1)
    for _ in range(n):
        yield d.strftime("%Y-%m")
        d = (d - dt.timedelta(days=1)).replace(day=1)


def _fresh(path):
    return os.path.exists(path) and (time.time() - os.path.getmtime(path)) < MAX_AGE_DAYS * 86400


def _download_dbip(kind: str, dest: str):
    for ym in _months_back():
        url = f"https://download.db-ip.com/free/dbip-{kind}-lite-{ym}.mmdb.gz"
        try:
            r = httpx.get(url, timeout=120, follow_redirects=True)
            if r.status_code == 200:
                with open(dest + ".tmp", "wb") as f:
                    f.write(gzip.decompress(r.content))
                os.replace(dest + ".tmp", dest)
                log.info("Descargado %s", url)
                return True
        except Exception as e:  # noqa
            log.warning("No se pudo bajar %s: %s", url, e)
    return False


def _download_maxmind(edition: str, key: str, dest: str):
    url = ("https://download.maxmind.com/app/geoip_download"
           f"?edition_id={edition}&license_key={key}&suffix=tar.gz")
    try:
        r = httpx.get(url, timeout=180, follow_redirects=True)
        r.raise_for_status()
        with tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz") as tar:
            for m in tar.getmembers():
                if m.name.endswith(".mmdb"):
                    with tar.extractfile(m) as src, open(dest + ".tmp", "wb") as out:
                        shutil.copyfileobj(src, out)
                    os.replace(dest + ".tmp", dest)
                    log.info("Descargado MaxMind %s", edition)
                    return True
    except Exception as e:  # noqa
        log.warning("No se pudo bajar MaxMind %s: %s", edition, e)
    return False


class Geo:
    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        self.city_path = os.path.join(data_dir, "city.mmdb")
        self.asn_path = os.path.join(data_dir, "asn.mmdb")
        self.city = None
        self.asn = None

    def ensure(self):
        """Descarga/actualiza las bases si faltan o tienen más de 35 días."""
        os.makedirs(self.data_dir, exist_ok=True)
        key = os.environ.get("MAXMIND_LICENSE_KEY", "").strip()
        if not _fresh(self.city_path):
            ok = _download_maxmind("GeoLite2-City", key, self.city_path) if key else False
            ok or _download_dbip("city", self.city_path)
        if not _fresh(self.asn_path):
            ok = _download_maxmind("GeoLite2-ASN", key, self.asn_path) if key else False
            ok or _download_dbip("asn", self.asn_path)
        self.reload()

    def reload(self):
        self.lookup.cache_clear()
        self.city = maxminddb.open_database(self.city_path) if os.path.exists(self.city_path) else None
        self.asn = maxminddb.open_database(self.asn_path) if os.path.exists(self.asn_path) else None
        if not self.city:
            log.warning("Sin base GeoIP: los eventos se guardan sin ubicación")

    @staticmethod
    def _name(obj):
        names = (obj or {}).get("names") or {}
        return names.get("es") or names.get("en")

    @lru_cache(maxsize=50000)
    def lookup(self, ip: str) -> dict:
        out = {}
        try:
            if self.city:
                r = self.city.get(ip) or {}
                out["cc"] = (r.get("country") or {}).get("iso_code")
                out["country"] = self._name(r.get("country"))
                out["city"] = self._name(r.get("city"))
                loc = r.get("location") or {}
                out["lat"], out["lon"] = loc.get("latitude"), loc.get("longitude")
            if self.asn:
                a = self.asn.get(ip) or {}
                out["asn"] = a.get("autonomous_system_number")
                out["org"] = a.get("autonomous_system_organization")
        except Exception:  # IP inválida, etc.
            pass
        return out


def is_public(ip: str) -> bool:
    try:
        a = ipaddress.ip_address(ip)
        return a.is_global
    except ValueError:
        return False

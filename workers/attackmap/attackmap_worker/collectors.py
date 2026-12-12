"""Live collectors adapted from the AttackMap example (`attackmap/app/collectors.py`).

Same project owner, same read-only behaviour: MikroTik RouterOS (REST for v7,
classic API for v6/v7) and OPNsense (REST with API key/secret). The example's
SQLite store is replaced by the worker's durable `StateKV`, and the demo
collector is intentionally absent — this worker only talks to real devices.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import logging
import re
import ssl
import time
from dataclasses import dataclass
from typing import Optional

try:  # pragma: no cover - exercised implicitly by test skips
    import httpx
except ImportError:  # fixture mode and pure-function tests need no httpx
    httpx = None  # type: ignore[assignment]

from .geo import is_public
from .state import StateKV

log = logging.getLogger("collectors")

if httpx is None:
    _HTTPX_HINT = "httpx is required for live collectors: pip install -r requirements.txt"
else:
    _HTTPX_HINT = ""

# --- MikroTik firewall log line parser -------------------------------------
# e.g. "PORTSCAN input: in:ether1 out:(unknown 0), connection-state:new
#       src-mac aa:bb.., proto TCP (SYN), 45.1.2.3:54321->200.1.1.1:23, len 44"
RE_V4 = re.compile(
    r"proto (?P<proto>\w+)(?: \((?P<flags>[^)]*)\))?, "
    r"(?P<src>\d{1,3}(?:\.\d{1,3}){3})(?::(?P<sport>\d+))?->"
    r"(?P<dst>\d{1,3}(?:\.\d{1,3}){3})(?::(?P<dport>\d+))?"
)
RE_V6 = re.compile(
    r"proto (?P<proto>\w+)(?: \((?P<flags>[^)]*)\))?, "
    r"\[?(?P<src>[0-9a-fA-F:]+:[0-9a-fA-F:]*)\]?(?::(?P<sport>\d+))?->"
    r"\[?(?P<dst>[0-9a-fA-F:]+:[0-9a-fA-F:]*)\]?(?::(?P<dport>\d+))?"
)
RE_IN = re.compile(r"in:(\S+?)[ ,]")


@dataclass
class Event:
    """A single security event produced by a collector (pre-geolocation)."""

    ts: float
    device: str
    kind: str  # scan | drop | block | incident
    src: str
    dst_port: Optional[int] = None
    proto: Optional[str] = None
    detail: Optional[str] = None
    log_id: Optional[str] = None  # stable id from the source (RouterOS .id, OPNsense digest)
    cc: Optional[str] = None
    country: Optional[str] = None
    city: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    asn: Optional[int] = None
    org: Optional[str] = None


@dataclass
class BlockedEntry:
    address: str
    list: str
    timeout: Optional[str] = None
    created: Optional[str] = None
    comment: Optional[str] = None


def parse_mk_fw_line(msg: str) -> Optional[dict]:
    match = RE_V4.search(msg) or RE_V6.search(msg)
    if not match:
        return None
    groups = match.groupdict()
    iface = RE_IN.search(msg)
    return dict(
        src=groups["src"],
        proto=(groups["proto"] or "").upper(),
        dport=int(groups["dport"]) if groups.get("dport") else None,
        flags=groups.get("flags"),
        iface=iface.group(1) if iface else None,
    )


MONTHS = {
    m: i
    for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1
    )
}


def parse_mk_time(s: Optional[str]) -> float:
    """RouterOS uses several timestamp formats; fall back to 'now'."""
    now = time.time()
    if not s:
        return now
    s = s.strip()
    try:
        if re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$", s):  # v7.10+
            return dt.datetime.strptime(s, "%Y-%m-%d %H:%M:%S").timestamp()
        m = re.match(r"^([a-z]{3})/(\d{2})/(\d{4}) (\d{2}):(\d{2}):(\d{2})$", s)
        if m:  # dec/09/2026 10:52:01
            return dt.datetime(
                int(m[3]), MONTHS[m[1]], int(m[2]), int(m[4]), int(m[5]), int(m[6])
            ).timestamp()
        m = re.match(r"^([a-z]{3})/(\d{2}) (\d{2}):(\d{2}):(\d{2})$", s)
        if m:  # dec/09 10:52:01
            year = dt.date.today().year
            return dt.datetime(
                year, MONTHS[m[1]], int(m[2]), int(m[3]), int(m[4]), int(m[5])
            ).timestamp()
        m = re.match(r"^(\d{2}):(\d{2}):(\d{2})$", s)
        if m:  # 10:52:01 (today)
            t = dt.datetime.combine(
                dt.date.today(), dt.time(int(m[1]), int(m[2]), int(m[3]))
            ).timestamp()
            return t if t <= now + 60 else t - 86400
    except Exception:  # noqa: BLE001 - malformed time is not fatal
        pass
    return now


def _tls_verify(cfg: dict):
    value = cfg.get("verify_tls", False)
    return value if isinstance(value, str) else bool(value)


class Collector:
    type = "base"

    def __init__(self, cfg: dict, kv: StateKV):
        self.cfg = cfg
        self.name = cfg["name"]
        self.kv = kv
        self.interval = int(cfg.get("poll_interval", 15))
        self.status = dict(
            name=self.name,
            type=self.type,
            ok=None,
            last_ok=None,
            last_error=None,
            blocked=0,
        )
        self.blocked: list[BlockedEntry] = []
        # Per-alias membership so the core's block_snapshots can be reconciled
        # exactly: {alias: [ips]} persisted across restarts.
        raw = kv.get(self._blocked_key, {})
        self.known_by_list: dict[str, set[str]] = {
            alias: set(ips) for alias, ips in raw.items()
        } if isinstance(raw, dict) else {}
        # IPs that left their list during the last poll (sent as active=false).
        self.removed_blocked: list[BlockedEntry] = []

    @property
    def _blocked_key(self) -> str:
        prefix = "mk" if self.type == "mikrotik" else "opn"
        return f"{prefix}:{self.name}:blocked"

    async def poll(self) -> list[Event]:
        raise NotImplementedError

    def _new_block_events(self, entries: list[dict]) -> list[Event]:
        """First-seen address-list entries become `block` events.

        Entries carry {address, list, ts}. IPs that disappeared from a list are
        recorded in `removed_blocked` so the snapshot marks them inactive.
        """
        out: list[Event] = []
        current: dict[str, set[str]] = {}
        for entry in entries:
            alias = entry.get("list") or "address-list"
            ip = entry["address"].split("/")[0]
            current.setdefault(alias, set()).add(ip)
            known = self.known_by_list.get(alias, set())
            if ip not in known and is_public(ip):
                out.append(
                    Event(
                        ts=entry.get("ts") or time.time(),
                        device=self.name,
                        kind="block",
                        src=ip,
                        detail=f"address-list {alias}",
                        log_id=f"block:{alias}:{ip}:{int(entry.get('ts') or 0)}",
                    )
                )

        removed: list[BlockedEntry] = []
        for alias, known in self.known_by_list.items():
            now = current.get(alias, set())
            for ip in sorted(known - now):
                removed.append(BlockedEntry(address=ip, list=alias))
        self.removed_blocked = removed

        # Forget IPs that left a list so a future re-block counts again.
        merged: dict[str, set[str]] = {}
        for alias, ips in current.items():
            merged[alias] = ips | {
                event.src for event in out if event.detail == f"address-list {alias}"
            }
        self.known_by_list = merged
        self.kv.set(self._blocked_key, {a: sorted(i) for a, i in merged.items()})
        return out


class MikroTik(Collector):
    type = "mikrotik"

    def __init__(self, cfg: dict, kv: StateKV, transport: httpx.BaseTransport | None = None):
        super().__init__(cfg, kv)
        self.mode = cfg.get("mode", "rest")  # rest (v7) | api (v6/v7)
        self.lists = cfg.get("address_lists", ["port_scanners"])
        lp = cfg.get("log_prefixes", {"PORTSCAN": "scan"})
        self.prefixes = lp if isinstance(lp, dict) else {p: "scan" for p in lp}
        self.kv_key = f"mk:{self.name}:lastlog"
        self.transport = transport

    # ---------- REST transport (RouterOS 7) --------------------------------
    async def _rest_get(self, client: httpx.AsyncClient, path: str, params=None):
        response = await client.get(path, params=params)
        response.raise_for_status()
        return response.json()

    async def _fetch_rest(self):
        if httpx is None:
            raise RuntimeError(_HTTPX_HINT)
        scheme = self.cfg.get("scheme", "https")
        port = self.cfg.get("port", 443 if scheme == "https" else 80)
        base = f"{scheme}://{self.cfg['host']}:{port}/rest"
        kwargs: dict = {"timeout": 20, "verify": _tls_verify(self.cfg)}
        if self.transport is not None:
            kwargs["transport"] = self.transport
        async with httpx.AsyncClient(
            base_url=base,
            auth=(self.cfg["username"], self.cfg["password"]),
            **kwargs,
        ) as client:
            lists = []
            for name in self.lists:
                lists += await self._rest_get(client, "/ip/firewall/address-list", {"list": name})
            logs = await self._rest_get(client, "/log") if self.prefixes else []
        return lists, logs

    # ---------- classic API transport (RouterOS 6/7,8728/8729) ------------
    def _fetch_api_sync(self):
        try:
            from librouteros import connect
        except ImportError as exc:  # GPL-2.0 dependency, deliberately optional
            raise RuntimeError(
                "mode=api requires librouteros (GPL-2.0-or-later): "
                "pip install librouteros==3.4.* — or use mode=rest (RouterOS 7)"
            ) from exc

        kwargs: dict = dict(
            host=self.cfg["host"],
            username=self.cfg["username"],
            password=self.cfg["password"],
            timeout=20,
        )
        if self.cfg.get("api_ssl"):
            ctx = ssl.create_default_context()
            if not self.cfg.get("verify_tls"):
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            kwargs["ssl_wrapper"] = ctx.wrap_socket
            kwargs["port"] = self.cfg.get("port", 8729)
        else:
            kwargs["port"] = self.cfg.get("port", 8728)
        api = connect(**kwargs)
        try:
            lists = [
                dict(entry)
                for entry in api.path("ip", "firewall", "address-list")
                if entry.get("list") in self.lists
            ]
            logs = [dict(entry) for entry in api.path("log")] if self.prefixes else []
        finally:
            api.close()
        return lists, logs

    async def poll(self) -> list[Event]:
        if self.mode == "api":
            lists, logs = await asyncio.to_thread(self._fetch_api_sync)
        else:
            lists, logs = await self._fetch_rest()

        self.blocked = [
            BlockedEntry(
                address=entry.get("address", ""),
                list=entry.get("list", ""),
                timeout=entry.get("timeout"),
                created=entry.get("creation-time") or entry.get("created"),
                comment=entry.get("comment"),
            )
            for entry in lists
        ]
        self.status["blocked"] = len(self.blocked)
        events = self._new_block_events(
            [
                dict(address=entry.address, list=entry.list, ts=parse_mk_time(entry.created))
                for entry in self.blocked
                if entry.address
            ]
        )
        events += self._parse_logs(logs)
        self.status["ok"] = True
        self.status["last_ok"] = time.time()
        self.status["last_error"] = None
        return events

    def _parse_logs(self, logs: list) -> list[Event]:
        def log_id(entry) -> int:
            try:
                return int(str(entry.get(".id", "*0")).lstrip("*"), 16)
            except ValueError:
                return 0

        if not logs:
            return []
        last = int(self.kv.kv_get(self.kv_key, -1))
        max_id = max(log_id(entry) for entry in logs)
        if max_id < last:  # the router restarted: ids start over
            last = -1
        out: list[Event] = []
        for entry in logs:
            if log_id(entry) <= last:
                continue
            msg = entry.get("message", "")
            kind = next(
                (
                    k
                    for p, k in self.prefixes.items()
                    if msg.startswith(p) or f" {p}" in msg[:40]
                ),
                None,
            )
            if not kind:
                continue
            parsed = parse_mk_fw_line(msg)
            if not parsed or not is_public(parsed["src"]):
                continue
            ts = parse_mk_time(entry.get("time"))
            stamp = entry.get("time") or ""
            out.append(
                Event(
                    ts=ts,
                    device=self.name,
                    kind=kind,
                    src=parsed["src"],
                    dst_port=parsed["dport"],
                    proto=parsed["proto"],
                    detail=" ".join(filter(None, [parsed["flags"], parsed["iface"]])) or None,
                    # Include the timestamp so a router reboot that recycles ids
                    # cannot collide with events already ingested.
                    log_id=f"log:{stamp}:{entry.get('.id', '')}",
                )
            )
        self.kv.kv_set(self.kv_key, max_id)
        return out


class OPNsense(Collector):
    type = "opnsense"

    def __init__(self, cfg: dict, kv: StateKV, transport: httpx.BaseTransport | None = None):
        super().__init__(cfg, kv)
        self.aliases = cfg.get("aliases", [])
        self.actions = set(cfg.get("log_actions", ["block"]))
        self.interfaces = set(cfg.get("log_interfaces", []))  # empty = all
        self.only_inbound = cfg.get("only_inbound", True)
        self.read_log = cfg.get("read_firewall_log", True)
        self.limit = int(cfg.get("log_limit", 1000))
        self.kv_key = f"opn:{self.name}:lastts"
        self.seen_digests: set[str] = set(kv.get(f"opn:{self.name}:digests", []))
        self.transport = transport

    async def poll(self) -> list[Event]:
        if httpx is None:
            raise RuntimeError(_HTTPX_HINT)
        scheme = self.cfg.get("scheme", "https")
        port = self.cfg.get("port", 443)
        base = f"{scheme}://{self.cfg['host']}:{port}/api"
        events: list[Event] = []
        kwargs: dict = {"timeout": 30, "verify": _tls_verify(self.cfg)}
        if self.transport is not None:
            kwargs["transport"] = self.transport
        async with httpx.AsyncClient(
            base_url=base, auth=(self.cfg["api_key"], self.cfg["api_secret"]), **kwargs
        ) as client:
            blocked = []
            for alias in self.aliases:
                response = await client.get(f"/firewall/alias_util/list/{alias}")
                response.raise_for_status()
                for row in response.json().get("rows", []):
                    blocked.append(dict(address=row.get("ip"), list=alias))
            self.blocked = [
                BlockedEntry(address=b.get("address", ""), list=b.get("list", ""))
                for b in blocked
                if b.get("address")
            ]
            self.status["blocked"] = len(self.blocked)
            events += self._new_block_events(
                [b for b in blocked if b.get("address")]
            )

            if self.read_log:
                response = await client.get(
                    "/diagnostics/firewall/log", params={"limit": self.limit}
                )
                response.raise_for_status()
                events += self._parse_log(response.json())
        self.status["ok"] = True
        self.status["last_ok"] = time.time()
        self.status["last_error"] = None
        return events

    def _parse_log(self, rows: list) -> list[Event]:
        last = float(self.kv.kv_get(self.kv_key, 0))
        newest, out, digests = last, [], set()
        for row in rows:
            if row.get("action") not in self.actions:
                continue
            if self.only_inbound and row.get("dir") not in (None, "in"):
                continue
            if self.interfaces and row.get("interface") not in self.interfaces:
                continue
            ts = self._ts(row.get("__timestamp__"))
            digest = row.get("__digest__") or (
                f"{ts}{row.get('src')}{row.get('dstport')}{row.get('rid')}"
            )
            if ts < last or (ts == last and digest in self.seen_digests):
                continue
            src = row.get("src")
            if not src or not is_public(src):
                continue
            digests.add(digest)
            newest = max(newest, ts)
            port = row.get("dstport")
            out.append(
                Event(
                    ts=ts,
                    device=self.name,
                    kind="drop",
                    src=src,
                    dst_port=int(port) if str(port or "").isdigit() else None,
                    proto=(row.get("protoname") or "").upper() or None,
                    detail=row.get("label") or row.get("interface"),
                    log_id=f"log:{digest}",
                )
            )
        if newest > last:
            self.seen_digests = digests
            self.kv.kv_set(self.kv_key, newest)
            self.kv.kv_set(f"opn:{self.name}:digests", sorted(digests))
        else:
            self.seen_digests |= digests
        return out

    @staticmethod
    def _ts(value):
        if not value:
            return time.time()
        try:
            return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
        except ValueError:
            return time.time()


TYPES = {"mikrotik": MikroTik, "opnsense": OPNsense}


def build(cfg: dict, kv: StateKV) -> Collector:
    kind = cfg.get("type", "").lower()
    if kind not in TYPES:
        raise ValueError(
            f"unknown device type: {kind!r} (use mikrotik | opnsense)"
        )
    return TYPES[kind](cfg, kv)

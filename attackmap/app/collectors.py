"""Colectores: MikroTik (REST v7 / API v6) y OPNsense (API REST), más un modo demo."""
import asyncio
import datetime as dt
import logging
import random
import re
import ssl
import time
from typing import Optional

import httpx

from .geo import is_public
from .store import Event, Store

log = logging.getLogger("collectors")

# --- Parser de líneas de log de firewall MikroTik ---------------------------
# Ej: "PORTSCAN input: in:ether1 out:(unknown 0), connection-state:new src-mac aa:bb..,
#      proto TCP (SYN), 45.1.2.3:54321->200.1.1.1:23, len 44"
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


def parse_mk_fw_line(msg: str) -> Optional[dict]:
    m = RE_V4.search(msg) or RE_V6.search(msg)
    if not m:
        return None
    d = m.groupdict()
    i = RE_IN.search(msg)
    return dict(src=d["src"], proto=(d["proto"] or "").upper(),
                dport=int(d["dport"]) if d.get("dport") else None,
                flags=d.get("flags"), iface=i.group(1) if i else None)


MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def parse_mk_time(s: Optional[str]) -> float:
    """RouterOS usa varios formatos según versión; si no se entiende, usamos 'ahora'."""
    now = time.time()
    if not s:
        return now
    s = s.strip()
    try:
        if re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$", s):           # v7.10+
            return dt.datetime.strptime(s, "%Y-%m-%d %H:%M:%S").timestamp()
        m = re.match(r"^([a-z]{3})/(\d{2})/(\d{4}) (\d{2}):(\d{2}):(\d{2})$", s)  # dec/09/2026 10:52:01
        if m:
            return dt.datetime(int(m[3]), MONTHS[m[1]], int(m[2]), int(m[4]), int(m[5]), int(m[6])).timestamp()
        m = re.match(r"^([a-z]{3})/(\d{2}) (\d{2}):(\d{2}):(\d{2})$", s)          # dec/09 10:52:01
        if m:
            y = dt.date.today().year
            return dt.datetime(y, MONTHS[m[1]], int(m[2]), int(m[3]), int(m[4]), int(m[5])).timestamp()
        m = re.match(r"^(\d{2}):(\d{2}):(\d{2})$", s)                             # 10:52:01 (hoy)
        if m:
            t = dt.datetime.combine(dt.date.today(), dt.time(int(m[1]), int(m[2]), int(m[3]))).timestamp()
            return t if t <= now + 60 else t - 86400
    except Exception:
        pass
    return now


def _tls_verify(cfg):
    v = cfg.get("verify_tls", False)
    return v if isinstance(v, str) else bool(v)


class Collector:
    type = "base"

    def __init__(self, cfg: dict, store: Store):
        self.cfg = cfg
        self.name = cfg["name"]
        self.store = store
        self.interval = int(cfg.get("poll_interval", 15))
        self.status = dict(name=self.name, type=self.type, ok=None, last_ok=None,
                           last_error=None, blocked=0)
        self.blocked: list[dict] = []
        self.known_blocked: set[str] = store.recent_srcs(self.name, "block", hours=48)

    async def poll(self) -> list[Event]:
        raise NotImplementedError

    def _new_block_events(self, entries: list[dict]) -> list[Event]:
        """entries: [{address, list, ts}] -> eventos 'block' para las IPs que aparecen por primera vez."""
        out, current = [], set()
        for e in entries:
            ip = e["address"].split("/")[0]
            current.add(ip)
            if ip not in self.known_blocked and is_public(ip):
                out.append(Event(ts=e.get("ts") or time.time(), device=self.name, kind="block",
                                 src=ip, detail=f"address-list {e.get('list')}"))
        # Olvidamos las que ya salieron de la lista, así un re-bloqueo vuelve a contar
        self.known_blocked = current | {x.src for x in out}
        return out


# =============================================================================
#  MikroTik
# =============================================================================
class MikroTik(Collector):
    type = "mikrotik"

    def __init__(self, cfg, store):
        super().__init__(cfg, store)
        self.mode = cfg.get("mode", "rest")            # rest (v7) | api (v6/v7)
        self.lists = cfg.get("address_lists", ["port_scanners"])
        # prefijo de log -> tipo de evento
        lp = cfg.get("log_prefixes", {"PORTSCAN": "scan"})
        self.prefixes = lp if isinstance(lp, dict) else {p: "scan" for p in lp}
        self.kv_key = f"mk:{self.name}:lastlog"

    # ---------- transporte REST (RouterOS 7) ----------
    async def _rest_get(self, client, path, params=None):
        r = await client.get(path, params=params)
        r.raise_for_status()
        return r.json()

    async def _fetch_rest(self):
        scheme = self.cfg.get("scheme", "https")
        port = self.cfg.get("port", 443 if scheme == "https" else 80)
        base = f"{scheme}://{self.cfg['host']}:{port}/rest"
        async with httpx.AsyncClient(base_url=base, timeout=20, verify=_tls_verify(self.cfg),
                                     auth=(self.cfg["username"], self.cfg["password"])) as c:
            lists = []
            for name in self.lists:
                lists += await self._rest_get(c, "/ip/firewall/address-list", {"list": name})
            logs = await self._rest_get(c, "/log") if self.prefixes else []
        return lists, logs

    # ---------- transporte API clásica (RouterOS 6/7, puerto 8728/8729) ----------
    def _fetch_api_sync(self):
        from librouteros import connect
        kw = dict(host=self.cfg["host"], username=self.cfg["username"],
                  password=self.cfg["password"], timeout=20)
        if self.cfg.get("api_ssl"):
            ctx = ssl.create_default_context()
            if not self.cfg.get("verify_tls"):
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            kw["ssl_wrapper"] = ctx.wrap_socket
            kw["port"] = self.cfg.get("port", 8729)
        else:
            kw["port"] = self.cfg.get("port", 8728)
        api = connect(**kw)
        try:
            lists = [dict(x) for x in api.path("ip", "firewall", "address-list")
                     if x.get("list") in self.lists]
            logs = [dict(x) for x in api.path("log")] if self.prefixes else []
        finally:
            api.close()
        return lists, logs

    async def poll(self):
        if self.mode == "api":
            lists, logs = await asyncio.to_thread(self._fetch_api_sync)
        else:
            lists, logs = await self._fetch_rest()

        # Estado actual de las address-lists
        self.blocked = [dict(address=x.get("address"), list=x.get("list"),
                             timeout=x.get("timeout"), created=x.get("creation-time"),
                             comment=x.get("comment")) for x in lists]
        self.status["blocked"] = len(self.blocked)
        events = self._new_block_events([dict(address=x["address"], list=x["list"],
                                              ts=parse_mk_time(x.get("created")))
                                         for x in self.blocked if x.get("address")])
        events += self._parse_logs(logs)
        return events

    def _parse_logs(self, logs):
        def lid(x):
            try:
                return int(str(x.get(".id", "*0")).lstrip("*"), 16)
            except ValueError:
                return 0

        if not logs:
            return []
        last = int(self.store.kv_get(self.kv_key, -1))
        max_id = max(lid(x) for x in logs)
        if max_id < last:          # el router se reinició: los IDs vuelven a empezar
            last = -1
        out = []
        for x in logs:
            if lid(x) <= last:
                continue
            msg = x.get("message", "")
            kind = next((k for p, k in self.prefixes.items() if msg.startswith(p) or f" {p}" in msg[:40]), None)
            if not kind:
                continue
            p = parse_mk_fw_line(msg)
            if not p or not is_public(p["src"]):
                continue
            out.append(Event(ts=parse_mk_time(x.get("time")), device=self.name, kind=kind,
                             src=p["src"], dst_port=p["dport"], proto=p["proto"],
                             detail=" ".join(filter(None, [p["flags"], p["iface"]])) or None))
        self.store.kv_set(self.kv_key, max_id)
        return out


# =============================================================================
#  OPNsense
# =============================================================================
class OPNsense(Collector):
    type = "opnsense"

    def __init__(self, cfg, store):
        super().__init__(cfg, store)
        self.aliases = cfg.get("aliases", [])
        self.actions = set(cfg.get("log_actions", ["block"]))
        self.interfaces = set(cfg.get("log_interfaces", []))      # vacío = todas
        self.only_inbound = cfg.get("only_inbound", True)
        self.read_log = cfg.get("read_firewall_log", True)
        self.limit = int(cfg.get("log_limit", 1000))
        self.kv_key = f"opn:{self.name}:lastts"
        self.seen_digests: set[str] = set()

    async def poll(self):
        scheme = self.cfg.get("scheme", "https")
        port = self.cfg.get("port", 443)
        base = f"{scheme}://{self.cfg['host']}:{port}/api"
        events = []
        async with httpx.AsyncClient(base_url=base, timeout=30, verify=_tls_verify(self.cfg),
                                     auth=(self.cfg["api_key"], self.cfg["api_secret"])) as c:
            # Alias usados como blocklist (opcional)
            blocked = []
            for a in self.aliases:
                r = await c.get(f"/firewall/alias_util/list/{a}")
                r.raise_for_status()
                for row in r.json().get("rows", []):
                    blocked.append(dict(address=row.get("ip"), list=a))
            self.blocked = blocked
            self.status["blocked"] = len(blocked)
            events += self._new_block_events([b for b in blocked if b.get("address")])

            # Log del firewall (paquetes bloqueados en WAN)
            if self.read_log:
                r = await c.get("/diagnostics/firewall/log", params={"limit": self.limit})
                r.raise_for_status()
                events += self._parse_log(r.json())
        return events

    def _parse_log(self, rows):
        last = float(self.store.kv_get(self.kv_key, 0))
        newest, out, digests = last, [], set()
        for x in rows:
            if x.get("action") not in self.actions:
                continue
            if self.only_inbound and x.get("dir") not in (None, "in"):
                continue
            if self.interfaces and x.get("interface") not in self.interfaces:
                continue
            ts = self._ts(x.get("__timestamp__"))
            dg = x.get("__digest__") or f"{ts}{x.get('src')}{x.get('dstport')}{x.get('rid')}"
            if ts < last or (ts == last and dg in self.seen_digests):
                continue
            src = x.get("src")
            if not src or not is_public(src):
                continue
            digests.add(dg)
            newest = max(newest, ts)
            port = x.get("dstport")
            out.append(Event(ts=ts, device=self.name, kind="drop", src=src,
                             dst_port=int(port) if str(port or "").isdigit() else None,
                             proto=(x.get("protoname") or "").upper() or None,
                             detail=x.get("label") or x.get("interface")))
        if newest > last:
            self.seen_digests = digests
            self.store.kv_set(self.kv_key, newest)
        else:
            self.seen_digests |= digests
        return out

    @staticmethod
    def _ts(s):
        if not s:
            return time.time()
        try:
            return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
        except ValueError:
            return time.time()


# =============================================================================
#  Demo: eventos sintéticos para probar el dashboard sin equipos
# =============================================================================
DEMO_ORIGINS = [
    ("CN", "China", "Beijing", 39.9, 116.4, 4134, "CHINANET-BACKBONE"),
    ("CN", "China", "Shanghai", 31.2, 121.5, 4812, "China Telecom"),
    ("RU", "Rusia", "Moscú", 55.75, 37.6, 12389, "Rostelecom"),
    ("US", "Estados Unidos", "Ashburn", 39.04, -77.49, 14618, "AMAZON-AES"),
    ("US", "Estados Unidos", "San José", 37.33, -121.9, 396982, "GOOGLE-CLOUD"),
    ("NL", "Países Bajos", "Ámsterdam", 52.37, 4.9, 202425, "IP Volume inc"),
    ("BR", "Brasil", "São Paulo", -23.55, -46.63, 28573, "Claro NXT"),
    ("IN", "India", "Mumbai", 19.07, 72.88, 9829, "BSNL"),
    ("VN", "Vietnam", "Hanói", 21.03, 105.85, 45899, "VNPT"),
    ("KR", "Corea del Sur", "Seúl", 37.57, 126.98, 4766, "Korea Telecom"),
    ("DE", "Alemania", "Frankfurt", 50.11, 8.68, 24940, "Hetzner Online"),
    ("IR", "Irán", "Teherán", 35.69, 51.39, 58224, "TCI"),
    ("AR", "Argentina", "Buenos Aires", -34.6, -58.38, 7303, "Telecom Argentina"),
    ("BG", "Bulgaria", "Sofía", 42.7, 23.32, 204957, "GREENFLOID"),
    ("ZA", "Sudáfrica", "Johannesburgo", -26.2, 28.05, 37611, "Afrihost"),
]
DEMO_PORTS = [(23, "TCP"), (22, "TCP"), (3389, "TCP"), (445, "TCP"), (8291, "TCP"), (80, "TCP"),
              (443, "TCP"), (5900, "TCP"), (1433, "TCP"), (3306, "TCP"), (5060, "UDP"),
              (53, "UDP"), (123, "UDP"), (8080, "TCP"), (2323, "TCP"), (37215, "TCP")]


class Demo(Collector):
    type = "demo"

    def __init__(self, cfg, store):
        super().__init__(cfg, store)
        self.rate = float(cfg.get("events_per_poll", 6))
        rnd = random.Random(42)
        self.pool = []
        for o in DEMO_ORIGINS:
            w = rnd.randint(1, 10)
            for _ in range(w * 3):
                ip = f"{rnd.randint(1, 223)}.{rnd.randint(0, 255)}.{rnd.randint(0, 255)}.{rnd.randint(1, 254)}"
                jitter = (rnd.uniform(-2, 2), rnd.uniform(-2, 2))
                self.pool.append((ip, o, jitter, w))
        self.weights = [p[3] for p in self.pool]

    async def poll(self):
        out = []
        for _ in range(max(0, int(random.gauss(self.rate, self.rate / 2)))):
            ip, o, (jl, jn), _w = random.choices(self.pool, self.weights)[0]
            port, proto = random.choice(DEMO_PORTS)
            kind = random.choices(["scan", "drop", "block"], [5, 10, 1])[0]
            out.append(Event(ts=time.time() - random.uniform(0, self.interval), device=self.name,
                             kind=kind, src=ip, dst_port=port, proto=proto, detail="demo",
                             cc=o[0], country=o[1], city=o[2], lat=o[3] + jl, lon=o[4] + jn,
                             asn=o[5], org=o[6]))
        now = time.time()
        self._demo_blocked = {ip: t for ip, t in getattr(self, "_demo_blocked", {}).items() if t > now}
        for e in out:
            if e.kind == "block":
                self._demo_blocked[e.src] = now + 86400
        self.blocked = [dict(address=ip, list="port_scanners",
                             timeout="%02d:%02d:%02d" % (int(t - now) // 3600, int(t - now) % 3600 // 60, int(t - now) % 60))
                        for ip, t in self._demo_blocked.items()]
        self.status["blocked"] = len(self.blocked)
        return out


TYPES = {"mikrotik": MikroTik, "opnsense": OPNsense, "demo": Demo}


def build(cfg: dict, store: Store) -> Collector:
    t = cfg.get("type", "").lower()
    if t not in TYPES:
        raise ValueError(f"Tipo de equipo desconocido: {t!r} (usar mikrotik | opnsense | demo)")
    return TYPES[t](cfg, store)

"""Persistencia de eventos en SQLite + consultas agregadas para el dashboard."""
import sqlite3
import threading
import time
from dataclasses import dataclass, asdict, field
from typing import Optional


@dataclass
class Event:
    ts: float
    device: str
    kind: str            # scan | block | drop
    src: str
    dst_port: Optional[int] = None
    proto: Optional[str] = None
    detail: Optional[str] = None
    cc: Optional[str] = None
    country: Optional[str] = None
    city: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    asn: Optional[int] = None
    org: Optional[str] = None
    id: Optional[int] = field(default=None)

    def to_dict(self):
        return asdict(self)


SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    device TEXT NOT NULL,
    kind TEXT NOT NULL,
    src TEXT NOT NULL,
    dst_port INTEGER,
    proto TEXT,
    detail TEXT,
    cc TEXT, country TEXT, city TEXT,
    lat REAL, lon REAL,
    asn INTEGER, org TEXT
);
CREATE INDEX IF NOT EXISTS ix_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS ix_events_src ON events(src);
CREATE INDEX IF NOT EXISTS ix_events_dev_ts ON events(device, ts);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
"""

COLS = ["ts", "device", "kind", "src", "dst_port", "proto", "detail",
        "cc", "country", "city", "lat", "lon", "asn", "org"]


class Store:
    def __init__(self, path: str):
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.executescript(SCHEMA)
        self.lock = threading.Lock()

    # ---------------- escritura ----------------
    def insert(self, events: list[Event]) -> list[Event]:
        if not events:
            return []
        with self.lock:
            cur = self.conn.cursor()
            for e in events:
                cur.execute(
                    f"INSERT INTO events ({','.join(COLS)}) VALUES ({','.join('?' * len(COLS))})",
                    [getattr(e, c) for c in COLS],
                )
                e.id = cur.lastrowid
            self.conn.commit()
        return events

    def purge(self, retention_days: int):
        with self.lock:
            self.conn.execute("DELETE FROM events WHERE ts < ?", (time.time() - retention_days * 86400,))
            self.conn.commit()

    def kv_get(self, k, default=None):
        with self.lock:
            r = self.conn.execute("SELECT v FROM kv WHERE k = ?", (k,)).fetchone()
        return r[0] if r else default

    def kv_set(self, k, v):
        with self.lock:
            self.conn.execute("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", (k, str(v)))
            self.conn.commit()

    def recent_srcs(self, device, kind, hours=24):
        rows = self._q("SELECT DISTINCT src FROM events WHERE device = ? AND kind = ? AND ts >= ?",
                       [device, kind, time.time() - hours * 3600])
        return {r["src"] for r in rows}

    # ---------------- lectura ----------------
    def _where(self, since: float, device: Optional[str], kind: Optional[str]):
        w, p = ["ts >= ?"], [since]
        if device:
            w.append("device = ?"); p.append(device)
        if kind:
            w.append("kind = ?"); p.append(kind)
        return " AND ".join(w), p

    def _q(self, sql, params):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    def stats(self, hours: float, device=None, kind=None):
        since = time.time() - hours * 3600
        w, p = self._where(since, device, kind)

        totals = self._q(f"""SELECT COUNT(*) AS events, COUNT(DISTINCT src) AS ips,
                     COUNT(DISTINCT cc) AS countries, COUNT(DISTINCT dst_port) AS ports
                     FROM events WHERE {w}""", p)[0]
        by_kind = self._q(f"SELECT kind, COUNT(*) AS n FROM events WHERE {w} GROUP BY kind", p)
        countries = self._q(f"""SELECT cc, country, COUNT(*) AS n, COUNT(DISTINCT src) AS ips
                     FROM events WHERE {w} AND cc IS NOT NULL
                     GROUP BY cc ORDER BY n DESC LIMIT 15""", p)
        ips = self._q(f"""SELECT src, cc, country, city, org, COUNT(*) AS n, MAX(ts) AS last
                     FROM events WHERE {w} GROUP BY src ORDER BY n DESC LIMIT 15""", p)
        ports = self._q(f"""SELECT dst_port, proto, COUNT(*) AS n FROM events
                     WHERE {w} AND dst_port IS NOT NULL
                     GROUP BY dst_port, proto ORDER BY n DESC LIMIT 15""", p)
        asns = self._q(f"""SELECT asn, org, COUNT(*) AS n, COUNT(DISTINCT src) AS ips FROM events
                     WHERE {w} AND asn IS NOT NULL GROUP BY asn ORDER BY n DESC LIMIT 10""", p)
        devices = self._q(f"SELECT device, kind, COUNT(*) AS n FROM events WHERE {w} GROUP BY device, kind", p)

        # Línea de tiempo: ~60 cubetas
        bucket = max(60, int(hours * 3600 / 60))
        timeline = self._q(f"""SELECT CAST(ts / {bucket} AS INTEGER) * {bucket} AS t, kind, COUNT(*) AS n
                     FROM events WHERE {w} GROUP BY t, kind ORDER BY t""", p)

        # Puntos del mapa agrupados por ubicación (~0.5°)
        points = self._q(f"""SELECT ROUND(lat * 2) / 2 AS lat, ROUND(lon * 2) / 2 AS lon,
                     cc, country, city, COUNT(*) AS n, COUNT(DISTINCT src) AS ips,
                     GROUP_CONCAT(DISTINCT src) AS srcs, MAX(ts) AS last
                     FROM events WHERE {w} AND lat IS NOT NULL
                     GROUP BY ROUND(lat * 2), ROUND(lon * 2) ORDER BY n DESC LIMIT 2000""", p)
        for pt in points:
            s = (pt.pop("srcs") or "").split(",")
            pt["sample"] = s[:8]

        return dict(totals=totals, by_kind=by_kind, countries=countries, ips=ips, ports=ports,
                    asns=asns, devices=devices, timeline=timeline, bucket=bucket, points=points)

    def recent(self, limit=100, device=None, kind=None):
        w, p = self._where(0, device, kind)
        return self._q(f"SELECT * FROM events WHERE {w} ORDER BY id DESC LIMIT ?", p + [limit])

    def ip_detail(self, ip: str):
        base = self._q("""SELECT src, cc, country, city, lat, lon, asn, org,
                   COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last
                   FROM events WHERE src = ? GROUP BY src""", [ip])
        if not base:
            return None
        d = base[0]
        d["ports"] = self._q("""SELECT dst_port, proto, COUNT(*) AS n FROM events WHERE src = ?
                   AND dst_port IS NOT NULL GROUP BY dst_port, proto ORDER BY n DESC LIMIT 30""", [ip])
        d["devices"] = self._q("""SELECT device, kind, COUNT(*) AS n, MAX(ts) AS last FROM events
                   WHERE src = ? GROUP BY device, kind""", [ip])
        d["events"] = self._q("SELECT * FROM events WHERE src = ? ORDER BY id DESC LIMIT 50", [ip])
        return d

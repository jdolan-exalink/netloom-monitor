"""AttackMap — API + servidor del dashboard."""
import asyncio
import base64
import json
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path

import yaml
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import collectors
from .geo import Geo
from .store import Store

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("attackmap")

CONFIG_PATH = os.environ.get("CONFIG", "/config/config.yaml")
DATA_DIR = os.environ.get("DATA_DIR", "/data")
STATIC = Path(__file__).parent / "static"


def load_config():
    raw = Path(CONFIG_PATH).read_text(encoding="utf-8")
    # ${VAR} o ${VAR:-default} desde variables de entorno (útil para secretos en .env)
    raw = re.sub(r"\$\{(\w+)(?::-([^}]*))?\}", lambda m: os.environ.get(m[1], m[2] or ""), raw)
    return yaml.safe_load(raw) or {}


CFG = load_config()
os.makedirs(DATA_DIR, exist_ok=True)
store = Store(os.path.join(DATA_DIR, "attackmap.db"))
geo = Geo(os.path.join(DATA_DIR, "geoip"))
devices = []
for dcfg in CFG.get("devices", []):
    dcfg.setdefault("poll_interval", CFG.get("poll_interval", 15))
    devices.append(collectors.build(dcfg, store))
subscribers: set[asyncio.Queue] = set()


async def broadcast(events):
    if not subscribers:
        return
    payload = [e.to_dict() for e in events]
    for q in list(subscribers):
        if q.qsize() < 200:
            q.put_nowait(payload)


async def device_loop(dev):
    while True:
        try:
            evs = await dev.poll()
            for e in evs:
                if e.lat is None:
                    for k, v in geo.lookup(e.src).items():
                        setattr(e, k, v)
            store.insert(evs)
            await broadcast(evs)
            dev.status.update(ok=True, last_ok=time.time(), last_error=None)
            if evs:
                log.info("%s: %d eventos nuevos", dev.name, len(evs))
        except Exception as ex:  # noqa
            dev.status.update(ok=False, last_error=f"{type(ex).__name__}: {ex}"[:300])
            log.warning("%s: error en poll: %s", dev.name, ex)
        await asyncio.sleep(dev.interval)


async def housekeeping():
    retention = int(CFG.get("retention_days", 30))
    while True:
        await asyncio.sleep(6 * 3600)
        store.purge(retention)
        await asyncio.to_thread(geo.ensure)   # refresca la base GeoIP si tiene > 35 días


@asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(geo.ensure)
    store.purge(int(CFG.get("retention_days", 30)))
    tasks = [asyncio.create_task(device_loop(d)) for d in devices]
    tasks.append(asyncio.create_task(housekeeping()))
    log.info("AttackMap iniciado con %d equipos", len(devices))
    yield
    for t in tasks:
        t.cancel()


app = FastAPI(title="AttackMap", lifespan=lifespan)

# ---------------- autenticación básica opcional ----------------
DASH_USER = os.environ.get("DASH_USER", "")
DASH_PASS = os.environ.get("DASH_PASS", "")


@app.middleware("http")
async def basic_auth(request: Request, call_next):
    if DASH_USER and request.url.path != "/healthz":
        ok = False
        h = request.headers.get("authorization", "")
        if h.lower().startswith("basic "):
            try:
                u, _, p = base64.b64decode(h[6:]).decode().partition(":")
                ok = secrets.compare_digest(u, DASH_USER) and secrets.compare_digest(p, DASH_PASS)
            except Exception:
                ok = False
        if not ok:
            return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="AttackMap"'})
    return await call_next(request)


# ---------------- API ----------------
@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.get("/api/config")
def api_config():
    home = CFG.get("home", {})
    return dict(title=CFG.get("title", "AttackMap"),
                home=dict(lat=home.get("lat", -31.63), lon=home.get("lon", -60.70),
                          name=home.get("name", "Santa Fe")),
                devices=[dict(name=d.name, type=d.type) for d in devices],
                geo=bool(geo.city))


@app.get("/api/status")
def api_status():
    return [d.status for d in devices]


@app.get("/api/stats")
def api_stats(hours: float = 24, device: str | None = None, kind: str | None = None):
    return store.stats(min(max(hours, 0.1), 24 * 90), device or None, kind or None)


@app.get("/api/events")
def api_events(limit: int = 100, device: str | None = None, kind: str | None = None):
    return store.recent(min(limit, 1000), device or None, kind or None)


@app.get("/api/ip/{ip}")
def api_ip(ip: str):
    d = store.ip_detail(ip)
    if not d:
        raise HTTPException(404, "IP sin eventos")
    d["blocked_on"] = [dict(device=dev.name, **b) for dev in devices for b in dev.blocked
                       if (b.get("address") or "").split("/")[0] == ip]
    return d


@app.get("/api/blocked")
def api_blocked(device: str | None = None):
    out = []
    for d in devices:
        if device and d.name != device:
            continue
        for b in d.blocked:
            g = geo.lookup((b.get("address") or "").split("/")[0])
            out.append(dict(device=d.name, **b, cc=g.get("cc"), country=g.get("country")))
    return out


@app.get("/api/stream")
async def api_stream(request: Request):
    q: asyncio.Queue = asyncio.Queue()
    subscribers.add(q)

    async def gen():
        try:
            yield "retry: 3000\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {json.dumps(data, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            subscribers.discard(q)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


app.mount("/static", StaticFiles(directory=STATIC), name="static")

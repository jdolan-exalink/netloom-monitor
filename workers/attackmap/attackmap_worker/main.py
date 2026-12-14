"""CLI entry point for the AttackMap worker.

Three modes, resolved in order:

1. ``ATTACKMAP_CONFIG`` — YAML file with one or more real devices (see
   ``config.example.yaml``): MikroTik REST/API and OPNsense.
2. ``ATTACKMAP_MIKROTIK_HOST`` — single MikroTik built from environment
   variables (the docker-compose default).
3. otherwise — the sealed configurations stored from Configuracion →
   Integraciones in the core (MikroTik and/or OPNsense); when nothing is
   stored the legacy fixture mode used by the tests and the offline demo.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import re
import sys
import time

from .client import CoreClient

UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
ENV_REF_RE = re.compile(r"\$\{(\w+)\}")


def env(name: str, fallback: str = "") -> str:
    return os.environ.get(name, fallback)


def parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def parse_prefixes(raw: str) -> dict[str, str]:
    """Parse ``PORTSCAN:scan,BLOCKED:drop`` into a mapping."""
    out: dict[str, str] = {}
    for chunk in raw.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if ":" in chunk:
            prefix, kind = chunk.split(":", 1)
            out[prefix.strip()] = kind.strip() or "scan"
        else:
            out[chunk] = "scan"
    return out or {"PORTSCAN": "scan"}


def parse_lists(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()] or ["port_scanners"]


def expand_env(value: str) -> str:
    """Expand ``${VAR}`` references so secrets stay out of the YAML file."""

    def repl(match: re.Match) -> str:
        return os.environ.get(match.group(1), match.group(0))

    return ENV_REF_RE.sub(repl, value)


def _expand_tree(node):
    if isinstance(node, str):
        return expand_env(node)
    if isinstance(node, list):
        return [_expand_tree(item) for item in node]
    if isinstance(node, dict):
        return {key: _expand_tree(value) for key, value in node.items()}
    return node


def build_config_from_env() -> dict:
    """Single-MikroTik config from ATTACKMAP_* / MIKROTIK_* variables."""
    return {
        "tenant_id": env("ATTACKMAP_TENANT_ID"),
        "poll_interval": float(env("ATTACKMAP_INTERVAL", "15")),
        "geoip_dir": env("ATTACKMAP_GEOIP_DIR", "/var/lib/attackmap/geoip"),
        "devices": [
            {
                "name": env("ATTACKMAP_MIKROTIK_NAME", "mikrotik"),
                "type": "mikrotik",
                # The wizard pins the inventory device inside the sealed
                # config; the environment keeps precedence when set.
                "device_id": env("ATTACKMAP_DEVICE_ID") or stored.get("device_id") or "",
                "source": env("ATTACKMAP_SOURCE", "mikrotik"),
                "mode": env("ATTACKMAP_MIKROTIK_MODE", "rest"),
                "host": env("ATTACKMAP_MIKROTIK_HOST"),
                "scheme": env("ATTACKMAP_MIKROTIK_SCHEME", "https"),
                "port": int(env("ATTACKMAP_MIKROTIK_PORT", "443")),
                "username": env("ATTACKMAP_MIKROTIK_USER"),
                "password": env("ATTACKMAP_MIKROTIK_PASS"),
                "verify_tls": parse_bool(env("ATTACKMAP_MIKROTIK_VERIFY_TLS"), False),
                "address_lists": parse_lists(
                    env("ATTACKMAP_MIKROTIK_LISTS", "port_scanners")
                ),
                "log_prefixes": parse_prefixes(
                    env("ATTACKMAP_MIKROTIK_LOG_PREFIXES", "PORTSCAN:scan")
                ),
            }
        ],
    }


def _fetch_core_config(path: str, tenant: str, token: str, base: str) -> dict:
    """GET one sealed configuration from the core. Returns {} when missing."""
    import json as _json
    import urllib.error
    import urllib.request

    # tenant_id is optional: the core resolves it on single-tenant installs.
    query = f"?tenant_id={tenant}" if tenant else ""
    url = f"{base.rstrip('/')}/api/v1{path}{query}"
    request = urllib.request.Request(
        url, headers={"X-Worker-Token": token, "User-Agent": "monitorloom-attackmap-worker/0.2"}
    )
    log = logging.getLogger("attackmap-worker")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            stored = _json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        # 404 is the normal "not configured yet" answer, not a failure.
        if exc.code != 404:
            log.warning("stored %s unavailable (%s)", path.rsplit("/", 1)[-1], exc)
        return {}
    except (urllib.error.URLError, ValueError, OSError) as exc:
        log.warning("stored %s unavailable (%s)", path.rsplit("/", 1)[-1], exc)
        return {}
    return stored if isinstance(stored, dict) else {}


def mikrotik_device(stored: dict) -> dict:
    """Map the core's sealed MikroTik configuration onto a worker device."""
    return {
        "name": env("ATTACKMAP_MIKROTIK_NAME", "mikrotik"),
        "type": "mikrotik",
        # The settings UI pins the inventory device inside the sealed config;
        # the environment keeps precedence when set.
        "device_id": env("ATTACKMAP_DEVICE_ID") or stored.get("device_id") or "",
        "source": env("ATTACKMAP_SOURCE", "mikrotik"),
        "mode": stored.get("mode") or "rest",
        "host": stored["host"],
        "scheme": stored.get("scheme") or "https",
        "port": int(stored.get("port") or 443),
        "username": stored.get("username") or "",
        "password": stored.get("password") or "",
        "verify_tls": bool(stored.get("verify_tls")),
        "address_lists": parse_lists(env("ATTACKMAP_MIKROTIK_LISTS", "port_scanners")),
        "log_prefixes": parse_prefixes(
            env("ATTACKMAP_MIKROTIK_LOG_PREFIXES", "PORTSCAN:scan")
        ),
    }


def opnsense_device(stored: dict) -> dict | None:
    """Map the core's sealed OPNsense configuration onto a worker device.

    Returns None when the configuration cannot drive a collector (no host, or
    no inventory device to attribute the events to) so a half-configured
    integration never stops the worker from starting with the other vendor.
    """
    if not isinstance(stored, dict) or not stored.get("host"):
        return None
    device_id = env("ATTACKMAP_DEVICE_ID") or str(stored.get("device_id") or "")
    if not UUID_RE.match(device_id):
        logging.getLogger("attackmap-worker").warning(
            "opnsense: the stored configuration has no inventory device_id; collector skipped"
        )
        return None
    return {
        "name": env("ATTACKMAP_OPNSENSE_NAME", "opnsense"),
        "type": "opnsense",
        "source": "opnsense",
        "device_id": device_id,
        "host": stored["host"],
        "port": int(stored.get("port") or 443),
        "scheme": stored.get("scheme") or "https",
        "api_key": stored.get("api_key") or "",
        "api_secret": stored.get("api_secret") or "",
        "verify_tls": bool(stored.get("verify_tls")),
        # Read-only scope (ADR 0008): firewall log entries plus the aliases
        # the operator chose to watch.
        "aliases": [
            alias.strip()
            for alias in env("ATTACKMAP_OPNSENSE_ALIASES", "").split(",")
            if alias.strip()
        ],
    }


def config_from_core() -> dict:
    """Fetch the sealed device configurations the settings UI stored.

    Used when ATTACKMAP_MIKROTIK_HOST is not set: the operator configured the
    devices through Configuracion - Integraciones instead of the environment.
    Each vendor is independent, so a missing OPNsense configuration does not
    disable the MikroTik collector, nor the other way around.
    """
    token = env("ATTACKMAP_WORKER_TOKEN")
    if not token:
        return {}
    tenant = env("ATTACKMAP_TENANT_ID")
    base = env("ATTACKMAP_CORE_URL", "http://localhost:8080")
    mikrotik = _fetch_core_config("/internal/mikrotik-config", tenant, token, base)
    opnsense = _fetch_core_config("/internal/opnsense-config", tenant, token, base)

    devices: list[dict] = []
    if mikrotik.get("host"):
        devices.append(mikrotik_device(mikrotik))
    stored_opnsense = opnsense_device(opnsense)
    if stored_opnsense:
        devices.append(stored_opnsense)
    if not devices:
        return {}
    return {
        "tenant_id": tenant or mikrotik.get("tenant_id") or opnsense.get("tenant_id") or "",
        "poll_interval": float(env("ATTACKMAP_INTERVAL", "15")),
        "geoip_dir": env("ATTACKMAP_GEOIP_DIR", "/var/lib/attackmap/geoip"),
        "devices": devices,
    }


def attach_core_opnsense(config: dict) -> dict:
    """Append the OPNsense stored through the app to an environment config.

    The environment drives MikroTik only; OPNsense configured in the UI must
    still reach the worker in that mode. An explicit YAML configuration is
    left untouched (it is the operator's full intent).
    """
    if not isinstance(config, dict) or not config.get("devices"):
        return config
    if any(str(d.get("type", "")).lower() == "opnsense" for d in config["devices"]):
        return config
    token = env("ATTACKMAP_WORKER_TOKEN")
    if not token:
        return config
    stored = _fetch_core_config(
        "/internal/opnsense-config",
        env("ATTACKMAP_TENANT_ID"),
        token,
        env("ATTACKMAP_CORE_URL", "http://localhost:8080"),
    )
    device = opnsense_device(stored)
    if device:
        config["devices"].append(device)
    return config


def load_config() -> dict:
    """Resolve the live configuration: YAML file, environment or core vault."""
    path = env("ATTACKMAP_CONFIG")
    if path:
        import yaml  # deferred: fixture mode must not require PyYAML

        with open(path, "r", encoding="utf-8") as handle:
            config = yaml.safe_load(handle) or {}
        config = _expand_tree(config)
    elif env("ATTACKMAP_MIKROTIK_HOST"):
        config = attach_core_opnsense(build_config_from_env())
    else:
        config = config_from_core()
    if not isinstance(config, dict) or not config.get("devices"):
        return {}
    return config


def validate_live_config(config: dict) -> None:
    tenant = str(config.get("tenant_id") or "")
    if not UUID_RE.match(tenant):
        raise SystemExit("ATTACKMAP_TENANT_ID (or tenant_id in the YAML) must be a UUID")
    seen: set[str] = set()
    for device in config["devices"]:
        name = str(device.get("name") or "")
        if not name:
            raise SystemExit("every device needs a name")
        if name in seen:
            raise SystemExit(f"duplicate device name: {name}")
        seen.add(name)
        if str(device.get("type", "")).lower() not in ("mikrotik", "opnsense"):
            raise SystemExit(f"device {name}: type must be mikrotik or opnsense")
        device_id = str(device.get("device_id") or "")
        if not UUID_RE.match(device_id):
            raise SystemExit(
                f"device {name}: device_id must be the UUID of the inventory device"
            )


def build_live(config: dict):
    from .collectors import build
    from .geo import Geo
    from .live import DeviceBinding, LiveWorker
    from .state import StateKV

    tenant_id = str(config["tenant_id"])
    state_path = env("ATTACKMAP_STATE_PATH", "/var/lib/attackmap/state.json")
    state = StateKV(state_path)
    collectors = []
    bindings: dict[str, DeviceBinding] = {}
    for device in config["devices"]:
        collector = build(device, state)
        collectors.append(collector)
        bindings[collector.name] = DeviceBinding(
            device_id=str(device["device_id"]),
            source=str(device.get("source") or device["type"]),
        )
    geo = Geo(env("ATTACKMAP_GEOIP_DIR", config.get("geoip_dir", "/var/lib/attackmap/geoip")))
    try:
        geo.ensure()
    except Exception as exc:  # noqa: BLE001 - geo is optional
        logging.warning("geoip unavailable, continuing without location: %s", exc)
    client = CoreClient(
        base_url=env("ATTACKMAP_CORE_URL", "http://localhost:8080"),
        token=env("ATTACKMAP_WORKER_TOKEN"),
    )
    worker = LiveWorker(
        client,
        collectors,
        bindings,
        tenant_id=tenant_id,
        state=state,
        geo=geo,
        batch_size=int(env("ATTACKMAP_BATCH_SIZE", "100")),
    )
    interval = float(config.get("poll_interval") or env("ATTACKMAP_INTERVAL", "15"))
    return worker, interval


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="MonitorLoom AttackMap worker")
    parser.add_argument("--once", action="store_true", help="run one poll/batch and exit")
    parser.add_argument("--loop", action="store_true", help="keep polling")
    parser.add_argument("--interval", type=float, default=float(env("ATTACKMAP_INTERVAL", "30")))
    parser.add_argument("--batch-size", type=int, default=int(env("ATTACKMAP_BATCH_SIZE", "100")))
    parser.add_argument("--core-url", default=env("ATTACKMAP_CORE_URL", "http://localhost:8080"))
    parser.add_argument("--token", default=env("ATTACKMAP_WORKER_TOKEN"))
    parser.add_argument("--tenant", default=env("ATTACKMAP_TENANT_ID"))
    parser.add_argument("--device", default=env("ATTACKMAP_DEVICE_ID"))
    parser.add_argument("--fixtures", default=env("ATTACKMAP_FIXTURES", ""))
    parser.add_argument("--cursor", default=env("ATTACKMAP_CURSOR_PATH", "/var/lib/attackmap/cursor.json"))
    parser.add_argument("--source", default=env("ATTACKMAP_SOURCE", "attackmap-simulated"))
    args = parser.parse_args(argv)
    if not args.once and not args.loop:
        args.once = True
    if not args.token:
        parser.error("ATTACKMAP_WORKER_TOKEN or --token is required")
    if args.batch_size < 1 or args.batch_size > 1000:
        parser.error("batch size must be between 1 and 1000")
    # Live mode unless a fixture file was explicitly requested: the MikroTik
    # configuration comes from the environment, a YAML file or the core's
    # vault (setup wizard), and the tenant is resolved by the core when the
    # installation is single-tenant.
    args.live = not args.fixtures
    if not args.live:
        # Fixture mode requires explicit tenant/device identities and a file.
        if not args.fixtures:
            parser.error(
                "no live configuration: set ATTACKMAP_MIKROTIK_HOST (or "
                "ATTACKMAP_CONFIG), point ATTACKMAP_FIXTURES at a JSONL file, "
                "or configure the device in the setup wizard"
            )
        if not UUID_RE.match(args.tenant or ""):
            parser.error("ATTACKMAP_TENANT_ID must be a UUID")
        if not UUID_RE.match(args.device or ""):
            parser.error("ATTACKMAP_DEVICE_ID must be a UUID")
    return args


def run_fixture(args: argparse.Namespace) -> int:
    from .worker import Worker, WorkerConfig

    client = CoreClient(base_url=args.core_url, token=args.token)
    worker = Worker(
        client,
        WorkerConfig(
            fixtures=args.fixtures,
            cursor_path=args.cursor,
            tenant_id=args.tenant,
            device_id=args.device,
            source=args.source,
            batch_size=args.batch_size,
        ),
    )
    if args.loop:
        worker.run_forever(interval=args.interval)
        return 0
    worker.run_once()
    return 0


def run_live(args: argparse.Namespace) -> int:
    log = logging.getLogger("attackmap-worker")
    announced_standby = False

    while True:
        try:
            config = load_config()
        except Exception as exc:  # noqa: BLE001
            if not args.loop:
                raise
            log.warning("could not load live configuration from core, retrying in 30s: %s", exc)
            time.sleep(30)
            continue

        if not config:
            if not args.loop:
                raise SystemExit(
                    "no live configuration: run the setup wizard (stored credential), "
                    "or set ATTACKMAP_MIKROTIK_HOST, or provide ATTACKMAP_CONFIG"
                )
            if not announced_standby:
                log.info(
                    "attackmap standby: waiting for MikroTik or OPNsense credentials "
                    "(configure from Setup or Device → MikroTik); checking every 30s"
                )
                announced_standby = True
            time.sleep(30)
            continue

        try:
            validate_live_config(config)
        except SystemExit as exc:
            # The credential exists but no inventory device is pinned yet: keep
            # waiting in standby instead of crash-looping.
            if "device_id" in str(exc) and args.loop:
                log.warning(
                    "waiting for a device binding (run the Dude import or link a device): %s",
                    exc,
                )
                time.sleep(30)
                continue
            raise

        announced_standby = False
        worker, interval = build_live(config)
        if args.loop:
            try:
                asyncio.run(worker.run_forever(interval=interval))
                return 0
            except Exception as exc:  # noqa: BLE001
                log.warning("live worker loop interrupted, restarting in 15s: %s", exc)
                time.sleep(15)
                continue

        async def once():
            return await worker.poll_once()

        count = asyncio.run(once())
        logging.info("live poll complete: %d events ingested", count)
        return 0


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=env("LOG_LEVEL", "INFO").upper(),
        format='{"time":"%(asctime)s","level":"%(levelname)s","msg":"%(message)s"}',
    )
    args = parse_args(argv)
    try:
        if args.live:
            return run_live(args)
        return run_fixture(args)
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        logging.error("fatal: %s", exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())

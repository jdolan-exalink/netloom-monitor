# AttackMap worker — live collectors + private ingestion

Adapts the AttackMap collectors (same project, see `../../attackmap/`) to the
MonitorLoom core. It does **not** expose a second UI or public API and it only
performs **read-only** queries against firewalls.

## Modes

| Mode | When | State |
| --- | --- | --- |
| **Live** | `ATTACKMAP_MIKROTIK_HOST` or `ATTACKMAP_CONFIG` (YAML) is set | Polls real devices (MikroTik REST/API, OPNsense), geolocates, ingests |
| **Fixture** | `ATTACKMAP_FIXTURES` points at a JSONL file | Offline/test replay with `source=attackmap-simulated` |

Live mode is the production path: batches carry `source=mikrotik` (or
`opnsense`), so the core and UI **never** label them as simulated.

## Live contract

- Reads MikroTik `/log` lines matching `ATTACKMAP_MIKROTIK_LOG_PREFIXES`
  (`PORTSCAN:scan,...`) and new IPs in `ATTACKMAP_MIKROTIK_LISTS`
  address-lists; OPNsense firewall log + aliases when configured via YAML.
- Sends `POST /api/v1/security/ingest` with `X-Worker-Token`, including the
  current block membership as `blocks: [{alias, ip, active}]` so
  `block_snapshots` mirrors the device (entries that leave a list are pushed
  with `active=false`).
- Geolocation (DB-IP Lite auto-download or MaxMind with `MAXMIND_LICENSE_KEY`)
  enriches `country`/`asn`; without a database events are stored without
  location.
- Durable state (`ATTACKMAP_STATE_PATH`, JSON) holds log cursors, known blocks
  and digests. It is saved **only after every batch of the poll was accepted**;
  a failure re-reads the device next poll and the core deduplicates by
  `source_event_id`.
- Tenant and device scope are mandatory (`ATTACKMAP_TENANT_ID`,
  `ATTACKMAP_DEVICE_ID` = inventory UUIDs). An IP is never a global key.

## Configuration

Environment (single MikroTik, used by docker-compose): see
`.env.example` — `ATTACKMAP_MIKROTIK_*`, `ATTACKMAP_TENANT_ID`,
`ATTACKMAP_DEVICE_ID`.

YAML (multiple devices, `ATTACKMAP_CONFIG=/path/config.yaml`):
secrets are referenced as `${ENV_VAR}` and expanded at load time.

```yaml
tenant_id: 10000000-0000-4000-8000-000000000001
poll_interval: 15
devices:
  - name: mk-borde
    type: mikrotik
    device_id: 40000000-0000-4000-8000-000000000001
    mode: rest            # rest = RouterOS 7 | api = classic API
    host: 10.87.0.1
    scheme: https
    username: monitorloom
    password: ${MIKROTIK_PASS}
    verify_tls: false
    address_lists: [port_scanners]
    log_prefixes: { PORTSCAN: scan }
```

## Run locally

```bash
# live
pip install -r requirements.txt
ATTACKMAP_CORE_URL=http://localhost:8080 \
ATTACKMAP_WORKER_TOKEN=dev-attackmap-worker-token-change-me \
ATTACKMAP_TENANT_ID=<uuid> ATTACKMAP_DEVICE_ID=<uuid> \
ATTACKMAP_MIKROTIK_HOST=10.87.0.1 ATTACKMAP_MIKROTIK_USER=... ATTACKMAP_MIKROTIK_PASS=... \
python3 -m attackmap_worker.main --loop

# fixture (tests / offline)
ATTACKMAP_CORE_URL=http://localhost:8080 \
ATTACKMAP_WORKER_TOKEN=... ATTACKMAP_TENANT_ID=<uuid> ATTACKMAP_DEVICE_ID=<uuid> \
ATTACKMAP_FIXTURES=./fixtures/events.jsonl \
ATTACKMAP_CURSOR_PATH=/tmp/attackmap-cursor.json \
python3 -m attackmap_worker.main --once
```

## Tests

```bash
python3 -m unittest discover -s tests -v   # stdlib-only subset without deps
pip install -r requirements.txt && python -m unittest discover -s tests -v
```

The collector tests use `httpx.MockTransport` — no real device is contacted.

## Provenance

Collectors, log parsers and GeoIP logic adapted from the AttackMap example in
`../../attackmap/` (same project owner). Read-only; no write commands are ever
sent to a firewall.

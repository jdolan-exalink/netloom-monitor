# ADR 0008 — Real integrations: live AttackMap, Dude import, mock removal

- Status: accepted
- Date: 2026-12-09
- Phase: real-data cutover (PRD §5, §8, §16 phases 03/04/07, §19.3)

## Context

Phase 00/01 proved the platform with fixtures and a simulator, always labelled
`simulated`. The operator now wants the deployment to run against the real
lab: the MikroTik at `10.87.0.1`, the AttackMap collectors that already query
it (example in `attackmap/`, same project), and the inventory/map maintained
in The Dude running on that network. Mock data must be removed so what the UI
shows is what the network does.

## Decision

1. **AttackMap collectors move into the private worker**
   (`workers/attackmap`), following PRD §8: Python collectors stay a private
   worker, adapt their ingest contract, no second UI. The example's MikroTik
   (REST + classic API) and OPNsense collectors, log parsers and GeoIP logic
   are adapted with attribution; the demo collector is not carried over.
   - Modes: **live** when `ATTACKMAP_MIKROTIK_HOST` or `ATTACKMAP_CONFIG`
     (YAML, `${ENV}` secret expansion) is set; **fixture** only for tests via
     `ATTACKMAP_FIXTURES`.
   - Live batches use `source=mikrotik` / `source=opnsense`, so the core never
     labels them simulated. Fixture batches keep `attackmap-simulated`.

2. **Durable live state is save-after-ack.** Log cursors, known block
   membership and OPNsense digests live in a JSON state file
   (`ATTACKMAP_STATE_PATH`) that is written only after *every* batch of the
   poll was accepted. A failure reloads the previous state; the next poll
   re-reads the device and the core deduplicates by `source_event_id`
   (RouterOS log ids include the log timestamp so a router reboot that
   recycles `.id` values cannot collide).

3. **Block snapshots are reconciled through the ingest contract.** The batch
   gained an optional `blocks: [{alias, ip, active}]` payload: each poll sends
   the full membership of every watched address-list/alias, plus explicit
   `active=false` rows for IPs that left. The core upserts inside the same
   transaction as the events, so `block_snapshots` mirrors the device and
   replays stay idempotent. A batch may now contain only `blocks`.

4. **GeoIP runs in the worker**, not the core: DB-IP Lite downloads
   automatically (CC-BY-4.0), MaxMind GeoLite2 when `MAXMIND_LICENSE_KEY` is
   set. Without a database, events are stored without location and the worker
   keeps running. Attribution: DB-IP CC BY4.0, © OpenStreetMap, © CARTO.

5. **License decision — `librouteros` is GPL-2.0-or-later and is NOT a
   default dependency.** The default path is RouterOS 7 REST over `www-ssl`
   with the Python standard stack plus `httpx`. Classic API mode
   (`mode=api`, RouterOS 6) requires an explicit
   `pip install librouteros` after a license review; the collector raises a
   clear error otherwise. This keeps the distributed tree free of GPL unless
   the operator opts in (PRD §2/Gate C: audit transitive licenses).

6. **The Dude is imported, not forked.** A new `dude-import` binary reads the
   Dude's SQLite database read-only, maps devices/links/positions tolerantly
   (the schema varies by Dude version and is verified against the real file),
   and creates tenant-scoped inventory (`source=dude`), a map (default
   "The Dude", upsert by name so re-imports are idempotent), map elements at
   the Dude's coordinates and links resolved by device name. Nothing is
   written back to The Dude.

7. **Mock data is removed from the deployment path.**
   - `DEMO_SEED` defaults to `false` in Compose; the seed remains available
     for the test suite only.
   - First run bootstraps a tenant + site + `tenant_admin` from
     `BOOTSTRAP_*` variables when the database has no users (never logged,
     password min length enforced, production requires them).
   - The demo simulator only starts with `DEMO_SEED=true`.
   - The AttackMap worker no longer mounts fixtures; the agent defaults to
     `AGENT_DRIVER=routeros` (read-only REST polling of `/system/resource`
     and `/interface`); `AGENT_DRIVER=mock` exists for tests only.
   - Demo UI copy (login credentials block) is replaced with bootstrap
     instructions.

## Consequences

- An unconfigured deployment now fails loudly (missing `BOOTSTRAP_*`,
  missing AttackMap host/IDs) instead of silently showing demo data.
- `docs/evidence.md` and the smoke/e2e suites must be re-calibrated against
  the imported real topology; the seed-based assertions stay valid only for
  the test database.
- RouterOS 6 users must opt into the GPL dependency or run REST-capable
  versions; this is documented in `.env.example` and the worker README.
- Real metrics depend on the agent's RouterOS driver; samples from it are
  stored with a non-simulated source, so **SIMULADO** tags disappear from the
  UI as soon as the driver is configured.

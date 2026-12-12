# ADR 0005 — AttackMap ingestion contract

- Status: accepted
- Date: 2026-12-09

## Context

AttackMap is an existing internal project. The PRD requires integrating its
collectors as a private worker, not exposing a second UI/API, and making
ingestion idempotent with explicit tenant/device scope. The spike must also make
clear that a drop is not proof of an attack.

## Decision

1. The worker is a Python process using only the standard library. It reads
   JSONL events with a stable `source_event_id` and posts batches to
   `POST /api/v1/security/ingest` with `X-Worker-Token`.
2. Tenant and device are mandatory in every batch. There is no global IP key.
3. Idempotency is enforced twice:
   - `security_ingest_batches` unique on `(tenant_id, device_id, batch_id)`;
   - `security_events` unique on `(tenant_id, device_id, source_event_id)`.
   A replayed batch returns `already_processed`; duplicate events are counted,
   not re-inserted.
4. The worker advances a durable cursor only after a successful response. A
   crash or network failure therefore replays safely.
5. Kinds are limited to `scan`, `drop`, `block`, `incident`; severities to
   `info`, `low`, `medium`, `high`, `critical`. Invalid severities fall back to
   `info`; unknown kinds are rejected.
6. Every Phase 00 event is marked simulated via the source string and payload.
   GeoIP remains approximate and blocks are snapshots, not automatic actions.
7. The core broadcasts `security.batch` (and the demo simulator also broadcasts
   `security.event`) so maps and the inspector can update live.

## Consequences

- The worker can be replaced by a real AttackMap collector without changing the
  core contract.
- Replays and retries are safe.
- The spike does not implement SQLite historical import or automatic blocking;
  those remain Phase 04 work.

## Evidence

- `workers/attackmap/tests` cover cursor durability, failure without cursor
  advance, batch stability and labelling.
- The integration suite verifies idempotency and tenant-scoped queries.
- A manual run of the worker against the live core returned `accepted=12`, and a
  second run sent nothing.

# ADR 0003 — Simulation labelling and Phase 00 go/no-go

- Status: accepted
- Date: 2026-12-09

## Context

The PRD forbids presenting simulated data as real and forbids marking acceptance
criteria complete without reproducible evidence. The spike has no validated
MikroTik/OPNsense lab yet, but the vertical slice needs live-looking telemetry to
exercise charts, links, WebSocket updates and the security inspector.

## Decision

1. The Go simulator emits samples with `source="simulated"`; the API marks them
   `simulated=true`; the UI renders a **SIMULADO** tag on nodes, links, the
   inspector footer and security rows.
2. The Go agent's lab driver sends `simulated=true`; the core stores
   `agent-simulated:<id>` and preserves the label.
3. The AttackMap worker sends `source="attackmap-simulated"` and fixtures include
   `payload.simulated=true`. The core computes `simulated` from the source.
4. Demo devices 6 (`down`) and 7 (`maintenance`) are excluded from simulator
   metric emission so their states remain visible instead of being overwritten.
5. A drop is never described as a confirmed attack. Scans, drops, blocks and
   incidents are separate kinds; GeoIP is described as approximate.
6. The spike does not claim MVP acceptance. Only the Phase 00 vertical slice and
   Gate A evidence are claimed; real drivers, scheduler, alerts and notification
   delivery remain open.

## Go/no-go

**Go to Phase 01**, with conditions:

- The vertical slice is reproducible with Docker Compose and tests.
- The map/editor contract, interface binding, realtime envelope and tenant
  isolation are stable enough to build on.
- Before any pilot, validate MikroTik and OPNsense in the Proxmox lab (Gate B),
  complete the security review (Gate C), and measure load. The simulation layer
  must not be mistaken for driver validation.

## Consequences

- Demo data is visibly distinct from real telemetry in API and UI.
- The architecture keeps a clean seam for real drivers: they produce the same
  sample/event contracts with a non-simulated source.
- Any future source string containing `simulat` or starting with `sim-` is
  automatically labelled simulated by the core.

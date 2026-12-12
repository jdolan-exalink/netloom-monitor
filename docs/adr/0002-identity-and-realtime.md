# ADR 0002 — Identity, tenant isolation and realtime authentication

- Status: accepted
- Date: 2026-12-09

## Context

The PRD requires multi-tenant isolation, UUID identity and explicit protection
against treating an IP address as a global key. Browser realtime must not leak a
long-lived JWT in a URL or query string, and reconnection must not lose events.

## Decision

1. Every tenant-scoped table carries `tenant_id uuid`. Devices additionally carry
   `site_id`; uniqueness constraints include the tenant (and site where
   appropriate). The same IP may exist in different tenants/sites.
2. All SQL reads and writes include `tenant_id` in the predicate. Store methods
   return `ErrNotFound` for cross-tenant identifiers rather than revealing their
   existence.
3. The browser authenticates with a JWT in the `Authorization` header. A
   `POST /api/v1/ws/ticket` call issues a 30-second, single-use ticket; the
   WebSocket consumes it from the query string and discards it.
4. Realtime envelopes carry `type`, `seq`, optional `map_id`, `ts` and `data`.
   A client subscribes with a map ID and receives a fresh `map.snapshot`, so
   reconnect/resync does not depend on replaying every missed frame.
5. Agents enroll with a single-use token and receive a 32-byte rotatable secret.
   The secret is sent as `Authorization: Bearer` on the agent WebSocket and is
   stored hashed in PostgreSQL.
6. Login and enrollment are rate-limited by client IP.

## Consequences

- URLs and proxy logs never contain a JWT or agent secret.
- A stolen ticket is useless after one use or 30 seconds.
- Cross-tenant probing returns 404 without disclosing existence.
- The map snapshot is the source of truth after reconnect; consumers must treat
  `seq` as a gap detector, not as a durable event log.

## Evidence

`tests/integration_test.go` verifies cross-tenant 404/ErrNotFound, same-IP
coexistence, ticket single use, and the `hello → subscribe → map.snapshot`
sequence against a real server.

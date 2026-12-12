# ADR 0001 — Core stack for the Phase 00 spike

- Status: accepted
- Date: 2026-12-09

## Context

The PRD requires a vertical slice without adopting Laravel or forking an
upstream product. The auditor identified My Mate as the strongest functional
reference but its backend is Laravel; YAD has a compatible stack but an
incomplete monitoring cycle; neither offers a verified native OPNsense driver.
The map editor is the critical module and must validate persistence, interface
binding, realtime updates and contextual security before investing in drivers.

## Decision

1. Build a new **Go + PostgreSQL** core. Do not adopt Laravel.
2. Build the editor on **React 19 + TypeScript + React Flow 12** instead of
   extracting the My Mate canvas. Reuse only ideas and pure interaction patterns,
   not source files.
3. Use a single Go module (`github.com/monitorloom/monitorloom`) with the agent
   packages under `agent/` and `cmd/agent`.
4. Use chi for HTTP, pgx for PostgreSQL, gorilla/websocket for realtime, JWT
   HS256 for sessions and bcrypt for passwords.
5. Keep REST under `/api/v1`, a browser WebSocket at `/api/v1/ws` and an agent
   WebSocket at `/api/v1/agent/ws`.
6. Deploy with Docker Compose and serve the built SPA through nginx, which also
   proxies `/api` and WebSocket upgrades.

## Consequences

- The spike has no dependency on Laravel/Sanctum/Echo/Reverb conventions.
- The editor can be evolved independently and all IDs are UUIDs from day one.
- Some My Mate-specific UX must be reimplemented; this is intentional and is
  measured as part of the spike rather than claimed as reuse.
- The decision is reversible for individual components (for example a future
  driver package or a different map renderer) but not for the overall stack.

## Evidence

- `go build ./...`, `go vet ./...` and the integration suite pass.
- `web/npm run build` and `npm test` pass.
- The Compose stack serves login, maps and WebSocket updates from one origin.

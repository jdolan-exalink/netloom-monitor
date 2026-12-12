# Provenance inventory

Phase 00 spike + Phase 01 (RBAC, credentials, audit), 2026-12-09. No upstream
source was copied. This file records what was referenced, what was newly
written, and the fixed upstream revisions required by the PRD.

## Fixed references

| Reference | Revision / identity | License | Use in this repository |
| --- | --- | --- | --- |
| My Mate | commit `02f43ad` (VERSION 2.2.0, not a release tag) | MIT (root) | UX/interaction reference for maps, inspector and agent concepts. No files copied. |
| Yet Another Dude | commit `3bcc075` | MIT (root) | Reference only; no files copied. |
| AttackMap | ZIP SHA-256 `408579ef4f1cdd873a5ce5bd0e828e68aa5542d4f40a7d6beff73d4ebf01c7c7` | Internal project | Event contract reference. Worker adapter written fresh. |
| PRD | `PRD.md` v0.2 | Internal document | Requirements and acceptance gates. Not modified upstream. |
| React Flow | `@xyflow/react` 12.12.x | MIT | Dependency used as the map canvas. |

No fork was created and no remote repository was added.

## Newly written components

| Area | Files | Notes |
| --- | --- | --- |
| Core API | `cmd/core`, `internal/api`, `internal/auth`, `internal/config`, `internal/db` | Go, chi, JWT, bcrypt, RBAC matrix (`internal/auth/rbac.go`), migrations. |
| Persistence | `internal/store`, `internal/model`, `migrations/0001_init.sql`, `migrations/0002_audit.sql` | Tenant-scoped SQL, UUIDs, interfaces, maps, security, agents, outbox, audit trail. |
| Monitoring | `internal/monitoring` | RX/TX delta with reset/wrap handling, simulator, sample service. |
| Realtime | `internal/realtime` | Sequenced hub, map filter, snapshot on subscribe. |
| Seed | `internal/seed` | Deterministic two-tenant demo topology. |
| Agent | `agent/client`, `agent/driver`, `agent/spool`, `cmd/agent` | New protocol, ACK, crash-safe spool, lab driver. |
| Frontend | `web/` | New React 19 application on React Flow 12. No Laravel/Sanctum/Echo/Reverb code. |
| Security worker | `workers/attackmap/` | New Python adapter, fixture, cursor, tests. |
| Deployment | `Dockerfile*`, `docker-compose.yml`, `web/nginx.conf` | Compose stack with nginx same-origin proxy. |
| Documentation | `docs/`, `README.md`, `THIRD_PARTY_NOTICES.md` | ADRs, OpenAPI, acceptance and evidence. |

## Adapted ideas (not code)

- Map canvas interactions (zoom, pan, minimap, drag, connection handles) follow
  the general UX described in the PRD and observed in the references.
- The agent concept (enrollment, heartbeat, ACK, spool) follows the PRD's
  requirements; the wire format here is original and versioned.
- AttackMap statistics and event kinds follow the PRD's description; the batch
  contract is defined by this spike.

## Verification of originality

- `grep`/review of the repository shows no Laravel, Sanctum, Echo, Reverb,
  Blade, Vite-Laravel or upstream package names.
- All Go modules and npm packages are listed in `THIRD_PARTY_NOTICES.md`.
- The UI uses inline SVG icons and system fonts; no upstream assets or fonts
  were imported.
- React Flow attribution remains visible in the canvas.

## Pending provenance work

- Generate an SBOM for the final images (Gate C).
- Re-check transitive licenses before distribution.
- If any upstream file is imported later, add it to this inventory with the
  fixed commit, license, modifications and tests.

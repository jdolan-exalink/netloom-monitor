# Third-party notices

MonitorLoom Phase 00 does not copy source code from My Mate, Yet Another Dude or
AttackMap. Those projects are references only. The upstream commits fixed by the
PRD are recorded for provenance:

- My Mate: `02f43ad` (VERSION 2.2.0, not a release tag)
- Yet Another Dude: `3bcc075`
- AttackMap ZIP SHA-256: `408579ef4f1cdd873a5ce5bd0e828e68aa5542d4f40a7d6beff73d4ebf01c7c7`

No fork and no remote repository were created. The editor was rebuilt on React
Flow 12; the agent protocol and spool are new Go code; the AttackMap worker is a
new adapter that consumes an AttackMap-shaped contract.

## Runtime dependencies

| Component | Version | License | Use |
| --- | --- | --- | --- |
| Go | 1.25 | BSD-3-Clause | core and agent |
| PostgreSQL | 16 | PostgreSQL License | persistence |
| chi | 5.2.3 | MIT | HTTP router |
| golang-jwt/jwt | 5.3.0 | MIT | HS256 sessions |
| google/uuid | 1.6.0 | BSD-3-Clause | UUID identity |
| gorilla/websocket | 1.5.3 | BSD-2-Clause | browser/agent realtime |
| jackc/pgx | 5.7.6 | MIT | PostgreSQL driver |
| jackc/puddle | 2.2.2 | MIT | connection pool (pgx dependency) |
| golang.org/x/crypto | 0.43.0 | BSD-3-Clause | bcrypt |
| golang.org/x/text | 0.30.0 | BSD-3-Clause | pgx dependency |
| golang.org/x/sync | 0.17.0 | BSD-3-Clause | pgx dependency |

## Frontend dependencies

| Package | Version | License | Use |
| --- | --- | --- | --- |
| react / react-dom | 19.3.x | MIT | UI runtime |
| react-router-dom | 7.18.x | MIT | routing |
| @xyflow/react | 12.12.x | MIT | map canvas (React Flow 12) |
| vite | 7.3.x | MIT | dev server and build |
| @vitejs/plugin-react | 5.2.x | MIT | JSX transform |
| typescript | 5.9.x | Apache-2.0 | type checking |
| vitest | 3.2.x | MIT | unit tests |
| ws | 8.23.x | MIT | WebSocket client for the local UI E2E test (`npm run e2e`, dev only) |
| jsdom | 26.x | MIT | DOM test environment |
| @testing-library/react | 16.3.x | MIT | component testing utilities |
| @testing-library/jest-dom | 6.9.x | MIT | DOM matchers |
| @types/react, @types/react-dom, @types/node | 19.x / 24.x | MIT | type definitions |
| esbuild, rollup and transitive packages | bundled by Vite | MIT / ISC / Apache-2.0 | build toolchain |

## Container and worker dependencies

| Component | Version | License |
| --- | --- | --- |
| golang:1.25-alpine | 1.25 | BSD-3-Clause (Go), Alpine package licenses |
| node:24-alpine | 24 | MIT (Node.js), Alpine package licenses |
| nginx:1.27-alpine | 1.27 | BSD-2-Clause |
| alpine:3.21 | 3.21 | Alpine package licenses |
| python:3.12-alpine | 3.12 | PSF-2.0 |
| httpx | 0.27.x | BSD-3-Clause |
| maxminddb | 2.6.x | Apache-2.0 |
| PyYAML | 6.0.x | MIT |
| modernc.org/sqlite | v1.59.0 (pinned) | BSD-3-Clause |
| modernc.org/libc, modernc.org/mathutil, modernc.org/memory | via sqlite | BSD-3-Clause |
| github.com/dustin/go-humanize, github.com/mattn/go-isatty, github.com/ncruces/go-strftime | via sqlite | MIT |
| github.com/remyoudompheng/bigfft | via sqlite | BSD-3-Clause |

> `modernc.org/sqlite` is pinned to v1.59.0: v1.60+ requires Go 1.26 and would
> break the `golang:1.25-alpine` image and the CI `go-version: "1.25"`.

### Optional worker dependencies (not installed by default)

| Package | Version | License | Why optional |
| --- | --- | --- | --- |
| librouteros | 3.4.x | **GPL-2.0-or-later** | Only for `mode=api` (classic RouterOS API, RouterOS 6). Install explicitly after a license review; the default `mode=rest` path does not use it. |

The AttackMap worker's collectors, log parsers and GeoIP logic are adapted
from the AttackMap example in `attackmap/` (same project owner, internal
project). The stdlib-only fixture mode remains dependency-free.

## Assets and fonts

No upstream icons, images or fonts were imported. The UI uses inline SVG paths
written for this spike and system font stacks. React Flow attribution remains
visible in the canvas as required by its license.

## Distribution checklist

Before distributing binaries or images:

1. Generate a complete SBOM (for example `syft`) for Go, npm and container
   layers.
2. Re-check transitive licenses, especially build-time packages.
3. Preserve React Flow attribution.
4. Review the PRD Gate C requirements (licenses, SBOM, security and performance).

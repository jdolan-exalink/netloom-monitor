# Acceptance map — Phase 00 spike + Phase 01 + Phase 02

Status date: 2026-12-09. The **Phase 00 vertical slice** and **Gate A** items
below are claimed, plus the **Phase 01** and **Phase 02** items in their own
sections. The MVP checklist in the PRD (§17) remains open; this work does not
validate real drivers, alerting or production load.

## Vertical slice (PRD §19.3)

| Step | Status | Evidence |
| --- | --- | --- |
| Login | Pass | `scripts/smoke.sh`; integration `TestAPILoginIsolationAndWebSocket` |
| Inventory | Pass | Seeded 8 devices / 8 interfaces per tenant; `GET /devices` covered by smoke and UI |
| Two maps share one device | Pass | Integration `TestTwoMapsShareOneDevice`; demo main map and submap both contain `40000000-…-0001` |
| Interface binding | Pass | Link binder UI (`LinkBinderDialog`) sends `source_interface_id` / `target_interface_id`; persisted map links return bound interfaces |
| Labelled real/simulated metrics | Pass | `source="simulated"`, `agent-simulated:*`, `attackmap-simulated`; API `simulated` flag; UI `SIMULADO`/`SIM` tags |
| WebSocket live updates | Pass | Integration `hello → subscribe → map.snapshot`; hub broadcasts `metric.sample`, `device.status`, `security.batch`, `map.updated`, `agent.status` with `seq`. Map/layout events carry `map_id`; tenant-wide metric/status events are applied to every map that contains the device. |
| Contextual security inspector | Pass | Device inspector tabs call `/devices/{id}/security-events`; IP detail is tenant-scoped via `/security/ip` |
| Persistence after restart | Pass | Integration `TestLayoutPersists`; PostgreSQL volume in Compose; layout and viewport survive reload |
| Reconnection / resync | Pass | One-time ticket + `map.snapshot` on every subscribe; client resubscribes and reloads snapshot after reconnect |
| Reproducible deployment | Pass | `docker compose up --build`; smoke test against the Compose stack |

## Gate A (PRD annex)

- [x] Minimal Go core, PostgreSQL, UUID identity, authentication.
- [x] Editor with two maps, same device, links and interface binding,
      persistence and WebSocket updates.
- [x] Map canvas separated from Echo/Sanctum; pure utilities unit-tested;
      viewport kept in `localStorage` per map and untouched by live updates.
- [x] Go agent against the Go hub: enrollment, heartbeat, interface samples,
      ACK and durable spool; no write or upgrade commands.
- [x] Firewall panel integrates AttackMap events by tenant/device UUID.
- [x] Go/no-go: end-to-end flow runs without Laravel; canvas rebuilt on React
      Flow 12 as permitted by the PRD.

## Cross-cutting requirements

| Requirement | Status | Evidence |
| --- | --- | --- |
| IP is never a global key | Pass | Same `192.0.2.1` in Demo ISP and Acme; integration `TestSameIPAcrossTenantsAndIsolation` |
| Tenant isolation (REST, WS, IP detail) | Pass | Cross-tenant map/device return 404; WS ticket bound to tenant; security queries filter tenant |
| Simulated data visibly labelled | Pass | API `simulated` computed from source; UI tags on nodes, links, inspector and security rows |
| Secrets absent from responses/logs | Pass | JWT/agent secret/worker token never echoed; integration logs discarded; security notes document rotation gaps |
| Controlled errors | Pass | `{"error":{"code","message"}}`; validation, 401/404/409/429 covered by handlers |
| Durable agent spool | Pass | `agent/spool` tests; batch ACK before file removal; core `agent_sample_batches` claim/complete/release |
| AttackMap idempotency | Pass | Integration `TestSecurityIngestIsIdempotentAndTenantScoped`; worker cursor tests; replay returns `already_processed` |
| OpenAPI + ADRs + provenance | Pass | `docs/openapi.yaml`, `docs/adr/0001…0007`, `docs/provenance.md`, `THIRD_PARTY_NOTICES.md` |

## Explicitly not claimed (MVP §17)

The following remain unchecked and must not be reported as supported:

- [x] Create/edit maps from the web (Phase 02: create, rename, restyle and
      delete a map, plus element editing — verified end to end against the
      Compose stack: `POST /maps` → `PATCH /maps/{id}` → `DELETE /maps/{id}`
      `204` → `GET` `404`).
- [ ] Discover devices via ICMP and SNMP.
- [ ] Add MikroTik via API.
- [ ] Add OPNsense via API.
- [ ] View RX/TX on links (implemented with simulated/lab data, not validated against hardware counters).
- [ ] Query metrics from the contextual panel (implemented, simulated source only).
- [ ] View AttackMap events per firewall (adapter + fixture only, no real collector).
- [ ] Global security map.
- [ ] Create HTTP, TCP, DNS and ICMP monitors.
- [ ] Receive Telegram up/down alerts.
- [ ] Suppress duplicate alerts via dependencies.
- [ ] Preserve configuration and maps after restart (verified for this spike, not a production HA claim).
- [ ] Deploy with Docker Compose (verified locally; no production hardening).

## Phase 01 (PRD roadmap: Core, inventory, credentials, tenant/RBAC, migrations, REST/WS contracts)

| Requirement | Status | Evidence |
| --- | --- | --- |
| RBAC matrix enforced on every authenticated route | Pass | `internal/auth/rbac.go` matrix pinned by `rbac_test.go`; middleware `requirePermission`; integration `TestRBACUsersCredentialsAndAudit` asserts 403 for viewer/kiosk on write and manage endpoints |
| Unknown roles fail closed | Pass | Integration issues a signed JWT with role `root`; every route answers 403 |
| Users administration (tenant scoped) | Pass | `GET/POST /users`, `PATCH /users/{id}`; cross-tenant list returns only the caller's tenant; duplicate email 409 |
| Self-lockout and last-admin guards | Pass | Self role/status/password change 409 `self_modification`; last enabled administrator protected transactionally (`last_admin`); disabled users get 401 on login |
| Only super_admin can mint super_admin | Pass | Integration: tenant_admin creating `super_admin` gets 403 |
| Credentials stored sealed, never returned | Pass | AES-256-GCM (`internal/crypto`); create/list/delete responses contain no secret, ciphertext or nonce (integration + smoke grep) |
| Credential encryption required in production | Pass | `config.Load` rejects missing `CREDENTIAL_ENCRYPTION_KEY` when `APP_ENV=production`; dev fallback key is documented as dev-only |
| Audit trail for privileged actions and denials | Pass | Migration `0002_audit.sql`; `auth.login`, `user.*`, `credential.*`, `device.created`, `device.approved`, `authz.denied`; `GET /audit-log` is manage-scoped; integration + smoke assert content and absence of secrets |
| REST contract updated | Pass | `docs/openapi.yaml` 0.2.0-phase01: `/users`, `/credentials`, `/audit-log`, `403 Forbidden` on every mutating endpoint, validated by `js-yaml` |
| UI mirrors the matrix (controls hidden, backend authoritative) | Pass | `web/src/utils/permissions.ts` + vitest `permissions.test.ts`; DevicesPage/MapPage hide write controls; SettingsPage exposes Usuarios/Credenciales/Auditoría only to manage roles |
| Browser E2E over the real UI | Pass | `cd web && npm run e2e` (headless Chromium via CDP):24 checks — admin login, admin panels, user created through the UI, React Flow canvas, viewer without write/manage controls, browser-side `fetch /users` →403; per-screenshot DOM facts in `sidecar.json` |
| RBAC decisions recorded | Pass | `docs/adr/0006-rbac-and-audit.md` |

Explicitly **not** claimed in Phase 01: cross-tenant access for `super_admin`
(intentionally deferred, ADR 0006), per-site permissions finer than per-tenant,
MFA/LDAP/OIDC, credential *use* by drivers (Phase 03), and role separation
between `noc_operator` and `technician` beyond API equivalence.

## Phase 02 (PRD roadmap: editor de mapas, enlaces, estados, inspector, persistencia y pruebas UX)

| Requirement | Status | Evidence |
| --- | --- | --- |
| Element editing (label, geometry, config) inside the tenant scope | Pass | `PATCH /maps/{id}/elements/{id}` → `store.UpdateElement`; integration `TestElementPatchAndMapDeletion` asserts cross-tenant and cross-map patches return `ErrNotFound` |
| Validation before any write | Pass | `store.ErrInvalid` → `400 validation_error` for label > 200 runes, extent 0/oversized, config > 64 KiB, malformed/foreign portal target; smoke asserts the empty-patch `400` |
| RBAC on the new endpoints | Pass | Integration `TestMapEditorAPIContract` + smoke: viewer gets `403` on element patch, element delete and map delete; unknown fields rejected with `400` |
| Text, figure, image and group nodes | Pass | `web/src/flow/DecorNode.tsx` + `DecorNode.test.tsx` (6 tests: style, shape classes, hidden label, group container) |
| Image and SVG safety (PRD §4.1 "sanitizar") | Pass | `safeImageSrc` / `svgDataUrl` allow http(s) and `data:image/*` only and reject `<script>`, `on*=`, `foreignObject`; `editor.test.ts` + `DecorNode.test.tsx` + `ElementInspector.test.tsx` (unsafe URL blocked before any request) |
| Property inspector with save/delete | Pass | `ElementInspector` (label, text, colours, shape, image, portal target, size) + 4 component tests asserting the PATCH body and the read-only operation mode |
| Copy / paste / duplicate with links and groups | Pass | `copySelection` + `planPaste` (offset, group-first ordering, `group_id` remap, device reuse of the element already on the map, link re-binding) in `editor.test.ts`; in-memory clipboard only |
| Alignment **and** distribution | Pass | `alignPositions` (6 modes) + `distributePositions` (horizontal/vertical, equal gaps, endpoints fixed) with unit tests |
| Grid visibility and magnetic snap | Pass | `showGrid` / `snapEnabled` in `localStorage` (`monitorloom.mapprefs`), wired to `MapCanvas` `snapToGrid` and `Background` |
| Map background (pattern, colour, image) and rename | Pass | `MapSettingsDialog` → `PATCH /maps/{id}`; verified against the Compose stack: create → rename + `{"variant":"lines","color":"#0b1220"}` → delete `204` → `GET` `404` |
| Map deletion that cannot orphan the topology | Pass | `store.DeleteMap` answers `409 map_in_use` while submaps or portals reference the map, audited as `map.deleted`, broadcast as `map.updated {deleted:true}`; integration + smoke |
| Groups: create, drag with members, ungroup | Pass | `groupMemberMoves` / `rewriteGroupIds` / `memberElementIds` unit tests; drag persists group and members in one `PUT /layout`; membership stored as `config.group_id` (soft, ADR 0007) |
| Undo / redo of layout | Pass | History snapshots on drag start, align and distribute; `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` plus toolbar buttons |
| Keyboard editing shortcuts | Pass | `Ctrl+C/V/D`, `Delete`, `Escape` in edit mode, disabled while typing in inputs (`MapPage`) |
| Persistence after reload | Pass | Element patch/delete and layout survive reload (integration `TestLayoutPersists`; element lifecycle re-read through `GET /maps/{id}`) |
| Reproducible verification | Pass | `docker compose up --build` + extended `scripts/smoke.sh` (`map editor: element lifecycle` → created, patched, guarded 400/403, map delete blocked 409, removed 204) |
| REST contract updated | Pass | `docs/openapi.yaml` `0.3.0-phase02`: element `patch`, map `delete`, `403` on all 20 mutating operations (36 paths), checked with `js-yaml` |
| Decisions recorded | Pass | `docs/adr/0007-map-editor.md` |

Explicitly **not** claimed in Phase 02: browser E2E for the new editing
interactions (the E2E script stops at "the canvas renders"); undo of element
creation/patch/deletion (layout only); schema-enforced groups (membership is a
soft `config.group_id`); concurrent multi-user merge (edits are
last-writer-wins with a reload); file uploads for backgrounds/images (URLs
only); the vendor icon library and custom SVG *file* import of PRD §4.1.

## Real-data cutover and setup wizard (2026-12-10)

Deployment path only: these items are verified against a deterministic fake
MikroTik and synthetic/public Dude databases. Physical-lab validation stays
under Gate B.

| Requirement | Status | Evidence |
| --- | --- | --- |
| Fresh install boots into the wizard (no demo data) | Pass | `docker compose down -v && up` → `initialized:false`; wizard E2E W1; core survives an empty DB without `BOOTSTRAP_*` |
| First administrator created once with just-enough permissions | Pass | Wizard E2E W2 + integration `TestSetupWizardFlow` (201 → second call409, email normalized, `tenant_admin` only) |
| MikroTik readiness audit (read-only) | Pass | `internal/routeros` unit tests + wizard E2E W3: service / log buffer / `^SCAN:` log prefixes / detection, unreachable devices get manual instructions |
| Confirmed, idempotent rule application — logging & detection only, never blocking | Pass | Integration + wizard E2E W4; created rule is `add-src-to-address-list` with `MonitorLoom:` comment; second apply writes nothing |
| Monitoring credential sealed in the vault, disclosed only to worker/agent | Pass | Integration: create/list/audit contain no secret; `/internal/mikrotik-config` (worker token, tenant-scoped404) and `/agent/config` (agent secret) round-trip the password; wrong token401 |
| Device pinning (worker/agent sample exactly the imported device) | Pass | `bindVaultDevice` by primary IP; integration asserts `device_id` in both disclosures; agent driver samples only the pinned assignment |
| Dude import (idempotent, read-only, credentials dropped) | Pass (offline) | `internal/dudeimport`16 tests: Nova TLV decoder (224/224 public-sample blobs) + relational fallback; `cmd/dude-import --dry-run`; re-import reuses rows |
| Dude import over SSH without storing the password | Implemented, live pending | `internal/dudefetch` (SSH+SCP, candidate paths, TOFU fingerprint); wizard E2E asserts the step renders; needs a live SSH target |
| Mock data removed from the deployment path | Pass | `DEMO_SEED=false` default, fixtures unmounted, worker live/vault mode with graceful waiting, `AGENT_DRIVER=routeros` default, smoke asserts no simulated sources; seed retained for tests only |
| Live AttackMap collectors (MikroTik REST, save-after-ack, block reconciliation) | Pass (offline) | Worker24 tests with `httpx.MockTransport`; ingest `blocks` extension integration test; live polling pending Gate B |
| Wizard documented | Pass | ADR 0008 (real integrations), ADR 0009 (wizard), OpenAPI `/setup/*`, `.env.example` rewritten |

Explicitly **not** claimed: contacting the physical MikroTik/OPNsense, real
`dude.db` over SSH, RouterOS 6 classic-API mode, and OPNsense live collection
(Gate B).

## Gate B and Gate C

Not started. No MikroTik, OPNsense, SNMP or real AttackMap collector was
available. No SBOM, license audit of transitive packages, performance test or
formal security review was performed. See `docs/security.md` and
`docs/adr/0003-simulation-and-go-no-go.md`.

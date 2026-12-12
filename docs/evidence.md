# Evidence — reproducible runs

Captured on 2026-12-09 (Argentina) from this repository on Linux, Go 1.27.5,
Node 24.24.0, Python 3.13.5, Docker Compose with PostgreSQL 16. Every command
below was executed in a clean checkout; outputs are trimmed to the result
lines. `make` is not installed in this environment, so the exact targets from
`Makefile` were run directly.

## 1. Static checks

```text
$ gofmt -l cmd internal agent tests
(no output — all files formatted)

$ go vet ./...
(no output — OK)
```

## 2. Go unit tests (includes the Phase 01 RBAC matrix)

```text
$ go test ./internal/... ./agent/... ./cmd/...
ok  github.com/monitorloom/monitorloom/internal/auth      (rbac_test.go: matrix, valid roles, manage roles)
ok  github.com/monitorloom/monitorloom/internal/crypto
ok  github.com/monitorloom/monitorloom/internal/monitoring
ok  github.com/monitorloom/monitorloom/agent/spool
```

## 3. Web tests and build

```text
$ cd web && npm run typecheck
(no output — OK)

$ cd web && npm test
 ✓ src/flow/mapUtils.test.ts   (6 tests)
 ✓ src/utils/format.test.ts    (8 tests)
 ✓ src/utils/permissions.test.ts (3 tests)
 Test Files  3 passed (3)
      Tests  17 passed (17)

$ cd web && npm run build
✓ built in ~1s (tsc --noEmit && vite build)
```

## 4. AttackMap worker tests

```text
$ cd workers/attackmap && python3 -m unittest discover -s tests
Ran 7 tests in 0.002s
OK
```

## 5. PostgreSQL integration suite

Requires `TEST_DATABASE_URL` pointing at a database whose name contains
`test`; the suite drops and recreates the schema, runs migrations and seed.

```text
$ TEST_DATABASE_URL=postgres://…@localhost:5432/monitorloom_test?sslmode=disable \
    go test ./tests/... -count=1 -v

--- PASS: TestSameIPAcrossTenantsAndIsolation (0.50s)
--- PASS: TestTwoMapsShareOneDevice (0.01s)
--- PASS: TestLayoutPersists (0.01s)
--- PASS: TestSecurityIngestIsIdempotentAndTenantScoped (0.00s)
--- PASS: TestAgentEnrollmentRotatesToken (0.00s)
--- PASS: TestAPILoginIsolationAndWebSocket (0.42s)
--- PASS: TestRBACUsersCredentialsAndAudit (1.87s)
--- PASS: TestLoginRateLimitStillApplies (2.02s)
ok  github.com/monitorloom/monitorloom/tests  4.834s
```

`TestRBACUsersCredentialsAndAudit` asserts: viewer/kiosk read allowed and
write/manage denied with 403; unknown role denied everywhere; tenant admin
user lifecycle (create, duplicate 409, invalid role 400, super_admin minting
403, self-disable 409, promotion to technician gains write, disabled login
401); credential create/list leak no secret, ciphertext or nonce; audit log
contains `auth.login`, `user.created`, `credential.created`, `authz.denied`
and `device.created` without secrets; Acme tenant sees none of the Demo ISP
users, credentials or audit rows.

## 6. OpenAPI contract validation

```text
$ npx --yes js-yaml docs/openapi.yaml
YAML_OK
paths: 36
missing 403: []
Forbidden component: true
new schemas: true
```

Every mutating endpoint documents `403 Forbidden` except the token-based
public routes (`/auth/login`, `/agents/enroll`, `/security/ingest`,
`/ws/ticket`).

## 7. Docker Compose stack + smoke test

```text
$ docker compose up --build -d
… core healthy, web healthy, postgres healthy, agent and attackmap running

$ docker logs monitorloom-core-1 | grep -i "ready"
{"level":"INFO","msg":"database ready"}          # includes migration 0002_audit.sql
{"level":"INFO","msg":"demo seed ready","login":"admin@monitorloom.local"}

$ CORE_URL=http://localhost:8080 ./scripts/smoke.sh
== health ==
== login ==
== tenant context ==
Demo ISP / admin@monitorloom.local
== maps ==
maps: 2
== map view ==
elements: 9 devices: 7 links: 5
== metrics are labelled ==
link sources: ['simulated']
== security summary ==
total_24h=186 kinds={'block': 27, 'drop': 90, 'incident': 25, 'scan': 44}
== cross-tenant isolation ==
cross-tenant map: 404
== websocket ticket ==
ticket: 36 chars (single use)
== rbac: read-only role is denied writes ==
viewer: read 200, write 403, manage 403
== credentials are stored sealed ==
credential: sealed on create, metadata only on list
== audit trail ==
audit entries: 6 (includes authz.denied and credential.created)
SMOKE OK
```

## Phase 01 campaign (2026-12-09, full redeploy + QA)

A clean-slate deployment and a four-stage QA campaign were executed against
this repository. `make` is unavailable in this environment, so the Makefile
targets were run as their underlying commands.

### Stage A — clean deploy from an empty volume

```text
$ docker compose down -v && docker compose up --build -d
monitorloom-postgres-1   healthy     # empty volume: migrations 0001 + 0002 + seed
monitorloom-core-1       healthy
monitorloom-web-1        healthy
monitorloom-agent-1      enrolled → connected (devices=5)
monitorloom-attackmap-1  ingesting

$ docker compose logs | grep -iE 'error|warn|traceback'   → (none)

$ psql -c "select table_name …"  → 23 tables; audit_log present (migration 0002)
```

### Stage B — deep API suite (`/tmp/opencode/qa_phase01.py`, run2026-12-09)

**89 PASS / 2 FAIL** — the2 failures were coverage gaps of the script itself
(no HTTP device create/approve in that run), covered next in B2. Checks
included:

- full RBAC matrix: read allowed for all5 roles ×10 endpoints; write allowed
  for technician/noc_operator/tenant_admin (reversible PATCH); write denied
  (403) for viewer/kiosk on4 verbs; manage denied (403) for4 non-admin roles
  on4 endpoints, allowed for tenant_admin;
- tampered JWT signature →401, expired →401, missing →401, unknown role
  (`root`, forged HS256) →403 on read and write;
- user lifecycle: duplicate email409, invalid role400, super_admin minting403,
  short password400, self-disable/self-role-change409 `self_modification`,
  disabled login401;
- credentials:201 create, no secret/ciphertext/nonce in any response,
  duplicate409, bad kind400, foreign site400, empty secret400;
- cross-tenant: Acme sees none of the Demo users/credentials/audit rows;
  Demo→Acme device404; Demo admin patching an Acme user404;
- audit:7 required actions present, no secrets, tenant-scoped, limit respected;
- controlled errors: malformed JSON400 `validation_error`, invalid UUID400,
  missing resource404, empty name400;
- platform: agent online, security events ingested, WS ticket issued.

### Stage B2 — approve flow, audit and rate limit

**11 PASS / 0 FAIL**: discovered device created `approved=false` → approve200
→ idempotent re-approve200; audit contains `device.created` and
`device.approved` with target id; the demo's pending device stays pending;
login rate limiter triggers429 after10 attempts/minute.

### Stage C — encryption at rest (psql)

```text
 name   |      kind      | ct_len | nonce_len | plaintext_leaked
 qa-snmp | snmp_community |     42 |        12 | f
```

Ciphertext length = plaintext26 + GCM tag16; nonce12 (standard GCM). The hex
of the secret appears in neither `ciphertext` nor `nonce` (0 rows matched).

### Stage D — persistence after restart

```text
$ docker compose restart core
```

**13 PASS / 0 FAIL**: login works after restart; all6 QA/smoke users, the
`qa-snmp` credential, the complete audit trail, the approved QA device, the
24 h security history and the agent connection (re-enrolled) all survive; the
in-memory rate limiter resets with the process (expected, documented).

### Stage E — browser E2E (`cd web && npm run e2e`, headless Chromium156)

**24 PASS / 0 FAIL** driving the real UI over the Chrome DevTools Protocol:

- login through the actual form (prefilled demo credentials) → dashboard;
- Configuración as admin: Usuarios/Credenciales/Auditoría panels render, QA
  users listed, audit actions visible;
- **user created through the UI** appears in the list;
- inventory lists the QA device with the write controls; map renders the
  React Flow canvas with≥3 nodes and the Edición toggle;
- viewer session: inventory renders without *Agregar dispositivo*, map renders
  without *Edición*, Configuración shows the *Permisos* notice instead of the
  administration panels, and a browser-side `fetch('/api/v1/users')` returns
  **403**;
- every screenshot is accompanied by `sidecar.json` recording the URL, topbar
  user, footer role and control visibility **at capture time**, because image
  inspection in this environment proved unreliable.

### Stage F — final battery

```text
gofmt -l / go vet / go build          → clean
go test ./internal/... ./agent/...     →18/18
cd web && npm run typecheck && npm test→41/41 (17 Phase 00/01 + 24 Phase 02)
python3 -m unittest (worker)          →7/7
go test ./tests/... (PostgreSQL)       →10/10   (8 Phase00/01 +2 map editor)
CORE_URL=… ./scripts/smoke.sh          → SMOKE OK (incl. RBAC/credentials/audit)
docker compose config -q               → OK
```

### Known environment limitation

Direct visual inspection of the PNG screenshots returned inconsistent content
(mismatched files, a banner string that does not exist in the source). The
DOM assertions inside the E2E script and the per-capture `sidecar.json` are
therefore the authoritative evidence for UI behaviour.

## Phase 02 campaign (2026-12-09, map editor)

Executed after the Phase 01 campaign, against the same repository and a
rebuilt Compose stack.

### 1. Static checks and Go suites

```text
$ gofmt -l cmd internal agent tests        (no output — all files formatted)
$ go vet ./...                             (no output — OK)
$ go test ./internal/... ./agent/... ./cmd/...
ok  github.com/monitorloom/monitorloom/internal/auth
ok  github.com/monitorloom/monitorloom/internal/crypto
ok  github.com/monitorloom/monitorloom/internal/monitoring
ok  github.com/monitorloom/monitorloom/agent/spool
```

### 2. Web tests and build

```text
$ cd web && npm run typecheck              (no output — OK)
$ cd web && npm test
 ✓ src/flow/DecorNode.test.tsx            (6 tests)
 ✓ src/components/ElementInspector.test.tsx (4 tests)
 ✓ src/flow/editor.test.ts                (14 tests)
 ✓ src/flow/mapUtils.test.ts               (6 tests)
 ✓ src/utils/format.test.ts                (8 tests)
 ✓ src/utils/permissions.test.ts           (3 tests)
 Test Files  6 passed (6)
      Tests  41 passed (41)          # 17 from Phase 00/01, 24 new

$ cd web && npm run build
✓ built in ~1s (tsc --noEmit && vite build)
```

### 3. PostgreSQL integration (10 tests, 2 new)

```text
$ TEST_DATABASE_URL=postgres://…@localhost:5432/monitorloom_test?sslmode=disable \
    go test ./tests/... -count=1 -v

--- PASS: TestElementPatchAndMapDeletion (0.03s)
--- PASS: TestMapEditorAPIContract (0.66s)
ok  github.com/monitorloom/monitorloom/tests  5.763s   # 10/10
```

`TestElementPatchAndMapDeletion` asserts: label/extent/config patch applied;
cross-tenant and cross-map patches return `ErrNotFound`; oversized label, zero
width and malformed/foreign portal targets return `ErrInvalid` with **no**
write; an empty patch is a no-op reload; a fresh map deletes with its elements;
a map with submaps returns `ErrMapInUse`; a map targeted by a portal returns
`ErrMapInUse` until the portal is removed; cross-tenant delete returns
`ErrNotFound`.

`TestMapEditorAPIContract` asserts on the wire: element `POST` `201`, viewer
`403` on element patch/delete and on map delete, empty body `400`, unknown
field `400`, successful patch `200` with the new label, map delete `409`
`map_in_use`, element delete `204`.

### 4. OpenAPI contract validation

```text
$ npx --yes js-yaml docs/openapi.yaml >/dev/null && echo YAML_OK
YAML_OK

$ # coverage walk over the parsed document (paths × mutating operations)
paths: 36
mutating operations: 20
missing 403: []
version: 0.3.0-phase02
```

The Phase 02 additions are `PATCH /maps/{mapID}/elements/{elementID}` and
`DELETE /maps/{mapID}`; both document `403 Forbidden`, and the element patch
also documents `400` and `404`.

### 5. Docker Compose stack + extended smoke test

```text
$ docker compose up --build -d
… core healthy, web healthy, postgres healthy, agent and attackmap running

$ CORE_URL=http://localhost:8080 ./scripts/smoke.sh
== health ==
== login ==
== tenant context ==
Demo ISP / admin@monitorloom.local
== maps ==
maps: 2
== map view ==
elements: 9 devices: 7 links: 5
== metrics are labelled ==
link sources: ['agent-simulated:90000000-0000-4000-8000-000000000001']
== security summary ==
total_24h=177 kinds={'block': 29, 'drop': 83, 'incident': 27, 'scan': 38}
== cross-tenant isolation ==
cross-tenant map: 404
== websocket ticket ==
ticket: 36 chars (single use)
== rbac: read-only role is denied writes ==
viewer: read 200, write 403, manage 403
== credentials are stored sealed ==
credential: sealed on create, metadata only on list
== map editor: element lifecycle ==
element: created, patched, guarded (400/403), map delete blocked (409), removed (204)
== audit trail ==
audit entries: 50 (includes authz.denied and credential.created)
SMOKE OK
```

### 6. Map lifecycle against the running stack

```text
POST   /api/v1/maps                     → 201 942b9a76-…
PATCH  /api/v1/maps/{id}                → 200  name="smoke map v2",
                                             background={"variant":"lines","color":"#0b1220"}
DELETE /api/v1/maps/{id}                → 204
GET    /api/v1/maps/{id}                → 404
```

### What the Phase 02 campaign does NOT cover

- No scripted browser session drives the new editing interactions (copy/paste,
  grouping, distribution, background settings); those are covered by
  component/unit tests and the HTTP smoke test.
- Undo is verified for layout operations only; element CRUD is not undoable.
- Groups are soft (`config.group_id`); no schema constraint is exercised.
- No load, SBOM or security review (Gate C still not started).

## Real-data cutover + setup wizard campaign (2026-12-10)

Goal: remove every mock from the deployment path and replace manual `.env`
setup with the first-run wizard (ADR 0008/0009).

### A. Clean rebuild and the bootstrap/wizard conflict

```text
$ docker compose down -v && docker compose up --build -d
core crash-looped: "bootstrap: BOOTSTRAP_ADMIN_EMAIL is required"
```

Root cause: the env bootstrap failed loudly on an empty database, but the
wizard needs the core alive to serve `/setup/status`. Fixed: with **no**
`BOOTSTRAP_*` configured at all, `bootstrap.Run` skips (the wizard creates the
admin); partial configuration still errors, production still requires both
variables. After the fix:

```text
core healthy; GET /api/v1/setup/status →
{"initialized":false,"mikrotik_configured":false,"device_count":0,"map_count":0}
attackmap worker → "waiting for a device binding (run the Dude import in the
setup wizard)" (no crash-loop)
```

### B. Test battery (all green)

| Suite | Result |
| --- | --- |
| `gofmt -l` / `go vet ./...` / `go build ./...` | clean |
| `go test ./... -count=1` | all packages ok (auth, bootstrap, crypto, dudeimport, monitoring, routeros, driver, spool) |
| `go test ./tests/...` (PostgreSQL) | **13/13** — incl. `TestSetupWizardFlow`, `TestIngestBlockSnapshots`, `TestBootstrapCreatesFirstAdministrator` |
| `npm run typecheck && npm test && npm run build` | **48/48** web tests |
| worker `unittest` (python:3.12-alpine + requirements) | **24/24** |
| `docker compose config -q` | ok |

### C. Wizard E2E in a real browser (`cd web && npm run e2e:setup`)

Against a **fake MikroTik REST server** (host:18080, stateful, with a
`/__reset` endpoint so every run starts unprepared):

```text
fake mikrotik reset: ok
W1 fresh install boots into /setup ......... PASS (redirect + admin step)
W2 create the first administrator .......... PASS (form → session → step2)
W3 MikroTik audit ........................... PASS (fields by label, Alcanzable,
                                               4 checks, Se aplicará)
W4 apply rules (confirmed) .................. PASS (inline confirm → Registro de
                                                aplicación → log_buffer applied)
W5 store credential ......................... PASS (status flips to
                                                mikrotik_configured=true)
W6 dude step renders ........................ PASS (execution deferred to lab)
W7 ready .................................... PASS (Ir a Mapas + counts)
RESULTADO:20 PASS /0 FAIL
```

Bugs found and fixed by this E2E: the fake answered `/system/resource` with an
object instead of RouterOS' array (breaking the shared REST client); the form
fill used positional indices and collided with the disabled "Modo" input
(fields are now located through their labels); `.section-title` uses
`text-transform: uppercase` so `innerText` assertions are case-insensitive;
the fake's PATCH handler did not mutate state; stale fake state between runs
(now reset by the script).

### D. App E2E in the wizard-created world (`cd web && npm run e2e`)

```text
RESULTADO:17 PASS /0 FAIL   (E2E_EMAIL=e2e-admin@monitorloom.local)
```

Empty inventory/maps are skipped with explicit notes (covered by the wizard
run and the upcoming Dude import); the viewer fixture is created via the API
when absent.

### E. Smoke (`CORE_URL=... SMOKE_EMAIL=e2e-admin@... SMOKE_MIN_MAPS=0`)

```text
maps:0 → map view skipped (no Dude import yet)
rbac: viewer read200, write403, manage403
credentials sealed; audit15 entries without secrets
SMOKE OK
```

### F. The Dude import (offline validation)

`internal/dudeimport` decodes the real binary format (`objs` Nova TLV blobs —
discovered by research; the DB is **not** tabular) plus a tolerant relational
fallback. Validated with synthetic SQLite fixtures (16 unit tests) and a
public sample database:224/224 blobs decoded,17/17 device-type categories
classified. Credentials stored inside Dude blobs are dropped during decode.
End-to-end through the wizard's SSH step remains for the live lab.

### Known environment limitation

Direct visual inspection of PNG screenshots in this environment has returned
mismatched content before; per-capture DOM metadata (`sidecar.json`) and the
in-script assertions are the authoritative evidence.

## What this evidence does NOT cover

- No MikroTik, OPNsense, SNMP or real AttackMap collector was involved
  (Gate B not started); simulated sources remain labelled as such.
- No load, SBOM, transitive license audit or formal security review
  (Gate C not started).
- The development fallback encryption key is used because
  `CREDENTIAL_ENCRYPTION_KEY` is empty in `.env.example`; production refuses
  to start without an explicit key.
- Browser E2E (`npm run e2e`, `npm run e2e:setup`) covers the wizard, login,
  dashboard, settings, inventory and map flows for admin and viewer roles; it
  is local (requires Chromium) and is not wired into CI.
- **No physical device was contacted**: the MikroTik at10.87.0.1 has not been
  audited, its rules have not been written, and no `dude.db` was fetched over
  SSH yet — those are the live-lab steps of Gate B.

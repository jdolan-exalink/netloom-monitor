# ADR 0009 — First-run setup wizard (admin, MikroTik rules, Dude over SSH)

- Status: accepted
- Date: 2026-12-10
- Phase: setup UX (PRD §13, §14, §16 phases 03/04/07, §19.3)

## Context

Configuring a fresh deployment required editing `.env`, running bootstrap
variables, importing The Dude's database by hand and preparing firewall log
rules manually. The operator asked for a guided first-run wizard: create the
administrator the first time it asks, set up whatever monitoring needs (rules
included when they do not exist), and import The Dude through SSH without
saving passwords — "ask for admin and do everything".

## Decision

### 1. Wizard surface

`GET /setup/status` (public) reports only aggregate facts
(`initialized`, `mikrotik_configured`, counts). `POST /setup/admin` works
**only while no user exists**, is rate-limited like login and returns a
session so the wizard continues without a second login. Every later step
requires the `manage` permission (RBAC, ADR 0006). The UI lives at `/setup`
and the router redirects anonymous users there instead of `/login` until the
installation is initialized. The `BOOTSTRAP_*` environment path remains as
the headless fallback; both call the same `bootstrap.CreateAdmin`.

### 2. "Permissions just enough"

The wizard creates exactly one `tenant_admin` inside a brand-new tenant with
one site — never `super_admin`, never extra users. Subsequent operators are
created from Configuración → Usuarios under the normal RBAC matrix.

### 3. Monitoring prerequisites: audit first, confirmed writes after

`POST /setup/mikrotik/check` is read-only and reports four checks:

| Check | Meaning | Fix |
| --- | --- | --- |
| `service` | www-ssl/www/api reachable and enabled | manual (shown with the RouterOS commands) |
| `log_buffer` | memory log action ≥ 5000 lines | automatic |
| `scan_rules` | existing `comment ^SCAN:` rules log with `PORTSCAN` prefix | automatic |
| `detection` | some scan detection exists (SCAN rules or PSD rule) | automatic: create MonitorLoom's PSD rule |

`POST /setup/mikrotik/apply` requires `confirm: true` and re-audits before
writing, so it is idempotent. Writes are **logging and detection only**:
raise `memory-lines`, set `log=yes log-prefix=PORTSCAN` on existing scan
rules, and — when nothing exists — create one rule:

> `/ip/firewall/raw`: `chain=prerouting protocol=tcp psd=10,30s,4000,2000`
> `action=add-src-to-address-list address-list=port_scanners
> address-list-timeout=1h log=yes log-prefix=PORTSCAN comment="MonitorLoom:
> detect port scanners (PSD)"`

There is deliberately **no drop rule**: PRD §8/§14 forbid automatic blocking
from the security stack in the MVP. Everything created carries the
`MonitorLoom:` comment for auditability and idempotency. Only `mode=rest`
(RouterOS 7) is supported; classic API writes are refused with a clear error.

### 4. Monitoring credential: sealed vault, disclosed only to machines

`POST /setup/mikrotik/credential` seals `{host, port, scheme, mode,
verify_tls, username, password}` with AES-256-GCM into the Phase 01
credentials vault (kind `mikrotik_api`, name `mikrotik:<host>`, replaced on
reconfiguration). The plaintext exists only inside the request. Two
machine-to-machine endpoints decrypt it for their caller alone:

- `GET /internal/mikrotik-config?tenant_id=` — `X-Worker-Token` (AttackMap
  worker); answers404 for other tenants.
- `GET /agent/config` — the enrolled agent's own secret; the agent resolves
  its RouterOS driver lazily after enrollment (`cmd/agent/vault.go`).

Explicit environment variables (`MIKROTIK_*`) keep precedence for tests and
headless deployments. "Without saving the password" is honoured for SSH (see
below); for continuous monitoring the password must persist somewhere — it
persists only sealed, never in responses, logs or the audit trail.

### 5. The Dude import over SSH, password not stored

`POST /setup/dude` accepts `{ssh_host, ssh_port, ssh_user, ssh_password,
remote_path?}`, connects with password auth, probes well-known `dude.db`
locations (or the explicit path) with an SCP source probe, downloads to a
temp file and imports the inventory/map (idempotent by device name). The
password lives in the request only — never written, logged or echoed — and
the temporary database is deleted immediately after the import. SSH host keys
are trust-on-first-display: the SHA256 fingerprint is returned in the
response so the operator can verify it (production deployments should pin).

## Consequences

- A fresh `docker compose up` with an empty database boots into `/setup`;
  no demo data, no manual `.env` editing required for the happy path.
- The wizard's writes are visible in `audit_log`
  (`mikrotik.checked`, `mikrotik.rules_applied`, `credential.created`,
  `setup.admin_created`, `dude.imported`) with identifiers only — no
  passwords.
- `librouteros` stays out of the tree (ADR 0008): the wizard speaks REST
  only; RouterOS 6 operators must prepare the device manually.
- The SSH host-key policy is deliberately convenient for a lab; revisit in
  Gate C (security review).

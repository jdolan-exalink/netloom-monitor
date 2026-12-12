# ADR 0006 — Role-based access control and the tenant audit trail

- Status: accepted
- Date: 2026-12-09
- Phase: 01 (PRD §13, §14, §20)

## Context

The Phase 00 spike authenticated users with JWTs that already carried a role,
but no endpoint ever checked it: any authenticated user could write to any
endpoint of their tenant. PRD §13 requires six roles with permissions per
client/site and auditing; PRD §14 requires that privileged operations are
authorized and audited. Phase 01 closes that gap before drivers and alerts
build on top of it.

## Decision

1. **Permission model.** Three permissions express every API operation:
   `read` (all GETs and live subscriptions), `write` (create or change
   inventory, maps, layout and links) and `manage` (tenant administration:
   users, credentials, audit log). The complete matrix lives in
   `internal/auth/rbac.go` and is pinned by unit tests:

   | Role | read | write | manage |
   | --- | --- | --- | --- |
   | `super_admin` | yes | yes | yes |
   | `tenant_admin` | yes | yes | yes |
   | `noc_operator` | yes | yes | no |
   | `technician` | yes | yes | no |
   | `viewer` | yes | no | no |
   | `kiosk` | yes | no | no |

2. **Fail closed.** Every authenticated route requires `read`, and unknown or
   tampered roles match no matrix entry, so they are denied everywhere. The
   role is read exclusively from the signed JWT; clients cannot supply it.

3. **Enforcement point.** `requirePermission` middleware in
   `internal/api/rbac.go` guards route groups. Handlers do not branch on roles.
   `super_admin` behaves like `tenant_admin` for now: cross-tenant access is
   intentionally **not** implemented (all queries stay tenant-scoped); a future
   ADR must design it explicitly.

4. **Role semantics beyond the API.** `viewer` and `kiosk` are API-equivalent
   (read only); the kiosk distinction is a UI concern for unattended displays.
   `noc_operator` and `technician` are API-equivalent today; finer separation
   (for example incident acknowledgment vs. inventory edits) returns with the
   alerting phase.

5. **User administration guards.**
   - Only a `super_admin` can create or assign `super_admin`.
   - Nobody can change their own role, status or password
     (`self_modification`, 409) — this prevents self-lockout and silent
     privilege changes.
   - A tenant always keeps at least one enabled `super_admin`/`tenant_admin`
     (`last_admin`, 409). The check runs inside the same transaction with the
     tenant's user rows locked `FOR UPDATE`, so two concurrent demotions cannot
     remove the last administrator.
   - Disabled users fail authentication (`401`) on the next login.

6. **Credential handling.** `POST /credentials` seals the secret with
   AES-256-GCM (`internal/crypto`) before it reaches PostgreSQL. No endpoint
   returns ciphertext, nonce or plaintext — only metadata. Without a
   configured key the endpoint fails closed (`503 encryption_unavailable`);
   production requires `CREDENTIAL_ENCRYPTION_KEY` (config.Load), and
   non-production falls back to a fixed development-only key so the Compose
   quick start works out of the box.

7. **Audit trail.** Migration `0002_audit.sql` adds `audit_log`, tenant
   scoped like every other record. Recorded actions: `auth.login`,
   `user.created`, `user.updated`, `credential.created`, `credential.deleted`,
   `device.created`, `device.approved` and every permission denial
   (`authz.denied` with method, path and required permission). Details carry
   field names and identifiers only — never secret values. `GET /audit-log`
   exposes the trail to `manage` roles.

## Consequences

- Read-only roles (viewer, kiosk) can no longer mutate anything, and the UI
  hides write/manage controls through the mirrored helpers in
  `web/src/utils/permissions.ts` (the backend remains authoritative).
- Every denial writes an audit row; a misconfigured client can generate
  noticeable audit volume, which is acceptable for an admin-visible security
  signal at this scale.
- Login now writes both an `event_log` entry (operational) and an `audit_log`
  entry (security).
- The `users.email` column is globally unique in the schema; creating the
  same email in two tenants answers 409. Tenant-scoped uniqueness is a
  pending schema decision and is not changed here.

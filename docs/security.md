# Security notes — Phase 00 → Phase 02

This is a spike, not a production security certification.

## Implemented controls

- **Authentication**: bcrypt password hashes, JWT HS256 with expiry, rate-limited
  login and enrollment.
- **Tenant isolation**: every query filters by `tenant_id`; cross-tenant IDs
  return `ErrNotFound`/404. IPs are not global keys.
- **Browser realtime**: one-time 30-second ticket; JWT never appears in a URL.
- **Agent credentials**: single-use enrollment token, rotatable 32-byte secret,
  SHA-256 hash at rest, state file `0600`, spool files `0600`.
- **Worker credentials**: separate `X-Worker-Token` compared in constant time;
  never a user credential.
- **Credential encryption**: AES-GCM helper with a 32-byte key from
  `CREDENTIAL_ENCRYPTION_KEY`; not yet used by a real driver.
- **Read-only**: no firewall write, block or upgrade action is implemented.
  Automatic blocking is explicitly out of scope.
- **Element content (Phase 02)**: images and map backgrounds accept only
  `http(s)` or `data:image/*` URLs, and inline SVG is validated (no `<script>`,
  event handlers or `<foreignObject>`) before being rendered through `<img>`,
  which does not execute scripts or fetch external references. Element labels,
  extents and config sizes are capped server-side and rejected with `400`
  before any write; map deletion is blocked while submaps or portals still
  reference the map (`409 map_in_use`).
- **HTTP hardening**: request IDs, recovery, body limit, security headers, CORS
  allow-list, nginx `nosniff`/`DENY`/referrer policy, `server_tokens off`.
- **Logging**: structured logs omit passwords, tokens and secrets. Demo
  credentials are documented only for local use.
- **Production guard**: `APP_ENV=production` rejects demo seed, default JWT
  secret, default agent token and default worker token, and requires the
  encryption key.

## Simulation honesty

- Demo samples use `source="simulated"`; agent lab batches use
  `agent-simulated`; AttackMap fixtures use `attackmap-simulated`. The API
  computes `simulated=true` and the UI displays **SIMULADO**.
- Security UI states that a drop is not proof of an attack and that GeoIP is
  approximate.
- Demo devices in `down`/`maintenance` are excluded from simulator emission so
  their states are not overwritten.

## Known gaps before a pilot

- No MFA, LDAP/OIDC, RBAC beyond the seeded tenant admin, or audit UI.
- No CSRF concern for bearer-token REST, but a cookie-based session would need
  explicit CSRF protection.
- No rate limiting on general API routes; add per-tenant quotas.
- No TLS termination in Compose; production must terminate TLS and validate
  upstream certificates. `AGENT_INSECURE_TLS` is development-only.
- No secret rotation UI; enrollment token rotation requires an operator action.
- No SQLite historical import, no replay protection beyond event/batch IDs, no
  retention job.
- No dependency/SBOM or container scanning in CI yet (Gate C).
- The agent lab driver is not a driver security review; RouterOS API-SSL and
  OPNsense API must be validated in the lab.
- PostgreSQL credentials in Compose are development defaults; use secrets in
  production.

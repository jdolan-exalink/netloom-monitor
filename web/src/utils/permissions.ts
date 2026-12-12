// Role helpers mirroring the API RBAC matrix (internal/auth/rbac.go,
// ADR 0006). The backend is authoritative: these only hide controls the role
// cannot use so read-only users are not offered buttons that return 403.

const WRITE_ROLES = new Set(['super_admin', 'tenant_admin', 'noc_operator', 'technician'])
const MANAGE_ROLES = new Set(['super_admin', 'tenant_admin'])

/** canWrite: create or change inventory, maps and layout (technician and above). */
export function canWrite(role: string | null | undefined): boolean {
  return !!role && WRITE_ROLES.has(role)
}

/** canManage: tenant administration — users, credentials and the audit log. */
export function canManage(role: string | null | undefined): boolean {
  return !!role && MANAGE_ROLES.has(role)
}

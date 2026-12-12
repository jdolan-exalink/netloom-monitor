package auth

// Permission is a capability required to call an endpoint. The matrix below is
// the API-level expression of the roles defined in PRD §13. It is enforced by
// middleware; handlers never branch on the role themselves.
type Permission string

const (
	// PermissionRead covers every authenticated GET and live map subscription.
	PermissionRead Permission = "read"
	// PermissionWrite covers creating or changing inventory, maps and layout.
	PermissionWrite Permission = "write"
	// PermissionManage covers tenant administration: users, credentials and
	// the audit log.
	PermissionManage Permission = "manage"
)

// Roles matches the check constraint on users.role in migrations/0001_init.sql.
const (
	RoleSuperAdmin  = "super_admin"
	RoleTenantAdmin = "tenant_admin"
	RoleNOCOperator = "noc_operator"
	RoleTechnician  = "technician"
	RoleViewer      = "viewer"
	RoleKiosk       = "kiosk"
)

// rolePermissions is the complete RBAC matrix. Roles not listed have no
// permissions at all, so an unknown or tampered role fails closed.
//
//	super_admin   read + write + manage (within its own tenant; cross-tenant
//	              access is intentionally not implemented yet — ADR 0006)
//	tenant_admin  read + write + manage
//	noc_operator  read + write (operate the NOC view and maps)
//	technician    read + write (maintain inventory and maps)
//	viewer        read only
//	kiosk         read only (unattended display; API parity with viewer)
var rolePermissions = map[string]map[Permission]bool{
	RoleSuperAdmin:  {PermissionRead: true, PermissionWrite: true, PermissionManage: true},
	RoleTenantAdmin: {PermissionRead: true, PermissionWrite: true, PermissionManage: true},
	RoleNOCOperator: {PermissionRead: true, PermissionWrite: true},
	RoleTechnician:  {PermissionRead: true, PermissionWrite: true},
	RoleViewer:      {PermissionRead: true},
	RoleKiosk:       {PermissionRead: true},
}

// RoleHasPermission reports whether the role grants the permission. Unknown
// roles are denied every permission.
func RoleHasPermission(role string, perm Permission) bool {
	return rolePermissions[role][perm]
}

// ValidRole reports whether the role exists in the matrix (and therefore in
// the database check constraint).
func ValidRole(role string) bool {
	_, ok := rolePermissions[role]
	return ok
}

// ManageRoles are the roles that pass the manage permission check. Used by the
// store to guarantee that a tenant never loses its last administrator.
func ManageRoles() []string {
	return []string{RoleSuperAdmin, RoleTenantAdmin}
}

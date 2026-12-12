package auth

import "testing"

// TestRolePermissionMatrix pins the exact RBAC matrix from PRD §13 / ADR 0006.
// A change here is a security-relevant contract change and must be reviewed.
func TestRolePermissionMatrix(t *testing.T) {
	cases := []struct {
		role  string
		perm  Permission
		allow bool
	}{
		// super_admin: everything, inside its own tenant only.
		{RoleSuperAdmin, PermissionRead, true},
		{RoleSuperAdmin, PermissionWrite, true},
		{RoleSuperAdmin, PermissionManage, true},
		// tenant_admin: administrators of a single customer.
		{RoleTenantAdmin, PermissionRead, true},
		{RoleTenantAdmin, PermissionWrite, true},
		{RoleTenantAdmin, PermissionManage, true},
		// noc_operator: operate maps and inventory, never administration.
		{RoleNOCOperator, PermissionRead, true},
		{RoleNOCOperator, PermissionWrite, true},
		{RoleNOCOperator, PermissionManage, false},
		// technician: maintain inventory and maps.
		{RoleTechnician, PermissionRead, true},
		{RoleTechnician, PermissionWrite, true},
		{RoleTechnician, PermissionManage, false},
		// viewer: read only.
		{RoleViewer, PermissionRead, true},
		{RoleViewer, PermissionWrite, false},
		{RoleViewer, PermissionManage, false},
		// kiosk: unattended display, read only.
		{RoleKiosk, PermissionRead, true},
		{RoleKiosk, PermissionWrite, false},
		{RoleKiosk, PermissionManage, false},
		// Unknown roles fail closed.
		{"", PermissionRead, false},
		{"root", PermissionRead, false},
		{"root", PermissionWrite, false},
		{"root", PermissionManage, false},
	}
	for _, c := range cases {
		if got := RoleHasPermission(c.role, c.perm); got != c.allow {
			t.Errorf("RoleHasPermission(%q, %q) = %v, want %v", c.role, c.perm, got, c.allow)
		}
	}
}

// TestValidRoleMatchesMatrix ensures every matrix role is accepted for user
// creation and every unknown role is rejected.
func TestValidRoleMatchesMatrix(t *testing.T) {
	for _, role := range []string{RoleSuperAdmin, RoleTenantAdmin, RoleNOCOperator, RoleTechnician, RoleViewer, RoleKiosk} {
		if !ValidRole(role) {
			t.Errorf("ValidRole(%q) = false, want true", role)
		}
	}
	for _, role := range []string{"", "admin", "root", "Tenant_Admin"} {
		if ValidRole(role) {
			t.Errorf("ValidRole(%q) = true, want false", role)
		}
	}
}

// TestManageRolesGrantManage keeps the helper honest: every manage role must
// pass the manage check and no other role may.
func TestManageRolesGrantManage(t *testing.T) {
	seen := map[string]bool{}
	for _, role := range ManageRoles() {
		seen[role] = true
		if !RoleHasPermission(role, PermissionManage) {
			t.Errorf("ManageRoles contains %q without manage permission", role)
		}
	}
	for role := range rolePermissions {
		if RoleHasPermission(role, PermissionManage) && !seen[role] {
			t.Errorf("role %q grants manage but is missing from ManageRoles", role)
		}
	}
}

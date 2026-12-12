package api

import (
	"net/http"

	"github.com/monitorloom/monitorloom/internal/auth"
)

// requirePermission enforces the RBAC matrix (auth.RoleHasPermission) before a
// handler runs. Denials are audited so administrators can spot probing.
// Authentication itself stays in issuer.Middleware: this middleware only
// decides whether the authenticated role may perform the operation.
func (a *API) requirePermission(perm auth.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p, ok := a.requirePrincipal(w, r)
			if !ok {
				return
			}
			if !auth.RoleHasPermission(p.Role, perm) {
				_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role,
					"authz.denied", "http", r.Method+" "+r.URL.Path,
					map[string]any{"permission": string(perm)}, clientIP(r))
				writeError(w, http.StatusForbidden, "forbidden", "your role does not allow this operation")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

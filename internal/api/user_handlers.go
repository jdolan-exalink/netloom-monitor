package api

import (
	"net/http"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/store"
)

var emailPattern = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)

// usernamePattern accepts a plain login identifier such as "admin" next to a
// full email address: users.email stores one canonical login per row and the
// login endpoint matches it as-is (case-insensitively).
var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,63}$`)

// validIdentifier reports whether v may become a login: an email address or a
// plain username. Callers pass an already trimmed, lowercased value.
func validIdentifier(v string) bool {
	return emailPattern.MatchString(v) || usernamePattern.MatchString(v)
}

type createUserRequest struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	Role        string `json:"role"`
	DisplayName string `json:"display_name"`
}

func (a *API) listUsers(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.Users(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) createUser(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req createUserRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Email = strings.TrimSpace(strings.ToLower(req.Email))
	req.Role = strings.TrimSpace(req.Role)
	if !validIdentifier(req.Email) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid email or username")
		return
	}
	if !auth.ValidRole(req.Role) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid role")
		return
	}
	// Only a super_admin may mint another super_admin.
	if req.Role == auth.RoleSuperAdmin && p.Role != auth.RoleSuperAdmin {
		writeError(w, http.StatusForbidden, "forbidden", "only a super admin can create super admin users")
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	user, err := a.store.CreateUser(r.Context(), p.TenantID, req.Email, hash, req.Role, req.DisplayName)
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "a user with that email already exists")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "user.created", "user", user.ID,
		map[string]any{"email": user.Email, "role": user.Role}, clientIP(r))
	writeJSON(w, http.StatusCreated, user)
}

type patchUserRequest struct {
	Role        *string `json:"role"`
	DisplayName *string `json:"display_name"`
	Disabled    *bool   `json:"disabled"`
	Password    *string `json:"password"`
}

func (a *API) patchUser(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "userID")
	if !requireUUID(w, id) {
		return
	}
	var req patchUserRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.Role == nil && req.DisplayName == nil && req.Disabled == nil && req.Password == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "nothing to update")
		return
	}
	target, err := a.store.User(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	// The actor cannot demote, disable or reset their own password: that would
	// either lock the tenant out of administration or silently escalate back.
	if target.ID == p.UserID && (req.Role != nil || req.Disabled != nil || req.Password != nil) {
		writeError(w, http.StatusConflict, "self_modification", "you cannot change your own role, status or password")
		return
	}
	in := store.UpdateUserInput{Role: req.Role, DisplayName: req.DisplayName, Disabled: req.Disabled}
	changed := []string{}
	if req.Role != nil {
		if !auth.ValidRole(*req.Role) {
			writeError(w, http.StatusBadRequest, "validation_error", "invalid role")
			return
		}
		if *req.Role == auth.RoleSuperAdmin && p.Role != auth.RoleSuperAdmin {
			writeError(w, http.StatusForbidden, "forbidden", "only a super admin can assign the super admin role")
			return
		}
		changed = append(changed, "role")
	}
	if req.DisplayName != nil {
		changed = append(changed, "display_name")
	}
	if req.Disabled != nil {
		changed = append(changed, "disabled")
	}
	if req.Password != nil {
		hash, err := auth.HashPassword(*req.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, "validation_error", err.Error())
			return
		}
		in.PasswordHash = &hash
		changed = append(changed, "password") // the value itself is never audited
	}
	user, err := a.store.UpdateUser(r.Context(), p.TenantID, id, in)
	if err == store.ErrLastAdmin {
		writeError(w, http.StatusConflict, "last_admin", "a tenant must keep at least one enabled administrator")
		return
	}
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "nothing to update")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "user.updated", "user", user.ID,
		map[string]any{"email": user.Email, "changed": changed}, clientIP(r))
	writeJSON(w, http.StatusOK, user)
}

type updateMeRequest struct {
	Email           *string `json:"email"`
	DisplayName     *string `json:"display_name"`
	CurrentPassword string  `json:"current_password"`
	Password        *string `json:"password"`
}

// updateMe lets the signed-in user change their own login identifier, display
// name and password (Configuración → Mi cuenta). Changing the identifier or
// the password always requires the current password, so a stolen session alone
// cannot take the account over. Role and status are deliberately absent: those
// stay behind patchUser, which refuses self-modification.
func (a *API) updateMe(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req updateMeRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.Email == nil && req.DisplayName == nil && req.Password == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "nothing to update")
		return
	}

	in := store.UpdateUserInput{DisplayName: req.DisplayName}
	changed := []string{}

	if req.Email != nil || req.Password != nil {
		if strings.TrimSpace(req.CurrentPassword) == "" {
			writeError(w, http.StatusBadRequest, "validation_error", "current_password is required to change your identifier or password")
			return
		}
		hash, err := a.store.PasswordHash(r.Context(), p.TenantID, p.UserID)
		if err != nil {
			a.handleStoreError(w, err)
			return
		}
		if !auth.CheckPassword(hash, req.CurrentPassword) {
			_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role,
				"auth.current_password_failed", "user", p.UserID, nil, clientIP(r))
			// 400, not 401: a wrong current password is a form mistake, and
			// the client logs the session out on any 401.
			writeError(w, http.StatusBadRequest, "invalid_current_password", "the current password is incorrect")
			return
		}
	}

	if req.Email != nil {
		email := strings.ToLower(strings.TrimSpace(*req.Email))
		if !validIdentifier(email) {
			writeError(w, http.StatusBadRequest, "validation_error", "invalid email or username")
			return
		}
		in.Email = &email
		changed = append(changed, "email")
	}
	if req.DisplayName != nil {
		changed = append(changed, "display_name")
	}
	if req.Password != nil {
		if len(*req.Password) < 8 {
			writeError(w, http.StatusBadRequest, "validation_error", "password must be at least 8 characters")
			return
		}
		hash, err := auth.HashPassword(*req.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, "validation_error", err.Error())
			return
		}
		in.PasswordHash = &hash
		changed = append(changed, "password") // the value itself is never audited
	}

	user, err := a.store.UpdateUser(r.Context(), p.TenantID, p.UserID, in)
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "that identifier is already in use")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "user.self_updated", "user", p.UserID,
		map[string]any{"changed": changed}, clientIP(r))
	writeJSON(w, http.StatusOK, user)
}

// auditLog exposes the tenant audit trail to administrators.
func (a *API) auditLog(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.AuditLog(r.Context(), p.TenantID, parseLimit(r, 50), parseOffset(r))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

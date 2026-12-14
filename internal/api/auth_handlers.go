package api

import (
	"net/http"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/auth"
)

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	if !a.loginLimiter.Allow(clientIP(r)) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many login attempts, try again later")
		return
	}
	var req loginRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Email = strings.TrimSpace(strings.ToLower(req.Email))
	if req.Email == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "email and password are required")
		return
	}
	user, err := a.store.UserByEmail(r.Context(), req.Email)
	if err != nil || user.Disabled || !auth.CheckPassword(user.PasswordHash, req.Password) {
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "invalid email or password")
		return
	}
	token, expires, err := a.issuer.Issue(user.ID, user.TenantID, user.Role, user.Email, user.DisplayName)
	if err != nil {
		a.log.Error("issue token failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not create session")
		return
	}
	tenant, err := a.store.Tenant(r.Context(), user.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	sites, err := a.store.Sites(r.Context(), user.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.AddEvent(r.Context(), user.TenantID, nil, "auth.login", "info", "Inicio de sesión exitoso", "auth")
	_ = a.store.Audit(r.Context(), user.TenantID, user.ID, user.Role, "auth.login", "user", user.ID, nil, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"token":      token,
		"expires_at": expires,
		"user": map[string]any{
			"id": user.ID, "tenant_id": user.TenantID, "email": user.Email,
			"role": user.Role, "display_name": user.DisplayName,
		},
		"tenant": tenant,
		"sites":  sites,
	})
}

func (a *API) me(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	user, err := a.store.UserByID(r.Context(), p.TenantID, p.UserID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	tenant, err := a.store.Tenant(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	sites, err := a.store.Sites(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	// Sign-in history for the "última conexión" card: the newest entry is
	// the session in progress, the one before it the previous connection.
	logins, err := a.store.LastLogins(r.Context(), p.TenantID, p.UserID, 2)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var lastLogin, previousLogin any
	if len(logins) > 0 {
		lastLogin = logins[0]
	}
	if len(logins) > 1 {
		previousLogin = logins[1]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user": map[string]any{
			"id": user.ID, "tenant_id": user.TenantID, "email": user.Email,
			"role": user.Role, "display_name": user.DisplayName,
			"last_login_at": lastLogin, "previous_login_at": previousLogin,
		},
		"tenant": tenant,
		"sites":  sites,
	})
}

func (a *API) sites(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	sites, err := a.store.Sites(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": sites})
}

func (a *API) wsTicket(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ticket, expires := a.issueWSTicket(p.TenantID, p.UserID)
	writeJSON(w, http.StatusOK, map[string]any{"ticket": ticket, "expires_at": expires})
}

func (a *API) dashboard(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	now := time.Now()
	a.dashCacheMu.Lock()
	if cached, ok := a.dashCache[p.TenantID]; ok && now.Before(cached.expiresAt) {
		a.dashCacheMu.Unlock()
		writeJSON(w, http.StatusOK, cached.data)
		return
	}
	a.dashCacheMu.Unlock()

	summary, err := a.store.Dashboard(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.dashCacheMu.Lock()
	a.dashCache[p.TenantID] = dashCacheEntry{data: summary, expiresAt: time.Now().Add(3 * time.Second)}
	a.dashCacheMu.Unlock()
	writeJSON(w, http.StatusOK, summary)
}

func (a *API) listEvents(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	deviceID := r.URL.Query().Get("device_id")
	if deviceID != "" && !requireUUID(w, deviceID) {
		return
	}
	events, err := a.store.Events(r.Context(), p.TenantID, deviceID, parseLimit(r, 100))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": events})
}

func (a *API) listMonitors(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	monitors, err := a.store.Monitors(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": monitors})
}

func (a *API) listNotifications(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.Notifications(r.Context(), p.TenantID, parseLimit(r, 50))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) listAgents(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	agents, err := a.store.Agents(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": agents})
}

package api

import (
	"net/http"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/store"
)

var credentialKindPattern = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)

// listCredentials returns metadata only. The ciphertext, the nonce and the
// plaintext never leave the server.
func (a *API) listCredentials(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.Credentials(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createCredentialRequest struct {
	Name   string  `json:"name"`
	Kind   string  `json:"kind"`
	SiteID *string `json:"site_id"`
	Secret string  `json:"secret"`
}

func (a *API) createCredential(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable",
			"CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	var req createCredentialRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Kind = strings.TrimSpace(req.Kind)
	if req.Name == "" || len(req.Name) > 120 {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required and must be at most 120 characters")
		return
	}
	if !credentialKindPattern.MatchString(req.Kind) {
		writeError(w, http.StatusBadRequest, "validation_error", "kind must be lowercase letters, digits or underscores")
		return
	}
	if req.Secret == "" || len(req.Secret) > 8<<10 {
		writeError(w, http.StatusBadRequest, "validation_error", "secret is required and must be at most 8192 characters")
		return
	}
	if req.SiteID != nil && *req.SiteID != "" {
		if !requireUUID(w, *req.SiteID) {
			return
		}
		belongs, err := a.store.SiteBelongsToTenant(r.Context(), p.TenantID, *req.SiteID)
		if err != nil {
			a.handleStoreError(w, err)
			return
		}
		if !belongs {
			writeError(w, http.StatusBadRequest, "validation_error", "site not found")
			return
		}
	} else {
		req.SiteID = nil
	}

	ciphertext, nonce, err := a.sealer.Seal([]byte(req.Secret))
	if err != nil {
		a.log.Error("credential seal failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not encrypt the secret")
		return
	}
	cred, err := a.store.CreateCredential(r.Context(), p.TenantID, req.SiteID, req.Name, req.Kind, ciphertext, nonce, 1)
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "a credential with that name already exists")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	// Audit records names and kinds only; the secret value is never included.
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "credential.created", "credential", cred.ID,
		map[string]any{"name": cred.Name, "kind": cred.Kind}, clientIP(r))
	writeJSON(w, http.StatusCreated, cred)
}

func (a *API) deleteCredential(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "credentialID")
	if !requireUUID(w, id) {
		return
	}
	cred, err := a.store.DeleteCredential(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "credential.deleted", "credential", cred.ID,
		map[string]any{"name": cred.Name, "kind": cred.Kind}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true, "id": cred.ID})
}

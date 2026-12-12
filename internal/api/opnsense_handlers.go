package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/monitorloom/monitorloom/internal/opnsense"
	"github.com/monitorloom/monitorloom/internal/store"
)

// opnsenseConfig is the monitoring configuration stored sealed in the
// credentials vault and disclosed only to the AttackMap worker over the
// internal authenticated endpoint. It never appears in a user-facing
// response: the API only ever returns metadata.
type opnsenseConfig struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Scheme    string `json:"scheme"`
	VerifyTLS bool   `json:"verify_tls"`
	APIKey    string `json:"api_key"`
	APISecret string `json:"api_secret"`
	// DeviceID pins the inventory row the firewall events are attributed
	// to, exactly like the MikroTik configuration does.
	DeviceID string `json:"device_id,omitempty"`
}

// opnsenseRequest is the settings payload for check and credential.
type opnsenseRequest struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Scheme    string `json:"scheme"`
	VerifyTLS bool   `json:"verify_tls"`
	APIKey    string `json:"api_key"`
	APISecret string `json:"api_secret"`
	DeviceID  string `json:"device_id"`
}

func (req *opnsenseRequest) normalize() error {
	req.Host = strings.TrimSpace(req.Host)
	req.APIKey = strings.TrimSpace(req.APIKey)
	req.DeviceID = strings.TrimSpace(req.DeviceID)
	if req.Host == "" {
		return errors.New("host is required")
	}
	if strings.ContainsAny(req.Host, " /") {
		return errors.New("host must be a hostname or IP")
	}
	if req.APIKey == "" || req.APISecret == "" {
		return errors.New("api key and api secret are required")
	}
	if req.Scheme == "" {
		req.Scheme = "https"
	}
	if req.Scheme != "https" && req.Scheme != "http" {
		return errors.New("scheme must be https or http")
	}
	if req.DeviceID != "" && !isUUID(req.DeviceID) {
		return errors.New("device_id must be a UUID")
	}
	return nil
}

func (req *opnsenseRequest) client() opnsense.Config {
	return opnsense.Config{
		Host: req.Host, Port: req.Port, Scheme: req.Scheme,
		VerifyTLS: req.VerifyTLS, APIKey: req.APIKey, APISecret: req.APISecret,
	}
}

// opnsenseCheck probes the firewall read-only: reachability, TLS and whether
// the API key/secret are accepted. Nothing is written to the device.
func (a *API) opnsenseCheck(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req opnsenseRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if err := req.normalize(); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	report := opnsense.Check(r.Context(), req.client())
	// The key itself is never audited, only the outcome.
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "opnsense.checked", "opnsense", req.Host,
		map[string]any{"reachable": report.Reachable, "authorized": report.Authorized, "version": report.Version}, clientIP(r))
	writeJSON(w, http.StatusOK, report)
}

// opnsenseCredential seals the configuration into the vault (AES-256-GCM),
// replacing any previous OPNsense credential of the tenant. The plaintext is
// discarded after sealing; only the worker internal endpoint can read it.
func (a *API) opnsenseCredential(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable",
			"CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	var req opnsenseRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if err := req.normalize(); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	cred, err := a.storeOpnsenseCredential(r.Context(), p.TenantID, opnsenseConfig{
		Host: req.Host, Port: req.Port, Scheme: req.Scheme, VerifyTLS: req.VerifyTLS,
		APIKey: req.APIKey, APISecret: req.APISecret, DeviceID: req.DeviceID,
	})
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "a credential with that name already exists")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "credential.created", "credential", cred.ID,
		map[string]any{"name": cred.Name, "kind": cred.Kind}, clientIP(r))
	_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "setup.opnsense_config", "info",
		"Configuración de OPNsense guardada ("+req.Host+")", "setup")
	writeJSON(w, http.StatusCreated, cred)
}

// storeOpnsenseCredential seals cfg into the vault, replacing the previous
// OPNsense credential of the tenant so reconfiguration never stacks rows. It
// performs no auditing: callers do.
func (a *API) storeOpnsenseCredential(ctx context.Context, tenantID string, cfg opnsenseConfig) (*store.Credential, error) {
	if a.sealer == nil {
		return nil, errors.New("encryption unavailable")
	}
	plain, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	ciphertext, nonce, err := a.sealer.Seal(plain)
	if err != nil {
		return nil, err
	}
	name := "opnsense:" + cfg.Host
	existing, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	// A tenant keeps a single OPNsense configuration: drop the previous one
	// (whatever host it pointed at), otherwise the worker would run two
	// collectors and one of them would be stale.
	for _, cred := range existing {
		if cred.Kind == "opnsense_api" {
			if _, err := a.store.DeleteCredential(ctx, tenantID, cred.ID); err != nil {
				return nil, err
			}
		}
	}
	return a.store.CreateCredential(ctx, tenantID, nil, name, "opnsense_api", ciphertext, nonce, 1)
}

// loadOpnsenseConfig returns the sealed OPNsense configuration of a tenant,
// decrypted in memory. Used by the worker internal endpoint only.
func (a *API) loadOpnsenseConfig(ctx context.Context, tenantID string) (*opnsenseConfig, error) {
	if a.sealer == nil {
		return nil, store.ErrNotFound
	}
	creds, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	var targetID string
	for _, cred := range creds {
		if cred.Kind == "opnsense_api" {
			targetID = cred.ID
			break
		}
	}
	if targetID == "" {
		return nil, store.ErrNotFound
	}
	ciphertext, nonce, err := a.store.CredentialSecret(ctx, tenantID, targetID)
	if err != nil {
		return nil, err
	}
	plain, err := a.sealer.Open(ciphertext, nonce)
	if err != nil {
		return nil, err
	}
	var cfg opnsenseConfig
	if err := json.Unmarshal(plain, &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// internalOpnsenseConfig discloses the sealed OPNsense configuration to the
// AttackMap worker (X-Worker-Token). tenant_id is optional on single-tenant
// installs; multi-tenant deployments must pass it so no other tenant's API
// secret can leak.
func (a *API) internalOpnsenseConfig(w http.ResponseWriter, r *http.Request) {
	tenantID, ok := a.workerTenant(w, r)
	if !ok {
		return
	}
	cfg, err := a.loadOpnsenseConfig(r.Context(), tenantID)
	if err == store.ErrNotFound {
		writeError(w, http.StatusNotFound, "not_configured", "no opnsense credential stored for this tenant")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		*opnsenseConfig
		TenantID string `json:"tenant_id"`
	}{opnsenseConfig: cfg, TenantID: tenantID})
}

// workerTenant authenticates a machine caller with the worker token and
// resolves the tenant it may read. It reports ok=false after writing the
// error response.
func (a *API) workerTenant(w http.ResponseWriter, r *http.Request) (string, bool) {
	provided := r.Header.Get("X-Worker-Token")
	if provided == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(a.cfg.WorkerToken)) != 1 {
		writeError(w, http.StatusUnauthorized, "unauthorized", "invalid worker token")
		return "", false
	}
	tenantID := r.URL.Query().Get("tenant_id")
	if tenantID == "" {
		resolved, err := a.store.OnlyTenantID(r.Context())
		if err == store.ErrConflict {
			writeError(w, http.StatusBadRequest, "tenant_required",
				"this installation has several tenants; pass tenant_id")
			return "", false
		}
		if err != nil {
			a.handleStoreError(w, err)
			return "", false
		}
		return resolved, true
	}
	if !requireUUID(w, tenantID) {
		return "", false
	}
	return tenantID, true
}

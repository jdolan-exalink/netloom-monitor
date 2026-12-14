package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/bootstrap"
	"github.com/monitorloom/monitorloom/internal/dudefetch"
	"github.com/monitorloom/monitorloom/internal/dudeimport"
	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/store"
)

// mikrotikConfig is the monitoring configuration stored sealed in the
// credentials vault and disclosed only to the worker/agent over internal
// authenticated endpoints. It is never part of any user-facing response.
type mikrotikConfig struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Scheme    string `json:"scheme"`
	Mode      string `json:"mode"`
	VerifyTLS bool   `json:"verify_tls"`
	Username  string `json:"username"`
	Password  string `json:"password"`
	// DeviceID pins the inventory row this configuration monitors. Set by
	// the wizard when the Dude import reveals the device (best effort: it
	// is matched by primary IP). The agent and worker use it so readings
	// are never attributed to the wrong device.
	DeviceID string `json:"device_id,omitempty"`
}

// mikrotikRequest is the shared wizard payload for check/apply/credential.
type mikrotikRequest struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Scheme    string `json:"scheme"`
	Mode      string `json:"mode"`
	VerifyTLS bool   `json:"verify_tls"`
	Username  string `json:"username"`
	Password  string `json:"password"`
	DeviceID  string `json:"device_id"`
}

func (req *mikrotikRequest) normalize() error {
	req.Host = strings.TrimSpace(req.Host)
	req.Username = strings.TrimSpace(req.Username)
	if req.Host == "" {
		return errors.New("host is required")
	}
	if strings.ContainsAny(req.Host, " /") {
		return errors.New("host must be a hostname or IP")
	}
	if req.Username == "" || req.Password == "" {
		return errors.New("username and password are required")
	}
	if req.Scheme == "" {
		req.Scheme = "https"
	}
	if req.Scheme != "https" && req.Scheme != "http" {
		return errors.New("scheme must be https or http")
	}
	if req.Mode == "" {
		req.Mode = "rest"
	}
	if req.Mode != "rest" {
		return errors.New("only REST mode (RouterOS 7) is supported by the wizard")
	}
	if req.DeviceID != "" && !isUUID(req.DeviceID) {
		return errors.New("device_id must be a UUID")
	}
	return nil
}

func (req *mikrotikRequest) client() *routeros.Client {
	return routeros.New(req.Host, req.Port, req.Scheme, req.Username, req.Password, req.VerifyTLS)
}

// setupStatus is public: the UI must know before login whether the first-run
// wizard is still pending. Counts are aggregate numbers only — no names, no
// identifiers.
func (a *API) setupStatus(w http.ResponseWriter, r *http.Request) {
	status, err := a.store.SetupStatus(r.Context())
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

type setupAdminRequest struct {
	TenantName  string `json:"tenant_name"`
	SiteName    string `json:"site_name"`
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

// setupAdmin creates the first tenant, site and administrator. It only works
// while the installation has no users and is rate-limited like login.
func (a *API) setupAdmin(w http.ResponseWriter, r *http.Request) {
	if !a.loginLimiter.Allow("setup:" + clientIP(r)) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many setup attempts, try again later")
		return
	}
	var req setupAdminRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.TenantName = strings.TrimSpace(req.TenantName)
	req.SiteName = strings.TrimSpace(req.SiteName)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if req.TenantName == "" || req.SiteName == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "tenant_name and site_name are required")
		return
	}
	if !validIdentifier(req.Email) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid email or username")
		return
	}
	result, err := bootstrap.CreateAdmin(r.Context(), a.store.Pool,
		req.TenantName, req.SiteName, req.Email, req.Password, req.DisplayName)
	if err == bootstrap.ErrAlreadyInitialized {
		writeError(w, http.StatusConflict, "already_initialized", "the installation already has an administrator")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}

	// Issue the session exactly like login so the wizard can continue.
	user, err := a.store.UserByEmail(r.Context(), strings.ToLower(req.Email))
	if err != nil {
		a.handleStoreError(w, err)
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
	_ = a.store.Audit(r.Context(), user.TenantID, result.UserID, user.Role, "setup.admin_created", "user", result.UserID,
		map[string]any{"email": user.Email, "tenant": tenant.Name}, clientIP(r))
	_ = a.store.AddEvent(r.Context(), user.TenantID, nil, "setup.completed", "info",
		"Primer administrador creado desde el asistente", "setup")
	writeJSON(w, http.StatusCreated, map[string]any{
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

// mikrotikConfigResponse exposes non-secret metadata of the stored MikroTik
// integration so Settings / Setup can display the saved IP, port, scheme,
// username, linked device, and integration status without ever returning the
// password.
type mikrotikConfigResponse struct {
	Configured  bool       `json:"configured"`
	Host        string     `json:"host,omitempty"`
	Port        int        `json:"port,omitempty"`
	Scheme      string     `json:"scheme,omitempty"`
	Mode        string     `json:"mode,omitempty"`
	VerifyTLS   bool       `json:"verify_tls"`
	Username    string     `json:"username,omitempty"`
	HasPassword bool       `json:"has_password"`
	DeviceID    string     `json:"device_id,omitempty"`
	DeviceName  string     `json:"device_name,omitempty"`
	Source      string     `json:"source,omitempty"` // "global" or "device"
	UpdatedAt   *time.Time `json:"updated_at,omitempty"`
}

func (a *API) getMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	cfg, source, updatedAt, err := a.loadMikrotikConfigWithMeta(r.Context(), p.TenantID)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusOK, mikrotikConfigResponse{Configured: false})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	port := cfg.Port
	if port <= 0 {
		if cfg.Scheme == "http" {
			port = 80
		} else {
			port = 443
		}
	}
	scheme := cfg.Scheme
	if scheme == "" {
		scheme = "https"
	}
	mode := cfg.Mode
	if mode == "" {
		mode = "rest"
	}
	var devName string
	if cfg.DeviceID != "" {
		if dev, devErr := a.store.Device(r.Context(), p.TenantID, cfg.DeviceID); devErr == nil && dev != nil {
			devName = dev.Name
		}
	}
	writeJSON(w, http.StatusOK, mikrotikConfigResponse{
		Configured:  true,
		Host:        cfg.Host,
		Port:        port,
		Scheme:      scheme,
		Mode:        mode,
		VerifyTLS:   cfg.VerifyTLS,
		Username:    cfg.Username,
		HasPassword: cfg.Password != "",
		DeviceID:    cfg.DeviceID,
		DeviceName:  devName,
		Source:      source,
		UpdatedAt:   updatedAt,
	})
}

func (a *API) deleteMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	creds, err := a.store.Credentials(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	deleted := 0
	for _, cred := range creds {
		if cred.Kind == "mikrotik_api" {
			if _, err := a.store.DeleteCredential(r.Context(), p.TenantID, cred.ID); err != nil {
				a.handleStoreError(w, err)
				return
			}
			deleted++
		}
	}
	if deleted > 0 {
		_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "mikrotik.disconnected", "mikrotik", "global",
			map[string]any{"deleted": deleted}, clientIP(r))
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

// fillSavedMikrotikDefaults merges saved vault fields into req when the user
// tests/applies/updates an existing integration without retyping the password
// (or tests the currently stored configuration with an empty payload).
func (a *API) fillSavedMikrotikDefaults(ctx context.Context, tenantID string, req *mikrotikRequest) {
	if req.Password != "" && req.Host != "" && req.Username != "" {
		return
	}
	saved, err := a.loadMikrotikConfig(ctx, tenantID)
	if err != nil || saved == nil {
		return
	}
	if strings.TrimSpace(req.Host) == "" {
		req.Host = saved.Host
		if req.Port <= 0 {
			req.Port = saved.Port
		}
		if req.Scheme == "" {
			req.Scheme = saved.Scheme
		}
		req.VerifyTLS = saved.VerifyTLS
	}
	if strings.TrimSpace(req.Username) == "" {
		req.Username = saved.Username
	}
	if req.Password == "" {
		req.Password = saved.Password
	}
	if strings.TrimSpace(req.DeviceID) == "" && strings.EqualFold(strings.TrimSpace(req.Host), strings.TrimSpace(saved.Host)) {
		req.DeviceID = saved.DeviceID
	}
}

// mikrotikCheck runs the read-only prerequisite audit (PRD §14: the wizard
// may inspect but not write without confirmation).
func (a *API) mikrotikCheck(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req mikrotikRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	a.fillSavedMikrotikDefaults(r.Context(), p.TenantID, &req)
	if err := req.normalize(); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	report := routeros.Audit(r.Context(), req.client())
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "mikrotik.checked", "mikrotik", req.Host,
		map[string]any{"reachable": report.Reachable, "version": report.Version}, clientIP(r))
	writeJSON(w, http.StatusOK, report)
}

// mikrotikApply performs the confirmed, idempotent prerequisite writes:
// log buffer size, log prefix on existing scan rules, and the PSD detection
// rule when nothing exists. Never blocking or forwarding changes.
func (a *API) mikrotikApply(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		mikrotikRequest
		Confirm bool `json:"confirm"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	a.fillSavedMikrotikDefaults(r.Context(), p.TenantID, &req.mikrotikRequest)
	if err := req.mikrotikRequest.normalize(); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	if !req.Confirm {
		writeError(w, http.StatusBadRequest, "validation_error", "confirm must be true to write to the device")
		return
	}
	applied, err := routeros.Apply(r.Context(), req.mikrotikRequest.client())
	if err != nil {
		writeError(w, http.StatusBadRequest, "apply_failed", err.Error())
		return
	}
	ids := make([]string, 0, len(applied))
	for _, change := range applied {
		ids = append(ids, change.ID)
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "mikrotik.rules_applied", "mikrotik", req.Host,
		map[string]any{"applied": ids}, clientIP(r))
	_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "setup.mikrotik_rules", "info",
		"Reglas de monitoreo aplicadas en "+req.Host, "setup")
	writeJSON(w, http.StatusOK, map[string]any{"applied": applied})
}

// mikrotikCredential seals the monitoring configuration into the credentials
// vault (AES-256-GCM). The plaintext is discarded after sealing; only the
// worker/agent internal endpoints can retrieve it.
func (a *API) mikrotikCredential(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable",
			"CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	var req mikrotikRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	a.fillSavedMikrotikDefaults(r.Context(), p.TenantID, &req)
	if err := req.normalize(); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	deviceID := req.DeviceID
	if strings.TrimSpace(deviceID) == "" {
		deviceID = a.findMikrotikDeviceID(r.Context(), p.TenantID, req.Host)
	}
	cred, err := a.storeMikrotikCredential(r.Context(), p.TenantID, mikrotikConfig{
		Host: req.Host, Port: req.Port, Scheme: req.Scheme, Mode: req.Mode,
		VerifyTLS: req.VerifyTLS, Username: req.Username, Password: req.Password,
		DeviceID: deviceID,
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
	writeJSON(w, http.StatusCreated, cred)
}

// storeMikrotikCredential seals cfg into the vault, replacing any previous
// global MikroTik credential of the tenant so changing IP never leaves stale
// rows. It performs no auditing: callers do.
func (a *API) storeMikrotikCredential(ctx context.Context, tenantID string, cfg mikrotikConfig) (*store.Credential, error) {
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
	name := "mikrotik:" + cfg.Host
	existing, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	for _, cred := range existing {
		if cred.Kind == "mikrotik_api" {
			if _, err := a.store.DeleteCredential(ctx, tenantID, cred.ID); err != nil {
				return nil, err
			}
		}
	}
	return a.store.CreateCredential(ctx, tenantID, nil, name, "mikrotik_api", ciphertext, nonce, 1)
}

// loadMikrotikConfig returns the sealed monitoring configuration for a
// tenant, decrypted in memory. Used by the worker and agent endpoints only.
func (a *API) loadMikrotikConfig(ctx context.Context, tenantID string) (*mikrotikConfig, error) {
	cfg, _, _, err := a.loadMikrotikConfigWithMeta(ctx, tenantID)
	return cfg, err
}

func (a *API) loadMikrotikConfigWithMeta(ctx context.Context, tenantID string) (*mikrotikConfig, string, *time.Time, error) {
	if a.sealer == nil {
		return nil, "", nil, store.ErrNotFound
	}
	creds, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, "", nil, err
	}
	var targetID, fallbackDeviceID, source string
	var createdAt *time.Time
	for _, cred := range creds {
		if cred.Kind == "mikrotik_api" {
			targetID = cred.ID
			source = "global"
			ts := cred.CreatedAt
			createdAt = &ts
			break
		}
		if targetID == "" && cred.Kind == "mikrotik_device" {
			targetID = cred.ID
			source = "device"
			ts := cred.CreatedAt
			createdAt = &ts
			if strings.HasPrefix(cred.Name, "mikrotik_device:") {
				fallbackDeviceID = strings.TrimPrefix(cred.Name, "mikrotik_device:")
			}
		}
	}
	if targetID == "" {
		return nil, "", nil, store.ErrNotFound
	}
	ciphertext, nonce, err := a.store.CredentialSecret(ctx, tenantID, targetID)
	if err != nil {
		return nil, "", nil, err
	}
	plain, err := a.sealer.Open(ciphertext, nonce)
	if err != nil {
		return nil, "", nil, err
	}
	var cfg mikrotikConfig
	if err := json.Unmarshal(plain, &cfg); err != nil {
		return nil, "", nil, err
	}
	if strings.TrimSpace(cfg.DeviceID) == "" && fallbackDeviceID != "" {
		cfg.DeviceID = fallbackDeviceID
	}
	if strings.TrimSpace(cfg.DeviceID) == "" {
		cfg.DeviceID = a.findMikrotikDeviceID(ctx, tenantID, cfg.Host)
	}
	if strings.TrimSpace(cfg.Scheme) == "" {
		cfg.Scheme = "https"
	}
	if cfg.Port == 0 {
		if cfg.Scheme == "http" {
			cfg.Port = 80
		} else {
			cfg.Port = 443
		}
	}
	return &cfg, source, createdAt, nil
}

// findMikrotikDeviceID auto-resolves the inventory UUID matching a MikroTik
// host IP (or sole MikroTik router in the tenant) so workers such as attackmap
// can immediately bind security events without manual UUID wiring.
func (a *API) findMikrotikDeviceID(ctx context.Context, tenantID, host string) string {
	devs, err := a.store.Devices(ctx, tenantID, store.DeviceFilter{})
	if err != nil || len(devs) == 0 {
		return ""
	}
	h := strings.TrimSpace(strings.ToLower(host))
	if h != "" {
		for _, d := range devs {
			if strings.EqualFold(strings.TrimSpace(d.PrimaryIP), h) || strings.EqualFold(strings.TrimSpace(d.Hostname), h) {
				return d.ID
			}
		}
	}
	var mkID string
	mkCount := 0
	for _, d := range devs {
		if strings.Contains(strings.ToLower(d.Vendor), "mikrotik") || strings.Contains(strings.ToLower(d.OS), "routeros") {
			mkID = d.ID
			mkCount++
		}
	}
	if mkCount == 1 {
		return mkID
	}
	return ""
}

// internalMikrotikConfig discloses the sealed monitoring configuration to
// the AttackMap worker (X-Worker-Token). tenant_id is optional: a
// single-tenant installation resolves it automatically; multi-tenant
// deployments must pass it so no other tenant's device password can leak.
func (a *API) internalMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	tenantID, ok := a.workerTenant(w, r)
	if !ok {
		return
	}
	cfg, err := a.loadMikrotikConfig(r.Context(), tenantID)
	if err == store.ErrNotFound {
		writeError(w, http.StatusNotFound, "not_configured", "no mikrotik credential stored for this tenant")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		*mikrotikConfig
		TenantID string `json:"tenant_id"`
	}{mikrotikConfig: cfg, TenantID: tenantID})
}

// agentConfig gives the tenant's stored MikroTik configuration to the
// authenticated agent so its RouterOS driver needs no environment secrets.
// The response is null when nothing is stored (the agent then falls back to
// its environment or reports "not configured").
func (a *API) agentConfig(w http.ResponseWriter, r *http.Request) {
	secret := bearer(r)
	if secret == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized", "missing agent secret")
		return
	}
	identity, err := a.store.AgentBySecret(r.Context(), secret)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "invalid agent secret")
		return
	}
	cfg, err := a.loadMikrotikConfig(r.Context(), identity.TenantID)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, map[string]any{"mikrotik": nil})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"mikrotik": cfg})
}

// setupDudeRequest carries the one-shot SSH credentials. The password field
// is used for this request only: it is never stored, logged or audited.
type setupDudeRequest struct {
	SSHHost          string `json:"ssh_host"`
	SSHPort          int    `json:"ssh_port"`
	SSHUser          string `json:"ssh_user"`
	SSHPassword      string `json:"ssh_password"`
	RemotePath       string `json:"remote_path"`
	MapName          string `json:"map_name"`
	PreserveMapNames bool   `json:"preserve_map_names"`
	DryRun           bool   `json:"dry_run"`
}

func formatDudeImportPayload(imported *dudeimport.Result) map[string]any {
	mapName := dudeimport.DefaultMapName
	if len(imported.MapNames) > 0 {
		mapName = imported.MapNames[0]
	}
	return map[string]any{
		"devices":            imported.DevicesCreated + imported.DevicesReused,
		"devices_created":    imported.DevicesCreated,
		"devices_reused":     imported.DevicesReused,
		"networks":           imported.NetworksCreated + imported.NetworksReused,
		"networks_created":   imported.NetworksCreated,
		"portals":            imported.PortalsCreated + imported.PortalsReused,
		"portals_created":    imported.PortalsCreated,
		"elements":           imported.ElementsCreated + imported.ElementsReused,
		"links":              imported.LinksCreated + imported.LinksReused,
		"links_created":      imported.LinksCreated,
		"links_skipped":      imported.LinksSkipped,
		"links_dropped":      imported.LinksDropped,
		"source_links":       imported.SourceLinkObjects,
		"monitors":           imported.MonitorsCreated + imported.MonitorsReused,
		"monitors_created":   imported.MonitorsCreated,
		"interfaces_created": imported.InterfacesCreated,
		"elements_skipped":   imported.ElementsSkipped,
		"format":             imported.Format,
		"interfaces_bound":   imported.InterfacesBound,
		"map_id":             imported.MapID,
		"map_name":           mapName,
		"map_names":          imported.MapNames,
		"dry_run":            imported.DryRun,
		"device_names":       imported.DeviceNames,
		"network_names":      imported.NetworkNames,
		"warnings":           imported.Warnings,
	}
}

// setupDude downloads The Dude's database over SSH/SCP and imports the
// inventory and map into the caller's tenant. The temporary database file is
// deleted as soon as the import returns (ADR 0009 §5).
func (a *API) setupDude(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req setupDudeRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.SSHHost = strings.TrimSpace(req.SSHHost)
	req.SSHUser = strings.TrimSpace(req.SSHUser)
	if req.SSHHost == "" || req.SSHUser == "" || req.SSHPassword == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "ssh_host, ssh_user and ssh_password are required")
		return
	}
	if req.SSHPort == 0 {
		req.SSHPort = 22
	}

	ctx, cancel := context.WithTimeout(r.Context(), 180*time.Second)
	defer cancel()

	fetched, err := dudefetch.Fetch(ctx, dudefetch.Options{
		Host:       req.SSHHost,
		Port:       req.SSHPort,
		User:       req.SSHUser,
		Password:   req.SSHPassword,
		RemotePath: strings.TrimSpace(req.RemotePath),
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, "ssh_failed", err.Error())
		return
	}
	defer removeDudeDB(fetched.LocalPath)

	imported, err := dudeimport.Import(ctx, a.store, dudeimport.Options{
		DBPath:           fetched.LocalPath,
		TenantID:         p.TenantID,
		MapName:          strings.TrimSpace(req.MapName),
		PreserveMapNames: req.PreserveMapNames,
		DryRun:           req.DryRun,
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, "import_failed", err.Error())
		return
	}

	if !req.DryRun {
		_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "dude.imported", "map", imported.MapID,
			map[string]any{
				"host": req.SSHHost, "user": req.SSHUser, "source_path": fetched.SourcePath,
				"devices":          imported.DevicesCreated + imported.DevicesReused,
				"networks":         imported.NetworksCreated + imported.NetworksReused,
				"links":            imported.LinksCreated + imported.LinksReused,
				"monitors":         imported.MonitorsCreated + imported.MonitorsReused,
				"source_links":     imported.SourceLinkObjects,
				"links_dropped":    imported.LinksDropped,
				"links_skipped":    imported.LinksSkipped,
				"elements_skipped": imported.ElementsSkipped,
				"format":           imported.Format,
				"warnings":         imported.Warnings,
			}, clientIP(r))
		_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "setup.dude_import", "info",
			fmt.Sprintf("Inventario de The Dude importado: %d dispositivos, %d enlaces, %d monitores",
				imported.DevicesCreated+imported.DevicesReused,
				imported.LinksCreated+imported.LinksReused,
				imported.MonitorsCreated+imported.MonitorsReused), "setup")
		a.BindVaultDevice(ctx, p.TenantID)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"imported":             formatDudeImportPayload(imported),
		"source_path":          fetched.SourcePath,
		"host_key_fingerprint": fetched.HostKeyFingerprint,
	})
}

// setupDudeUpload imports a directly uploaded dude.db or export.dude (gzip) file
// via multipart/form-data. Supports dry_run=true for interactive preview before
// writing to the database.
func (a *API) setupDudeUpload(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid multipart upload (max 128 MiB)")
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "file field is required (dude.db or export.dude)")
		return
	}
	defer func() { _ = file.Close() }()

	tmp, err := os.CreateTemp("", "monitorloom-upload-dude-*.db")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "could not stage uploaded file")
		return
	}
	tmpPath := tmp.Name()
	defer removeDudeDB(tmpPath)

	if _, err := io.Copy(tmp, file); err != nil {
		_ = tmp.Close()
		writeError(w, http.StatusBadRequest, "upload_failed", "could not read uploaded file")
		return
	}
	if err := tmp.Close(); err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "could not finalize uploaded file")
		return
	}

	dryRun := r.FormValue("dry_run") == "true" || r.URL.Query().Get("dry_run") == "true"
	preserveMaps := r.FormValue("preserve_map_names") != "false"
	mapName := strings.TrimSpace(r.FormValue("map_name"))

	ctx, cancel := context.WithTimeout(r.Context(), 180*time.Second)
	defer cancel()

	imported, err := dudeimport.Import(ctx, a.store, dudeimport.Options{
		DBPath:           tmpPath,
		TenantID:         p.TenantID,
		MapName:          mapName,
		PreserveMapNames: preserveMaps,
		DryRun:           dryRun,
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, "import_failed", err.Error())
		return
	}

	if !dryRun {
		_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "dude.uploaded", "map", imported.MapID,
			map[string]any{
				"filename": header.Filename,
				"devices":  imported.DevicesCreated + imported.DevicesReused,
				"networks": imported.NetworksCreated + imported.NetworksReused,
				"links":    imported.LinksCreated + imported.LinksReused,
				"monitors": imported.MonitorsCreated + imported.MonitorsReused,
			}, clientIP(r))
		_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "setup.dude_import", "info",
			fmt.Sprintf("Archivo %s de The Dude importado: %d dispositivos, %d enlaces, %d monitores",
				header.Filename,
				imported.DevicesCreated+imported.DevicesReused,
				imported.LinksCreated+imported.LinksReused,
				imported.MonitorsCreated+imported.MonitorsReused), "setup")
		a.BindVaultDevice(ctx, p.TenantID)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"imported":    formatDudeImportPayload(imported),
		"source_path": header.Filename,
	})
}

// removeDudeDB deletes the downloaded database plus the WAL/SHM sidecars
// SQLite creates: removing only the main file leaves them behind in /tmp.
func removeDudeDB(path string) {
	_ = os.Remove(path)
	_ = os.Remove(path + "-wal")
	_ = os.Remove(path + "-shm")
}

// bindVaultDevice links the stored MikroTik configuration to the inventory
// device whose primary IP equals the configured host. Best effort: when no
// device matches (hostname, NAT, multiple routers) the binding stays open and
// can be set explicitly through POST /setup/mikrotik/credential.
// BindVaultDevice is exported for tests; production calls it after a Dude
// import (see setupDude).
func (a *API) BindVaultDevice(ctx context.Context, tenantID string) {
	cfg, err := a.loadMikrotikConfig(ctx, tenantID)
	if err != nil || cfg == nil || cfg.DeviceID != "" || cfg.Host == "" {
		return
	}
	deviceID, err := a.store.DeviceIDByPrimaryIP(ctx, tenantID, cfg.Host)
	if err != nil {
		return
	}
	cfg.DeviceID = deviceID
	if _, err := a.storeMikrotikCredential(ctx, tenantID, *cfg); err != nil {
		a.log.Warn("could not pin mikrotik credential to device", "error", err)
		return
	}
	a.log.Info("mikrotik credential pinned to inventory device", "device_id", deviceID)
}

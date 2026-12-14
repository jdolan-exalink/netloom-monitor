package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/store"
	"github.com/monitorloom/monitorloom/internal/vpn"
)

// vpnServiceCredKind is the vault kind that holds the secret half of a VPN
// service; the name encodes the service so deletion stays unambiguous.
const vpnServiceCredKind = "vpn_service_secret"

func vpnServiceCredName(serviceID string) string { return "vpn_service:" + serviceID }

// vpnSecret is what actually gets sealed: usernames, passwords, API tokens
// and the OAuth2 client pair. Connection settings live in the service row.
type vpnSecret struct {
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
	APIKey    string `json:"api_key,omitempty"`
	APISecret string `json:"api_secret,omitempty"`
	// NetBird OAuth2 client credentials (client-credentials grant).
	TokenURL     string `json:"token_url,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
}

func (s vpnSecret) empty() bool {
	return s.Username == "" && s.Password == "" && s.APIKey == "" && s.APISecret == "" &&
		s.TokenURL == "" && s.ClientID == "" && s.ClientSecret == ""
}

// vpnServiceRequest is the settings payload shared by create, update and the
// ad-hoc connection check.
type vpnServiceRequest struct {
	// ServiceID is optional and only used by POST /vpn/check when testing edits
	// against an existing service without re-typing its stored secret.
	ServiceID string `json:"service_id,omitempty"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	// AuthMode selects how NetBird is reached: "pat" (personal access
	// token), "password" (IdP user/password) or "oauth" (client-credentials).
	AuthMode        string `json:"auth_mode"`
	BaseURL         string `json:"base_url"`
	DeviceID        string `json:"device_id"`
	VerifyTLS       *bool  `json:"verify_tls"`
	IntervalSeconds int    `json:"interval_seconds"`
	Enabled         *bool  `json:"enabled"`
	Username        string `json:"username"`
	Password        string `json:"password"`
	APIKey          string `json:"api_key"`
	APISecret       string `json:"api_secret"`
	TokenURL        string `json:"token_url"`
	ClientID        string `json:"client_id"`
	ClientSecret    string `json:"client_secret"`
}

func (req *vpnServiceRequest) normalize(needName, needSecrets bool) error {
	req.ServiceID = strings.TrimSpace(req.ServiceID)
	req.Name = strings.TrimSpace(req.Name)
	req.Kind = strings.TrimSpace(req.Kind)
	req.AuthMode = strings.TrimSpace(req.AuthMode)
	req.BaseURL = strings.TrimSpace(req.BaseURL)
	req.DeviceID = strings.TrimSpace(req.DeviceID)
	req.Username = strings.TrimSpace(req.Username)
	req.APIKey = strings.TrimSpace(req.APIKey)
	req.APISecret = strings.TrimSpace(req.APISecret)
	req.TokenURL = strings.TrimSpace(req.TokenURL)
	req.ClientID = strings.TrimSpace(req.ClientID)
	if needName && req.Name == "" {
		return errors.New("name is required")
	}
	if len(req.Name) > 120 {
		return errors.New("name must be 120 characters or fewer")
	}
	if !vpn.ValidKind(req.Kind) {
		return errors.New("unsupported vpn kind")
	}
	base, err := vpn.NormalizeBaseURL(req.Kind, req.BaseURL)
	if err != nil {
		return err
	}
	req.BaseURL = base
	if req.DeviceID != "" && !isUUID(req.DeviceID) {
		return errors.New("device_id must be a UUID")
	}
	// Only NetBird has more than one way in; everything else uses a single
	// credential pair (admin user + password, or OPNsense API key + secret).
	if req.Kind != vpn.KindNetBird {
		req.AuthMode = ""
	} else if req.AuthMode == "" {
		req.AuthMode = vpn.AuthModePAT
	} else if !vpn.ValidAuthMode(req.AuthMode) {
		return errors.New("auth_mode must be pat, password or oauth")
	}
	if (req.AuthMode == vpn.AuthModeOAuth || req.AuthMode == vpn.AuthModePassword) &&
		req.TokenURL != "" && !strings.HasPrefix(req.TokenURL, "http") {
		req.TokenURL = "https://" + req.TokenURL
	}
	// TLS verification stays on unless the operator explicitly opts out;
	// an absent field must never mean "skip the certificate check".
	if req.VerifyTLS == nil {
		value := true
		req.VerifyTLS = &value
	}
	if req.IntervalSeconds == 0 {
		req.IntervalSeconds = 60
	}
	if req.IntervalSeconds < 15 || req.IntervalSeconds > 3600 {
		return errors.New("interval_seconds must be between 15 and 3600")
	}
	switch req.Kind {
	case vpn.KindNetBird:
		switch req.AuthMode {
		case vpn.AuthModeOAuth:
			if needSecrets && (req.TokenURL == "" || req.ClientID == "" || req.ClientSecret == "") {
				return errors.New("token_url, client_id and client_secret are required for oauth")
			}
		case vpn.AuthModePassword:
			if needSecrets && (req.Username == "" || req.Password == "") {
				return errors.New("username and password are required")
			}
		default:
			if needSecrets && req.APIKey == "" {
				return errors.New("api_key (NetBird personal access token) is required")
			}
		}
	case vpn.KindNetLoom, vpn.KindMikroTik:
		if needSecrets && (req.Username == "" || req.Password == "") {
			return errors.New("username and password are required")
		}
	case vpn.KindOPNsense:
		// OPNsense supports both admin user/password (web session) and API
		// key/secret (Basic auth) behind the same pair of fields.
		if req.Username != "" && req.Password != "" && req.APIKey == "" {
			req.APIKey, req.APISecret = req.Username, req.Password
		}
		if needSecrets && (req.APIKey == "" || req.APISecret == "") {
			return errors.New("user and password (or api key and api secret) are required")
		}
	}
	return nil
}

func (req *vpnServiceRequest) secret() vpnSecret {
	return vpnSecret{
		Username: req.Username, Password: req.Password,
		APIKey: req.APIKey, APISecret: req.APISecret,
		TokenURL: req.TokenURL, ClientID: req.ClientID, ClientSecret: req.ClientSecret,
	}
}

// vpnServiceConfig joins the clear-text row with the decrypted secret into
// the configuration the drivers consume.
func (a *API) vpnServiceConfig(ctx context.Context, svc *store.VPNService) (vpn.Config, error) {
	if a.sealer == nil {
		return vpn.Config{}, errors.New("encryption unavailable")
	}
	creds, err := a.store.Credentials(ctx, svc.TenantID)
	if err != nil {
		return vpn.Config{}, err
	}
	var credentialID string
	for _, cred := range creds {
		if cred.Kind == vpnServiceCredKind && cred.Name == vpnServiceCredName(svc.ID) {
			credentialID = cred.ID
			break
		}
	}
	if credentialID == "" {
		return vpn.Config{}, store.ErrNotFound
	}
	ciphertext, nonce, err := a.store.CredentialSecret(ctx, svc.TenantID, credentialID)
	if err != nil {
		return vpn.Config{}, err
	}
	plain, err := a.sealer.Open(ciphertext, nonce)
	if err != nil {
		return vpn.Config{}, err
	}
	var secret vpnSecret
	if err := json.Unmarshal(plain, &secret); err != nil {
		return vpn.Config{}, err
	}
	deviceID := ""
	if svc.DeviceID != nil {
		deviceID = *svc.DeviceID
	}
	return vpn.Config{
		Kind: svc.Kind, BaseURL: svc.BaseURL, VerifyTLS: svc.VerifyTLS,
		AuthMode: svc.AuthMode,
		Username: secret.Username, Password: secret.Password,
		APIKey: secret.APIKey, APISecret: secret.APISecret, DeviceID: deviceID,
		TokenURL: secret.TokenURL, ClientID: secret.ClientID, ClientSecret: secret.ClientSecret,
	}, nil
}

// listVPNServices answers the settings "VPNs" section: every service with
// its last known state and peer snapshot.
func (a *API) listVPNServices(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.VPNServices(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// getVPNService returns one service with the latest peer list.
func (a *API) getVPNService(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	serviceID := chi.URLParam(r, "serviceID")
	if !requireUUID(w, serviceID) {
		return
	}
	svc, err := a.store.VPNService(r.Context(), p.TenantID, serviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, svc)
}

// vpnCheck probes a provider with the settings of the form without storing
// anything: it is the "Probar conexión" button. When editing an existing
// service, passing service_id allows testing changes (e.g. URL or TLS flag)
// without re-entering the sealed secret.
func (a *API) vpnCheck(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req vpnServiceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	// If testing edits against a stored service and no new secrets were typed,
	// merge the sealed credentials from the vault in memory only.
	if req.ServiceID != "" && req.secret().empty() {
		if !requireUUID(w, req.ServiceID) {
			return
		}
		svc, err := a.store.VPNService(r.Context(), p.TenantID, req.ServiceID)
		if err != nil {
			a.handleStoreError(w, err)
			return
		}
		storedCfg, err := a.vpnServiceConfig(r.Context(), svc)
		if err != nil {
			a.handleStoreError(w, err)
			return
		}
		req.Username = storedCfg.Username
		req.Password = storedCfg.Password
		req.APIKey = storedCfg.APIKey
		req.APISecret = storedCfg.APISecret
		req.TokenURL = storedCfg.TokenURL
		req.ClientID = storedCfg.ClientID
		req.ClientSecret = storedCfg.ClientSecret
	}
	if err := req.normalize(false, true); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	report := a.fetchVPNSnapshot(ctx, vpn.Config{
		Kind: req.Kind, BaseURL: req.BaseURL, VerifyTLS: *req.VerifyTLS,
		AuthMode: req.AuthMode,
		Username: req.Username, Password: req.Password,
		APIKey: req.APIKey, APISecret: req.APISecret, DeviceID: req.DeviceID,
		TokenURL: req.TokenURL, ClientID: req.ClientID, ClientSecret: req.ClientSecret,
	})
	_ = a.store.Audit(ctx, p.TenantID, p.UserID, p.Role, "vpn.checked", "vpn", req.Kind,
		map[string]any{"base_url": req.BaseURL, "ok": report.OK, "error": report.Error}, clientIP(r))
	writeJSON(w, http.StatusOK, report)
}

// vpnDiscover answers the "Descubrir" button of the connection wizard: from
// an issuer (or a well-known URL) it returns the token endpoint the OAuth
// forms need, so nobody has to look it up by hand.
func (a *API) vpnDiscover(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Issuer    string `json:"issuer"`
		VerifyTLS *bool  `json:"verify_tls"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if strings.TrimSpace(req.Issuer) == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "issuer is required")
		return
	}
	verifyTLS := true
	if req.VerifyTLS != nil {
		verifyTLS = *req.VerifyTLS
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	issuer, tokenEndpoint, err := vpn.Discover(ctx, req.Issuer, verifyTLS)
	if err != nil {
		// Same contract as the connection check: HTTP 200 with the reason
		// inside, so the button can explain itself instead of failing hard.
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	_ = a.store.Audit(ctx, p.TenantID, p.UserID, p.Role, "vpn.discovered", "vpn", issuer,
		map[string]any{"issuer": issuer, "token_endpoint": tokenEndpoint}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "issuer": issuer, "token_endpoint": tokenEndpoint,
	})
}

// vpnCheckReport is the payload of the ad-hoc check and the refresh.
type vpnCheckReport struct {
	OK          bool       `json:"ok"`
	Error       string     `json:"error,omitempty"`
	ErrorCode   string     `json:"error_code,omitempty"`
	Hint        string     `json:"hint,omitempty"`
	Online      int        `json:"online"`
	Total       int        `json:"total"`
	HasTraffic  bool       `json:"has_traffic"`
	TookMs      int64      `json:"took_ms"`
	FetchedAt   time.Time  `json:"fetched_at,omitempty"`
	Device      string     `json:"device,omitempty"`
	ServiceID   string     `json:"service_id,omitempty"`
	Recorded    bool       `json:"recorded"`
	PeersSample []vpn.Peer `json:"peers_sample,omitempty"`
}

// fetchVPNSnapshot runs one driver read and normalises every failure into a
// report so the UI can always explain what happened.
func (a *API) fetchVPNSnapshot(ctx context.Context, cfg vpn.Config) vpnCheckReport {
	started := time.Now()
	snapshot, err := vpn.Check(ctx, cfg)
	report := vpnCheckReport{
		OK:         err == nil,
		TookMs:     time.Since(started).Milliseconds(),
		FetchedAt:  snapshot.FetchedAt,
		Online:     snapshot.Online,
		Total:      len(snapshot.Peers),
		HasTraffic: snapshot.HasTraffic,
		Device:     cfg.BaseURL,
	}
	if err != nil {
		report.Error = err.Error()
		report.ErrorCode, report.Hint = vpn.ClassifyError(cfg.Kind, err)
		return report
	}
	if len(snapshot.Peers) > 5 {
		report.PeersSample = snapshot.Peers[:5]
	} else {
		report.PeersSample = snapshot.Peers
	}
	return report
}

// createVPNService stores the settings row and seals the secret half into
// the vault.
func (a *API) createVPNService(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable",
			"CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	var req vpnServiceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if err := req.normalize(true, true); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	svc, err := a.store.CreateVPNService(r.Context(), p.TenantID, store.VPNServiceInput{
		Name: req.Name, Kind: req.Kind, AuthMode: req.AuthMode, BaseURL: req.BaseURL,
		DeviceID: optionalUUID(req.DeviceID), VerifyTLS: *req.VerifyTLS,
		IntervalSeconds: req.IntervalSeconds, Enabled: req.Enabled,
	})
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "a VPN service with that name already exists")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if err := a.storeVPNSecret(r.Context(), p.TenantID, svc.ID, req.secret()); err != nil {
		// Roll the row back so a service never exists without its secret.
		_ = a.store.DeleteVPNService(r.Context(), p.TenantID, svc.ID)
		a.handleStoreError(w, err)
		return
	}
	// Re-read so has_credential reflects the secret just stored.
	if stored, err := a.store.VPNService(r.Context(), p.TenantID, svc.ID); err == nil {
		svc = stored
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "vpn.created", "vpn", svc.ID,
		map[string]any{"name": svc.Name, "kind": svc.Kind, "base_url": svc.BaseURL}, clientIP(r))
	_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "vpn.service", "info",
		"Servicio VPN creado: "+svc.Name, "vpn")
	writeJSON(w, http.StatusCreated, svc)
}

// updateVPNService rewrites the settings; a secret is only replaced when the
// request carries a new one.
func (a *API) updateVPNService(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	serviceID := chi.URLParam(r, "serviceID")
	if !requireUUID(w, serviceID) {
		return
	}
	existing, err := a.store.VPNService(r.Context(), p.TenantID, serviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var req vpnServiceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	// A stored secret may stay untouched: credentials are only demanded when
	// the service has none saved yet, or when the operator switches the
	// authentication mode (a PAT cannot answer an OAuth challenge).
	modeChanged := req.AuthMode != "" && req.AuthMode != existing.AuthMode
	if err := req.normalize(true, !existing.HasCredential || modeChanged); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	svc, err := a.store.UpdateVPNService(r.Context(), p.TenantID, serviceID, store.VPNServiceInput{
		Name: req.Name, Kind: req.Kind, AuthMode: req.AuthMode, BaseURL: req.BaseURL,
		DeviceID: optionalUUID(req.DeviceID), VerifyTLS: *req.VerifyTLS,
		IntervalSeconds: req.IntervalSeconds, Enabled: req.Enabled,
	})
	if err == store.ErrConflict {
		writeError(w, http.StatusConflict, "conflict", "a VPN service with that name already exists")
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if secret := req.secret(); !secret.empty() {
		if a.sealer == nil {
			writeError(w, http.StatusServiceUnavailable, "encryption_unavailable",
				"CREDENTIAL_ENCRYPTION_KEY is not configured")
			return
		}
		if err := a.storeVPNSecret(r.Context(), p.TenantID, svc.ID, secret); err != nil {
			a.handleStoreError(w, err)
			return
		}
		if stored, err := a.store.VPNService(r.Context(), p.TenantID, svc.ID); err == nil {
			svc = stored
		}
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "vpn.updated", "vpn", svc.ID,
		map[string]any{"name": svc.Name, "kind": svc.Kind}, clientIP(r))
	writeJSON(w, http.StatusOK, svc)
}

// deleteVPNService removes the service, its history and its sealed secret.
func (a *API) deleteVPNService(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	serviceID := chi.URLParam(r, "serviceID")
	if !requireUUID(w, serviceID) {
		return
	}
	svc, err := a.store.VPNService(r.Context(), p.TenantID, serviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if err := a.store.DeleteVPNService(r.Context(), p.TenantID, serviceID); err != nil {
		a.handleStoreError(w, err)
		return
	}
	if creds, err := a.store.Credentials(r.Context(), p.TenantID); err == nil {
		for _, cred := range creds {
			if cred.Kind == vpnServiceCredKind && cred.Name == vpnServiceCredName(serviceID) {
				_, _ = a.store.DeleteCredential(r.Context(), p.TenantID, cred.ID)
			}
		}
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "vpn.deleted", "vpn", serviceID,
		map[string]any{"name": svc.Name, "kind": svc.Kind}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// refreshVPNService polls the provider right now, persists the snapshot and
// the samples, and returns the report. The background poller does the same
// on a timer.
func (a *API) refreshVPNService(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	serviceID := chi.URLParam(r, "serviceID")
	if !requireUUID(w, serviceID) {
		return
	}
	svc, err := a.store.VPNService(r.Context(), p.TenantID, serviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	result, report := a.pollVPNService(ctx, svc)
	if result != nil {
		_ = a.store.RecordVPNPoll(ctx, p.TenantID, serviceID, *result)
		report.Recorded = true
	}
	writeJSON(w, http.StatusOK, report)
}

// vpnServiceTraffic returns the per-user history of a service, downsampled
// to a chart friendly number of points.
func (a *API) vpnServiceTraffic(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	serviceID := chi.URLParam(r, "serviceID")
	if !requireUUID(w, serviceID) {
		return
	}
	hours := 24
	if raw := r.URL.Query().Get("hours"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 24*30 {
			writeError(w, http.StatusBadRequest, "validation_error", "hours must be between 1 and 720")
			return
		}
		hours = parsed
	}
	if _, err := a.store.VPNService(r.Context(), p.TenantID, serviceID); err != nil {
		a.handleStoreError(w, err)
		return
	}
	samples, err := a.store.VPNSamples(r.Context(), p.TenantID, serviceID,
		time.Now().UTC().Add(-time.Duration(hours)*time.Hour))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, buildVPNTraffic(hours, samples))
}

// vpnTrafficPeer is one user series in the traffic response.
type vpnTrafficPeer struct {
	ID      string            `json:"id"`
	Name    string            `json:"name"`
	User    string            `json:"user,omitempty"`
	Online  bool              `json:"online"`
	RXBytes int64             `json:"rx_bytes"`
	TXBytes int64             `json:"tx_bytes"`
	HasData bool              `json:"has_data"`
	Samples []vpnTrafficPoint `json:"samples"`
}

type vpnTrafficPoint struct {
	T      time.Time `json:"t"`
	RX     int64     `json:"rx"`
	TX     int64     `json:"tx"`
	Online bool      `json:"online"`
}

type vpnTrafficResponse struct {
	Hours int              `json:"hours"`
	From  time.Time        `json:"from"`
	Peers []vpnTrafficPeer `json:"peers"`
}

// maxVPNPoints keeps a 24h chart under a couple of hundred points per user.
const maxVPNPoints = 180

// buildVPNTraffic folds raw samples into one downsampled series per peer.
func buildVPNTraffic(hours int, samples []store.VPNSample) vpnTrafficResponse {
	byPeer := map[string]*vpnTrafficPeer{}
	order := make([]string, 0)
	for _, sample := range samples {
		peer, seen := byPeer[sample.PeerID]
		if !seen {
			peer = &vpnTrafficPeer{ID: sample.PeerID, Name: sample.PeerName, User: sample.UserName}
			byPeer[sample.PeerID] = peer
			order = append(order, sample.PeerID)
		}
		if sample.PeerName != "" {
			peer.Name = sample.PeerName
		}
		if sample.UserName != "" {
			peer.User = sample.UserName
		}
		peer.Online = sample.Online
		if sample.RXBytes != nil {
			peer.RXBytes = *sample.RXBytes
			peer.HasData = true
		}
		if sample.TXBytes != nil {
			peer.TXBytes = *sample.TXBytes
			peer.HasData = true
		}
		peer.Samples = append(peer.Samples, vpnTrafficPoint{
			T: sample.RecordedAt, RX: derefInt64(sample.RXBytes), TX: derefInt64(sample.TXBytes),
			Online: sample.Online,
		})
	}
	response := vpnTrafficResponse{
		Hours: hours,
		From:  time.Now().UTC().Add(-time.Duration(hours) * time.Hour),
		Peers: make([]vpnTrafficPeer, 0, len(order)),
	}
	for _, id := range order {
		peer := byPeer[id]
		peer.Samples = downsampleVPNPoints(peer.Samples, maxVPNPoints)
		response.Peers = append(response.Peers, *peer)
	}
	return response
}

// downsampleVPNPoints keeps evenly spaced points, always preserving the
// newest one so "current total" stays exact.
func downsampleVPNPoints(points []vpnTrafficPoint, max int) []vpnTrafficPoint {
	if len(points) <= max {
		return points
	}
	stride := (len(points) + max - 1) / (max - 1)
	out := make([]vpnTrafficPoint, 0, max)
	for i := 0; i < len(points); i += stride {
		out = append(out, points[i])
	}
	if last := points[len(points)-1]; out[len(out)-1].T.Before(last.T) {
		out = append(out, last)
	}
	return out
}

func derefInt64(value *int64) int64 {
	if value == nil {
		return 0
	}
	return *value
}

// storeVPNSecret seals the secret half of a service, replacing the previous
// one so reconfiguration never stacks vault rows.
func (a *API) storeVPNSecret(ctx context.Context, tenantID, serviceID string, secret vpnSecret) error {
	if a.sealer == nil {
		return errors.New("encryption unavailable")
	}
	plain, err := json.Marshal(secret)
	if err != nil {
		return err
	}
	ciphertext, nonce, err := a.sealer.Seal(plain)
	if err != nil {
		return err
	}
	if creds, err := a.store.Credentials(ctx, tenantID); err == nil {
		for _, cred := range creds {
			if cred.Kind == vpnServiceCredKind && cred.Name == vpnServiceCredName(serviceID) {
				if _, err := a.store.DeleteCredential(ctx, tenantID, cred.ID); err != nil {
					return err
				}
			}
		}
	}
	_, err = a.store.CreateCredential(ctx, tenantID, nil, vpnServiceCredName(serviceID),
		vpnServiceCredKind, ciphertext, nonce, 1)
	return err
}

// optionalUUID returns an empty pointer for an empty string so the store
// can insert NULL instead of a blank uuid.
func optionalUUID(value string) *string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	trimmed := strings.TrimSpace(value)
	return &trimmed
}

package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/monitorloom/monitorloom/internal/store"
	"github.com/monitorloom/monitorloom/internal/wifi"
)

const wifiControllerCredKind = "wifi_controller_secret"

func wifiControllerCredName(id string) string { return "wifi_controller:" + id }

type wifiSecret struct {
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	APIKey   string `json:"api_key,omitempty"`
}

func (s wifiSecret) empty() bool {
	return strings.TrimSpace(s.Username) == "" && strings.TrimSpace(s.Password) == "" && strings.TrimSpace(s.APIKey) == ""
}

type wifiControllerRequest struct {
	ControllerID    string `json:"controller_id,omitempty"`
	Name            string `json:"name"`
	Kind            string `json:"kind"`
	BaseURL         string `json:"base_url"`
	SiteName        string `json:"site_name"`
	VerifyTLS       *bool  `json:"verify_tls"`
	IntervalSeconds int    `json:"interval_seconds"`
	Enabled         *bool  `json:"enabled"`
	Username        string `json:"username"`
	Password        string `json:"password"`
	APIKey          string `json:"api_key"`
}

func (req *wifiControllerRequest) normalize(needName, needSecrets bool) error {
	req.ControllerID = strings.TrimSpace(req.ControllerID)
	req.Name = strings.TrimSpace(req.Name)
	req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
	req.BaseURL = strings.TrimSpace(req.BaseURL)
	req.SiteName = strings.TrimSpace(req.SiteName)
	req.Username = strings.TrimSpace(req.Username)
	req.APIKey = strings.TrimSpace(req.APIKey)
	if needName && req.Name == "" {
		return errors.New("name is required")
	}
	if !wifi.ValidKind(req.Kind) {
		return errors.New("kind must be unifi or omada")
	}
	base, err := wifi.NormalizeBaseURL(req.Kind, req.BaseURL)
	if err != nil {
		return err
	}
	req.BaseURL = base
	if req.SiteName == "" {
		req.SiteName = "default"
	}
	if req.VerifyTLS == nil {
		v := false
		req.VerifyTLS = &v
	}
	if req.IntervalSeconds == 0 {
		req.IntervalSeconds = 30
	}
	if req.IntervalSeconds < 15 || req.IntervalSeconds > 3600 {
		return errors.New("interval_seconds must be between 15 and 3600")
	}
	if needSecrets {
		if req.Kind == wifi.KindUniFi && req.APIKey != "" {
			return nil
		}
		if req.Username == "" || req.Password == "" {
			return errors.New("username and password are required")
		}
	}
	return nil
}

func (a *API) wifiControllerConfig(ctx context.Context, ctrl *store.WiFiController) (wifi.Config, error) {
	if a.sealer == nil {
		return wifi.Config{}, errors.New("encryption unavailable")
	}
	creds, err := a.store.Credentials(ctx, ctrl.TenantID)
	if err != nil {
		return wifi.Config{}, err
	}
	var credID string
	for _, c := range creds {
		if c.Kind == wifiControllerCredKind && c.Name == wifiControllerCredName(ctrl.ID) {
			credID = c.ID
			break
		}
	}
	if credID == "" {
		return wifi.Config{}, store.ErrNotFound
	}
	ct, nonce, err := a.store.CredentialSecret(ctx, ctrl.TenantID, credID)
	if err != nil {
		return wifi.Config{}, err
	}
	plain, err := a.sealer.Open(ct, nonce)
	if err != nil {
		return wifi.Config{}, err
	}
	var sec wifiSecret
	if err := json.Unmarshal(plain, &sec); err != nil {
		return wifi.Config{}, err
	}
	return wifi.Config{
		Kind:      ctrl.Kind,
		BaseURL:   ctrl.BaseURL,
		SiteName:  ctrl.SiteName,
		VerifyTLS: ctrl.VerifyTLS,
		Username:  sec.Username,
		Password:  sec.Password,
		APIKey:    sec.APIKey,
	}, nil
}

func (a *API) saveWiFiSecret(ctx context.Context, tenantID, controllerID string, sec wifiSecret) error {
	if a.sealer == nil {
		return errors.New("encryption unavailable")
	}
	// Delete any previous credential row for this controller
	creds, _ := a.store.Credentials(ctx, tenantID)
	for _, c := range creds {
		if c.Kind == wifiControllerCredKind && c.Name == wifiControllerCredName(controllerID) {
			_, _ = a.store.DeleteCredential(ctx, tenantID, c.ID)
		}
	}
	raw, err := json.Marshal(sec)
	if err != nil {
		return err
	}
	ct, nonce, err := a.sealer.Seal(raw)
	if err != nil {
		return err
	}
	_, err = a.store.CreateCredential(ctx, tenantID, nil, wifiControllerCredName(controllerID), wifiControllerCredKind, ct, nonce, 1)
	return err
}

func (a *API) deleteWiFiSecret(ctx context.Context, tenantID, controllerID string) {
	creds, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return
	}
	for _, c := range creds {
		if c.Kind == wifiControllerCredKind && c.Name == wifiControllerCredName(controllerID) {
			_, _ = a.store.DeleteCredential(ctx, tenantID, c.ID)
		}
	}
}

func (a *API) listWiFiControllers(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.WiFiControllers(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) getWiFiController(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "controllerID")
	if !requireUUID(w, id) {
		return
	}
	item, err := a.store.WiFiController(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (a *API) wifiCheck(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req wifiControllerRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	sec := wifiSecret{Username: req.Username, Password: req.Password, APIKey: req.APIKey}
	if sec.empty() && req.ControllerID != "" && isUUID(req.ControllerID) {
		if existing, err := a.store.WiFiController(r.Context(), p.TenantID, req.ControllerID); err == nil {
			if cfg, err := a.wifiControllerConfig(r.Context(), existing); err == nil {
				req.Username = cfg.Username
				req.Password = cfg.Password
				req.APIKey = cfg.APIKey
			}
		}
	}
	if err := req.normalize(false, true); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	started := time.Now()
	snap, err := wifi.Poll(ctx, wifi.Config{
		Kind:      req.Kind,
		BaseURL:   req.BaseURL,
		SiteName:  req.SiteName,
		VerifyTLS: *req.VerifyTLS,
		Username:  req.Username,
		Password:  req.Password,
		APIKey:    req.APIKey,
	})
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      false,
			"error":   err.Error(),
			"took_ms": time.Since(started).Milliseconds(),
		})
		return
	}
	sample := snap.Clients
	if len(sample) > 8 {
		sample = sample[:8]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"took_ms":        time.Since(started).Milliseconds(),
		"site_resolved":  snap.SiteResolved,
		"aps_online":     snap.APsOnline,
		"aps_total":      snap.APsTotal,
		"clients_online": snap.ClientsOnline,
		"clients_sample": sample,
	})
}

func (a *API) createWiFiController(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable", "credential encryption key is not configured")
		return
	}
	var req wifiControllerRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if err := req.normalize(true, true); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	ctrl, err := a.store.CreateWiFiController(
		r.Context(), p.TenantID, req.Name, req.Kind, req.BaseURL, req.SiteName,
		*req.VerifyTLS, req.IntervalSeconds, enabled,
	)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if err := a.saveWiFiSecret(r.Context(), p.TenantID, ctrl.ID, wifiSecret{
		Username: req.Username,
		Password: req.Password,
		APIKey:   req.APIKey,
	}); err != nil {
		_ = a.store.DeleteWiFiController(r.Context(), p.TenantID, ctrl.ID)
		a.handleStoreError(w, err)
		return
	}
	// Run an immediate initial poll so APs & clients show up right away!
	pctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	_ = a.pollOneWiFiController(pctx, ctrl)
	cancel()

	fresh, err := a.store.WiFiController(r.Context(), p.TenantID, ctrl.ID)
	if err != nil {
		fresh = ctrl
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "wifi.created", "wifi", ctrl.ID,
		map[string]any{"name": ctrl.Name, "kind": ctrl.Kind, "base_url": ctrl.BaseURL}, clientIP(r))
	writeJSON(w, http.StatusCreated, fresh)
}

func (a *API) updateWiFiController(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "controllerID")
	if !requireUUID(w, id) {
		return
	}
	var req wifiControllerRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	sec := wifiSecret{Username: req.Username, Password: req.Password, APIKey: req.APIKey}
	if err := req.normalize(true, false); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	ctrl, err := a.store.UpdateWiFiController(
		r.Context(), p.TenantID, id, req.Name, req.Kind, req.BaseURL, req.SiteName,
		*req.VerifyTLS, req.IntervalSeconds, enabled,
	)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if !sec.empty() {
		if err := a.saveWiFiSecret(r.Context(), p.TenantID, ctrl.ID, sec); err != nil {
			a.handleStoreError(w, err)
			return
		}
	}
	pctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	_ = a.pollOneWiFiController(pctx, ctrl)
	cancel()

	fresh, err := a.store.WiFiController(r.Context(), p.TenantID, ctrl.ID)
	if err != nil {
		fresh = ctrl
	}
	writeJSON(w, http.StatusOK, fresh)
}

func (a *API) deleteWiFiController(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "controllerID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteWiFiController(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.deleteWiFiSecret(r.Context(), p.TenantID, id)
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) refreshWiFiController(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "controllerID")
	if !requireUUID(w, id) {
		return
	}
	ctrl, err := a.store.WiFiController(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	pctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	pollErr := a.pollOneWiFiController(pctx, ctrl)
	cancel()

	fresh, _ := a.store.WiFiController(r.Context(), p.TenantID, id)
	if pollErr != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         false,
			"error":      pollErr.Error(),
			"controller": fresh,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"controller": fresh,
	})
}

/* ----------------------------------------------------- Background Poller */

var (
	wifiPrevMu    sync.Mutex
	wifiPrevSnaps = map[string]*wifi.Snapshot{}
)

func (a *API) pollOneWiFiController(ctx context.Context, ctrl *store.WiFiController) error {
	cfg, err := a.wifiControllerConfig(ctx, ctrl)
	if err != nil {
		return err
	}
	snap, err := wifi.Poll(ctx, cfg)
	now := time.Now().UTC()
	if err != nil {
		_ = a.store.RecordWiFiPoll(ctx, ctrl.TenantID, ctrl.ID, "error", err.Error(), 0, 0, 0, 0, 0, 0, 0, nil, nil, now)
		return err
	}

	wifiPrevMu.Lock()
	prev := wifiPrevSnaps[ctrl.ID]
	var elapsed time.Duration
	if prev != nil {
		elapsed = snap.CheckedAt.Sub(prev.CheckedAt)
	}
	wifi.ApplyRateDeltas(prev, snap, elapsed)
	wifiPrevSnaps[ctrl.ID] = snap
	wifiPrevMu.Unlock()

	apsJSON, _ := json.Marshal(snap.APs)
	clientsJSON, _ := json.Marshal(snap.Clients)
	if err := a.store.RecordWiFiPoll(
		ctx, ctrl.TenantID, ctrl.ID, "ok", "",
		snap.APsOnline, snap.APsTotal, snap.ClientsOnline,
		snap.RXBytes, snap.TXBytes, snap.RXBps, snap.TXBps,
		apsJSON, clientsJSON, now,
	); err != nil {
		return err
	}
	if a.hub != nil {
		a.hub.Broadcast(ctrl.TenantID, "", "wifi.updated", map[string]any{
			"controller_id":  ctrl.ID,
			"clients_online": snap.ClientsOnline,
			"aps_online":     snap.APsOnline,
			"rx_bps":         snap.RXBps,
			"tx_bps":         snap.TXBps,
		})
	}
	return nil
}

// StartWiFiPoller polls enabled UniFi & Omada controllers in the background.
func (a *API) StartWiFiPoller(ctx context.Context) {
	a.log.Info("wifi controllers poller started", "interval", "15s")
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	run := func() {
		list, err := a.store.EnabledWiFiControllers(ctx)
		if err != nil || len(list) == 0 {
			return
		}
		now := time.Now()
		for i := range list {
			ctrl := list[i]
			if !ctrl.HasCredential {
				continue
			}
			interval := time.Duration(ctrl.IntervalSeconds) * time.Second
			if interval < 15*time.Second {
				interval = 15 * time.Second
			}
			if ctrl.LastCheckedAt != nil && now.Sub(*ctrl.LastCheckedAt) < interval-2*time.Second {
				continue
			}
			pctx, cancel := context.WithTimeout(ctx, 18*time.Second)
			if err := a.pollOneWiFiController(pctx, &ctrl); err != nil {
				a.log.Warn("wifi poll failed", "controller", ctrl.Name, "kind", ctrl.Kind, "error", err)
			}
			cancel()
		}
	}

	run()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}

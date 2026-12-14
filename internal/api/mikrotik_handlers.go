package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/store"
)

const deviceMikrotikCredKind = "mikrotik_device"

func deviceMikrotikCredName(deviceID string) string {
	return "mikrotik_device:" + deviceID
}

// deviceMikrotikConfigResponse is returned to the UI: never includes the
// password, only metadata + has_password so the user can edit host/port/user
// without re-typing the password unless they want to rotate it.
type deviceMikrotikConfigResponse struct {
	Configured  bool   `json:"configured"`
	Inherited   bool   `json:"inherited"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Scheme      string `json:"scheme"`
	Mode        string `json:"mode"`
	VerifyTLS   bool   `json:"verify_tls"`
	Username    string `json:"username"`
	HasPassword bool   `json:"has_password"`
}

// deviceMikrotikConfigRequest accepts per-device MikroTik REST settings.
type deviceMikrotikConfigRequest struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Scheme    string `json:"scheme"`
	Mode      string `json:"mode"`
	VerifyTLS bool   `json:"verify_tls"`
	Username  string `json:"username"`
	Password  string `json:"password"`
}

// MikroTikLiveResponse aggregates all live RouterOS telemetry for a device.
type MikroTikLiveResponse struct {
	Configured bool                 `json:"configured"`
	Connected  bool                 `json:"connected"`
	Host       string               `json:"host,omitempty"`
	LatencyMs  float64              `json:"latency_ms,omitempty"`
	Error      string               `json:"error,omitempty"`
	FetchedAt  time.Time            `json:"fetched_at"`
	System     *MikroTikSystemInfo  `json:"system,omitempty"`
	Health     []MikroTikHealthItem `json:"health"`
	Interfaces []MikroTikInterface  `json:"interfaces"`
	Addresses  []MikroTikAddress    `json:"addresses"`
	Routes     []MikroTikRoute      `json:"routes"`
	Neighbors  []MikroTikNeighbor   `json:"neighbors"`
	ARP        []MikroTikARP        `json:"arp"`
	DHCPLeases []MikroTikDHCPLease  `json:"dhcp_leases"`
	IPsec      []Tunnel             `json:"ipsec"`
	WireGuard  []MikroTikWGPeer     `json:"wireguard"`
	PPPActive  []MikroTikPPPSession `json:"ppp_active"`
	Queues     []MikroTikQueue      `json:"queues"`
	Conntrack  *MikroTikConntrack   `json:"conntrack,omitempty"`
	Firewall   MikroTikFirewallInfo `json:"firewall"`
	Logs       []MikroTikLogEntry   `json:"logs"`
}

type MikroTikQueue struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Target   string `json:"target"`
	MaxLimit string `json:"max_limit"`
	Rate     string `json:"rate"`
	Bytes    string `json:"bytes"`
	Disabled bool   `json:"disabled"`
	Comment  string `json:"comment,omitempty"`
}

type MikroTikConntrack struct {
	Enabled      string `json:"enabled"`
	TotalEntries int64  `json:"total_entries"`
	MaxEntries   int64  `json:"max_entries"`
}

type MikroTikSystemInfo struct {
	Identity     string  `json:"identity"`
	BoardName    string  `json:"board_name"`
	Model        string  `json:"model"`
	Version      string  `json:"version"`
	Architecture string  `json:"architecture"`
	Firmware     string  `json:"firmware"`
	SerialNumber string  `json:"serial_number"`
	Platform     string  `json:"platform"`
	Uptime       string  `json:"uptime"`
	CPULoad      float64 `json:"cpu_load"`
	CPUCount     int     `json:"cpu_count"`
	CPUFreqMHz   int     `json:"cpu_freq_mhz"`
	CPUModel     string  `json:"cpu_model"`
	TotalMem     int64   `json:"total_memory"`
	FreeMem      int64   `json:"free_memory"`
	MemPercent   float64 `json:"mem_percent"`
	TotalHDD     int64   `json:"total_hdd"`
	FreeHDD      int64   `json:"free_hdd"`
	HDDPercent   float64 `json:"hdd_percent"`
}

type MikroTikHealthItem struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	Type  string `json:"type"`
}

type MikroTikInterface struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Type       string `json:"type"`
	MAC        string `json:"mac"`
	MTU        string `json:"mtu"`
	Speed      string `json:"speed"`
	Running    bool   `json:"running"`
	Disabled   bool   `json:"disabled"`
	Slave      bool   `json:"slave"`
	RxByte     int64  `json:"rx_byte"`
	TxByte     int64  `json:"tx_byte"`
	RxPacket   int64  `json:"rx_packet"`
	TxPacket   int64  `json:"tx_packet"`
	RxError    int64  `json:"rx_error"`
	TxError    int64  `json:"tx_error"`
	LinkDowns  int64  `json:"link_downs"`
	LastLinkUp string `json:"last_link_up,omitempty"`
	Comment    string `json:"comment,omitempty"`
}

type MikroTikAddress struct {
	ID        string `json:"id"`
	Address   string `json:"address"`
	Network   string `json:"network"`
	Interface string `json:"interface"`
	Dynamic   bool   `json:"dynamic"`
	Disabled  bool   `json:"disabled"`
	Comment   string `json:"comment,omitempty"`
}

type MikroTikRoute struct {
	ID       string `json:"id"`
	Dst      string `json:"dst"`
	Gateway  string `json:"gateway"`
	Distance string `json:"distance"`
	Scope    string `json:"scope"`
	Active   bool   `json:"active"`
	Dynamic  bool   `json:"dynamic"`
	Disabled bool   `json:"disabled"`
	Comment  string `json:"comment,omitempty"`
}

type MikroTikNeighbor struct {
	Identity  string `json:"identity"`
	Address   string `json:"address"`
	MAC       string `json:"mac"`
	Interface string `json:"interface"`
	Platform  string `json:"platform"`
	Board     string `json:"board"`
	Version   string `json:"version"`
	Uptime    string `json:"uptime"`
}

type MikroTikARP struct {
	Address   string `json:"address"`
	MAC       string `json:"mac"`
	Interface string `json:"interface"`
	Status    string `json:"status"`
	Dynamic   bool   `json:"dynamic"`
	Complete  bool   `json:"complete"`
	Comment   string `json:"comment,omitempty"`
}

type MikroTikDHCPLease struct {
	Address      string `json:"address"`
	MAC          string `json:"mac"`
	HostName     string `json:"host_name"`
	Server       string `json:"server"`
	Status       string `json:"status"`
	ExpiresAfter string `json:"expires_after"`
	Dynamic      bool   `json:"dynamic"`
	Comment      string `json:"comment,omitempty"`
}

type MikroTikWGPeer struct {
	Interface     string `json:"interface"`
	Name          string `json:"name"`
	PublicKey     string `json:"public_key"`
	Endpoint      string `json:"endpoint"`
	AllowedAddr   string `json:"allowed_address"`
	LastHandshake string `json:"last_handshake"`
	RxBytes       int64  `json:"rx_bytes"`
	TxBytes       int64  `json:"tx_bytes"`
	Disabled      bool   `json:"disabled"`
	Comment       string `json:"comment,omitempty"`
}

type MikroTikPPPSession struct {
	Name      string `json:"name"`
	Service   string `json:"service"`
	CallerID  string `json:"caller_id"`
	Address   string `json:"address"`
	Uptime    string `json:"uptime"`
	Encoding  string `json:"encoding,omitempty"`
	SessionID string `json:"session_id,omitempty"`
}

type MikroTikFirewallInfo struct {
	FilterCount      int            `json:"filter_count"`
	NATCount         int            `json:"nat_count"`
	MangleCount      int            `json:"mangle_count"`
	AddressListTotal int            `json:"address_list_total"`
	AddressLists     map[string]int `json:"address_lists"`
}

type MikroTikLogEntry struct {
	Time    string `json:"time"`
	Topics  string `json:"topics"`
	Message string `json:"message"`
}

// loadDeviceMikrotikConfig resolves the MikroTik connection config for a
// specific device. Priority:
//  1. Device-scoped credential ("mikrotik_device:<deviceID>")
//  2. Tenant-level "mikrotik_api" credential whose DeviceID == device.ID or
//     whose Host matches device.PrimaryIP.
func (a *API) loadDeviceMikrotikConfig(ctx context.Context, tenantID string, dev *model.Device) (*mikrotikConfig, bool, error) {
	if a.sealer == nil {
		return nil, false, store.ErrNotFound
	}
	creds, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, false, err
	}
	wantName := deviceMikrotikCredName(dev.ID)
	for _, cred := range creds {
		if cred.Kind == deviceMikrotikCredKind && cred.Name == wantName {
			cfg, err := a.openMikrotikCredential(ctx, tenantID, cred.ID)
			if err != nil {
				return nil, false, err
			}
			return cfg, false, nil
		}
	}
	// Fallback to tenant-level mikrotik_api credential matching this device.
	for _, cred := range creds {
		if cred.Kind != "mikrotik_api" {
			continue
		}
		cfg, err := a.openMikrotikCredential(ctx, tenantID, cred.ID)
		if err != nil {
			continue
		}
		if (cfg.DeviceID != "" && cfg.DeviceID == dev.ID) ||
			(dev.PrimaryIP != "" && strings.EqualFold(strings.TrimSpace(cfg.Host), strings.TrimSpace(dev.PrimaryIP))) {
			return cfg, true, nil
		}
	}
	return nil, false, store.ErrNotFound
}

func (a *API) openMikrotikCredential(ctx context.Context, tenantID, credID string) (*mikrotikConfig, error) {
	ciphertext, nonce, err := a.store.CredentialSecret(ctx, tenantID, credID)
	if err != nil {
		return nil, err
	}
	plain, err := a.sealer.Open(ciphertext, nonce)
	if err != nil {
		return nil, err
	}
	var cfg mikrotikConfig
	if err := json.Unmarshal(plain, &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (a *API) storeDeviceMikrotikConfig(ctx context.Context, tenantID, deviceID string, cfg mikrotikConfig) (*store.Credential, error) {
	if a.sealer == nil {
		return nil, errors.New("encryption unavailable")
	}
	cfg.DeviceID = deviceID
	plain, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	ciphertext, nonce, err := a.sealer.Seal(plain)
	if err != nil {
		return nil, err
	}
	name := deviceMikrotikCredName(deviceID)
	existing, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	for _, cred := range existing {
		if cred.Kind == deviceMikrotikCredKind && cred.Name == name {
			if _, err := a.store.DeleteCredential(ctx, tenantID, cred.ID); err != nil {
				return nil, err
			}
		}
	}
	return a.store.CreateCredential(ctx, tenantID, nil, name, deviceMikrotikCredKind, ciphertext, nonce, 1)
}

func (a *API) getDeviceMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	cfg, inherited, err := a.loadDeviceMikrotikConfig(r.Context(), p.TenantID, dev)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, deviceMikrotikConfigResponse{
			Configured: false,
			Host:       dev.PrimaryIP,
			Port:       443,
			Scheme:     "https",
			Mode:       "rest",
			VerifyTLS:  false,
			Username:   "admin",
		})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	port := cfg.Port
	if port == 0 {
		if cfg.Scheme == "http" {
			port = 80
		} else {
			port = 443
		}
	}
	writeJSON(w, http.StatusOK, deviceMikrotikConfigResponse{
		Configured:  true,
		Inherited:   inherited,
		Host:        cfg.Host,
		Port:        port,
		Scheme:      nonEmpty(cfg.Scheme, "https"),
		Mode:        nonEmpty(cfg.Mode, "rest"),
		VerifyTLS:   cfg.VerifyTLS,
		Username:    cfg.Username,
		HasPassword: cfg.Password != "",
	})
}

func (a *API) saveDeviceMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	if a.sealer == nil {
		writeError(w, http.StatusServiceUnavailable, "encryption_unavailable", "CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var req deviceMikrotikConfigRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Host = strings.TrimSpace(req.Host)
	if req.Host == "" {
		req.Host = dev.PrimaryIP
	}
	req.Username = strings.TrimSpace(req.Username)
	req.Scheme = strings.ToLower(strings.TrimSpace(req.Scheme))
	if req.Scheme == "" {
		req.Scheme = "https"
	}
	if req.Scheme != "https" && req.Scheme != "http" {
		writeError(w, http.StatusBadRequest, "validation_error", "scheme must be https or http")
		return
	}
	if req.Port <= 0 || req.Port > 65535 {
		if req.Scheme == "http" {
			req.Port = 80
		} else {
			req.Port = 443
		}
	}
	if req.Mode == "" {
		req.Mode = "rest"
	}
	// Preserve existing password if omitted during edit.
	if req.Password == "" {
		if prev, _, prevErr := a.loadDeviceMikrotikConfig(r.Context(), p.TenantID, dev); prevErr == nil && prev != nil {
			req.Password = prev.Password
		}
	}
	if req.Host == "" || req.Username == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "host, username and password are required")
		return
	}
	cfg := mikrotikConfig{
		Host:      req.Host,
		Port:      req.Port,
		Scheme:    req.Scheme,
		Mode:      req.Mode,
		VerifyTLS: req.VerifyTLS,
		Username:  req.Username,
		Password:  req.Password,
		DeviceID:  dev.ID,
	}
	cred, err := a.storeDeviceMikrotikConfig(r.Context(), p.TenantID, dev.ID, cfg)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if dev.Vendor == "" {
		v := "MikroTik"
		_, _ = a.store.UpdateDevice(r.Context(), p.TenantID, dev.ID, store.UpdateDeviceInput{Vendor: &v})
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "device.mikrotik_configured", "device", dev.ID,
		map[string]any{"host": cfg.Host, "port": cfg.Port, "scheme": cfg.Scheme, "credential_id": cred.ID}, clientIP(r))
	writeJSON(w, http.StatusOK, deviceMikrotikConfigResponse{
		Configured:  true,
		Inherited:   false,
		Host:        cfg.Host,
		Port:        cfg.Port,
		Scheme:      cfg.Scheme,
		Mode:        cfg.Mode,
		VerifyTLS:   cfg.VerifyTLS,
		Username:    cfg.Username,
		HasPassword: true,
	})
}

func (a *API) deleteDeviceMikrotikConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	if _, err := a.store.Device(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	creds, err := a.store.Credentials(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	wantName := deviceMikrotikCredName(id)
	deleted := false
	for _, cred := range creds {
		if cred.Kind == deviceMikrotikCredKind && cred.Name == wantName {
			if _, err := a.store.DeleteCredential(r.Context(), p.TenantID, cred.ID); err != nil {
				a.handleStoreError(w, err)
				return
			}
			deleted = true
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (a *API) testDeviceMikrotik(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var req deviceMikrotikConfigRequest
	_ = decodeJSON(w, r, &req)

	cfg, err := a.resolveMikrotikConfigForCall(r.Context(), p.TenantID, dev, req)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)
	start := time.Now()
	res, err := client.Resource(ctx)
	latencyMs := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         false,
			"host":       cfg.Host,
			"latency_ms": latencyMs,
			"error":      err.Error(),
			"hint":       routeros.ManualEnablement,
		})
		return
	}
	ident, _ := client.GetOne(ctx, "/system/identity")
	rb, _ := client.GetOne(ctx, "/system/routerboard")
	sys := parseMikrotikSystem(res, ident, rb)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"host":       cfg.Host,
		"latency_ms": latencyMs,
		"system":     sys,
	})
}

func (a *API) syncDeviceMikrotik(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var req deviceMikrotikConfigRequest
	_ = decodeJSON(w, r, &req)
	cfg, err := a.resolveMikrotikConfigForCall(r.Context(), p.TenantID, dev, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "not_configured", err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)
	res, err := client.Resource(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, "mikrotik_unreachable", err.Error())
		return
	}
	ident, _ := client.GetOne(ctx, "/system/identity")
	rb, _ := client.GetOne(ctx, "/system/routerboard")
	sys := parseMikrotikSystem(res, ident, rb)

	rawIfaces, _ := client.Get(ctx, "/interface")
	rawEth, _ := client.Get(ctx, "/interface/ethernet")
	ifaces := parseMikrotikInterfaces(rawIfaces, rawEth)

	vendor := "MikroTik"
	upd := store.UpdateDeviceInput{Vendor: &vendor}
	if sys.BoardName != "" {
		m := sys.BoardName
		upd.Model = &m
	} else if sys.Model != "" {
		m := sys.Model
		upd.Model = &m
	}
	if sys.Version != "" {
		osVal := "RouterOS " + sys.Version
		upd.OS = &osVal
	}
	if sys.Identity != "" {
		h := sys.Identity
		upd.Hostname = &h
	}
	updatedDev, _ := a.store.UpdateDevice(ctx, p.TenantID, dev.ID, upd)

	synced := 0
	for idx, it := range ifaces {
		if it.Name == "" {
			continue
		}
		status := "down"
		if it.Running && !it.Disabled {
			status = "up"
		}
		speedBps := parseMikrotikSpeedBps(it.Speed, it.Type)
		if _, err := a.store.UpsertInterface(ctx, p.TenantID, dev.ID, it.Name, idx+1, it.MAC, speedBps, status); err == nil {
			synced++
		}
	}

	// Store fresh system metrics directly from RouterOS and broadcast via WS.
	if a.monitor != nil {
		now := time.Now().UTC()
		samples := []protocol.Sample{
			{DeviceID: dev.ID, Metric: "cpu_percent", Value: sys.CPULoad, Unit: "percent", RecordedAt: now},
			{DeviceID: dev.ID, Metric: "mem_percent", Value: sys.MemPercent, Unit: "percent", RecordedAt: now},
		}
		if d, ok := parseRouterOSUptime(sys.Uptime); ok {
			samples = append(samples, protocol.Sample{DeviceID: dev.ID, Metric: "uptime_seconds", Value: d.Seconds(), Unit: "s", RecordedAt: now})
		}
		_, _ = a.monitor.RecordBatch(ctx, p.TenantID, "mikrotik_rest", samples)
	}

	_ = a.store.AddEvent(ctx, p.TenantID, &dev.ID, "mikrotik.synced", "info",
		fmt.Sprintf("Sincronizado MikroTik %s (%s): %d interfaces", nonEmpty(sys.Identity, dev.Name), sys.Version, synced), "mikrotik")

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"device":            updatedDev,
		"system":            sys,
		"interfaces_synced": synced,
	})
}

func (a *API) deviceMikrotikLive(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	cfg, _, err := a.loadDeviceMikrotikConfig(r.Context(), p.TenantID, dev)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, MikroTikLiveResponse{
			Configured: false,
			Connected:  false,
			FetchedAt:  time.Now().UTC(),
			Health:     []MikroTikHealthItem{},
			Interfaces: []MikroTikInterface{},
			Addresses:  []MikroTikAddress{},
			Routes:     []MikroTikRoute{},
			Neighbors:  []MikroTikNeighbor{},
			ARP:        []MikroTikARP{},
			DHCPLeases: []MikroTikDHCPLease{},
			IPsec:      []Tunnel{},
			WireGuard:  []MikroTikWGPeer{},
			PPPActive:  []MikroTikPPPSession{},
			Queues:     []MikroTikQueue{},
			Firewall:   MikroTikFirewallInfo{AddressLists: map[string]int{}},
			Logs:       []MikroTikLogEntry{},
		})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)
	resp := collectMikrotikLive(ctx, client, cfg.Host)

	// Record real CPU/RAM/uptime samples if connected so sparklines stay fresh.
	if resp.Connected && resp.System != nil && a.monitor != nil {
		now := time.Now().UTC()
		samples := []protocol.Sample{
			{DeviceID: dev.ID, Metric: "cpu_percent", Value: resp.System.CPULoad, Unit: "percent", RecordedAt: now},
			{DeviceID: dev.ID, Metric: "mem_percent", Value: resp.System.MemPercent, Unit: "percent", RecordedAt: now},
		}
		if d, ok := parseRouterOSUptime(resp.System.Uptime); ok {
			samples = append(samples, protocol.Sample{DeviceID: dev.ID, Metric: "uptime_seconds", Value: d.Seconds(), Unit: "s", RecordedAt: now})
		}
		_, _ = a.monitor.RecordBatch(ctx, p.TenantID, "mikrotik_rest", samples)
	}

	writeJSON(w, http.StatusOK, resp)
}

func (a *API) resolveMikrotikConfigForCall(ctx context.Context, tenantID string, dev *model.Device, req deviceMikrotikConfigRequest) (*mikrotikConfig, error) {
	saved, _, savedErr := a.loadDeviceMikrotikConfig(ctx, tenantID, dev)
	hasInline := strings.TrimSpace(req.Host) != "" || strings.TrimSpace(req.Username) != "" || req.Password != ""
	if !hasInline {
		if savedErr == nil && saved != nil {
			return saved, nil
		}
		return nil, errors.New("no hay configuración de MikroTik guardada para este dispositivo")
	}
	cfg := mikrotikConfig{
		Host:      strings.TrimSpace(req.Host),
		Port:      req.Port,
		Scheme:    strings.ToLower(strings.TrimSpace(req.Scheme)),
		Mode:      nonEmpty(req.Mode, "rest"),
		VerifyTLS: req.VerifyTLS,
		Username:  strings.TrimSpace(req.Username),
		Password:  req.Password,
		DeviceID:  dev.ID,
	}
	if cfg.Host == "" && saved != nil {
		cfg.Host = saved.Host
	}
	if cfg.Host == "" {
		cfg.Host = dev.PrimaryIP
	}
	if cfg.Username == "" && saved != nil {
		cfg.Username = saved.Username
	}
	if cfg.Password == "" && saved != nil {
		cfg.Password = saved.Password
	}
	if cfg.Scheme == "" {
		if saved != nil && saved.Scheme != "" {
			cfg.Scheme = saved.Scheme
		} else {
			cfg.Scheme = "https"
		}
	}
	if cfg.Port <= 0 {
		if saved != nil && saved.Port > 0 {
			cfg.Port = saved.Port
		} else if cfg.Scheme == "http" {
			cfg.Port = 80
		} else {
			cfg.Port = 443
		}
	}
	if cfg.Host == "" || cfg.Username == "" || cfg.Password == "" {
		return nil, errors.New("se requiere host, usuario y contraseña de MikroTik")
	}
	return &cfg, nil
}

// collectMikrotikLive queries a RouterOS 7 REST device concurrently across all
// operational sections, degrading gracefully when optional packages (WireGuard,
// IPsec, PPP, health sensors) are absent.
func collectMikrotikLive(ctx context.Context, client *routeros.Client, host string) MikroTikLiveResponse {
	out := MikroTikLiveResponse{
		Configured: true,
		Host:       host,
		FetchedAt:  time.Now().UTC(),
		Health:     []MikroTikHealthItem{},
		Interfaces: []MikroTikInterface{},
		Addresses:  []MikroTikAddress{},
		Routes:     []MikroTikRoute{},
		Neighbors:  []MikroTikNeighbor{},
		ARP:        []MikroTikARP{},
		DHCPLeases: []MikroTikDHCPLease{},
		IPsec:      []Tunnel{},
		WireGuard:  []MikroTikWGPeer{},
		PPPActive:  []MikroTikPPPSession{},
		Queues:     []MikroTikQueue{},
		Firewall:   MikroTikFirewallInfo{AddressLists: map[string]int{}},
		Logs:       []MikroTikLogEntry{},
	}

	start := time.Now()
	res, err := client.Resource(ctx)
	out.LatencyMs = float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.Connected = true

	var (
		ident     map[string]any
		rb        map[string]any
		healthRaw []map[string]any
		ifaceRaw  []map[string]any
		ethRaw    []map[string]any
		addrRaw   []map[string]any
		routeRaw  []map[string]any
		neighRaw  []map[string]any
		arpRaw    []map[string]any
		dhcpRaw   []map[string]any
		ipsecPeer []map[string]any
		ipsecAct  []map[string]any
		wgPeers   []map[string]any
		pppAct    []map[string]any
		fwFilter  []map[string]any
		fwNAT     []map[string]any
		fwMangle  []map[string]any
		fwAddrLst []map[string]any
		queuesRaw []map[string]any
		ctRaw     map[string]any
		logsRaw   []map[string]any
	)

	var wg sync.WaitGroup
	fetch := func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fn()
		}()
	}

	fetch(func() { ident, _ = client.GetOne(ctx, "/system/identity") })
	fetch(func() { rb, _ = client.GetOne(ctx, "/system/routerboard") })
	fetch(func() { healthRaw, _ = client.Get(ctx, "/system/health") })
	fetch(func() { ifaceRaw, _ = client.Get(ctx, "/interface") })
	fetch(func() { ethRaw, _ = client.Get(ctx, "/interface/ethernet") })
	fetch(func() { addrRaw, _ = client.Get(ctx, "/ip/address") })
	fetch(func() { routeRaw, _ = client.Get(ctx, "/ip/route") })
	fetch(func() { neighRaw, _ = client.Get(ctx, "/ip/neighbor") })
	fetch(func() { arpRaw, _ = client.Get(ctx, "/ip/arp") })
	fetch(func() { dhcpRaw, _ = client.Get(ctx, "/ip/dhcp-server/lease") })
	fetch(func() { ipsecPeer, _ = client.Get(ctx, "/ip/ipsec/peer") })
	fetch(func() { ipsecAct, _ = client.Get(ctx, "/ip/ipsec/active") })
	fetch(func() { wgPeers, _ = client.Get(ctx, "/interface/wireguard/peers") })
	fetch(func() { pppAct, _ = client.Get(ctx, "/ppp/active") })
	fetch(func() { fwFilter, _ = client.Get(ctx, "/ip/firewall/filter") })
	fetch(func() { fwNAT, _ = client.Get(ctx, "/ip/firewall/nat") })
	fetch(func() { fwMangle, _ = client.Get(ctx, "/ip/firewall/mangle") })
	fetch(func() { fwAddrLst, _ = client.Get(ctx, "/ip/firewall/address-list") })
	fetch(func() { queuesRaw, _ = client.Get(ctx, "/queue/simple") })
	fetch(func() { ctRaw, _ = client.GetOne(ctx, "/ip/firewall/connection/tracking") })
	fetch(func() { logsRaw, _ = client.Get(ctx, "/log") })
	wg.Wait()

	out.System = parseMikrotikSystem(res, ident, rb)

	for _, row := range healthRaw {
		name := stringField(row, "name")
		val := stringField(row, "value")
		if name != "" && val != "" {
			out.Health = append(out.Health, MikroTikHealthItem{
				Name: name, Value: val, Type: stringField(row, "type"),
			})
		}
	}

	out.Interfaces = parseMikrotikInterfaces(ifaceRaw, ethRaw)

	for _, row := range addrRaw {
		out.Addresses = append(out.Addresses, MikroTikAddress{
			ID:        stringField(row, ".id", "id"),
			Address:   stringField(row, "address"),
			Network:   stringField(row, "network"),
			Interface: stringField(row, "interface", "actual-interface"),
			Dynamic:   boolField(row, "dynamic"),
			Disabled:  boolField(row, "disabled"),
			Comment:   stringField(row, "comment"),
		})
	}

	for i, row := range routeRaw {
		if i >= 120 {
			break
		}
		out.Routes = append(out.Routes, MikroTikRoute{
			ID:       stringField(row, ".id", "id"),
			Dst:      stringField(row, "dst-address"),
			Gateway:  stringField(row, "gateway", "immediate-gw"),
			Distance: stringField(row, "distance"),
			Scope:    stringField(row, "scope"),
			Active:   boolField(row, "active"),
			Dynamic:  boolField(row, "dynamic"),
			Disabled: boolField(row, "disabled"),
			Comment:  stringField(row, "comment"),
		})
	}

	for _, row := range neighRaw {
		out.Neighbors = append(out.Neighbors, MikroTikNeighbor{
			Identity:  stringField(row, "identity"),
			Address:   stringField(row, "address", "address4", "address6"),
			MAC:       stringField(row, "mac-address"),
			Interface: stringField(row, "interface", "interface-name"),
			Platform:  stringField(row, "platform"),
			Board:     stringField(row, "board"),
			Version:   stringField(row, "version"),
			Uptime:    stringField(row, "uptime"),
		})
	}

	for i, row := range arpRaw {
		if i >= 150 {
			break
		}
		out.ARP = append(out.ARP, MikroTikARP{
			Address:   stringField(row, "address"),
			MAC:       stringField(row, "mac-address"),
			Interface: stringField(row, "interface"),
			Status:    stringField(row, "status"),
			Dynamic:   boolField(row, "dynamic"),
			Complete:  boolField(row, "complete"),
			Comment:   stringField(row, "comment"),
		})
	}

	for i, row := range dhcpRaw {
		if i >= 150 {
			break
		}
		out.DHCPLeases = append(out.DHCPLeases, MikroTikDHCPLease{
			Address:      stringField(row, "address", "active-address"),
			MAC:          stringField(row, "mac-address", "active-mac-address"),
			HostName:     stringField(row, "host-name"),
			Server:       stringField(row, "server", "active-server"),
			Status:       stringField(row, "status"),
			ExpiresAfter: stringField(row, "expires-after"),
			Dynamic:      boolField(row, "dynamic"),
			Comment:      stringField(row, "comment"),
		})
	}

	now := time.Now().UTC()
	for _, peer := range ipsecPeer {
		tun := Tunnel{
			ID:       stringField(peer, ".id", "id"),
			Name:     tunnelName(peer),
			Remote:   stringField(peer, "address", "current-peer"),
			Local:    stringField(peer, "local-address"),
			Mode:     stringField(peer, "exchange-mode"),
			Disabled: boolField(peer, "disabled"),
			Source:   "mikrotik",
		}
		if tun.ID == "" {
			continue
		}
		for _, act := range ipsecAct {
			if !matchesActive(tun, act) {
				continue
			}
			tun.Active = true
			tun.Uptime = stringField(act, "uptime")
			if d, ok := parseRouterOSUptime(tun.Uptime); ok {
				since := now.Add(-d)
				tun.ConnectedSince = &since
			}
			break
		}
		out.IPsec = append(out.IPsec, tun)
	}

	for _, row := range wgPeers {
		endpoint := stringField(row, "current-endpoint-address", "endpoint-address")
		if port := stringField(row, "current-endpoint-port", "endpoint-port"); endpoint != "" && port != "" && port != "0" {
			endpoint = endpoint + ":" + port
		}
		out.WireGuard = append(out.WireGuard, MikroTikWGPeer{
			Interface:     stringField(row, "interface"),
			Name:          stringField(row, "name", "comment"),
			PublicKey:     stringField(row, "public-key"),
			Endpoint:      endpoint,
			AllowedAddr:   stringField(row, "allowed-address"),
			LastHandshake: stringField(row, "last-handshake"),
			RxBytes:       int64Field(row, "rx"),
			TxBytes:       int64Field(row, "tx"),
			Disabled:      boolField(row, "disabled"),
			Comment:       stringField(row, "comment"),
		})
	}

	for _, row := range pppAct {
		out.PPPActive = append(out.PPPActive, MikroTikPPPSession{
			Name:      stringField(row, "name"),
			Service:   stringField(row, "service"),
			CallerID:  stringField(row, "caller-id"),
			Address:   stringField(row, "address"),
			Uptime:    stringField(row, "uptime"),
			Encoding:  stringField(row, "encoding"),
			SessionID: stringField(row, "session-id"),
		})
	}

	out.Firewall.FilterCount = len(fwFilter)
	out.Firewall.NATCount = len(fwNAT)
	out.Firewall.MangleCount = len(fwMangle)
	out.Firewall.AddressListTotal = len(fwAddrLst)
	for _, row := range fwAddrLst {
		listName := stringField(row, "list")
		if listName != "" {
			out.Firewall.AddressLists[listName]++
		}
	}

	for i, row := range queuesRaw {
		if i >= 120 {
			break
		}
		out.Queues = append(out.Queues, MikroTikQueue{
			ID:       stringField(row, ".id", "id"),
			Name:     stringField(row, "name"),
			Target:   stringField(row, "target"),
			MaxLimit: stringField(row, "max-limit"),
			Rate:     stringField(row, "rate"),
			Bytes:    stringField(row, "bytes"),
			Disabled: boolField(row, "disabled"),
			Comment:  stringField(row, "comment"),
		})
	}
	if ctRaw != nil {
		out.Conntrack = &MikroTikConntrack{
			Enabled:      stringField(ctRaw, "enabled", "active-ipv4"),
			TotalEntries: int64Field(ctRaw, "total-entries"),
			MaxEntries:   int64Field(ctRaw, "max-entries"),
		}
	}

	// Keep the latest 40 log entries (newest first).
	startIdx := 0
	if len(logsRaw) > 40 {
		startIdx = len(logsRaw) - 40
	}
	for i := len(logsRaw) - 1; i >= startIdx; i-- {
		row := logsRaw[i]
		out.Logs = append(out.Logs, MikroTikLogEntry{
			Time:    stringField(row, "time"),
			Topics:  stringField(row, "topics"),
			Message: stringField(row, "message"),
		})
	}

	return out
}

func parseMikrotikSystem(res, ident, rb map[string]any) *MikroTikSystemInfo {
	totalMem := int64Field(res, "total-memory")
	freeMem := int64Field(res, "free-memory")
	var memPct float64
	if totalMem > 0 {
		memPct = float64(totalMem-freeMem) * 100.0 / float64(totalMem)
	}
	totalHDD := int64Field(res, "total-hdd-space")
	freeHDD := int64Field(res, "free-hdd-space")
	var hddPct float64
	if totalHDD > 0 {
		hddPct = float64(totalHDD-freeHDD) * 100.0 / float64(totalHDD)
	}
	return &MikroTikSystemInfo{
		Identity:     stringField(ident, "name"),
		BoardName:    stringField(res, "board-name"),
		Model:        stringField(rb, "model"),
		Version:      stringField(res, "version"),
		Architecture: stringField(res, "architecture-name"),
		Firmware:     stringField(rb, "current-firmware", "upgrade-firmware"),
		SerialNumber: stringField(rb, "serial-number"),
		Platform:     stringField(res, "platform"),
		Uptime:       stringField(res, "uptime"),
		CPULoad:      floatField(res, "cpu-load"),
		CPUCount:     int(int64Field(res, "cpu-count")),
		CPUFreqMHz:   int(int64Field(res, "cpu-frequency")),
		CPUModel:     stringField(res, "cpu"),
		TotalMem:     totalMem,
		FreeMem:      freeMem,
		MemPercent:   memPct,
		TotalHDD:     totalHDD,
		FreeHDD:      freeHDD,
		HDDPercent:   hddPct,
	}
}

func parseMikrotikInterfaces(rawIfaces, rawEth []map[string]any) []MikroTikInterface {
	ethSpeed := map[string]string{}
	for _, e := range rawEth {
		name := stringField(e, "name")
		if name != "" {
			if spd := stringField(e, "speed"); spd != "" {
				ethSpeed[name] = spd
			}
		}
	}
	out := make([]MikroTikInterface, 0, len(rawIfaces))
	for _, row := range rawIfaces {
		name := stringField(row, "name")
		speed := ethSpeed[name]
		if speed == "" {
			speed = stringField(row, "speed")
		}
		out = append(out, MikroTikInterface{
			ID:         stringField(row, ".id", "id"),
			Name:       name,
			Type:       stringField(row, "type"),
			MAC:        stringField(row, "mac-address"),
			MTU:        stringField(row, "actual-mtu", "mtu"),
			Speed:      speed,
			Running:    boolField(row, "running"),
			Disabled:   boolField(row, "disabled"),
			Slave:      boolField(row, "slave"),
			RxByte:     int64Field(row, "rx-byte"),
			TxByte:     int64Field(row, "tx-byte"),
			RxPacket:   int64Field(row, "rx-packet"),
			TxPacket:   int64Field(row, "tx-packet"),
			RxError:    int64Field(row, "rx-error"),
			TxError:    int64Field(row, "tx-error"),
			LinkDowns:  int64Field(row, "link-downs"),
			LastLinkUp: stringField(row, "last-link-up-time"),
			Comment:    stringField(row, "comment"),
		})
	}
	return out
}

func parseMikrotikSpeedBps(speed, ifType string) int64 {
	s := strings.ToLower(strings.TrimSpace(speed))
	switch {
	case strings.Contains(s, "100g"):
		return 100_000_000_000
	case strings.Contains(s, "40g"):
		return 40_000_000_000
	case strings.Contains(s, "25g"):
		return 25_000_000_000
	case strings.Contains(s, "10g"):
		return 10_000_000_000
	case strings.Contains(s, "2.5g"):
		return 2_500_000_000
	case strings.Contains(s, "1g") || strings.Contains(s, "1000m"):
		return 1_000_000_000
	case strings.Contains(s, "100m"):
		return 100_000_000
	case strings.Contains(s, "10m"):
		return 10_000_000
	}
	if strings.Contains(strings.ToLower(ifType), "ether") {
		return 1_000_000_000
	}
	return 0
}

func int64Field(row map[string]any, keys ...string) int64 {
	s := stringField(row, keys...)
	if s == "" {
		return 0
	}
	if v, err := strconv.ParseInt(s, 10, 64); err == nil {
		return v
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return int64(f)
	}
	return 0
}

func floatField(row map[string]any, keys ...string) float64 {
	s := stringField(row, keys...)
	if s == "" {
		return 0
	}
	f, _ := strconv.ParseFloat(s, 64)
	return f
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return v
	}
	return fallback
}

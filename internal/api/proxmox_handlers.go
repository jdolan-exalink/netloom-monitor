package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/proxmox"
	"github.com/monitorloom/monitorloom/internal/store"
)

const deviceProxmoxCredKind = "proxmox_device"

func deviceProxmoxCredName(deviceID string) string {
	return "proxmox_device:" + deviceID
}

// In-memory rate cache to turn cumulative Proxmox netin/netout bytes into real
// live RX/TX bps between polls (with RRD fallback on the very first poll).
type proxmoxNetCounter struct {
	netIn  int64
	netOut int64
	at     time.Time
}

var (
	pveNetMu       sync.Mutex
	pveNetCounters = map[string]proxmoxNetCounter{}
)

func computeProxmoxNetRate(key string, netIn, netOut int64, now time.Time) (rxBps, txBps float64, ok bool) {
	pveNetMu.Lock()
	defer pveNetMu.Unlock()
	prev, exists := pveNetCounters[key]
	pveNetCounters[key] = proxmoxNetCounter{netIn: netIn, netOut: netOut, at: now}
	if !exists {
		return 0, 0, false
	}
	dt := now.Sub(prev.at).Seconds()
	if dt < 1 || dt > 600 {
		return 0, 0, false
	}
	if netIn >= prev.netIn && netOut >= prev.netOut {
		rxBps = math.Round((float64(netIn-prev.netIn)*8.0/dt)*10) / 10
		txBps = math.Round((float64(netOut-prev.netOut)*8.0/dt)*10) / 10
		return rxBps, txBps, true
	}
	return 0, 0, false
}

type deviceProxmoxConfigResponse struct {
	Configured bool   `json:"configured"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	VerifyTLS  bool   `json:"verify_tls"`
	AuthType   string `json:"auth_type"`
	TokenID    string `json:"token_id"`
	Username   string `json:"username"`
	Node       string `json:"node"`
	HasSecret  bool   `json:"has_secret"`
}

type deviceProxmoxConfigRequest struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	VerifyTLS   bool   `json:"verify_tls"`
	AuthType    string `json:"auth_type"`
	TokenID     string `json:"token_id"`
	TokenSecret string `json:"token_secret"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	Node        string `json:"node"`
}

type ProxmoxClusterNode struct {
	Name   string `json:"name"`
	IP     string `json:"ip,omitempty"`
	Online bool   `json:"online"`
	Local  bool   `json:"local"`
	NodeID int    `json:"nodeid,omitempty"`
}

type ProxmoxClusterInfo struct {
	IsCluster  bool                 `json:"is_cluster"`
	Name       string               `json:"name,omitempty"`
	Quorate    bool                 `json:"quorate"`
	TotalNodes int                  `json:"total_nodes"`
	LocalNode  string               `json:"local_node,omitempty"`
	Nodes      []ProxmoxClusterNode `json:"nodes"`
}

type ProxmoxNodeInfo struct {
	Node       string   `json:"node"`
	IP         string   `json:"ip,omitempty"`
	Local      bool     `json:"local,omitempty"`
	Status     string   `json:"status"`
	Version    string   `json:"version"`
	Kernel     string   `json:"kernel"`
	CPUModel   string   `json:"cpu_model"`
	CPUCores   int      `json:"cpu_cores"`
	CPUPercent float64  `json:"cpu_percent"`
	MemUsed    int64    `json:"mem_used"`
	MemTotal   int64    `json:"mem_total"`
	MemPercent float64  `json:"mem_percent"`
	DiskUsed   int64    `json:"disk_used"`
	DiskTotal  int64    `json:"disk_total"`
	DiskPct    float64  `json:"disk_percent"`
	Uptime     int64    `json:"uptime"`
	LoadAvg    []string `json:"load_avg"`
}

type ProxmoxGuest struct {
	VMID       int     `json:"vmid"`
	Node       string  `json:"node"`
	Kind       string  `json:"kind"` // "qemu" or "lxc"
	Name       string  `json:"name"`
	Status     string  `json:"status"`
	CPUPercent float64 `json:"cpu_percent"`
	CPUs       int     `json:"cpus"`
	MemUsed    int64   `json:"mem_used"`
	MemTotal   int64   `json:"mem_total"`
	MemPercent float64 `json:"mem_percent"`
	DiskUsed   int64   `json:"disk_used"`
	DiskTotal  int64   `json:"disk_total"`
	NetIn      int64   `json:"net_in"`
	NetOut     int64   `json:"net_out"`
	NetRxBps   float64 `json:"net_rx_bps"`
	NetTxBps   float64 `json:"net_tx_bps"`
	Uptime     int64   `json:"uptime"`
	Tags       string  `json:"tags,omitempty"`
	IP         string  `json:"ip,omitempty"`
	MAC        string  `json:"mac,omitempty"`
	OSType     string  `json:"os_type,omitempty"`
	Template   bool    `json:"template,omitempty"`
}

type ProxmoxStorage struct {
	Node    string  `json:"node"`
	Storage string  `json:"storage"`
	Type    string  `json:"type"`
	Content string  `json:"content"`
	Active  bool    `json:"active"`
	Used    int64   `json:"used"`
	Total   int64   `json:"total"`
	UsedPct float64 `json:"used_percent"`
}

type ProxmoxSwitchUplink struct {
	ProxmoxIface      string `json:"proxmox_iface"`
	SwitchDeviceID    string `json:"switch_device_id"`
	SwitchName        string `json:"switch_name,omitempty"`
	SwitchInterfaceID string `json:"switch_interface_id,omitempty"`
	SwitchPortName    string `json:"switch_port_name,omitempty"`
	MAC               string `json:"mac,omitempty"`
	VLAN              int    `json:"vlan,omitempty"`
	Source            string `json:"source,omitempty"`
}

type ProxmoxNetwork struct {
	Node            string               `json:"node"`
	Iface           string               `json:"iface"`
	Type            string               `json:"type"`
	Active          bool                 `json:"active"`
	EffectiveStatus string               `json:"effective_status"` // "up", "down", "degraded", "ignored"
	UnderlyingDown  bool                 `json:"underlying_down,omitempty"`
	StatusDetail    string               `json:"status_detail,omitempty"`
	Address         string               `json:"address,omitempty"`
	CIDR            string               `json:"cidr,omitempty"`
	Gateway         string               `json:"gateway,omitempty"`
	Ports           string               `json:"ports,omitempty"`
	MemberPorts     []string             `json:"member_ports,omitempty"`
	BridgeMaster    string               `json:"bridge_master,omitempty"`
	Monitored       bool                 `json:"monitored"`
	Comments        string               `json:"comments,omitempty"`
	Uplink          *ProxmoxSwitchUplink `json:"uplink,omitempty"`
}

type ProxmoxTask struct {
	UPID      string `json:"upid"`
	Node      string `json:"node"`
	Type      string `json:"type"`
	Status    string `json:"status"`
	User      string `json:"user"`
	StartTime int64  `json:"start_time"`
	EndTime   int64  `json:"end_time"`
}

type ProxmoxNetworkSettings struct {
	IgnoreBridgeSlaves bool                           `json:"ignore_bridge_slaves"`
	DisabledInterfaces []string                       `json:"disabled_interfaces"`
	SwitchUplinks      map[string]ProxmoxSwitchUplink `json:"switch_uplinks"`
}

type ProxmoxLiveResponse struct {
	Configured      bool                   `json:"configured"`
	Connected       bool                   `json:"connected"`
	Host            string                 `json:"host,omitempty"`
	Version         string                 `json:"version,omitempty"`
	LatencyMs       float64                `json:"latency_ms,omitempty"`
	Error           string                 `json:"error,omitempty"`
	FetchedAt       time.Time              `json:"fetched_at"`
	Cluster         ProxmoxClusterInfo     `json:"cluster"`
	LocalNode       string                 `json:"local_node,omitempty"`
	NetworkSettings ProxmoxNetworkSettings `json:"network_settings"`
	Nodes           []ProxmoxNodeInfo      `json:"nodes"`
	VMs             []ProxmoxGuest         `json:"vms"`
	LXCs            []ProxmoxGuest         `json:"lxcs"`
	Storages        []ProxmoxStorage       `json:"storages"`
	Networks        []ProxmoxNetwork       `json:"networks"`
	Tasks           []ProxmoxTask          `json:"tasks"`
}

func readProxmoxNetworkSettings(rawCfg json.RawMessage) ProxmoxNetworkSettings {
	// Default: ignore physical slave NICs already enslaved inside a bridge so
	// link-down alerts roll up cleanly onto the bridge (vmbr0) itself.
	out := ProxmoxNetworkSettings{
		IgnoreBridgeSlaves: true,
		DisabledInterfaces: []string{},
		SwitchUplinks:      map[string]ProxmoxSwitchUplink{},
	}
	if len(rawCfg) == 0 {
		return out
	}
	var m map[string]any
	if err := json.Unmarshal(rawCfg, &m); err != nil || m == nil {
		return out
	}
	if v, ok := m["ignore_bridge_slaves"].(bool); ok {
		out.IgnoreBridgeSlaves = v
	}
	if arr, ok := m["disabled_interfaces"].([]any); ok {
		for _, item := range arr {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out.DisabledInterfaces = append(out.DisabledInterfaces, strings.TrimSpace(s))
			}
		}
	}
	if rawUp, ok := m["switch_uplinks"]; ok && rawUp != nil {
		if b, err := json.Marshal(rawUp); err == nil {
			var parsed map[string]ProxmoxSwitchUplink
			if err := json.Unmarshal(b, &parsed); err == nil && parsed != nil {
				out.SwitchUplinks = parsed
			}
		}
	}
	return out
}

func (a *API) loadDeviceProxmoxConfig(ctx context.Context, tenantID, deviceID string) (*proxmox.Config, error) {
	if a.sealer == nil {
		return nil, store.ErrNotFound
	}
	creds, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	wantName := deviceProxmoxCredName(deviceID)
	for _, cred := range creds {
		if cred.Kind == deviceProxmoxCredKind && cred.Name == wantName {
			ct, nonce, err := a.store.CredentialSecret(ctx, tenantID, cred.ID)
			if err != nil {
				return nil, err
			}
			plain, err := a.sealer.Open(ct, nonce)
			if err != nil {
				return nil, err
			}
			var cfg proxmox.Config
			if err := json.Unmarshal(plain, &cfg); err != nil {
				return nil, err
			}
			return &cfg, nil
		}
	}
	return nil, store.ErrNotFound
}

func (a *API) storeDeviceProxmoxConfig(ctx context.Context, tenantID, deviceID string, cfg proxmox.Config) (*store.Credential, error) {
	if a.sealer == nil {
		return nil, errors.New("encryption unavailable")
	}
	plain, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	ct, nonce, err := a.sealer.Seal(plain)
	if err != nil {
		return nil, err
	}
	name := deviceProxmoxCredName(deviceID)
	existing, err := a.store.Credentials(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	for _, cred := range existing {
		if cred.Kind == deviceProxmoxCredKind && cred.Name == name {
			if _, err := a.store.DeleteCredential(ctx, tenantID, cred.ID); err != nil {
				return nil, err
			}
		}
	}
	return a.store.CreateCredential(ctx, tenantID, nil, name, deviceProxmoxCredKind, ct, nonce, 1)
}

func (a *API) getDeviceProxmoxConfig(w http.ResponseWriter, r *http.Request) {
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
	cfg, err := a.loadDeviceProxmoxConfig(r.Context(), p.TenantID, dev.ID)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, deviceProxmoxConfigResponse{
			Configured: false,
			Host:       dev.PrimaryIP,
			Port:       8006,
			VerifyTLS:  false,
			AuthType:   "token",
			Username:   "root@pam",
		})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	port := cfg.Port
	if port <= 0 {
		port = 8006
	}
	writeJSON(w, http.StatusOK, deviceProxmoxConfigResponse{
		Configured: true,
		Host:       cfg.Host,
		Port:       port,
		VerifyTLS:  cfg.VerifyTLS,
		AuthType:   nonEmpty(cfg.AuthType, "token"),
		TokenID:    cfg.TokenID,
		Username:   cfg.Username,
		Node:       cfg.Node,
		HasSecret:  cfg.TokenSecret != "" || cfg.Password != "",
	})
}

func (a *API) saveDeviceProxmoxConfig(w http.ResponseWriter, r *http.Request) {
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
	var req deviceProxmoxConfigRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	prev, _ := a.loadDeviceProxmoxConfig(r.Context(), p.TenantID, dev.ID)

	cfg := proxmox.Config{
		Host:        nonEmpty(strings.TrimSpace(req.Host), dev.PrimaryIP),
		Port:        req.Port,
		VerifyTLS:   req.VerifyTLS,
		AuthType:    nonEmpty(strings.ToLower(strings.TrimSpace(req.AuthType)), "token"),
		TokenID:     strings.TrimSpace(req.TokenID),
		TokenSecret: strings.TrimSpace(req.TokenSecret),
		Username:    strings.TrimSpace(req.Username),
		Password:    req.Password,
		Node:        strings.TrimSpace(req.Node),
	}
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = 8006
	}
	if prev != nil {
		if cfg.AuthType == "token" && cfg.TokenSecret == "" {
			cfg.TokenSecret = prev.TokenSecret
		}
		if cfg.AuthType == "password" && cfg.Password == "" {
			cfg.Password = prev.Password
		}
	}
	if cfg.Host == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "host is required")
		return
	}
	if cfg.AuthType == "token" && (cfg.TokenID == "" || cfg.TokenSecret == "") {
		writeError(w, http.StatusBadRequest, "validation_error", "token_id and token_secret are required for token auth")
		return
	}
	if cfg.AuthType == "password" && (cfg.Username == "" || cfg.Password == "") {
		writeError(w, http.StatusBadRequest, "validation_error", "username and password are required for password auth")
		return
	}

	if _, err := a.storeDeviceProxmoxConfig(r.Context(), p.TenantID, dev.ID, cfg); err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "proxmox.config_saved", "device", dev.ID, map[string]any{
		"host": cfg.Host, "port": cfg.Port, "auth_type": cfg.AuthType, "node": cfg.Node,
	}, clientIP(r))
	writeJSON(w, http.StatusOK, deviceProxmoxConfigResponse{
		Configured: true,
		Host:       cfg.Host,
		Port:       cfg.Port,
		VerifyTLS:  cfg.VerifyTLS,
		AuthType:   cfg.AuthType,
		TokenID:    cfg.TokenID,
		Username:   cfg.Username,
		Node:       cfg.Node,
		HasSecret:  true,
	})
}

func (a *API) deleteDeviceProxmoxConfig(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	creds, err := a.store.Credentials(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	wantName := deviceProxmoxCredName(id)
	deleted := false
	for _, cred := range creds {
		if cred.Kind == deviceProxmoxCredKind && cred.Name == wantName {
			if _, err := a.store.DeleteCredential(r.Context(), p.TenantID, cred.ID); err != nil {
				a.handleStoreError(w, err)
				return
			}
			deleted = true
		}
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "proxmox.config_deleted", "device", id, map[string]any{"deleted": deleted}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (a *API) resolveProxmoxConfig(ctx context.Context, tenantID string, dev *model.Device, req deviceProxmoxConfigRequest) (*proxmox.Config, error) {
	stored, _ := a.loadDeviceProxmoxConfig(ctx, tenantID, dev.ID)
	cfg := proxmox.Config{
		Host:      nonEmpty(strings.TrimSpace(req.Host), dev.PrimaryIP),
		Port:      req.Port,
		VerifyTLS: req.VerifyTLS,
		AuthType:  strings.ToLower(strings.TrimSpace(req.AuthType)),
		TokenID:   strings.TrimSpace(req.TokenID),
		Username:  strings.TrimSpace(req.Username),
		Node:      strings.TrimSpace(req.Node),
	}
	if stored != nil {
		if strings.TrimSpace(req.Host) == "" {
			cfg.Host = stored.Host
		}
		if cfg.Port <= 0 {
			cfg.Port = stored.Port
		}
		if cfg.AuthType == "" {
			cfg.AuthType = stored.AuthType
		}
		if cfg.TokenID == "" {
			cfg.TokenID = stored.TokenID
		}
		if strings.TrimSpace(req.TokenSecret) != "" {
			cfg.TokenSecret = strings.TrimSpace(req.TokenSecret)
		} else {
			cfg.TokenSecret = stored.TokenSecret
		}
		if cfg.Username == "" {
			cfg.Username = stored.Username
		}
		if req.Password != "" {
			cfg.Password = req.Password
		} else {
			cfg.Password = stored.Password
		}
		if cfg.Node == "" {
			cfg.Node = stored.Node
		}
	} else {
		cfg.TokenSecret = strings.TrimSpace(req.TokenSecret)
		cfg.Password = req.Password
	}
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = 8006
	}
	if cfg.AuthType == "" {
		cfg.AuthType = "token"
	}
	if cfg.Host == "" {
		return nil, errors.New("proxmox host is required")
	}
	if cfg.AuthType == "token" && (cfg.TokenID == "" || cfg.TokenSecret == "") {
		return nil, errors.New("proxmox API token not configured")
	}
	if cfg.AuthType == "password" && (cfg.Username == "" || cfg.Password == "") {
		return nil, errors.New("proxmox username/password not configured")
	}
	return &cfg, nil
}

func (a *API) testDeviceProxmox(w http.ResponseWriter, r *http.Request) {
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
	var req deviceProxmoxConfigRequest
	_ = decodeJSON(w, r, &req)
	cfg, err := a.resolveProxmoxConfig(r.Context(), p.TenantID, dev, req)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	client := proxmox.New(*cfg)
	start := time.Now()
	ver, err := client.Version(ctx)
	latencyMs := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": false, "host": cfg.Host, "latency_ms": latencyMs, "error": err.Error(),
		})
		return
	}
	cluster := detectProxmoxCluster(ctx, client, cfg.Host)
	nodes, _ := client.GetList(ctx, "/nodes")
	nodeNames := make([]string, 0, len(nodes))
	for _, n := range nodes {
		if nm := stringField(n, "node"); nm != "" {
			nodeNames = append(nodeNames, nm)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"host":         cfg.Host,
		"latency_ms":   latencyMs,
		"version":      stringField(ver, "version"),
		"release":      stringField(ver, "release"),
		"nodes":        nodeNames,
		"cluster_name": cluster.Name,
		"local_node":   cluster.LocalNode,
	})
}

func (a *API) deviceProxmoxLive(w http.ResponseWriter, r *http.Request) {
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
	netSettings := readProxmoxNetworkSettings(dev.Config)
	cfg, err := a.loadDeviceProxmoxConfig(r.Context(), p.TenantID, dev.ID)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, ProxmoxLiveResponse{
			Configured:      false,
			Connected:       false,
			FetchedAt:       time.Now().UTC(),
			NetworkSettings: netSettings,
			Cluster:         ProxmoxClusterInfo{Nodes: []ProxmoxClusterNode{}},
			Nodes:           []ProxmoxNodeInfo{},
			VMs:             []ProxmoxGuest{},
			LXCs:            []ProxmoxGuest{},
			Storages:        []ProxmoxStorage{},
			Networks:        []ProxmoxNetwork{},
			Tasks:           []ProxmoxTask{},
		})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 16*time.Second)
	defer cancel()
	client := proxmox.New(*cfg)
	resp := collectProxmoxLive(ctx, client, *cfg, netSettings)

	// Record real CPU/RAM/uptime telemetry for the matching Proxmox node.
	if resp.Connected && len(resp.Nodes) > 0 && a.monitor != nil {
		nodeInfo := pickLocalNodeInfo(resp, dev, cfg.Node)
		if nodeInfo != nil {
			now := time.Now().UTC()
			samples := []protocol.Sample{
				{DeviceID: dev.ID, Metric: "cpu_percent", Value: nodeInfo.CPUPercent, Unit: "percent", RecordedAt: now},
				{DeviceID: dev.ID, Metric: "mem_percent", Value: nodeInfo.MemPercent, Unit: "percent", RecordedAt: now},
			}
			if nodeInfo.Uptime > 0 {
				samples = append(samples, protocol.Sample{DeviceID: dev.ID, Metric: "uptime_seconds", Value: float64(nodeInfo.Uptime), Unit: "s", RecordedAt: now})
			}
			_, _ = a.monitor.RecordBatch(ctx, p.TenantID, "proxmox_api", samples)
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func pickLocalNodeInfo(live ProxmoxLiveResponse, dev *model.Device, cfgNode string) *ProxmoxNodeInfo {
	if len(live.Nodes) == 0 {
		return nil
	}
	if cfgNode != "" {
		for i := range live.Nodes {
			if strings.EqualFold(live.Nodes[i].Node, cfgNode) {
				return &live.Nodes[i]
			}
		}
	}
	if live.LocalNode != "" {
		for i := range live.Nodes {
			if strings.EqualFold(live.Nodes[i].Node, live.LocalNode) {
				return &live.Nodes[i]
			}
		}
	}
	if dev != nil {
		for i := range live.Nodes {
			if dev.PrimaryIP != "" && live.Nodes[i].IP == dev.PrimaryIP {
				return &live.Nodes[i]
			}
		}
		for i := range live.Nodes {
			if strings.EqualFold(live.Nodes[i].Node, dev.Name) || strings.EqualFold(live.Nodes[i].Node, dev.Hostname) {
				return &live.Nodes[i]
			}
		}
	}
	return &live.Nodes[0]
}

func (a *API) syncDeviceProxmox(w http.ResponseWriter, r *http.Request) {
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
	var req struct {
		deviceProxmoxConfigRequest
		ImportGuests bool   `json:"import_guests"`
		SyncMode     string `json:"sync_mode"` // "cluster" (all cluster nodes + per-node VMs) or "node" (only this node)
		MapID        string `json:"map_id"`
	}
	_ = decodeJSON(w, r, &req)
	cfg, err := a.resolveProxmoxConfig(r.Context(), p.TenantID, dev, req.deviceProxmoxConfigRequest)
	if err != nil {
		writeError(w, http.StatusBadRequest, "not_configured", err.Error())
		return
	}

	netSettings := readProxmoxNetworkSettings(dev.Config)
	ctx, cancel := context.WithTimeout(r.Context(), 28*time.Second)
	defer cancel()

	// Determine requested sync mode first: if syncing the full cluster, clear Node filter on the
	// fetch config so all cluster nodes (even when triggered from a node-scoped credential) are fetched!
	syncMode := strings.ToLower(strings.TrimSpace(req.SyncMode))
	fetchCfg := *cfg
	if syncMode == "cluster" || syncMode == "" {
		fetchCfg.Node = ""
	}
	client := proxmox.New(fetchCfg)
	live := collectProxmoxLive(ctx, client, fetchCfg, netSettings)
	if !live.Connected {
		writeError(w, http.StatusBadGateway, "proxmox_unreachable", live.Error)
		return
	}

	if syncMode == "" {
		if live.Cluster.IsCluster {
			syncMode = "cluster"
		} else {
			syncMode = "node"
		}
	}

	localNode := pickLocalNodeInfo(live, dev, cfg.Node)
	localNodeName := ""
	if localNode != nil {
		localNodeName = localNode.Node
	}

	existingDevs, _ := a.store.Devices(ctx, p.TenantID, store.DeviceFilter{SiteID: dev.SiteID})
	byID := map[string]model.Device{}
	byName := map[string]model.Device{}
	byIP := map[string]model.Device{}
	byVMID := map[int]model.Device{}
	for _, d := range existingDevs {
		byID[d.ID] = d
		byName[strings.ToLower(strings.TrimSpace(d.Name))] = d
		if d.Hostname != "" {
			byName[strings.ToLower(strings.TrimSpace(d.Hostname))] = d
		}
		if d.PrimaryIP != "" {
			byIP[strings.ToLower(strings.TrimSpace(d.PrimaryIP))] = d
		}
		if vmid := deviceProxmoxVMID(d.Config); vmid > 0 {
			byVMID[vmid] = d
		}
	}

	// Load map once if a map_id was supplied.
	var mapView *model.MapView
	elemByDevID := map[string]model.MapElement{}
	if req.MapID != "" && isUUID(req.MapID) {
		if mv, err := a.store.LoadMap(ctx, p.TenantID, req.MapID); err == nil {
			mapView = mv
			for _, el := range mv.Elements {
				if el.Kind == "device" && el.DeviceID != nil {
					elemByDevID[*el.DeviceID] = el
				}
			}
		}
	}

	// 1. Resolve/create inventory device for every Proxmox node participating in this sync.
	nodeDevices := map[string]*model.Device{} // lowercase nodeName -> *model.Device
	nodesSynced := 0
	ifacesSynced := 0
	mapElementsAdded := 0
	mapLinksAdded := 0
	staleLinksRemoved := 0

	var primaryHostEl *model.MapElement
	if el, ok := elemByDevID[dev.ID]; ok {
		copyEl := el
		primaryHostEl = &copyEl
	}

	targetNodes := live.Nodes
	if syncMode == "node" && localNode != nil {
		targetNodes = []ProxmoxNodeInfo{*localNode}
	}

	// Best-effort SNMP ARP table across site routers/switches so newly registered cluster nodes
	// (like pve-hp) immediately get their real hardware MAC stored in inventory.
	siteARP := a.resolveSiteARPTable(ctx, p.TenantID, existingDevs)

	var updatedHost *model.Device
	peerIdx := 0
	for _, n := range targetNodes {
		nKey := strings.ToLower(strings.TrimSpace(n.Node))
		if nKey == "" {
			continue
		}
		var nodeDev *model.Device
		if strings.EqualFold(n.Node, localNodeName) || len(targetNodes) == 1 {
			nodeDev = dev
		} else {
			if existing, ok := byIP[strings.ToLower(n.IP)]; ok && n.IP != "" {
				copyD := existing
				nodeDev = &copyD
			} else if existing, ok := byName[nKey]; ok {
				copyD := existing
				nodeDev = &copyD
			} else {
				// Also match by config.proxmox_node (for renamed hosts like Proxmox-RYZEN -> pve-ryzen).
				for _, d := range existingDevs {
					if deviceProxmoxVMID(d.Config) == 0 && strings.EqualFold(deviceConfigString(d.Config, "proxmox_node"), n.Node) {
						copyD := d
						nodeDev = &copyD
						break
					}
				}
			}
		}

		vendor := "Proxmox"
		osVal := "Proxmox VE " + nonEmpty(live.Version, n.Version)
		statusStr := "up"
		if strings.ToLower(n.Status) != "online" && n.Status != "" {
			statusStr = "down"
		}
		modelStr := n.CPUModel
		if len(modelStr) > 64 {
			modelStr = modelStr[:64]
		}
		resolvedMAC := siteARP[n.IP]
		nodeCfgMap := mergeDeviceConfig(nil, map[string]any{
			"icon":                 "devProxmox",
			"proxmox_node":         n.Node,
			"proxmox_cluster":      live.Cluster.Name,
			"ignore_bridge_slaves": netSettings.IgnoreBridgeSlaves,
		})

		if nodeDev != nil {
			mergedCfg := mergeDeviceConfig(nodeDev.Config, map[string]any{
				"proxmox_node":    n.Node,
				"proxmox_cluster": live.Cluster.Name,
			})
			if deviceConfigString(nodeDev.Config, "icon") == "" {
				mergedCfg = mergeDeviceConfig(mergedCfg, map[string]any{"icon": "devProxmox"})
			}
			hostNameVal := n.Node
			upd := store.UpdateDeviceInput{
				Vendor:   &vendor,
				OS:       &osVal,
				Hostname: &hostNameVal,
				Status:   &statusStr,
				Config:   mergedCfg,
			}
			if modelStr != "" {
				upd.Model = &modelStr
			}
			if n.IP != "" && nodeDev.PrimaryIP == "" {
				ip := n.IP
				upd.PrimaryIP = &ip
			}
			if resolvedMAC != "" && nodeDev.MAC == "" {
				m := resolvedMAC
				upd.MAC = &m
			}
			if updDev, err := a.store.UpdateDevice(ctx, p.TenantID, nodeDev.ID, upd); err == nil && updDev != nil {
				nodeDev = updDev
			}
		} else {
			created, err := a.store.CreateDevice(ctx, p.TenantID, store.CreateDeviceInput{
				SiteID:    dev.SiteID,
				Name:      n.Node,
				Hostname:  n.Node,
				Vendor:    vendor,
				Model:     modelStr,
				OS:        osVal,
				PrimaryIP: n.IP,
				MAC:       resolvedMAC,
				Source:    "discovered",
				Approved:  true,
				Config:    nodeCfgMap,
			})
			if err == nil && created != nil {
				_, _ = a.store.UpdateDevice(ctx, p.TenantID, created.ID, store.UpdateDeviceInput{Status: &statusStr})
				nodeDev = created
				byID[created.ID] = *created
				byName[nKey] = *created
				if n.IP != "" {
					byIP[strings.ToLower(n.IP)] = *created
				}
			}
		}
		if nodeDev == nil {
			continue
		}
		nodeDevices[nKey] = nodeDev
		nodesSynced++
		if nodeDev.ID == dev.ID {
			updatedHost = nodeDev
		}

		// Auto-register a per-node encrypted Proxmox credential on EVERY cluster node
		// pinned to its exact Node name (i5 / pve-ryzen / pve-hp) and IP so opening
		// ANY of the 3 servers works out-of-the-box with its own VMs, interfaces & stats!
		nodeCredCfg := *cfg
		nodeCredCfg.Node = n.Node
		if n.IP != "" {
			nodeCredCfg.Host = n.IP
		}
		_, _ = a.storeDeviceProxmoxConfig(ctx, p.TenantID, nodeDev.ID, nodeCredCfg)

		// Record host CPU/RAM/Uptime telemetry.
		if a.monitor != nil {
			now := time.Now().UTC()
			samples := []protocol.Sample{
				{DeviceID: nodeDev.ID, Metric: "cpu_percent", Value: n.CPUPercent, Unit: "percent", RecordedAt: now},
				{DeviceID: nodeDev.ID, Metric: "mem_percent", Value: n.MemPercent, Unit: "percent", RecordedAt: now},
			}
			if n.Uptime > 0 {
				samples = append(samples, protocol.Sample{DeviceID: nodeDev.ID, Metric: "uptime_seconds", Value: float64(n.Uptime), Unit: "s", RecordedAt: now})
			}
			_, _ = a.monitor.RecordBatch(ctx, p.TenantID, "proxmox_api", samples)
		}

		// Place peer cluster node on the map neatly beside the primary Proxmox host.
		if mapView != nil && primaryHostEl != nil {
			if _, existsOnMap := elemByDevID[nodeDev.ID]; !existsOnMap {
				peerIdx++
				px := math.Round(primaryHostEl.X + float64(peerIdx)*360)
				py := math.Round(primaryHostEl.Y)
				if added, err := a.store.AddElement(ctx, p.TenantID, req.MapID, store.AddElementInput{
					DeviceID: nodeDev.ID,
					Kind:     "device",
					Label:    nodeDev.Name,
					X:        px,
					Y:        py,
					Width:    144,
					Height:   92,
				}); err == nil && added != nil {
					elemByDevID[nodeDev.ID] = *added
					mapElementsAdded++
				}
			}
		}

		// Sync ONLY this node's own network interfaces (by name, pruning foreign/duplicate interfaces!).
		nodeNetIdx := 0
		keepIfNames := []string{}
		for _, netIf := range live.Networks {
			if !strings.EqualFold(netIf.Node, n.Node) || netIf.Iface == "" {
				continue
			}
			nodeNetIdx++
			keepIfNames = append(keepIfNames, netIf.Iface)
			ifStatus := netIf.EffectiveStatus
			if !netIf.Monitored {
				ifStatus = "unknown"
			} else if ifStatus == "degraded" {
				ifStatus = "up"
			}
			if _, err := a.store.UpsertInterfaceByName(ctx, p.TenantID, nodeDev.ID, netIf.Iface, nodeNetIdx, "", 1_000_000_000, ifStatus); err == nil {
				ifacesSynced++
			}
		}
		if len(keepIfNames) > 0 {
			_ = a.store.PruneDeviceInterfaces(ctx, p.TenantID, nodeDev.ID, keepIfNames)
		}
	}

	// Collect all Proxmox node element IDs on the map so we can clean up stale/duplicate VM links across cluster nodes!
	proxmoxElemIDs := map[string]bool{}
	for _, nd := range nodeDevices {
		if el, ok := elemByDevID[nd.ID]; ok {
			proxmoxElemIDs[el.ID] = true
		}
	}
	// Also include any OTHER existing devProxmox devices on this map (e.g., peer cluster nodes configured separately).
	if mapView != nil {
		for _, el := range mapView.Elements {
			if el.Kind == "device" && el.Device != nil {
				if strings.EqualFold(el.Device.Vendor, "Proxmox") || deviceConfigString(el.Device.Config, "icon") == "devProxmox" {
					proxmoxElemIDs[el.ID] = true
				}
			}
		}
	}

	// 2. Import/update VMs & LXCs strictly under their true owning cluster node!
	guestsCreated := 0
	guestsUpdated := 0

	if req.ImportGuests {
		// Deduplicate guests by (kind, vmid) — each VMID belongs to exactly ONE node in a Proxmox cluster!
		seenVMID := map[string]bool{}
		allGuests := make([]ProxmoxGuest, 0, len(live.VMs)+len(live.LXCs))
		appendGuests := func(list []ProxmoxGuest) {
			for _, g := range list {
				if g.Template {
					continue
				}
				if syncMode == "node" && localNodeName != "" && !strings.EqualFold(g.Node, localNodeName) {
					continue
				}
				key := fmt.Sprintf("%s:%d", g.Kind, g.VMID)
				if seenVMID[key] {
					continue
				}
				seenVMID[key] = true
				allGuests = append(allGuests, g)
			}
		}
		appendGuests(live.VMs)
		appendGuests(live.LXCs)

		// Track per-node placement counters so each node's VMs fan out neatly below THAT node.
		placedPerNode := map[string]int{}

		// Index existing map links for fast dedup & stale cross-node link cleanup.
		linksByGuestEl := map[string][]model.MapLink{}
		if mapView != nil {
			for _, l := range mapView.Links {
				linksByGuestEl[l.SourceElementID] = append(linksByGuestEl[l.SourceElementID], l)
				linksByGuestEl[l.TargetElementID] = append(linksByGuestEl[l.TargetElementID], l)
			}
		}

		for _, g := range allGuests {
			ownerDev := nodeDevices[strings.ToLower(strings.TrimSpace(g.Node))]
			if ownerDev == nil {
				// Guest belongs to a cluster node not in this sync scope; skip!
				continue
			}

			guestName := strings.TrimSpace(g.Name)
			if guestName == "" {
				guestName = fmt.Sprintf("%s-%d", g.Kind, g.VMID)
			}
			guestStatus := "down"
			if g.Status == "running" {
				guestStatus = "up"
			}
			guestModel := "Proxmox LXC"
			icon := "devLxc"
			if g.Kind == "qemu" {
				guestModel = "Proxmox VM"
				icon = "devVm"
				if strings.HasPrefix(strings.ToLower(g.OSType), "win") {
					icon = "devPcWindows"
				}
			}

			var targetDev *model.Device
			if existing, ok := byVMID[g.VMID]; ok {
				copyD := existing
				targetDev = &copyD
			} else if g.IP != "" {
				if existing, ok := byIP[strings.ToLower(g.IP)]; ok {
					copyD := existing
					targetDev = &copyD
				}
			}
			if targetDev == nil {
				if existing, ok := byName[strings.ToLower(guestName)]; ok {
					copyD := existing
					targetDev = &copyD
				}
			}

			guestMeta := map[string]any{
				"proxmox_vmid": g.VMID,
				"proxmox_kind": g.Kind,
				"proxmox_node": g.Node,
			}

			if targetDev != nil {
				parentID := ownerDev.ID
				if deviceConfigString(targetDev.Config, "icon") == "" {
					guestMeta["icon"] = icon
				}
				mergedCfg := mergeDeviceConfig(targetDev.Config, guestMeta)
				u := store.UpdateDeviceInput{
					ParentDeviceID: &parentID,
					Status:         &guestStatus,
					Config:         mergedCfg,
				}
				if targetDev.Model == "" {
					u.Model = &guestModel
				}
				if g.IP != "" && targetDev.PrimaryIP == "" {
					ip := g.IP
					u.PrimaryIP = &ip
				}
				if g.MAC != "" && targetDev.MAC == "" {
					m := g.MAC
					u.MAC = &m
				}
				if updated, err := a.store.UpdateDevice(ctx, p.TenantID, targetDev.ID, u); err == nil && updated != nil {
					targetDev = updated
					byVMID[g.VMID] = *updated
					guestsUpdated++
				}
			} else {
				guestMeta["icon"] = icon
				cfgRaw, _ := json.Marshal(guestMeta)
				created, err := a.store.CreateDevice(ctx, p.TenantID, store.CreateDeviceInput{
					SiteID:         dev.SiteID,
					Name:           guestName,
					Hostname:       guestName,
					Vendor:         "Proxmox",
					Model:          guestModel,
					OS:             nonEmpty(g.OSType, strings.ToUpper(g.Kind)),
					PrimaryIP:      g.IP,
					MAC:            g.MAC,
					Source:         "discovered",
					Approved:       true,
					ParentDeviceID: ownerDev.ID,
					Config:         cfgRaw,
				})
				if err == nil && created != nil {
					_, _ = a.store.UpdateDevice(ctx, p.TenantID, created.ID, store.UpdateDeviceInput{Status: &guestStatus})
					targetDev = created
					byVMID[g.VMID] = *created
					byName[strings.ToLower(guestName)] = *created
					guestsCreated++
				}
			}

			if targetDev == nil {
				continue
			}

			// Upsert virtual net0 interface for live per-VM/LXC traffic gauges on the map!
			netIfStatus := "down"
			if g.Status == "running" {
				netIfStatus = "up"
			}
			guestNetIf, _ := a.store.UpsertInterface(ctx, p.TenantID, targetDev.ID, "net0", 1, g.MAC, 1_000_000_000, netIfStatus)

			// Record live guest CPU, RAM, Uptime, AND RX/TX bps traffic samples!
			if a.monitor != nil && g.Status == "running" {
				now := time.Now().UTC()
				samples := []protocol.Sample{
					{DeviceID: targetDev.ID, Metric: "cpu_percent", Value: g.CPUPercent, Unit: "percent", RecordedAt: now},
					{DeviceID: targetDev.ID, Metric: "mem_percent", Value: g.MemPercent, Unit: "percent", RecordedAt: now},
				}
				if g.Uptime > 0 {
					samples = append(samples, protocol.Sample{DeviceID: targetDev.ID, Metric: "uptime_seconds", Value: float64(g.Uptime), Unit: "s", RecordedAt: now})
				}
				if guestNetIf != nil {
					util := math.Max(g.NetRxBps, g.NetTxBps) / 1_000_000_000.0 * 100.0
					if util > 100 {
						util = 100
					}
					samples = append(samples,
						protocol.Sample{DeviceID: targetDev.ID, InterfaceID: guestNetIf.ID, Metric: "rx_bps", Value: g.NetRxBps, Unit: "bps", RecordedAt: now},
						protocol.Sample{DeviceID: targetDev.ID, InterfaceID: guestNetIf.ID, Metric: "tx_bps", Value: g.NetTxBps, Unit: "bps", RecordedAt: now},
						protocol.Sample{DeviceID: targetDev.ID, InterfaceID: guestNetIf.ID, Metric: "utilization", Value: math.Round(util*100) / 100, Unit: "percent", RecordedAt: now},
					)
				}
				_, _ = a.monitor.RecordBatch(ctx, p.TenantID, "proxmox_api", samples)
			}

			// Place guest element strictly under its owning Proxmox node & remove stale links to any other Proxmox node!
			ownerEl, hasOwnerEl := elemByDevID[ownerDev.ID]
			if mapView != nil && hasOwnerEl {
				el, hasEl := elemByDevID[targetDev.ID]
				if !hasEl {
					idx := placedPerNode[ownerDev.ID]
					placedPerNode[ownerDev.ID] = idx + 1
					cols := 3
					col := idx % cols
					row := idx / cols
					gx := math.Round(ownerEl.X - 180 + float64(col)*190)
					gy := math.Round(ownerEl.Y + 150 + float64(row)*125)
					if added, err := a.store.AddElement(ctx, p.TenantID, req.MapID, store.AddElementInput{
						DeviceID: targetDev.ID,
						Kind:     "device",
						Label:    targetDev.Name,
						X:        gx,
						Y:        gy,
						Width:    144,
						Height:   92,
					}); err == nil && added != nil {
						el = *added
						elemByDevID[targetDev.ID] = el
						mapElementsAdded++
					}
				}
				if el.ID != "" {
					var existingOwnerLink *model.MapLink
					for _, l := range linksByGuestEl[el.ID] {
						peerElID := l.SourceElementID
						if peerElID == el.ID {
							peerElID = l.TargetElementID
						}
						if peerElID == ownerEl.ID {
							copyL := l
							existingOwnerLink = &copyL
						} else if proxmoxElemIDs[peerElID] {
							// Stale duplicate link to another Proxmox cluster node -> remove!
							if err := a.store.DeleteLink(ctx, p.TenantID, req.MapID, l.ID); err == nil {
								staleLinksRemoved++
							}
						}
					}
					if existingOwnerLink != nil {
						// Ensure the link is bound to the VM's net0 interface so traffic gauges work!
						if guestNetIf != nil && (existingOwnerLink.TargetInterfaceID == nil || *existingOwnerLink.TargetInterfaceID == "") {
							if existingOwnerLink.TargetElementID == el.ID {
								tid := guestNetIf.ID
								_, _ = a.store.UpdateLink(ctx, p.TenantID, req.MapID, existingOwnerLink.ID, store.UpdateLinkInput{TargetInterfaceID: &tid})
							} else if existingOwnerLink.SourceElementID == el.ID {
								sid := guestNetIf.ID
								_, _ = a.store.UpdateLink(ctx, p.TenantID, req.MapID, existingOwnerLink.ID, store.UpdateLinkInput{SourceInterfaceID: &sid})
							}
						}
					} else {
						lbl := fmt.Sprintf("%s %d", strings.ToUpper(g.Kind), g.VMID)
						targetIfID := ""
						if guestNetIf != nil {
							targetIfID = guestNetIf.ID
						}
						if createdLink, err := a.store.CreateLink(ctx, p.TenantID, req.MapID, store.CreateLinkInput{
							SourceElementID:   ownerEl.ID,
							TargetElementID:   el.ID,
							TargetInterfaceID: targetIfID,
							SourceHandle:      "bottom",
							TargetHandle:      "top",
							Label:             lbl,
							Config:            json.RawMessage(`{"media_type":"virtual","line":"dashed"}`),
						}); err == nil && createdLink != nil {
							linksByGuestEl[el.ID] = append(linksByGuestEl[el.ID], *createdLink)
							mapLinksAdded++
						}
					}
				}
			}
		}

		// In "node" mode, also clean up any stale links from THIS host element to VMs/LXCs
		// that currently run on a DIFFERENT cluster node!
		if syncMode == "node" && mapView != nil && primaryHostEl != nil {
			otherNodeVMIDs := map[int]bool{}
			for _, g := range append(append([]ProxmoxGuest{}, live.VMs...), live.LXCs...) {
				if localNodeName != "" && !strings.EqualFold(g.Node, localNodeName) {
					otherNodeVMIDs[g.VMID] = true
				}
			}
			for _, l := range mapView.Links {
				var peerID string
				if l.SourceElementID == primaryHostEl.ID {
					peerID = l.TargetElementID
				} else if l.TargetElementID == primaryHostEl.ID {
					peerID = l.SourceElementID
				} else {
					continue
				}
				for _, el := range mapView.Elements {
					if el.ID == peerID && el.Device != nil {
						if vmid := deviceProxmoxVMID(el.Device.Config); vmid > 0 && otherNodeVMIDs[vmid] {
							if err := a.store.DeleteLink(ctx, p.TenantID, req.MapID, l.ID); err == nil {
								staleLinksRemoved++
							}
						}
					}
				}
			}
		}
	}

	_ = a.store.AddEvent(ctx, p.TenantID, &dev.ID, "proxmox.synced", "info",
		fmt.Sprintf("Proxmox VE (%s): %d nodos, %d VMs, %d LXCs (%d nuevos, %d en mapa, %d enlaces duplicados limpiados)",
			syncMode, nodesSynced, len(live.VMs), len(live.LXCs), guestsCreated, mapElementsAdded, staleLinksRemoved), "proxmox")

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"device":              updatedHost,
		"version":             live.Version,
		"sync_mode":           syncMode,
		"cluster":             live.Cluster,
		"nodes_synced":        nodesSynced,
		"vms_found":           len(live.VMs),
		"lxcs_found":          len(live.LXCs),
		"interfaces_synced":   ifacesSynced,
		"guests_created":      guestsCreated,
		"guests_updated":      guestsUpdated,
		"map_elements_added":  mapElementsAdded,
		"map_links_added":     mapLinksAdded,
		"stale_links_removed": staleLinksRemoved,
	})
}

func detectProxmoxCluster(ctx context.Context, client *proxmox.Client, cfgHost string) ProxmoxClusterInfo {
	info := ProxmoxClusterInfo{Nodes: []ProxmoxClusterNode{}}
	rows, err := client.GetList(ctx, "/cluster/status")
	if err != nil {
		return info
	}
	for _, row := range rows {
		typ := strings.ToLower(stringField(row, "type"))
		switch typ {
		case "cluster":
			info.IsCluster = true
			info.Name = stringField(row, "name")
			info.Quorate = int64Field(row, "quorate") == 1 || boolField(row, "quorate")
			info.TotalNodes = int(int64Field(row, "nodes"))
		case "node":
			cn := ProxmoxClusterNode{
				Name:   stringField(row, "name"),
				IP:     stringField(row, "ip"),
				Online: int64Field(row, "online") == 1 || boolField(row, "online"),
				Local:  int64Field(row, "local") == 1 || boolField(row, "local"),
				NodeID: int(int64Field(row, "nodeid")),
			}
			if cn.Name != "" {
				info.Nodes = append(info.Nodes, cn)
				if cn.Local || (info.LocalNode == "" && cn.IP != "" && cn.IP == cfgHost) {
					info.LocalNode = cn.Name
				}
			}
		}
	}
	if len(info.Nodes) > 1 {
		info.IsCluster = true
	}
	if info.TotalNodes == 0 {
		info.TotalNodes = len(info.Nodes)
	}
	sort.Slice(info.Nodes, func(i, j int) bool { return info.Nodes[i].Name < info.Nodes[j].Name })
	return info
}

func collectProxmoxLive(ctx context.Context, client *proxmox.Client, cfg proxmox.Config, netSettings ProxmoxNetworkSettings) ProxmoxLiveResponse {
	out := ProxmoxLiveResponse{
		Configured:      true,
		Host:            cfg.Host,
		FetchedAt:       time.Now().UTC(),
		NetworkSettings: netSettings,
		Cluster:         ProxmoxClusterInfo{Nodes: []ProxmoxClusterNode{}},
		Nodes:           []ProxmoxNodeInfo{},
		VMs:             []ProxmoxGuest{},
		LXCs:            []ProxmoxGuest{},
		Storages:        []ProxmoxStorage{},
		Networks:        []ProxmoxNetwork{},
		Tasks:           []ProxmoxTask{},
	}

	start := time.Now()
	ver, err := client.Version(ctx)
	out.LatencyMs = float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.Connected = true
	out.Version = stringField(ver, "version")

	// Detect cluster topology & local node identity in parallel with /nodes.
	var (
		clusterInfo ProxmoxClusterInfo
		rawNodes    []map[string]any
		nodesErr    error
	)
	var preWG sync.WaitGroup
	preWG.Add(2)
	go func() {
		defer preWG.Done()
		clusterInfo = detectProxmoxCluster(ctx, client, cfg.Host)
	}()
	go func() {
		defer preWG.Done()
		rawNodes, nodesErr = client.GetList(ctx, "/nodes")
	}()
	preWG.Wait()

	out.Cluster = clusterInfo
	out.LocalNode = clusterInfo.LocalNode
	if nodesErr != nil {
		return out
	}

	clusterNodeByName := map[string]ProxmoxClusterNode{}
	for _, cn := range clusterInfo.Nodes {
		clusterNodeByName[strings.ToLower(cn.Name)] = cn
	}

	targetNodes := make([]map[string]any, 0, len(rawNodes))
	for _, n := range rawNodes {
		name := stringField(n, "node")
		if name == "" {
			continue
		}
		if cfg.Node != "" && !strings.EqualFold(cfg.Node, name) {
			continue
		}
		targetNodes = append(targetNodes, n)
	}
	if len(targetNodes) == 0 {
		targetNodes = rawNodes
	}

	disabledSet := map[string]bool{}
	for _, iface := range netSettings.DisabledInterfaces {
		disabledSet[strings.ToLower(strings.TrimSpace(iface))] = true
	}

	now := time.Now().UTC()
	var mu sync.Mutex
	var wg sync.WaitGroup

	for _, n := range targetNodes {
		n := n
		nodeName := stringField(n, "node")
		if nodeName == "" {
			continue
		}
		escNode := url.PathEscape(nodeName)

		wg.Add(1)
		go func() {
			defer wg.Done()
			var (
				statusObj map[string]any
				qemuRaw   []map[string]any
				lxcRaw    []map[string]any
				storRaw   []map[string]any
				netRaw    []map[string]any
				taskRaw   []map[string]any
			)
			var nwg sync.WaitGroup
			sub := func(fn func()) {
				nwg.Add(1)
				go func() {
					defer nwg.Done()
					fn()
				}()
			}
			sub(func() { statusObj, _ = client.GetObject(ctx, "/nodes/"+escNode+"/status") })
			sub(func() { qemuRaw, _ = client.GetList(ctx, "/nodes/"+escNode+"/qemu") })
			sub(func() { lxcRaw, _ = client.GetList(ctx, "/nodes/"+escNode+"/lxc") })
			sub(func() { storRaw, _ = client.GetList(ctx, "/nodes/"+escNode+"/storage") })
			sub(func() { netRaw, _ = client.GetList(ctx, "/nodes/"+escNode+"/network") })
			sub(func() { taskRaw, _ = client.GetList(ctx, "/nodes/"+escNode+"/tasks?limit=20") })
			nwg.Wait()

			nodeInfo := parseProxmoxNode(nodeName, n, statusObj, out.Version)
			if cn, ok := clusterNodeByName[strings.ToLower(nodeName)]; ok {
				nodeInfo.IP = cn.IP
				nodeInfo.Local = cn.Local
			}
			vms := parseProxmoxGuests(nodeName, "qemu", qemuRaw, now)
			lxcs := parseProxmoxGuests(nodeName, "lxc", lxcRaw, now)

			// Best-effort live IP/MAC & first-sample RRD network rate lookup for running guests.
			var gwg sync.WaitGroup
			gsem := make(chan struct{}, 6)
			for idx := range lxcs {
				if lxcs[idx].Status != "running" {
					continue
				}
				idx := idx
				gwg.Add(1)
				gsem <- struct{}{}
				go func() {
					defer gwg.Done()
					defer func() { <-gsem }()
					if ifaces, err := client.GetList(ctx, fmt.Sprintf("/nodes/%s/lxc/%d/interfaces", escNode, lxcs[idx].VMID)); err == nil {
						ip, mac := extractGuestIPMAC(ifaces)
						lxcs[idx].IP = ip
						lxcs[idx].MAC = mac
					}
					if lxcs[idx].NetRxBps == 0 && lxcs[idx].NetTxBps == 0 {
						if rx, tx, ok := fetchGuestRRDRate(ctx, client, escNode, "lxc", lxcs[idx].VMID); ok {
							lxcs[idx].NetRxBps = rx
							lxcs[idx].NetTxBps = tx
						}
					}
				}()
			}
			for idx := range vms {
				if vms[idx].Status != "running" || vms[idx].Template {
					continue
				}
				idx := idx
				gwg.Add(1)
				gsem <- struct{}{}
				go func() {
					defer gwg.Done()
					defer func() { <-gsem }()
					if obj, err := client.GetObject(ctx, fmt.Sprintf("/nodes/%s/qemu/%d/agent/network-get-interfaces", escNode, vms[idx].VMID)); err == nil {
						if res, ok := obj["result"].([]any); ok {
							ip, mac := extractQemuAgentIPMAC(res)
							vms[idx].IP = ip
							vms[idx].MAC = mac
						}
					}
					if cfgObj, err := client.GetObject(ctx, fmt.Sprintf("/nodes/%s/qemu/%d/config", escNode, vms[idx].VMID)); err == nil {
						vms[idx].OSType = stringField(cfgObj, "ostype")
					}
					if vms[idx].NetRxBps == 0 && vms[idx].NetTxBps == 0 {
						if rx, tx, ok := fetchGuestRRDRate(ctx, client, escNode, "qemu", vms[idx].VMID); ok {
							vms[idx].NetRxBps = rx
							vms[idx].NetTxBps = tx
						}
					}
				}()
			}
			gwg.Wait()

			storages := make([]ProxmoxStorage, 0, len(storRaw))
			for _, row := range storRaw {
				used := int64Field(row, "used")
				total := int64Field(row, "total")
				var pct float64
				if total > 0 {
					pct = float64(used) * 100.0 / float64(total)
				}
				storages = append(storages, ProxmoxStorage{
					Node:    nodeName,
					Storage: stringField(row, "storage"),
					Type:    stringField(row, "type"),
					Content: stringField(row, "content"),
					Active:  int64Field(row, "active") == 1 || boolField(row, "active"),
					Used:    used,
					Total:   total,
					UsedPct: pct,
				})
			}

			rawNets := make([]ProxmoxNetwork, 0, len(netRaw))
			for _, row := range netRaw {
				rawNets = append(rawNets, ProxmoxNetwork{
					Node:     nodeName,
					Iface:    stringField(row, "iface"),
					Type:     stringField(row, "type"),
					Active:   int64Field(row, "active") == 1 || boolField(row, "active"),
					Address:  stringField(row, "address"),
					CIDR:     stringField(row, "cidr"),
					Gateway:  stringField(row, "gateway"),
					Ports:    stringField(row, "bridge_ports", "slaves", "ovs_ports"),
					Comments: stringField(row, "comments"),
				})
			}
			networks := applyProxmoxBridgeStatus(rawNets, netSettings.IgnoreBridgeSlaves, disabledSet, netSettings.SwitchUplinks)

			tasks := make([]ProxmoxTask, 0, len(taskRaw))
			for i, row := range taskRaw {
				if i >= 20 {
					break
				}
				tasks = append(tasks, ProxmoxTask{
					UPID:      stringField(row, "upid"),
					Node:      nodeName,
					Type:      stringField(row, "type"),
					Status:    stringField(row, "status"),
					User:      stringField(row, "user"),
					StartTime: int64Field(row, "starttime"),
					EndTime:   int64Field(row, "endtime"),
				})
			}

			mu.Lock()
			out.Nodes = append(out.Nodes, nodeInfo)
			out.VMs = append(out.VMs, vms...)
			out.LXCs = append(out.LXCs, lxcs...)
			out.Storages = append(out.Storages, storages...)
			out.Networks = append(out.Networks, networks...)
			out.Tasks = append(out.Tasks, tasks...)
			mu.Unlock()
		}()
	}
	wg.Wait()

	sort.Slice(out.Nodes, func(i, j int) bool { return out.Nodes[i].Node < out.Nodes[j].Node })
	sort.Slice(out.VMs, func(i, j int) bool { return out.VMs[i].VMID < out.VMs[j].VMID })
	sort.Slice(out.LXCs, func(i, j int) bool { return out.LXCs[i].VMID < out.LXCs[j].VMID })
	sort.Slice(out.Tasks, func(i, j int) bool { return out.Tasks[i].StartTime > out.Tasks[j].StartTime })
	return out
}

// applyProxmoxBridgeStatus resolves bridge/bond membership, disables monitoring
// on physical slave ports when ignoreBridgeSlaves is enabled, and rolls physical
// link loss directly up onto the parent bridge (vmbr0 -> down).
func applyProxmoxBridgeStatus(
	networks []ProxmoxNetwork,
	ignoreBridgeSlaves bool,
	disabledSet map[string]bool,
	uplinks map[string]ProxmoxSwitchUplink,
) []ProxmoxNetwork {
	byName := map[string]ProxmoxNetwork{}
	for _, n := range networks {
		byName[n.Iface] = n
	}

	// Map slave port -> owning bridge name (also following bond -> physical NICs).
	bridgeMaster := map[string]string{}
	bridgePhysicalMembers := map[string][]string{}

	var collectPhysical func(name string, depth int) []string
	collectPhysical = func(name string, depth int) []string {
		if depth > 3 {
			return nil
		}
		item, ok := byName[name]
		if !ok {
			return []string{name}
		}
		if strings.TrimSpace(item.Ports) == "" {
			return []string{name}
		}
		var out []string
		for _, tok := range strings.Fields(item.Ports) {
			if tok == "none" {
				continue
			}
			// Strip VLAN subinterface suffix (e.g. eno1.20 -> eno1).
			base := tok
			if dot := strings.IndexByte(base, '.'); dot > 0 {
				base = base[:dot]
			}
			sub := collectPhysical(base, depth+1)
			out = append(out, sub...)
		}
		return out
	}

	for _, n := range networks {
		typ := strings.ToLower(n.Type)
		if (typ == "bridge" || typ == "ovsbridge") && strings.TrimSpace(n.Ports) != "" {
			direct := strings.Fields(n.Ports)
			for _, tok := range direct {
				if tok == "none" {
					continue
				}
				base := tok
				if dot := strings.IndexByte(base, '.'); dot > 0 {
					base = base[:dot]
				}
				bridgeMaster[base] = n.Iface
			}
			phys := collectPhysical(n.Iface, 0)
			for _, p := range phys {
				bridgeMaster[p] = n.Iface
			}
			bridgePhysicalMembers[n.Iface] = phys
		}
	}

	out := make([]ProxmoxNetwork, 0, len(networks))
	for _, n := range networks {
		master := bridgeMaster[n.Iface]
		n.BridgeMaster = master
		isDisabled := disabledSet[strings.ToLower(n.Iface)]
		isIgnoredSlave := ignoreBridgeSlaves && master != ""
		n.Monitored = !isDisabled && !isIgnoredSlave

		if up, ok := uplinks[n.Iface]; ok {
			copyUp := up
			n.Uplink = &copyUp
		}

		typ := strings.ToLower(n.Type)
		if typ == "bridge" || typ == "ovsbridge" {
			members := bridgePhysicalMembers[n.Iface]
			n.MemberPorts = members
			if len(members) > 0 {
				upCount := 0
				downNames := []string{}
				for _, m := range members {
					if mNet, ok := byName[m]; ok && mNet.Active {
						upCount++
					} else {
						downNames = append(downNames, m)
					}
				}
				if upCount == 0 {
					n.Active = false
					n.UnderlyingDown = true
					n.EffectiveStatus = "down"
					n.StatusDetail = "Sin enlace físico en: " + strings.Join(downNames, ", ")
				} else if len(downNames) > 0 {
					n.EffectiveStatus = "degraded"
					n.StatusDetail = "Puerto miembro caído: " + strings.Join(downNames, ", ")
				} else if n.Active {
					n.EffectiveStatus = "up"
				} else {
					n.EffectiveStatus = "down"
				}
			} else if n.Active {
				n.EffectiveStatus = "up"
			} else {
				n.EffectiveStatus = "down"
			}
		} else {
			if !n.Monitored {
				n.EffectiveStatus = "ignored"
				if isIgnoredSlave {
					n.StatusDetail = "Controlado por bridge " + master
				} else {
					n.StatusDetail = "Monitoreo desactivado"
				}
			} else if n.Active {
				n.EffectiveStatus = "up"
			} else {
				n.EffectiveStatus = "down"
			}
		}
		out = append(out, n)
	}
	return out
}

func fetchGuestRRDRate(ctx context.Context, client *proxmox.Client, escNode, kind string, vmid int) (rxBps, txBps float64, ok bool) {
	rows, err := client.GetList(ctx, fmt.Sprintf("/nodes/%s/%s/%d/rrddata?timeframe=hour", escNode, kind, vmid))
	if err != nil || len(rows) == 0 {
		return 0, 0, false
	}
	// Walk backward to find the most recent point with numeric netin/netout (bytes/sec).
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		_, hasIn := row["netin"]
		_, hasOut := row["netout"]
		if !hasIn && !hasOut {
			continue
		}
		inBytesPerSec := floatField(row, "netin")
		outBytesPerSec := floatField(row, "netout")
		if inBytesPerSec > 0 || outBytesPerSec > 0 {
			return math.Round(inBytesPerSec*8.0*10) / 10, math.Round(outBytesPerSec*8.0*10) / 10, true
		}
	}
	return 0, 0, false
}

func parseProxmoxNode(name string, listRow, statusObj map[string]any, version string) ProxmoxNodeInfo {
	cpuPct := floatField(listRow, "cpu") * 100.0
	if c := floatField(statusObj, "cpu"); c > 0 {
		cpuPct = c * 100.0
	}
	memUsed := int64Field(listRow, "mem")
	memTotal := int64Field(listRow, "maxmem")
	if m, ok := statusObj["memory"].(map[string]any); ok {
		if u := int64Field(m, "used"); u > 0 {
			memUsed = u
		}
		if t := int64Field(m, "total"); t > 0 {
			memTotal = t
		}
	}
	var memPct float64
	if memTotal > 0 {
		memPct = float64(memUsed) * 100.0 / float64(memTotal)
	}
	diskUsed := int64Field(listRow, "disk")
	diskTotal := int64Field(listRow, "maxdisk")
	if rfs, ok := statusObj["rootfs"].(map[string]any); ok {
		if u := int64Field(rfs, "used"); u > 0 {
			diskUsed = u
		}
		if t := int64Field(rfs, "total"); t > 0 {
			diskTotal = t
		}
	}
	var diskPct float64
	if diskTotal > 0 {
		diskPct = float64(diskUsed) * 100.0 / float64(diskTotal)
	}
	cpuModel := ""
	cpuCores := int(int64Field(listRow, "maxcpu"))
	if ci, ok := statusObj["cpuinfo"].(map[string]any); ok {
		cpuModel = stringField(ci, "model")
		if c := int(int64Field(ci, "cpus")); c > 0 {
			cpuCores = c
		}
	}
	loadAvg := []string{}
	if la, ok := statusObj["loadavg"].([]any); ok {
		for _, v := range la {
			loadAvg = append(loadAvg, fmt.Sprint(v))
		}
	}
	uptime := int64Field(statusObj, "uptime")
	if uptime == 0 {
		uptime = int64Field(listRow, "uptime")
	}
	return ProxmoxNodeInfo{
		Node:       name,
		Status:     nonEmpty(stringField(listRow, "status"), "online"),
		Version:    nonEmpty(stringField(statusObj, "pveversion"), version),
		Kernel:     stringField(statusObj, "kversion"),
		CPUModel:   cpuModel,
		CPUCores:   cpuCores,
		CPUPercent: math.Round(cpuPct*10) / 10,
		MemUsed:    memUsed,
		MemTotal:   memTotal,
		MemPercent: math.Round(memPct*10) / 10,
		DiskUsed:   diskUsed,
		DiskTotal:  diskTotal,
		DiskPct:    math.Round(diskPct*10) / 10,
		Uptime:     uptime,
		LoadAvg:    loadAvg,
	}
}

func parseProxmoxGuests(node, kind string, rows []map[string]any, now time.Time) []ProxmoxGuest {
	out := make([]ProxmoxGuest, 0, len(rows))
	for _, row := range rows {
		vmid := int(int64Field(row, "vmid"))
		memUsed := int64Field(row, "mem")
		memTotal := int64Field(row, "maxmem")
		var memPct float64
		if memTotal > 0 {
			memPct = float64(memUsed) * 100.0 / float64(memTotal)
			if memPct > 100 {
				memPct = 100
			}
		}
		netIn := int64Field(row, "netin")
		netOut := int64Field(row, "netout")
		status := stringField(row, "status")
		var rxBps, txBps float64
		if status == "running" {
			key := fmt.Sprintf("%s|%s|%d", node, kind, vmid)
			rxBps, txBps, _ = computeProxmoxNetRate(key, netIn, netOut, now)
		}
		out = append(out, ProxmoxGuest{
			VMID:       vmid,
			Node:       node,
			Kind:       kind,
			Name:       stringField(row, "name"),
			Status:     status,
			CPUPercent: math.Round(floatField(row, "cpu")*1000) / 10,
			CPUs:       int(int64Field(row, "cpus")),
			MemUsed:    memUsed,
			MemTotal:   memTotal,
			MemPercent: math.Round(memPct*10) / 10,
			DiskUsed:   int64Field(row, "disk"),
			DiskTotal:  int64Field(row, "maxdisk"),
			NetIn:      netIn,
			NetOut:     netOut,
			NetRxBps:   rxBps,
			NetTxBps:   txBps,
			Uptime:     int64Field(row, "uptime"),
			Tags:       stringField(row, "tags"),
			Template:   int64Field(row, "template") == 1,
		})
	}
	return out
}

func extractGuestIPMAC(ifaces []map[string]any) (string, string) {
	for _, it := range ifaces {
		name := stringField(it, "name")
		if name == "lo" {
			continue
		}
		inet := stringField(it, "inet")
		if idx := strings.IndexByte(inet, '/'); idx > 0 {
			inet = inet[:idx]
		}
		mac := strings.ToLower(stringField(it, "hwaddr"))
		if inet != "" && !strings.HasPrefix(inet, "127.") {
			return inet, mac
		}
	}
	return "", ""
}

func extractQemuAgentIPMAC(ifaces []any) (string, string) {
	for _, raw := range ifaces {
		it, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		name := strings.ToLower(stringField(it, "name"))
		if name == "lo" || strings.HasPrefix(name, "loopback") {
			continue
		}
		mac := strings.ToLower(stringField(it, "hardware-address"))
		addrs, _ := it["ip-addresses"].([]any)
		for _, a := range addrs {
			am, ok := a.(map[string]any)
			if !ok {
				continue
			}
			if stringField(am, "ip-address-type") != "ipv4" {
				continue
			}
			ip := stringField(am, "ip-address")
			if ip != "" && !strings.HasPrefix(ip, "127.") && !strings.HasPrefix(ip, "169.254.") {
				return ip, mac
			}
		}
	}
	return "", ""
}

func deviceProxmoxVMID(raw json.RawMessage) int {
	if len(raw) == 0 {
		return 0
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return 0
	}
	return int(int64Field(m, "proxmox_vmid"))
}

func deviceConfigString(raw json.RawMessage, key string) string {
	if len(raw) == 0 {
		return ""
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return ""
	}
	s, _ := m[key].(string)
	return strings.TrimSpace(s)
}

func mergeDeviceConfig(existing json.RawMessage, patch map[string]any) json.RawMessage {
	m := map[string]any{}
	if len(existing) > 0 {
		_ = json.Unmarshal(existing, &m)
	}
	for k, v := range patch {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	return b
}

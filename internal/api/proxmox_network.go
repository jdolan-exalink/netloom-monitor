package api

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/proxmox"
	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/snmp"
	"github.com/monitorloom/monitorloom/internal/store"
)

// StartProxmoxPoller runs a continuous background loop (every 20s) that polls
// every Proxmox VE device configured in the credential vault, updating:
//   - Proxmox host CPU, RAM, uptime, and bridge/NIC statuses (including rolling
//     physical slave link loss up onto parent bridges like vmbr0 -> down!)
//   - Every synced VM & LXC's live CPU %, RAM %, uptime, status, and RX/TX bps
//     traffic on its net0 interface (so map bandwidth gauges stay live!).
func (a *API) StartProxmoxPoller(ctx context.Context) {
	if a.sealer == nil || a.monitor == nil {
		return
	}
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	a.log.Info("real Proxmox VE live telemetry & VM traffic poller started", "interval", "20s")

	// Initial gentle delay so DB/HTTP settle first.
	select {
	case <-ctx.Done():
		return
	case <-time.After(5 * time.Second):
	}
	a.pollAllProxmoxOnce(ctx)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.pollAllProxmoxOnce(ctx)
		}
	}
}

func (a *API) pollAllProxmoxOnce(ctx context.Context) {
	creds, err := a.store.CredentialsByKind(ctx, deviceProxmoxCredKind)
	if err != nil || len(creds) == 0 {
		return
	}
	// Deduplicate by Proxmox API host+cluster so we don't hit the same cluster twice.
	seenHost := map[string]bool{}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)

	for _, cred := range creds {
		if !strings.HasPrefix(cred.Name, "proxmox_device:") {
			continue
		}
		devID := strings.TrimPrefix(cred.Name, "proxmox_device:")
		ct, nonce, err := a.store.CredentialSecret(ctx, cred.TenantID, cred.ID)
		if err != nil {
			continue
		}
		plain, err := a.sealer.Open(ct, nonce)
		if err != nil {
			continue
		}
		var cfg proxmox.Config
		if err := json.Unmarshal(plain, &cfg); err != nil || cfg.Host == "" {
			continue
		}
		hostKey := fmt.Sprintf("%s|%s:%d|%s", cred.TenantID, strings.ToLower(cfg.Host), cfg.Port, strings.ToLower(cfg.Node))
		if seenHost[hostKey] {
			continue
		}
		seenHost[hostKey] = true

		tenantID := cred.TenantID
		deviceID := devID
		cfgCopy := cfg
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			a.pollProxmoxTarget(pctx, tenantID, deviceID, cfgCopy)
		}()
	}
	wg.Wait()
}

func (a *API) pollProxmoxTarget(ctx context.Context, tenantID, deviceID string, cfg proxmox.Config) {
	dev, err := a.store.Device(ctx, tenantID, deviceID)
	if err != nil || dev == nil {
		return
	}
	netSettings := readProxmoxNetworkSettings(dev.Config)
	live := collectProxmoxLive(ctx, proxmox.New(cfg), cfg, netSettings)
	if !live.Connected {
		return
	}

	siteDevs, err := a.store.Devices(ctx, tenantID, store.DeviceFilter{SiteID: dev.SiteID})
	if err != nil {
		return
	}
	nodeDevByName := map[string]*model.Device{}
	guestByVMID := map[int]*model.Device{}
	for i := range siteDevs {
		d := &siteDevs[i]
		if vmid := deviceProxmoxVMID(d.Config); vmid > 0 {
			guestByVMID[vmid] = d
		}
		if pn := deviceConfigString(d.Config, "proxmox_node"); pn != "" && deviceProxmoxVMID(d.Config) == 0 {
			nodeDevByName[strings.ToLower(pn)] = d
		}
		if strings.EqualFold(d.Vendor, "Proxmox") && deviceProxmoxVMID(d.Config) == 0 {
			nodeDevByName[strings.ToLower(d.Name)] = d
			if d.Hostname != "" {
				nodeDevByName[strings.ToLower(d.Hostname)] = d
			}
		}
	}
	if local := pickLocalNodeInfo(live, dev, cfg.Node); local != nil {
		nodeDevByName[strings.ToLower(local.Node)] = dev
	}

	now := time.Now().UTC()
	samples := make([]protocol.Sample, 0, len(live.Nodes)*3+(len(live.VMs)+len(live.LXCs))*6)

	// 1. Update each Proxmox host node's CPU/RAM/uptime & bridge/NIC operational statuses.
	for _, n := range live.Nodes {
		nodeDev := nodeDevByName[strings.ToLower(n.Node)]
		if nodeDev == nil {
			continue
		}
		samples = append(samples,
			protocol.Sample{DeviceID: nodeDev.ID, Metric: "cpu_percent", Value: n.CPUPercent, Unit: "percent", RecordedAt: now},
			protocol.Sample{DeviceID: nodeDev.ID, Metric: "mem_percent", Value: n.MemPercent, Unit: "percent", RecordedAt: now},
		)
		if n.Uptime > 0 {
			samples = append(samples, protocol.Sample{DeviceID: nodeDev.ID, Metric: "uptime_seconds", Value: float64(n.Uptime), Unit: "s", RecordedAt: now})
		}

		// Sync bridge & NIC statuses using THIS node's network settings (bridge-down rollup!).
		nodeNetSettings := readProxmoxNetworkSettings(nodeDev.Config)
		disabled := map[string]bool{}
		for _, s := range nodeNetSettings.DisabledInterfaces {
			disabled[strings.ToLower(s)] = true
		}
		nodeNets := make([]ProxmoxNetwork, 0)
		for _, netIf := range live.Networks {
			if strings.EqualFold(netIf.Node, n.Node) {
				nodeNets = append(nodeNets, netIf)
			}
		}
		nodeNets = applyProxmoxBridgeStatus(nodeNets, nodeNetSettings.IgnoreBridgeSlaves, disabled, nodeNetSettings.SwitchUplinks)
		keepNames := make([]string, 0, len(nodeNets))
		for idx, netIf := range nodeNets {
			if netIf.Iface == "" {
				continue
			}
			keepNames = append(keepNames, netIf.Iface)
			st := netIf.EffectiveStatus
			if !netIf.Monitored {
				st = "unknown"
			} else if st == "degraded" {
				st = "up"
			}
			_, _ = a.store.UpsertInterfaceByName(ctx, tenantID, nodeDev.ID, netIf.Iface, idx+1, "", 1_000_000_000, st)
		}
		if len(keepNames) > 0 {
			_ = a.store.PruneDeviceInterfaces(ctx, tenantID, nodeDev.ID, keepNames)
		}
	}

	// 2. Update every synced VM & LXC's CPU, RAM, status, owner node (if migrated), and live RX/TX bps traffic!
	allGuests := append(append([]ProxmoxGuest{}, live.VMs...), live.LXCs...)
	for _, g := range allGuests {
		if g.Template {
			continue
		}
		gDev := guestByVMID[g.VMID]
		if gDev == nil {
			continue
		}
		wantStatus := "down"
		if g.Status == "running" {
			wantStatus = "up"
		}
		ownerDev := nodeDevByName[strings.ToLower(g.Node)]
		needUpdate := gDev.Status != wantStatus || (ownerDev != nil && (gDev.ParentDeviceID == nil || *gDev.ParentDeviceID != ownerDev.ID))
		if needUpdate {
			u := store.UpdateDeviceInput{Status: &wantStatus}
			if ownerDev != nil {
				pid := ownerDev.ID
				u.ParentDeviceID = &pid
			}
			_, _ = a.store.UpdateDevice(ctx, tenantID, gDev.ID, u)
		}

		netIf, _ := a.store.UpsertInterface(ctx, tenantID, gDev.ID, "net0", 1, g.MAC, 1_000_000_000, wantStatus)
		if g.Status == "running" {
			samples = append(samples,
				protocol.Sample{DeviceID: gDev.ID, Metric: "cpu_percent", Value: g.CPUPercent, Unit: "percent", RecordedAt: now},
				protocol.Sample{DeviceID: gDev.ID, Metric: "mem_percent", Value: g.MemPercent, Unit: "percent", RecordedAt: now},
			)
			if g.Uptime > 0 {
				samples = append(samples, protocol.Sample{DeviceID: gDev.ID, Metric: "uptime_seconds", Value: float64(g.Uptime), Unit: "s", RecordedAt: now})
			}
			if netIf != nil {
				util := math.Max(g.NetRxBps, g.NetTxBps) / 1_000_000_000.0 * 100.0
				if util > 100 {
					util = 100
				}
				samples = append(samples,
					protocol.Sample{DeviceID: gDev.ID, InterfaceID: netIf.ID, Metric: "rx_bps", Value: g.NetRxBps, Unit: "bps", RecordedAt: now},
					protocol.Sample{DeviceID: gDev.ID, InterfaceID: netIf.ID, Metric: "tx_bps", Value: g.NetTxBps, Unit: "bps", RecordedAt: now},
					protocol.Sample{DeviceID: gDev.ID, InterfaceID: netIf.ID, Metric: "utilization", Value: math.Round(util*100) / 100, Unit: "percent", RecordedAt: now},
				)
			}
		}
	}

	if len(samples) > 0 {
		_, _ = a.monitor.RecordBatch(ctx, tenantID, "proxmox_api", samples)
	}
}

// saveProxmoxNetworkSettings persists bridge-slave monitoring suppression &
// manually disabled interfaces in device.config and immediately updates
// stored interface statuses so bridge link-down propagation takes effect now.
func (a *API) saveProxmoxNetworkSettings(w http.ResponseWriter, r *http.Request) {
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
		IgnoreBridgeSlaves *bool    `json:"ignore_bridge_slaves"`
		DisabledInterfaces []string `json:"disabled_interfaces"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	cur := readProxmoxNetworkSettings(dev.Config)
	if req.IgnoreBridgeSlaves != nil {
		cur.IgnoreBridgeSlaves = *req.IgnoreBridgeSlaves
	}
	if req.DisabledInterfaces != nil {
		clean := make([]string, 0, len(req.DisabledInterfaces))
		seen := map[string]bool{}
		for _, item := range req.DisabledInterfaces {
			s := strings.TrimSpace(item)
			if s != "" && !seen[strings.ToLower(s)] {
				seen[strings.ToLower(s)] = true
				clean = append(clean, s)
			}
		}
		cur.DisabledInterfaces = clean
	}

	merged := mergeDeviceConfig(dev.Config, map[string]any{
		"ignore_bridge_slaves": cur.IgnoreBridgeSlaves,
		"disabled_interfaces":  cur.DisabledInterfaces,
	})
	updated, err := a.store.UpdateDevice(r.Context(), p.TenantID, dev.ID, store.UpdateDeviceInput{Config: merged})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	// Best-effort live refresh of bridge/slave statuses immediately.
	if cfg, err := a.loadDeviceProxmoxConfig(r.Context(), p.TenantID, dev.ID); err == nil && cfg != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		live := collectProxmoxLive(ctx, proxmox.New(*cfg), *cfg, cur)
		if live.Connected {
			local := pickLocalNodeInfo(live, dev, cfg.Node)
			targetNode := ""
			if local != nil {
				targetNode = local.Node
			}
			idx := 0
			keepNames := []string{}
			for _, netIf := range live.Networks {
				if targetNode != "" && !strings.EqualFold(netIf.Node, targetNode) {
					continue
				}
				idx++
				keepNames = append(keepNames, netIf.Iface)
				st := netIf.EffectiveStatus
				if !netIf.Monitored {
					st = "unknown"
				} else if st == "degraded" {
					st = "up"
				}
				_, _ = a.store.UpsertInterfaceByName(ctx, p.TenantID, dev.ID, netIf.Iface, idx, "", 1_000_000_000, st)
			}
			if len(keepNames) > 0 {
				_ = a.store.PruneDeviceInterfaces(ctx, p.TenantID, dev.ID, keepNames)
			}
		}
	}

	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "proxmox.network_settings_saved", "device", dev.ID, map[string]any{
		"ignore_bridge_slaves": cur.IgnoreBridgeSlaves,
		"disabled_interfaces":  cur.DisabledInterfaces,
	}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"device":           updated,
		"network_settings": cur,
	})
}

type DiscoveredSwitchPort struct {
	SwitchDeviceID    string `json:"switch_device_id"`
	SwitchName        string `json:"switch_name"`
	SwitchIP          string `json:"switch_ip"`
	SwitchInterfaceID string `json:"switch_interface_id,omitempty"`
	PortName          string `json:"port_name"`
	IfIndex           int    `json:"if_index,omitempty"`
	PortMACCount      int    `json:"port_mac_count,omitempty"`
	IsTrunk           bool   `json:"is_trunk,omitempty"`
	MAC               string `json:"mac"`
	VLAN              int    `json:"vlan,omitempty"`
	ProxmoxIface      string `json:"proxmox_iface,omitempty"`
	Source            string `json:"source"` // "mikrotik_fdb" or "snmp_fdb"
}

// resolveSiteARPTable walks SNMP ipNetToMediaPhysAddress on site routers/switches
// so hosts without a stored MAC (like newly discovered Proxmox cluster nodes)
// automatically resolve their real MAC from the LAN gateway.
func (a *API) resolveSiteARPTable(ctx context.Context, tenantID string, devices []model.Device) map[string]string {
	out := map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	for _, cand := range devices {
		if cand.PrimaryIP == "" || !looksLikeSwitchOrRouter(cand) {
			continue
		}
		cand := cand
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			comm := nonEmpty(deviceConfigString(cand.Config, "snmp_community"), a.cfg.DefaultSNMPCommunity)
			if comm == "" {
				comm = "public"
			}
			if tbl, err := snmp.New(cand.PrimaryIP, comm, 2*time.Second).PollARPTable(ctx); err == nil {
				mu.Lock()
				for ip, mac := range tbl {
					if _, exists := out[ip]; !exists {
						out[ip] = mac
					}
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return out
}

// discoverProxmoxSwitchPorts automatically detects which switch & physical port
// any device (Proxmox, PC, AP, Server, Printer) is plugged into by matching its
// MAC addresses against MikroTik bridge host tables and SNMP switch FDBs
// (Q-BRIDGE / BRIDGE MIB), ranking access ports ahead of upstream trunk ports.
func (a *API) discoverProxmoxSwitchPorts(w http.ResponseWriter, r *http.Request) {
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

	ctx, cancel := context.WithTimeout(r.Context(), 22*time.Second)
	defer cancel()

	// 1. Gather all known MAC addresses of this host (mapped to local iface name if known).
	macToPveIface := map[string]string{}
	addHostMAC := func(mac, iface string) {
		m := normalizeMAC(mac)
		if m == "" || m == "00:00:00:00:00:00" {
			return
		}
		if _, exists := macToPveIface[m]; !exists || iface != "" {
			macToPveIface[m] = iface
		}
	}
	defaultIface := "uplink"
	if strings.EqualFold(dev.Vendor, "Proxmox") || deviceConfigString(dev.Config, "icon") == "devProxmox" {
		defaultIface = "vmbr0"
	}
	addHostMAC(dev.MAC, defaultIface)

	if hostIfaces, err := a.store.Interfaces(ctx, p.TenantID, dev.ID); err == nil {
		for _, hi := range hostIfaces {
			addHostMAC(hi.MAC, hi.Name)
		}
	}

	// Best-effort SNMP walk on the host itself to grab exact NIC/bridge MACs.
	if dev.PrimaryIP != "" {
		comm := nonEmpty(deviceConfigString(dev.Config, "snmp_community"), a.cfg.DefaultSNMPCommunity)
		if comm == "" {
			comm = "public"
		}
		if snmpIfs, err := snmp.New(dev.PrimaryIP, comm, 2*time.Second).PollInterfaces(ctx); err == nil {
			for _, si := range snmpIfs {
				if si.MAC != "" {
					addHostMAC(si.MAC, si.Name)
				}
			}
		}
	}

	allDevices, err := a.store.Devices(ctx, p.TenantID, store.DeviceFilter{SiteID: dev.SiteID})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	type mkCandidate struct {
		dev model.Device
		cfg mikrotikConfig
	}
	mkList := []mkCandidate{}
	snmpSwitches := []model.Device{}

	for _, cand := range allDevices {
		if cand.ID == dev.ID || cand.PrimaryIP == "" {
			continue
		}
		if mkCfg, _, err := a.loadDeviceMikrotikConfig(ctx, p.TenantID, &cand); err == nil && mkCfg != nil {
			mkList = append(mkList, mkCandidate{dev: cand, cfg: *mkCfg})
		}
		if looksLikeSwitchOrRouter(cand) {
			snmpSwitches = append(snmpSwitches, cand)
		}
	}

	type fdbMatch struct {
		sw           model.Device
		portName     string
		ifIndex      int
		portMACCount int
		mac          string
		vlan         int
		source       string
	}
	var (
		mu             sync.Mutex
		probedSwitches int
		rawMatches     []fdbMatch
		mkQueried      = map[string]bool{}
	)

	// Step A: resolve host IP -> MAC from BOTH SNMP ARP (Mk Router / L3 switches) AND MikroTik REST ARP!
	if dev.PrimaryIP != "" {
		if arpMap := a.resolveSiteARPTable(ctx, p.TenantID, snmpSwitches); len(arpMap) > 0 {
			if resolved, ok := arpMap[dev.PrimaryIP]; ok && resolved != "" {
				addHostMAC(resolved, defaultIface)
				if dev.MAC == "" {
					m := resolved
					_, _ = a.store.UpdateDevice(ctx, p.TenantID, dev.ID, store.UpdateDeviceInput{MAC: &m})
				}
			}
		}
		var arpWG sync.WaitGroup
		for _, mk := range mkList {
			mk := mk
			arpWG.Add(1)
			go func() {
				defer arpWG.Done()
				c := routeros.New(mk.cfg.Host, mk.cfg.Port, mk.cfg.Scheme, mk.cfg.Username, mk.cfg.Password, mk.cfg.VerifyTLS)
				if arps, err := c.Get(ctx, "/ip/arp"); err == nil {
					for _, row := range arps {
						if strings.EqualFold(stringField(row, "address"), dev.PrimaryIP) {
							mac := normalizeMAC(stringField(row, "mac-address"))
							if mac != "" {
								mu.Lock()
								addHostMAC(mac, defaultIface)
								mu.Unlock()
								if dev.MAC == "" {
									m := mac
									_, _ = a.store.UpdateDevice(ctx, p.TenantID, dev.ID, store.UpdateDeviceInput{MAC: &m})
								}
							}
						}
					}
				}
			}()
		}
		arpWG.Wait()
	}

	// Step B: scan MikroTik /interface/bridge/host tables in parallel (counting MACs per port!).
	var scanWG sync.WaitGroup
	for _, mk := range mkList {
		mk := mk
		mkQueried[mk.dev.ID] = true
		scanWG.Add(1)
		go func() {
			defer scanWG.Done()
			c := routeros.New(mk.cfg.Host, mk.cfg.Port, mk.cfg.Scheme, mk.cfg.Username, mk.cfg.Password, mk.cfg.VerifyTLS)
			hosts, err := c.Get(ctx, "/interface/bridge/host")
			if err != nil {
				return
			}
			portCounts := map[string]int{}
			for _, row := range hosts {
				if pn := stringField(row, "on-interface", "interface"); pn != "" {
					portCounts[pn]++
				}
			}
			mu.Lock()
			probedSwitches++
			for _, row := range hosts {
				m := normalizeMAC(stringField(row, "mac-address"))
				if _, match := macToPveIface[m]; !match {
					continue
				}
				portName := stringField(row, "on-interface", "interface")
				if portName == "" {
					continue
				}
				vlan := int(int64Field(row, "vid"))
				rawMatches = append(rawMatches, fdbMatch{
					sw:           mk.dev,
					portName:     portName,
					portMACCount: portCounts[portName],
					mac:          m,
					vlan:         vlan,
					source:       "mikrotik_fdb",
				})
			}
			mu.Unlock()
		}()
	}

	// Step C: scan all SNMP-capable switches/routers via Q-BRIDGE-MIB / BRIDGE-MIB FDB.
	sem := make(chan struct{}, 8)
	for _, sw := range snmpSwitches {
		sw := sw
		scanWG.Add(1)
		sem <- struct{}{}
		go func() {
			defer scanWG.Done()
			defer func() { <-sem }()
			comm := nonEmpty(deviceConfigString(sw.Config, "snmp_community"), a.cfg.DefaultSNMPCommunity)
			if comm == "" {
				comm = "public"
			}
			client := snmp.New(sw.PrimaryIP, comm, 3*time.Second)
			entries, err := client.PollBridgeFDB(ctx)
			if err != nil {
				return
			}
			// Keep switch inventory ports fresh if switch has very few interfaces synced so far.
			if existingIfs, err := a.store.Interfaces(ctx, p.TenantID, sw.ID); err == nil && len(existingIfs) < 6 {
				if fullIfs, err := client.PollInterfaces(ctx); err == nil {
					for _, fi := range fullIfs {
						if fi.Name != "" {
							_, _ = a.store.UpsertInterface(ctx, p.TenantID, sw.ID, fi.Name, fi.IfIndex, fi.MAC, fi.SpeedBps, fi.Status)
						}
					}
				}
			}
			mu.Lock()
			if !mkQueried[sw.ID] {
				probedSwitches++
			}
			for _, e := range entries {
				m := normalizeMAC(e.MAC)
				if _, match := macToPveIface[m]; !match {
					continue
				}
				rawMatches = append(rawMatches, fdbMatch{
					sw:           sw,
					portName:     e.PortName,
					ifIndex:      e.IfIndex,
					portMACCount: e.PortMACCount,
					mac:          m,
					vlan:         e.VLAN,
					source:       "snmp_fdb",
				})
			}
			mu.Unlock()
		}()
	}
	scanWG.Wait()

	// Resolve switch port names to inventory interface IDs (using real SNMP ifIndex!) and deduplicate.
	matches := make([]DiscoveredSwitchPort, 0, len(rawMatches))
	seenMatch := map[string]bool{}
	ifaceCache := map[string][]model.Interface{}

	for _, rm := range rawMatches {
		key := fmt.Sprintf("%s|%s|%s", rm.sw.ID, strings.ToLower(rm.portName), rm.mac)
		if seenMatch[key] {
			continue
		}
		seenMatch[key] = true

		ifList, cached := ifaceCache[rm.sw.ID]
		if !cached {
			ifList, _ = a.store.Interfaces(ctx, p.TenantID, rm.sw.ID)
			ifaceCache[rm.sw.ID] = ifList
		}
		swIfID := ""
		for _, si := range ifList {
			if strings.EqualFold(si.Name, rm.portName) || (rm.ifIndex > 0 && si.IfIndex == rm.ifIndex) {
				swIfID = si.ID
				rm.portName = si.Name
				break
			}
		}
		if swIfID == "" {
			ifIdx := rm.ifIndex
			if ifIdx <= 0 {
				ifIdx = len(ifList) + 1
			}
			if createdIf, err := a.store.UpsertInterfaceByName(ctx, p.TenantID, rm.sw.ID, rm.portName, ifIdx, "", 1_000_000_000, "up"); err == nil && createdIf != nil {
				swIfID = createdIf.ID
				ifaceCache[rm.sw.ID] = append(ifList, *createdIf)
			}
		}

		matches = append(matches, DiscoveredSwitchPort{
			SwitchDeviceID:    rm.sw.ID,
			SwitchName:        rm.sw.Name,
			SwitchIP:          rm.sw.PrimaryIP,
			SwitchInterfaceID: swIfID,
			PortName:          rm.portName,
			IfIndex:           rm.ifIndex,
			PortMACCount:      rm.portMACCount,
			IsTrunk:           rm.portMACCount > 15,
			MAC:               rm.mac,
			VLAN:              rm.vlan,
			ProxmoxIface:      nonEmpty(macToPveIface[rm.mac], defaultIface),
			Source:            rm.source,
		})
	}

	// CRITICAL: Sort by fewest learned MACs on that switch port FIRST!
	// Access ports where the device is physically plugged in have the smallest MAC count,
	// whereas upstream trunk/inter-switch ports see dozens of MACs.
	sort.Slice(matches, func(i, j int) bool {
		if matches[i].PortMACCount != matches[j].PortMACCount {
			if matches[i].PortMACCount == 0 {
				return false
			}
			if matches[j].PortMACCount == 0 {
				return true
			}
			return matches[i].PortMACCount < matches[j].PortMACCount
		}
		if matches[i].SwitchName != matches[j].SwitchName {
			return matches[i].SwitchName < matches[j].SwitchName
		}
		return matches[i].PortName < matches[j].PortName
	})

	hostMACs := make([]string, 0, len(macToPveIface))
	for m := range macToPveIface {
		hostMACs = append(hostMACs, m)
	}
	sort.Strings(hostMACs)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"probed_switches": probedSwitches,
		"host_macs":       hostMACs,
		"matches":         matches,
	})
}

// bindProxmoxUplink saves which switch + port a Proxmox bridge/NIC is plugged
// into and automatically creates or updates the bound map link between the
// Switch and the Proxmox host!
func (a *API) bindProxmoxUplink(w http.ResponseWriter, r *http.Request) {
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
		ProxmoxIface      string `json:"proxmox_iface"`
		SwitchDeviceID    string `json:"switch_device_id"`
		SwitchInterfaceID string `json:"switch_interface_id"`
		SwitchPortName    string `json:"switch_port_name"`
		MAC               string `json:"mac"`
		VLAN              int    `json:"vlan"`
		Source            string `json:"source"`
		MapID             string `json:"map_id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.ProxmoxIface = nonEmpty(strings.TrimSpace(req.ProxmoxIface), "vmbr0")
	if !isUUID(req.SwitchDeviceID) {
		writeError(w, http.StatusBadRequest, "validation_error", "switch_device_id is required")
		return
	}
	swDev, err := a.store.Device(r.Context(), p.TenantID, req.SwitchDeviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	ctx := r.Context()
	// Resolve or upsert the switch interface.
	swIfID := strings.TrimSpace(req.SwitchInterfaceID)
	swPortName := strings.TrimSpace(req.SwitchPortName)
	if swIfID != "" && isUUID(swIfID) {
		if iface, err := a.store.Interface(ctx, p.TenantID, swIfID); err == nil && iface != nil {
			if swPortName == "" {
				swPortName = iface.Name
			}
		}
	} else if swPortName != "" {
		swIfaces, _ := a.store.Interfaces(ctx, p.TenantID, swDev.ID)
		for _, si := range swIfaces {
			if strings.EqualFold(si.Name, swPortName) {
				swIfID = si.ID
				swPortName = si.Name
				break
			}
		}
		if swIfID == "" {
			if created, err := a.store.UpsertInterface(ctx, p.TenantID, swDev.ID, swPortName, len(swIfaces)+1, "", 1_000_000_000, "up"); err == nil && created != nil {
				swIfID = created.ID
			}
		}
	}

	// Ensure the Proxmox interface (e.g. vmbr0) exists in inventory.
	pveIfaces, _ := a.store.Interfaces(ctx, p.TenantID, dev.ID)
	pveIfID := ""
	for _, pi := range pveIfaces {
		if strings.EqualFold(pi.Name, req.ProxmoxIface) {
			pveIfID = pi.ID
			break
		}
	}
	if pveIfID == "" {
		if created, err := a.store.UpsertInterface(ctx, p.TenantID, dev.ID, req.ProxmoxIface, len(pveIfaces)+1, req.MAC, 1_000_000_000, "up"); err == nil && created != nil {
			pveIfID = created.ID
		}
	}

	// Save uplink mapping in Proxmox device config.
	cur := readProxmoxNetworkSettings(dev.Config)
	if cur.SwitchUplinks == nil {
		cur.SwitchUplinks = map[string]ProxmoxSwitchUplink{}
	}
	uplink := ProxmoxSwitchUplink{
		ProxmoxIface:      req.ProxmoxIface,
		SwitchDeviceID:    swDev.ID,
		SwitchName:        swDev.Name,
		SwitchInterfaceID: swIfID,
		SwitchPortName:    swPortName,
		MAC:               normalizeMAC(req.MAC),
		VLAN:              req.VLAN,
		Source:            nonEmpty(strings.TrimSpace(req.Source), "manual"),
	}
	cur.SwitchUplinks[req.ProxmoxIface] = uplink

	merged := mergeDeviceConfig(dev.Config, map[string]any{
		"switch_uplinks": cur.SwitchUplinks,
	})
	_, err = a.store.UpdateDevice(ctx, p.TenantID, dev.ID, store.UpdateDeviceInput{Config: merged})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	// Create or update the map link between the Switch and the Proxmox host if both are on the map!
	mapLinkUpdated := false
	mapLinkCreated := false
	if req.MapID != "" && isUUID(req.MapID) {
		if mv, err := a.store.LoadMap(ctx, p.TenantID, req.MapID); err == nil {
			var swEl, pveEl *model.MapElement
			for i := range mv.Elements {
				el := &mv.Elements[i]
				if el.Kind == "device" && el.DeviceID != nil {
					if *el.DeviceID == swDev.ID {
						swEl = el
					} else if *el.DeviceID == dev.ID {
						pveEl = el
					}
				}
			}
			if swEl != nil && pveEl != nil {
				lbl := req.ProxmoxIface
				if swPortName != "" {
					lbl = fmt.Sprintf("%s ↔ %s", swPortName, req.ProxmoxIface)
				}
				var existingLink *model.MapLink
				for i := range mv.Links {
					l := &mv.Links[i]
					if (l.SourceElementID == swEl.ID && l.TargetElementID == pveEl.ID) ||
						(l.SourceElementID == pveEl.ID && l.TargetElementID == swEl.ID) {
						existingLink = l
						break
					}
				}
				if existingLink != nil {
					upd := store.UpdateLinkInput{Label: &lbl}
					if existingLink.SourceElementID == swEl.ID {
						if swIfID != "" {
							upd.SourceInterfaceID = &swIfID
						}
						if pveIfID != "" {
							upd.TargetInterfaceID = &pveIfID
						}
					} else {
						if pveIfID != "" {
							upd.SourceInterfaceID = &pveIfID
						}
						if swIfID != "" {
							upd.TargetInterfaceID = &swIfID
						}
					}
					if _, err := a.store.UpdateLink(ctx, p.TenantID, req.MapID, existingLink.ID, upd); err == nil {
						mapLinkUpdated = true
					}
				} else {
					if _, err := a.store.CreateLink(ctx, p.TenantID, req.MapID, store.CreateLinkInput{
						SourceElementID:   swEl.ID,
						TargetElementID:   pveEl.ID,
						SourceInterfaceID: swIfID,
						TargetInterfaceID: pveIfID,
						SourceHandle:      "bottom",
						TargetHandle:      "top",
						Label:             lbl,
					}); err == nil {
						mapLinkCreated = true
					}
				}
			}
		}
	}

	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "proxmox.uplink_bound", "device", dev.ID, map[string]any{
		"proxmox_iface":    req.ProxmoxIface,
		"switch_device_id": swDev.ID,
		"switch_port":      swPortName,
		"map_link_created": mapLinkCreated,
		"map_link_updated": mapLinkUpdated,
	}, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"uplink":           uplink,
		"map_link_created": mapLinkCreated,
		"map_link_updated": mapLinkUpdated,
	})
}

func normalizeMAC(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.ReplaceAll(s, "-", ":")
	if len(s) == 12 && !strings.Contains(s, ":") {
		return fmt.Sprintf("%s:%s:%s:%s:%s:%s", s[0:2], s[2:4], s[4:6], s[6:8], s[8:10], s[10:12])
	}
	return s
}

func looksLikeSwitchOrRouter(d model.Device) bool {
	icon := deviceConfigString(d.Config, "icon")
	if icon == "devSwitch" || icon == "devMikrotik" || icon == "devRouter" || icon == "devFirewall" {
		return true
	}
	hay := strings.ToLower(d.Name + " " + d.Vendor + " " + d.Model + " " + d.OS)
	for _, kw := range []string{"switch", "sw", "mikrotik", "routeros", "cisco", "catalyst", "aruba", "unifi", "ubiquiti", "tp-link", "procurve", "hp", "crs", "ccr", "rb", "router"} {
		if strings.Contains(hay, kw) {
			return true
		}
	}
	return false
}

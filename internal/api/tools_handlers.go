package api

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/discovery"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/snmp"
	"github.com/monitorloom/monitorloom/internal/store"
)

func (a *API) deviceToolPing(w http.ResponseWriter, r *http.Request) {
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
	target := dev.PrimaryIP
	if target == "" {
		target = dev.Hostname
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "device has no IP or hostname")
		return
	}
	res := monitoring.RunPingDiagnostic(r.Context(), target)
	writeJSON(w, http.StatusOK, res)
}

func (a *API) deviceToolTraceroute(w http.ResponseWriter, r *http.Request) {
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
	target := dev.PrimaryIP
	if target == "" {
		target = dev.Hostname
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "device has no IP or hostname")
		return
	}
	res := monitoring.RunTracerouteDiagnostic(r.Context(), target)
	writeJSON(w, http.StatusOK, res)
}

func (a *API) deviceToolSNMP(w http.ResponseWriter, r *http.Request) {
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
		Community      string `json:"community"`
		SyncInterfaces bool   `json:"sync_interfaces"`
	}
	_ = decodeJSON(w, r, &req)
	if strings.TrimSpace(req.Community) == "" {
		req.Community = "public"
	}
	target := dev.PrimaryIP
	if target == "" {
		target = dev.Hostname
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "device has no IP or hostname")
		return
	}
	res, sys, ifaces := monitoring.RunSNMPDiagnostic(r.Context(), target, req.Community)
	if res.OK && req.SyncInterfaces {
		synced := 0
		for _, it := range ifaces {
			if it.Name == "" {
				continue
			}
			if _, err := a.store.UpsertInterface(r.Context(), p.TenantID, dev.ID, it.Name, it.IfIndex, it.MAC, it.SpeedBps, it.Status); err == nil {
				synced++
			}
		}
		res.InterfacesSynced = synced
		if sys != nil && sys.Vendor != "" && dev.Vendor == "" {
			v := sys.Vendor
			_, _ = a.store.UpdateDevice(r.Context(), p.TenantID, dev.ID, store.UpdateDeviceInput{Vendor: &v})
		}
	}
	writeJSON(w, http.StatusOK, res)
}

func (a *API) deviceMaintenance(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	var req struct {
		DurationMinutes int  `json:"duration_minutes"`
		Clear           bool `json:"clear"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	in := store.UpdateDeviceInput{}
	if req.Clear {
		st := "up"
		in.Status = &st
		in.ClearMaintenance = true
	} else {
		st := "maintenance"
		in.Status = &st
		if req.DurationMinutes > 0 {
			until := time.Now().UTC().Add(time.Duration(req.DurationMinutes) * time.Minute)
			in.MaintenanceUntil = &until
		} else {
			in.ClearMaintenance = true
		}
	}
	dev, err := a.store.UpdateDevice(r.Context(), p.TenantID, id, in)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.AddEvent(r.Context(), p.TenantID, &dev.ID, "device.maintenance", "info",
		fmt.Sprintf("Estado de %s cambiado a %s", dev.Name, dev.Status), "core")
	a.hub.Broadcast(p.TenantID, "", "device.status", map[string]any{
		"device_id": dev.ID, "status": dev.Status,
	})
	writeJSON(w, http.StatusOK, dev)
}

func (a *API) listTemplates(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requirePrincipal(w, r); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": discovery.Templates()})
}

func (a *API) applyDeviceTemplate(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	var req struct {
		TemplateID string `json:"template_id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	tpl, found := discovery.FindTemplate(req.TemplateID)
	if !found {
		writeError(w, http.StatusBadRequest, "validation_error", "unknown template_id")
		return
	}
	dev, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	targetHost := dev.PrimaryIP
	if targetHost == "" {
		targetHost = dev.Hostname
	}
	created := 0
	for _, m := range tpl.Monitors {
		target := targetHost
		if m.Kind == "tcp" && m.Port > 0 && target != "" {
			target = fmt.Sprintf("%s:%d", target, m.Port)
		} else if m.Kind == "http" && target != "" {
			scheme := "http"
			if m.Port == 443 {
				scheme = "https"
			}
			target = fmt.Sprintf("%s://%s", scheme, target)
		}
		cfgMap := map[string]any{"template": tpl.ID}
		if m.Port > 0 {
			cfgMap["port"] = m.Port
		}
		if m.Metric != "" {
			cfgMap["metric"] = m.Metric
		}
		cfgRaw, _ := json.Marshal(cfgMap)
		ins, err := a.store.UpsertDeviceMonitor(r.Context(), p.TenantID, store.CreateMonitorInput{
			DeviceID: dev.ID, Name: m.Name, Kind: m.Kind, Target: target,
			IntervalSeconds: m.IntervalSeconds, TimeoutMS: 3000, Enabled: true, Config: cfgRaw,
		})
		if err == nil && ins {
			created++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"monitors_created": created, "template": tpl.ID})
}

type rescanDetectedService struct {
	Name             string `json:"name"`
	Kind             string `json:"kind"`
	Port             int    `json:"port,omitempty"`
	Target           string `json:"target"`
	AlreadyMonitored bool   `json:"already_monitored"`
}

var commonScanServices = []struct {
	Port int
	Name string
	Kind string
}{
	{21, "ftp", "ftp"},
	{22, "ssh", "ssh"},
	{23, "telnet", "telnet"},
	{25, "smtp", "smtp"},
	{53, "dns", "dns"},
	{80, "http", "http"},
	{110, "pop3", "pop3"},
	{143, "imap", "imap"},
	{389, "ldap", "ldap"},
	{443, "https", "https"},
	{445, "smb", "smb"},
	{515, "lpd", "tcp"},
	{587, "smtp-submission", "smtp"},
	{631, "ipp", "tcp"},
	{636, "ldaps", "ldap"},
	{993, "imaps", "imap"},
	{995, "pop3s", "pop3"},
	{1433, "mssql", "mssql"},
	{1883, "mqtt", "mqtt"},
	{2375, "docker", "docker"},
	{3306, "mysql", "mysql"},
	{3389, "rdp", "rdp"},
	{5432, "postgresql", "postgresql"},
	{5900, "vnc", "vnc"},
	{6379, "redis", "redis"},
	{8006, "proxmox", "proxmox"},
	{8291, "winbox", "winbox"},
	{8443, "unifi", "unifi"},
	{8728, "mikrotik-api", "tcp"},
	{9100, "printer", "tcp"},
	{10000, "netbird-signal", "netbird"},
	{27017, "mongodb", "mongodb"},
	{33073, "netbird", "netbird"},
}

// deviceRescan performs a live probe of a device (ICMP ping, TCP service port
// scan, ARP MAC lookup, SNMP sysDescr/ifTable + interface sync, OUI vendor
// detection) and refreshes existing service monitors so operators can refresh
// MAC, hardware info, interfaces and services on demand.
func (a *API) deviceRescan(w http.ResponseWriter, r *http.Request) {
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
		Community          string `json:"community"`
		AddMissingServices bool   `json:"add_missing_services"`
		RefreshMonitors    *bool  `json:"refresh_monitors"`
	}
	_ = decodeJSON(w, r, &req)

	target := strings.TrimSpace(dev.PrimaryIP)
	if target == "" {
		target = strings.TrimSpace(dev.Hostname)
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "el dispositivo no tiene IP ni hostname configurado")
		return
	}

	community := strings.TrimSpace(req.Community)
	if community == "" && len(dev.Config) > 0 {
		var cfg map[string]any
		if json.Unmarshal(dev.Config, &cfg) == nil {
			if c, ok := cfg["snmp_community"].(string); ok && strings.TrimSpace(c) != "" {
				community = strings.TrimSpace(c)
			}
		}
	}
	if community == "" {
		community = nonEmpty(a.cfg.DefaultSNMPCommunity, "public")
	}

	ctx, cancel := context.WithTimeout(r.Context(), 14*time.Second)
	defer cancel()

	// 1. ICMP ping + concurrent TCP service scan + SNMP system/interfaces.
	var (
		pingRes    monitoring.ProbeResult
		snmpSys    *snmp.SystemInfo
		snmpIfaces []snmp.InterfaceInfo
		snmpOK     bool
		openSvcs   []rescanDetectedService
		openSvcsMu sync.Mutex
		wg         sync.WaitGroup
	)

	wg.Add(1)
	go func() {
		defer wg.Done()
		pingRes = monitoring.ExecuteMonitor(ctx, model.Monitor{Kind: "icmp", Target: target, TimeoutMS: 1800})
	}()

	for _, svc := range commonScanServices {
		svc := svc
		wg.Add(1)
		go func() {
			defer wg.Done()
			d := net.Dialer{Timeout: 650 * time.Millisecond}
			conn, err := d.DialContext(ctx, "tcp", fmt.Sprintf("%s:%d", target, svc.Port))
			if err != nil {
				return
			}
			_ = conn.Close()
			svcTarget := fmt.Sprintf("%s:%d", target, svc.Port)
			if svc.Kind == "http" {
				svcTarget = fmt.Sprintf("http://%s", target)
				if svc.Port != 80 {
					svcTarget = fmt.Sprintf("http://%s:%d", target, svc.Port)
				}
			} else if svc.Kind == "https" {
				svcTarget = fmt.Sprintf("https://%s", target)
				if svc.Port != 443 {
					svcTarget = fmt.Sprintf("https://%s:%d", target, svc.Port)
				}
			} else if svc.Kind == "dns" {
				svcTarget = target
			}
			openSvcsMu.Lock()
			openSvcs = append(openSvcs, rescanDetectedService{
				Name:   svc.Name,
				Kind:   svc.Kind,
				Port:   svc.Port,
				Target: svcTarget,
			})
			openSvcsMu.Unlock()
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		c := snmp.New(target, community, 2500*time.Millisecond)
		if sys, err := c.PollSystem(ctx); err == nil {
			snmpSys = sys
			snmpOK = true
			if ifaces, err := c.PollInterfaces(ctx); err == nil {
				snmpIfaces = ifaces
			}
		}
	}()

	wg.Wait()

	// Sort detected services by port; prepend ping if reachable.
	sort.Slice(openSvcs, func(i, j int) bool { return openSvcs[i].Port < openSvcs[j].Port })
	if pingRes.OK {
		openSvcs = append([]rescanDetectedService{{
			Name: "ping", Kind: "icmp", Target: target,
		}}, openSvcs...)
	}
	if snmpOK {
		openSvcs = append(openSvcs, rescanDetectedService{
			Name: "snmp", Kind: "snmp", Port: 161, Target: target,
		})
	}

	// 2. Gather fresh MAC (SNMP interface MAC -> kernel ARP table), hostname, vendor, OS.
	foundMAC := ""
	for _, it := range snmpIfaces {
		if it.MAC != "" && it.MAC != "00:00:00:00:00:00" {
			foundMAC = strings.ToLower(it.MAC)
			break
		}
	}
	if foundMAC == "" {
		if arpMAC := lookupARPMAC(target); arpMAC != "" {
			foundMAC = arpMAC
		}
	}
	foundHost := ""
	foundVendor := ""
	foundOS := ""
	if snmpSys != nil {
		foundHost = strings.TrimSpace(snmpSys.SysName)
		foundVendor = strings.TrimSpace(snmpSys.Vendor)
		if desc := strings.TrimSpace(snmpSys.SysDescr); desc != "" {
			if len(desc) > 120 {
				desc = desc[:120]
			}
			foundOS = desc
		}
	}
	if foundHost == "" {
		if names, err := net.LookupAddr(target); err == nil && len(names) > 0 {
			foundHost = strings.TrimSuffix(names[0], ".")
		}
	}
	if foundVendor == "" && foundMAC != "" {
		foundVendor = discovery.VendorFromOUI(foundMAC)
	}

	// 3. Persist newly discovered device fields + interfaces.
	upd := store.UpdateDeviceInput{}
	changedDev := false
	if foundMAC != "" && !strings.EqualFold(dev.MAC, foundMAC) {
		upd.MAC = &foundMAC
		changedDev = true
	}
	if foundHost != "" && dev.Hostname == "" {
		upd.Hostname = &foundHost
		changedDev = true
	}
	if foundVendor != "" && dev.Vendor == "" {
		upd.Vendor = &foundVendor
		changedDev = true
	}
	if foundOS != "" && dev.OS == "" {
		upd.OS = &foundOS
		changedDev = true
	}
	reachable := pingRes.OK || len(openSvcs) > 0 || snmpOK
	if reachable && (dev.Status == "unknown" || dev.Status == "down") {
		st := "up"
		upd.Status = &st
		changedDev = true
	}
	updatedDev := dev
	if changedDev {
		if d, err := a.store.UpdateDevice(ctx, p.TenantID, dev.ID, upd); err == nil && d != nil {
			updatedDev = d
		}
	}

	ifacesSynced := 0
	for _, it := range snmpIfaces {
		if it.Name == "" {
			continue
		}
		if _, err := a.store.UpsertInterface(ctx, p.TenantID, dev.ID, it.Name, it.IfIndex, it.MAC, it.SpeedBps, it.Status); err == nil {
			ifacesSynced++
		}
	}

	// 4. Inspect existing monitors, optionally add missing ones, and refresh all enabled monitors.
	allMons, _ := a.store.Monitors(ctx, p.TenantID)
	devMons := make([]model.Monitor, 0)
	existingByKey := map[string]bool{}
	for _, m := range allMons {
		if m.DeviceID != nil && *m.DeviceID == dev.ID {
			devMons = append(devMons, m)
			existingByKey[strings.ToLower(m.Kind)+":"+strings.ToLower(m.Name)] = true
			existingByKey[strings.ToLower(m.Kind)+":"+strings.ToLower(m.Target)] = true
		}
	}

	monitorsCreated := 0
	for i := range openSvcs {
		svc := &openSvcs[i]
		if existingByKey[strings.ToLower(svc.Kind)+":"+strings.ToLower(svc.Name)] ||
			existingByKey[strings.ToLower(svc.Kind)+":"+strings.ToLower(svc.Target)] {
			svc.AlreadyMonitored = true
			continue
		}
		if req.AddMissingServices {
			cfgMap := map[string]any{}
			if svc.Port > 0 {
				cfgMap["port"] = svc.Port
			}
			cfgRaw, _ := json.Marshal(cfgMap)
			ins, err := a.store.UpsertDeviceMonitor(ctx, p.TenantID, store.CreateMonitorInput{
				DeviceID:        dev.ID,
				Name:            svc.Name,
				Kind:            svc.Kind,
				Target:          svc.Target,
				IntervalSeconds: 60,
				TimeoutMS:       3000,
				Enabled:         true,
				Config:          cfgRaw,
			})
			if err == nil && ins {
				monitorsCreated++
				svc.AlreadyMonitored = true
			}
		}
	}

	refreshMons := req.RefreshMonitors == nil || *req.RefreshMonitors
	monitorsRefreshed := 0
	if refreshMons {
		if freshAll, err := a.store.Monitors(ctx, p.TenantID); err == nil {
			devMons = devMons[:0]
			for _, m := range freshAll {
				if m.DeviceID != nil && *m.DeviceID == dev.ID {
					devMons = append(devMons, m)
				}
			}
		}
		var mwg sync.WaitGroup
		var mmu sync.Mutex
		for _, m := range devMons {
			if !m.Enabled {
				continue
			}
			mon := m
			if mon.Target == "" {
				mon.Target = target
			}
			mwg.Add(1)
			go func() {
				defer mwg.Done()
				res := monitoring.ExecuteMonitor(ctx, mon)
				st := "down"
				var val *float64
				if res.OK {
					st = "up"
					v := res.Value
					val = &v
				}
				if err := a.store.RecordMonitorResult(ctx, mon.ID, st, val, res.ErrMsg, res.CheckedAt); err == nil {
					mmu.Lock()
					monitorsRefreshed++
					mmu.Unlock()
				}
			}()
		}
		mwg.Wait()
	}

	// Reload fresh monitors list for the response.
	finalMons := []model.Monitor{}
	if freshAll, err := a.store.Monitors(ctx, p.TenantID); err == nil {
		for _, m := range freshAll {
			if m.DeviceID != nil && *m.DeviceID == dev.ID {
				finalMons = append(finalMons, m)
			}
		}
	}

	a.hub.Broadcast(p.TenantID, "", "device.status", map[string]any{
		"device_id": updatedDev.ID, "status": updatedDev.Status, "security_status": updatedDev.SecurityStatus,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"reachable":          reachable,
		"rtt_ms":             pingRes.Value,
		"mac":                nonEmpty(foundMAC, updatedDev.MAC),
		"hostname":           nonEmpty(foundHost, updatedDev.Hostname),
		"vendor":             nonEmpty(foundVendor, updatedDev.Vendor),
		"os":                 nonEmpty(foundOS, updatedDev.OS),
		"snmp_ok":            snmpOK,
		"interfaces_synced":  ifacesSynced,
		"detected_services":  openSvcs,
		"monitors_refreshed": monitorsRefreshed,
		"monitors_created":   monitorsCreated,
		"device":             updatedDev,
		"monitors":           finalMons,
	})
}

// lookupARPMAC reads /proc/net/arp on Linux to resolve a LAN IP's MAC address
// right after pinging it. Returns empty string if not present or incomplete.
func lookupARPMAC(ip string) string {
	f, err := os.Open("/proc/net/arp")
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) >= 4 && fields[0] == ip {
			mac := strings.ToLower(strings.TrimSpace(fields[3]))
			if mac != "" && mac != "00:00:00:00:00:00" {
				return mac
			}
		}
	}
	return ""
}

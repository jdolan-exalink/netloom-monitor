package api

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/alerts"
	"github.com/monitorloom/monitorloom/internal/discovery"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/store"
)

// --- Active Monitors CRUD & Instant Run ---

func (a *API) createMonitor(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		DeviceID        string          `json:"device_id"`
		Name            string          `json:"name"`
		Kind            string          `json:"kind"`
		Target          string          `json:"target"`
		IntervalSeconds int             `json:"interval_seconds"`
		TimeoutMS       int             `json:"timeout_ms"`
		Enabled         *bool           `json:"enabled"`
		Config          json.RawMessage `json:"config"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.DeviceID != "" && !requireUUID(w, req.DeviceID) {
		return
	}
	if !monitoring.IsValidMonitorKind(req.Kind) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid monitor kind")
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	mon, err := a.store.CreateMonitor(r.Context(), p.TenantID, store.CreateMonitorInput{
		DeviceID: req.DeviceID, Name: req.Name, Kind: req.Kind, Target: req.Target,
		IntervalSeconds: req.IntervalSeconds, TimeoutMS: req.TimeoutMS, Enabled: enabled, Config: req.Config,
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, mon)
}

func (a *API) patchMonitor(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "monitorID")
	if !requireUUID(w, id) {
		return
	}
	var req struct {
		Name            *string         `json:"name"`
		Kind            *string         `json:"kind"`
		Target          *string         `json:"target"`
		IntervalSeconds *int            `json:"interval_seconds"`
		TimeoutMS       *int            `json:"timeout_ms"`
		Enabled         *bool           `json:"enabled"`
		Config          json.RawMessage `json:"config"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.Kind != nil && !monitoring.IsValidMonitorKind(*req.Kind) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid monitor kind")
		return
	}
	mon, err := a.store.UpdateMonitor(r.Context(), p.TenantID, id, store.UpdateMonitorInput{
		Name: req.Name, Kind: req.Kind, Target: req.Target,
		IntervalSeconds: req.IntervalSeconds, TimeoutMS: req.TimeoutMS, Enabled: req.Enabled, Config: req.Config,
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, mon)
}

func (a *API) deleteMonitor(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "monitorID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteMonitor(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusNoContent, nil)
}

func (a *API) runMonitorNow(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "monitorID")
	if !requireUUID(w, id) {
		return
	}
	mon, err := a.store.Monitor(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if mon.Target == "" && mon.DeviceID != nil {
		if dev, err := a.store.Device(r.Context(), p.TenantID, *mon.DeviceID); err == nil {
			mon.Target = dev.PrimaryIP
		}
	}
	res := monitoring.ExecuteMonitor(r.Context(), *mon)
	status := "down"
	var val *float64
	if res.OK {
		status = "up"
		v := res.Value
		val = &v
	}
	_ = a.store.RecordMonitorResult(r.Context(), mon.ID, status, val, res.ErrMsg, res.CheckedAt)
	updated, err := a.store.Monitor(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// --- Notification Channels & Alert Rules ---

func (a *API) listNotificationChannels(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.NotificationChannels(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) createNotificationChannel(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Name    string          `json:"name"`
		Kind    string          `json:"kind"`
		Config  json.RawMessage `json:"config"`
		Enabled *bool           `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required")
		return
	}
	switch req.Kind {
	case "telegram", "smtp", "webhook":
	default:
		writeError(w, http.StatusBadRequest, "validation_error", "kind must be telegram, smtp, or webhook")
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	ch, err := a.store.CreateNotificationChannel(r.Context(), p.TenantID, req.Name, req.Kind, req.Config, enabled)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, ch)
}

func (a *API) deleteNotificationChannel(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "channelID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteNotificationChannel(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusNoContent, nil)
}

func (a *API) testNotificationChannel(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "channelID")
	if !requireUUID(w, id) {
		return
	}
	ch, err := a.store.NotificationChannel(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	eng := alerts.NewEngine(a.store, a.log)
	if err := eng.TestChannel(r.Context(), *ch); err != nil {
		_, _ = a.store.EnqueueNotification(r.Context(), p.TenantID, ch.Kind+":"+ch.Name, "failed",
			map[string]any{"test": true, "error": err.Error()}, nil)
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "detail": err.Error()})
		return
	}
	now := time.Now().UTC()
	_, _ = a.store.EnqueueNotification(r.Context(), p.TenantID, ch.Kind+":"+ch.Name, "sent",
		map[string]any{"test": true, "channel": ch.Name}, &now)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "detail": "Mensaje de prueba enviado correctamente"})
}

func (a *API) listAlertRules(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.AlertRules(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) createAlertRule(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Name            string          `json:"name"`
		Severity        string          `json:"severity"`
		Condition       json.RawMessage `json:"condition"`
		ChannelIDs      []string        `json:"channel_ids"`
		CooldownSeconds int             `json:"cooldown_seconds"`
		Enabled         *bool           `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required")
		return
	}
	if req.Severity == "" {
		req.Severity = "high"
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	rule, err := a.store.CreateAlertRule(r.Context(), p.TenantID, req.Name, req.Severity, req.Condition, req.ChannelIDs, req.CooldownSeconds, enabled)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rule)
}

func (a *API) patchAlertRule(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "ruleID")
	if !requireUUID(w, id) {
		return
	}
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if err := a.store.ToggleAlertRule(r.Context(), p.TenantID, id, req.Enabled); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) deleteAlertRule(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "ruleID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteAlertRule(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusNoContent, nil)
}

// --- Auto-Discovery (CIDR Scan + Apply to Inventory & Map) ---

func (a *API) discoveryScan(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requirePrincipal(w, r); !ok {
		return
	}
	var req struct {
		CIDR          string `json:"cidr"`
		SNMPCommunity string `json:"snmp_community"`
		TimeoutMS     int    `json:"timeout_ms"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	res, err := discovery.Scan(ctx, req.CIDR, req.SNMPCommunity, req.TimeoutMS)
	if err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (a *API) discoveryApply(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		SiteID        string                     `json:"site_id"`
		MapName       string                     `json:"map_name"`
		CreateMap     bool                       `json:"create_map"`
		SNMPCommunity string                     `json:"snmp_community"`
		Hosts         []discovery.DiscoveredHost `json:"hosts"`
		Links         []discovery.DiscoveredLink `json:"links"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if len(req.Hosts) == 0 {
		writeError(w, http.StatusBadRequest, "validation_error", "hosts list cannot be empty")
		return
	}
	siteID := req.SiteID
	if siteID == "" {
		sites, err := a.store.Sites(r.Context(), p.TenantID)
		if err != nil || len(sites) == 0 {
			writeError(w, http.StatusBadRequest, "validation_error", "no site available")
			return
		}
		siteID = sites[0].ID
	}

	devCreated, devReused, ifaceCreated, monCreated, linksCreated := 0, 0, 0, 0, 0
	devByIP := map[string]string{}

	for _, h := range req.Hosts {
		name := strings.TrimSpace(h.Hostname)
		if name == "" {
			name = "host-" + strings.ReplaceAll(h.IP, ".", "-")
		}
		dev, err := a.store.CreateDevice(r.Context(), p.TenantID, store.CreateDeviceInput{
			SiteID: siteID, Name: name, Hostname: h.Hostname, Vendor: h.Vendor, Model: h.Model,
			OS: h.OS, PrimaryIP: h.IP, MAC: h.MAC, Source: "discovered", Approved: true,
		})
		if err == store.ErrConflict {
			if existingID, eErr := a.store.DeviceIDByPrimaryIP(r.Context(), p.TenantID, h.IP); eErr == nil {
				devByIP[h.IP] = existingID
				devReused++
			}
			continue
		}
		if err != nil {
			continue
		}
		devByIP[h.IP] = dev.ID
		devCreated++
		_, _ = a.store.UpdateDeviceStatus(r.Context(), p.TenantID, dev.ID, "up", "")

		for _, it := range h.Interfaces {
			if _, err := a.store.UpsertInterface(r.Context(), p.TenantID, dev.ID, it.Name, it.IfIndex, it.MAC, it.SpeedBps, it.Status); err == nil {
				ifaceCreated++
			}
		}

		tpl, okTpl := discovery.FindTemplate(h.Template)
		if !okTpl {
			tpl, _ = discovery.FindTemplate("generic")
		}
		for _, m := range tpl.Monitors {
			target := h.IP
			if m.Kind == "tcp" && m.Port > 0 {
				target = fmt.Sprintf("%s:%d", h.IP, m.Port)
			} else if m.Kind == "http" {
				scheme := "http"
				if m.Port == 443 {
					scheme = "https"
				}
				target = fmt.Sprintf("%s://%s", scheme, h.IP)
			}
			cfgMap := map[string]any{"template": tpl.ID}
			if m.Port > 0 {
				cfgMap["port"] = m.Port
			}
			if m.Metric != "" {
				cfgMap["metric"] = m.Metric
			}
			if m.Kind == "snmp" && req.SNMPCommunity != "" {
				cfgMap["community"] = req.SNMPCommunity
			}
			cfgRaw, _ := json.Marshal(cfgMap)
			if ins, err := a.store.UpsertDeviceMonitor(r.Context(), p.TenantID, store.CreateMonitorInput{
				DeviceID: dev.ID, Name: m.Name, Kind: m.Kind, Target: target,
				IntervalSeconds: m.IntervalSeconds, TimeoutMS: 3000, Enabled: true, Config: cfgRaw,
			}); err == nil && ins {
				monCreated++
			}
		}
	}

	var mapID, mapName string
	if req.CreateMap {
		mapName = strings.TrimSpace(req.MapName)
		if mapName == "" {
			mapName = "Auto-Descubrimiento " + time.Now().Format("2006-01-02 15:04")
		}
		m, err := a.store.CreateMap(r.Context(), p.TenantID, store.CreateMapInput{
			Name: mapName, SiteID: siteID,
		})
		if err == nil {
			mapID = m.ID
			elemByIP := map[string]string{}
			cols := int(math.Ceil(math.Sqrt(float64(len(req.Hosts)))))
			if cols < 4 {
				cols = 4
			}
			idx := 0
			for _, h := range req.Hosts {
				devID := devByIP[h.IP]
				if devID == "" {
					continue
				}
				x := 80.0 + float64(idx%cols)*220.0
				y := 100.0 + float64(idx/cols)*140.0
				idx++
				if el, err := a.store.AddElement(r.Context(), p.TenantID, mapID, store.AddElementInput{
					Kind: "device", DeviceID: devID, X: x, Y: y, Width: 132, Height: 64,
				}); err == nil {
					elemByIP[h.IP] = el.ID
				}
			}
			for _, l := range req.Links {
				elA, okA := elemByIP[l.SourceIP]
				elB, okB := elemByIP[l.TargetIP]
				if !okA || !okB {
					continue
				}
				if _, err := a.store.CreateLink(r.Context(), p.TenantID, mapID, store.CreateLinkInput{
					SourceElementID: elA, TargetElementID: elB,
					SourceHandle: "right", TargetHandle: "left",
					Label: l.Protocol,
				}); err == nil {
					linksCreated++
				}
			}
		}
	}

	_ = a.store.AddEvent(r.Context(), p.TenantID, nil, "discovery.applied", "info",
		fmt.Sprintf("Auto-descubrimiento aplicado: %d equipos nuevos, %d monitores", devCreated, monCreated), "discovery")

	writeJSON(w, http.StatusOK, map[string]any{
		"devices_created":    devCreated,
		"devices_reused":     devReused,
		"interfaces_created": ifaceCreated,
		"monitors_created":   monCreated,
		"links_created":      linksCreated,
		"map_id":             mapID,
		"map_name":           mapName,
	})
}

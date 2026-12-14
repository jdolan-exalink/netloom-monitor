package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/store"
)

/* ----------------------------------------------------- Maintenance Windows */

func (a *API) listMaintenanceWindows(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.MaintenanceWindows(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) createMaintenanceWindow(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Name            string  `json:"name"`
		Scope           string  `json:"scope"`
		DeviceID        *string `json:"device_id"`
		SiteID          *string `json:"site_id"`
		DurationMinutes int     `json:"duration_minutes"`
		StartsAt        string  `json:"starts_at"`
		EndsAt          string  `json:"ends_at"`
		Reason          string  `json:"reason"`
		SuppressAlerts  *bool   `json:"suppress_alerts"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Ventana de mantenimiento"
	}
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		if req.DeviceID != nil && *req.DeviceID != "" {
			scope = "device"
		} else {
			scope = "global"
		}
	}
	if scope != "global" && scope != "site" && scope != "device" {
		writeError(w, http.StatusBadRequest, "validation_error", "scope must be global, site or device")
		return
	}
	if scope == "device" && (req.DeviceID == nil || *req.DeviceID == "") {
		writeError(w, http.StatusBadRequest, "validation_error", "device_id is required for device scope")
		return
	}

	startsAt := time.Now().UTC()
	if strings.TrimSpace(req.StartsAt) != "" {
		if parsed, err := time.Parse(time.RFC3339, req.StartsAt); err == nil {
			startsAt = parsed.UTC()
		}
	}
	endsAt := startsAt.Add(2 * time.Hour)
	if req.DurationMinutes > 0 && req.DurationMinutes <= 60*24*30 {
		endsAt = startsAt.Add(time.Duration(req.DurationMinutes) * time.Minute)
	} else if strings.TrimSpace(req.EndsAt) != "" {
		if parsed, err := time.Parse(time.RFC3339, req.EndsAt); err == nil {
			endsAt = parsed.UTC()
		}
	}
	if !endsAt.After(startsAt) {
		writeError(w, http.StatusBadRequest, "validation_error", "ends_at must be after starts_at")
		return
	}
	suppress := true
	if req.SuppressAlerts != nil {
		suppress = *req.SuppressAlerts
	}
	var devID, siteID *string
	if scope == "device" {
		devID = req.DeviceID
	}
	if scope == "site" {
		siteID = req.SiteID
	}

	item, err := a.store.CreateMaintenanceWindow(
		r.Context(), p.TenantID, name, scope, devID, siteID,
		startsAt, endsAt, strings.TrimSpace(req.Reason), suppress, p.Email,
	)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "maintenance.created", "maintenance", item.ID,
		map[string]any{"name": item.Name, "scope": item.Scope, "ends_at": item.EndsAt}, clientIP(r))
	writeJSON(w, http.StatusCreated, item)
}

func (a *API) deleteMaintenanceWindow(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "windowID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteMaintenanceWindow(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

/* -------------------------------------------------- Syslog & SNMP Traps */

func (a *API) listSyslogMessages(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	protocol := strings.TrimSpace(r.URL.Query().Get("protocol"))
	severity := strings.TrimSpace(r.URL.Query().Get("severity"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	limit := 150
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	items, err := a.store.SyslogMessages(r.Context(), p.TenantID, protocol, severity, q, limit)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) testSyslogMessage(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Protocol string `json:"protocol"`
		Severity string `json:"severity"`
		Message  string `json:"message"`
	}
	_ = decodeJSON(w, r, &req)
	proto := req.Protocol
	if proto != "snmp_trap" {
		proto = "syslog"
	}
	sev := req.Severity
	if sev == "" {
		sev = "info"
	}
	msg := strings.TrimSpace(req.Message)
	if msg == "" {
		if proto == "snmp_trap" {
			msg = "Prueba de recepción SNMP Trap (linkUp / UDP 5162) verificada desde MonitorLoom"
		} else {
			msg = "Prueba de recepción Syslog (UDP 5514) verificada desde MonitorLoom"
		}
	}
	saved, err := a.store.InsertSyslogMessage(r.Context(), store.SyslogMessage{
		TenantID:   p.TenantID,
		SourceIP:   clientIP(r),
		Protocol:   proto,
		Facility:   "local0",
		Severity:   sev,
		Tag:        "monitorloom-test",
		Message:    msg,
		ReceivedAt: time.Now().UTC(),
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.hub.Broadcast(p.TenantID, "", "syslog.message", saved)
	writeJSON(w, http.StatusCreated, saved)
}

/* ------------------------------------------- Config Backups (Oxidized) */

func (a *API) listConfigBackups(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.ConfigBackups(r.Context(), p.TenantID, 80)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) getConfigBackup(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "backupID")
	if !requireUUID(w, id) {
		return
	}
	item, err := a.store.ConfigBackup(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (a *API) runConfigBackupsNow(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	created, errs := a.backupTenantNetworkConfigs(ctx, p.TenantID)
	writeJSON(w, http.StatusOK, map[string]any{
		"created": created,
		"errors":  errs,
	})
}

// StartConfigBackupScheduler runs automated daily config snapshots of MikroTik devices.
func (a *API) StartConfigBackupScheduler(ctx context.Context) {
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()

	// Take an initial baseline backup 45s after startup if none exists in the last 12h.
	select {
	case <-ctx.Done():
		return
	case <-time.After(45 * time.Second):
	}
	a.runScheduledConfigBackups(ctx, 12*time.Hour)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.runScheduledConfigBackups(ctx, 20*time.Hour)
		}
	}
}

func (a *API) runScheduledConfigBackups(ctx context.Context, minAge time.Duration) {
	tenants, err := a.store.AllTenantIDs(ctx)
	if err != nil {
		return
	}
	for _, tid := range tenants {
		existing, _ := a.store.ConfigBackups(ctx, tid, 1)
		if len(existing) > 0 && time.Since(existing[0].CreatedAt) < minAge {
			continue
		}
		bctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		created, _ := a.backupTenantNetworkConfigs(bctx, tid)
		cancel()
		if len(created) > 0 {
			a.log.Info("automated network config backup completed", "tenant_id", tid, "count", len(created))
		}
	}
}

func (a *API) backupTenantNetworkConfigs(ctx context.Context, tenantID string) ([]store.ConfigBackupSummary, []string) {
	created := []store.ConfigBackupSummary{}
	errs := []string{}
	cfg, err := a.loadMikrotikConfig(ctx, tenantID)
	if err != nil || cfg == nil {
		return created, []string{"No hay credencial de MikroTik configurada"}
	}

	client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)
	text, devName, err := exportMikrotikStructuredConfig(ctx, client, cfg.Host)
	if err != nil {
		errs = append(errs, fmt.Sprintf("MikroTik %s: %v", cfg.Host, err))
		return created, errs
	}

	sum := sha256.Sum256([]byte(text))
	shaHex := hex.EncodeToString(sum[:])
	var devID *string
	if strings.TrimSpace(cfg.DeviceID) != "" {
		id := cfg.DeviceID
		devID = &id
	}
	saved, err := a.store.InsertConfigBackup(ctx, tenantID, devID, devName, cfg.Host, "MikroTik", "mikrotik_rest", shaHex, text)
	if err != nil {
		errs = append(errs, err.Error())
		return created, errs
	}
	created = append(created, *saved)
	if saved.ChangedFromPrev {
		_ = a.store.AddEvent(ctx, tenantID, devID, "config.changed", "warning",
			fmt.Sprintf("Se detectaron cambios en la configuración de %s (%s)", devName, cfg.Host), "config_backup")
	}
	return created, errs
}

// exportMikrotikStructuredConfig reads key RouterOS 7 sections via REST API and
// formats a deterministic, diff-friendly .rsc-like snapshot (no runtime counters).
func exportMikrotikStructuredConfig(ctx context.Context, client *routeros.Client, host string) (string, string, error) {
	ident, err := client.GetOne(ctx, "/system/identity")
	if err != nil {
		return "", "", err
	}
	devName := stringField(ident, "name")
	if devName == "" {
		devName = host
	}
	res, _ := client.GetOne(ctx, "/system/resource")

	sections := []struct {
		title string
		path  string
		keep  []string
	}{
		{"/interface", "/interface", []string{"name", "type", "mtu", "disabled", "comment"}},
		{"/interface/vlan", "/interface/vlan", []string{"name", "vlan-id", "interface", "disabled", "comment"}},
		{"/interface/bridge/port", "/interface/bridge/port", []string{"bridge", "interface", "pvid", "disabled", "comment"}},
		{"/ip/address", "/ip/address", []string{"address", "network", "interface", "disabled", "comment"}},
		{"/ip/route", "/ip/route", []string{"dst-address", "gateway", "distance", "routing-table", "disabled", "comment"}},
		{"/ip/dns", "/ip/dns", []string{"servers", "allow-remote-requests"}},
		{"/ip/dhcp-server", "/ip/dhcp-server", []string{"name", "interface", "address-pool", "lease-time", "disabled"}},
		{"/ip/firewall/filter", "/ip/firewall/filter", []string{"chain", "action", "protocol", "src-address", "dst-address", "dst-port", "in-interface", "out-interface", "psd", "log", "log-prefix", "disabled", "comment"}},
		{"/ip/firewall/nat", "/ip/firewall/nat", []string{"chain", "action", "protocol", "src-address", "dst-address", "dst-port", "to-addresses", "to-ports", "out-interface", "disabled", "comment"}},
		{"/ip/ipsec/peer", "/ip/ipsec/peer", []string{"name", "address", "local-address", "exchange-mode", "profile", "disabled", "comment"}},
		{"/interface/wireguard", "/interface/wireguard", []string{"name", "listen-port", "mtu", "disabled", "comment"}},
		{"/queue/simple", "/queue/simple", []string{"name", "target", "max-limit", "disabled", "comment"}},
		{"/ip/service", "/ip/service", []string{"name", "port", "address", "disabled"}},
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf("# MonitorLoom Config Snapshot · %s (%s)\n", devName, host))
	if ver := stringField(res, "version"); ver != "" {
		b.WriteString(fmt.Sprintf("# RouterOS %s · %s\n", ver, stringField(res, "board-name")))
	}
	b.WriteString("\n")

	for _, sec := range sections {
		rows, err := client.Get(ctx, sec.path)
		if err != nil || len(rows) == 0 {
			continue
		}
		b.WriteString(sec.title + "\n")
		lines := make([]string, 0, len(rows))
		for _, row := range rows {
			// Skip dynamic auto-generated routes/items to keep diffs noise-free.
			if boolField(row, "dynamic") {
				continue
			}
			attrs := make([]string, 0, len(sec.keep))
			for _, key := range sec.keep {
				val := strings.TrimSpace(stringField(row, key))
				if val == "" {
					continue
				}
				if strings.ContainsAny(val, " \t\"") {
					val = strconv.Quote(val)
				}
				attrs = append(attrs, fmt.Sprintf("%s=%s", key, val))
			}
			if len(attrs) > 0 {
				lines = append(lines, "add "+strings.Join(attrs, " "))
			}
		}
		if len(lines) == 0 {
			b.WriteString("# (sin entradas estáticas)\n\n")
			continue
		}
		sort.Strings(lines)
		for _, l := range lines {
			b.WriteString(l + "\n")
		}
		b.WriteString("\n")
	}
	return b.String(), devName, nil
}

/* ------------------------------------------------------- Report Schedules */

func (a *API) listReportSchedules(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	items, err := a.store.ReportSchedules(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) createReportSchedule(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req struct {
		Name       string   `json:"name"`
		Frequency  string   `json:"frequency"`
		DayOfWeek  int      `json:"day_of_week"`
		HourUTC    int      `json:"hour_utc"`
		DaysWindow int      `json:"days_window"`
		ChannelIDs []string `json:"channel_ids"`
		Enabled    *bool    `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Reporte SLA Semanal"
	}
	freq := req.Frequency
	if freq != "daily" && freq != "weekly" && freq != "monthly" {
		freq = "weekly"
	}
	daysWindow := req.DaysWindow
	if daysWindow < 1 || daysWindow > 90 {
		switch freq {
		case "daily":
			daysWindow = 1
		case "monthly":
			daysWindow = 30
		default:
			daysWindow = 7
		}
	}
	hour := req.HourUTC
	if hour < 0 || hour > 23 {
		hour = 11
	}
	dow := req.DayOfWeek
	if dow < 0 || dow > 6 {
		dow = 1
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	item, err := a.store.CreateReportSchedule(r.Context(), p.TenantID, name, freq, dow, hour, daysWindow, req.ChannelIDs, enabled)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (a *API) deleteReportSchedule(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "scheduleID")
	if !requireUUID(w, id) {
		return
	}
	if err := a.store.DeleteReportSchedule(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) sendReportScheduleNow(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "scheduleID")
	if !requireUUID(w, id) {
		return
	}
	schedules, err := a.store.ReportSchedules(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var target *store.ReportSchedule
	for i := range schedules {
		if schedules[i].ID == id {
			target = &schedules[i]
			break
		}
	}
	if target == nil {
		writeError(w, http.StatusNotFound, "not_found", "schedule not found")
		return
	}
	sent, errs := a.dispatchScheduledReport(r.Context(), *target)
	writeJSON(w, http.StatusOK, map[string]any{"sent": sent, "errors": errs})
}

// StartReportScheduler checks every 15 minutes whether any enabled report schedule is due.
func (a *API) StartReportScheduler(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			schedules, err := a.store.ReportSchedules(ctx, "")
			if err != nil {
				continue
			}
			now := time.Now().UTC()
			for _, sc := range schedules {
				if !sc.Enabled || !isScheduleDue(sc, now) {
					continue
				}
				sent, _ := a.dispatchScheduledReport(ctx, sc)
				if sent > 0 {
					a.log.Info("scheduled SLA report dispatched", "schedule", sc.Name, "channels", sent)
				}
			}
		}
	}
}

func isScheduleDue(sc store.ReportSchedule, now time.Time) bool {
	if now.Hour() < sc.HourUTC {
		return false
	}
	if sc.LastSentAt != nil {
		since := now.Sub(*sc.LastSentAt)
		switch sc.Frequency {
		case "daily":
			if since < 20*time.Hour {
				return false
			}
		case "weekly":
			if since < 6*24*time.Hour {
				return false
			}
		case "monthly":
			if since < 27*24*time.Hour {
				return false
			}
		}
	}
	switch sc.Frequency {
	case "weekly":
		return int(now.Weekday()) == sc.DayOfWeek
	case "monthly":
		return now.Day() == 1
	default:
		return true
	}
}

func (a *API) dispatchScheduledReport(ctx context.Context, sc store.ReportSchedule) (int, []string) {
	if a.alerts == nil {
		return 0, []string{"alert engine unavailable"}
	}
	dash, err := a.store.Dashboard(ctx, sc.TenantID)
	if err != nil {
		return 0, []string{err.Error()}
	}
	channels, err := a.store.NotificationChannels(ctx, sc.TenantID)
	if err != nil {
		return 0, []string{err.Error()}
	}
	allowed := map[string]bool{}
	for _, cid := range sc.ChannelIDs {
		allowed[cid] = true
	}

	up := dash.DevicesByStatus["up"]
	down := dash.DevicesByStatus["down"]
	degraded := dash.DevicesByStatus["degraded"]
	slaPct := 100.0
	if dash.DevicesTotal > 0 {
		slaPct = float64(up) * 100.0 / float64(dash.DevicesTotal)
	}
	vpnOnline := 0
	for _, p := range dash.TopVPNTraffic {
		if p.Online {
			vpnOnline++
		}
	}
	secTotal := 0
	if dash.Security != nil {
		secTotal = dash.Security.Total24h
	}
	title := fmt.Sprintf("[MonitorLoom] %s (%dd)", sc.Name, sc.DaysWindow)
	body := fmt.Sprintf(
		"Resumen ejecutivo de red (%d días)\n• Salud / SLA actual: %.1f%% (%d/%d operativos)\n• Incidentes: %d caídos · %d degradados\n• Agentes: %d/%d en línea · Monitores: %d\n• VPN activas en Top: %d en línea\n• Seguridad 24 h: %d eventos registrados\nFecha: %s",
		sc.DaysWindow, slaPct, up, dash.DevicesTotal, down, degraded,
		dash.AgentsOnline, dash.AgentsTotal, dash.Monitors, vpnOnline, secTotal,
		time.Now().UTC().Format(time.RFC3339),
	)

	sent := 0
	errs := []string{}
	for _, ch := range channels {
		if !ch.Enabled {
			continue
		}
		if len(allowed) > 0 && !allowed[ch.ID] {
			continue
		}
		if err := a.alerts.Dispatch(ctx, ch, title, body); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", ch.Name, err))
		} else {
			sent++
		}
	}
	if sent > 0 {
		_ = a.store.MarkReportScheduleSent(ctx, sc.ID, time.Now().UTC())
	} else if len(errs) == 0 {
		errs = append(errs, "No hay canales de notificación habilitados (configurá Telegram, SMTP o Webhook primero)")
	}
	return sent, errs
}

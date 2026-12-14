package api

import (
	"net/http"
	"time"

	"github.com/monitorloom/monitorloom/internal/store"
)

// systemHealth returns live operational telemetry of MonitorLoom itself:
// PostgreSQL storage & metric retention, active WebSockets, agents, VPNs,
// and duplicate Dude interfaces pending reconciliation.
func (a *API) systemHealth(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ctx, cancel := contextWithTimeout(r, 4*time.Second)
	defer cancel()

	var dbSizeBytes int64
	_ = a.store.Pool.QueryRow(ctx, `select pg_database_size(current_database())`).Scan(&dbSizeBytes)

	var metricRows int64
	var oldestSample *time.Time
	_ = a.store.Pool.QueryRow(ctx, `
		select count(*), min(recorded_at)
		from metric_samples
		where tenant_id=$1::uuid`, p.TenantID).Scan(&metricRows, &oldestSample)

	var devicesTotal, devicesUp, devicesDown int
	_ = a.store.Pool.QueryRow(ctx, `
		select count(*),
		       count(*) filter (where status='up'),
		       count(*) filter (where status='down')
		from devices where tenant_id=$1::uuid`, p.TenantID).Scan(&devicesTotal, &devicesUp, &devicesDown)

	var agentsTotal, agentsOnline int
	_ = a.store.Pool.QueryRow(ctx, `
		select count(*),
		       count(*) filter (where status='online' and last_seen_at > now() - interval '2 minutes')
		from agents where tenant_id=$1::uuid`, p.TenantID).Scan(&agentsTotal, &agentsOnline)

	var vpnsTotal, vpnsOk int
	_ = a.store.Pool.QueryRow(ctx, `
		select count(*),
		       count(*) filter (where last_status='ok')
		from vpn_services where tenant_id=$1::uuid and enabled=true`, p.TenantID).Scan(&vpnsTotal, &vpnsOk)

	var duplicateIfaces int
	_ = a.store.Pool.QueryRow(ctx, `
		select count(*)
		from interfaces dup
		where dup.tenant_id = $1::uuid
		  and dup.if_index >= 100000
		  and exists (
		    select 1 from interfaces real_i
		    where real_i.tenant_id = dup.tenant_id
		      and real_i.device_id = dup.device_id
		      and real_i.if_index > 0
		      and real_i.if_index < 100000
		      and lower(regexp_replace(real_i.name, '[^a-zA-Z0-9]', '', 'g')) =
		          lower(regexp_replace(dup.name, '[^a-zA-Z0-9]', '', 'g'))
		  )`, p.TenantID).Scan(&duplicateIfaces)

	writeJSON(w, http.StatusOK, map[string]any{
		"status":                "ok",
		"checked_at":            time.Now().UTC(),
		"env":                   a.cfg.Env,
		"db_size_bytes":         dbSizeBytes,
		"metric_samples_count":  metricRows,
		"oldest_metric_sample":  oldestSample,
		"metric_retention_days": a.cfg.MetricRetentionDays,
		"link_poll_interval_s":  a.cfg.LinkPollIntervalSec,
		"ws_clients":            a.hub.ClientCount(),
		"devices": map[string]int{
			"total": devicesTotal,
			"up":    devicesUp,
			"down":  devicesDown,
		},
		"agents": map[string]int{
			"total":  agentsTotal,
			"online": agentsOnline,
		},
		"vpns": map[string]int{
			"total": vpnsTotal,
			"ok":    vpnsOk,
		},
		"duplicate_dude_interfaces": duplicateIfaces,
	})
}

// reconcileInterfaces merges synthetic Dude-imported interfaces (if_index >= 100000)
// into their real SNMP counterparts without losing links or historical samples.
func (a *API) reconcileInterfaces(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ctx, cancel := contextWithTimeout(r, 15*time.Second)
	defer cancel()

	report, err := a.store.ReconcileDuplicateInterfaces(ctx, p.TenantID, "")
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(ctx, p.TenantID, p.UserID, p.Role, "system.reconcile_interfaces", "tenant", p.TenantID, map[string]any{
		"merged_count":  report.MergedCount,
		"links_moved":   report.LinksMoved,
		"samples_moved": report.SamplesMoved,
	}, clientIP(r))
	if report.MergedCount > 0 {
		a.hub.Broadcast(p.TenantID, "", "map.updated", map[string]any{"reconciled": report.MergedCount})
	}
	writeJSON(w, http.StatusOK, report)
}

// exportBackup downloads a full tenant configuration & topology JSON backup
// (sites, devices, full maps with elements & links, monitors, alert rules,
// notification channels metadata, and VPN service definitions — never secrets).
func (a *API) exportBackup(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ctx, cancel := contextWithTimeout(r, 15*time.Second)
	defer cancel()

	sites, err := a.store.Sites(ctx, p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	devices, err := a.store.Devices(ctx, p.TenantID, store.DeviceFilter{})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	mapsSummary, err := a.store.Maps(ctx, p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	fullMaps := make([]any, 0, len(mapsSummary))
	for _, m := range mapsSummary {
		if view, err := a.store.LoadMap(ctx, p.TenantID, m.ID); err == nil {
			fullMaps = append(fullMaps, view)
		}
	}
	monitors, _ := a.store.Monitors(ctx, p.TenantID)
	rules, _ := a.store.AlertRules(ctx, p.TenantID)
	vpns, _ := a.store.VPNServices(ctx, p.TenantID)

	_ = a.store.Audit(ctx, p.TenantID, p.UserID, p.Role, "system.backup_exported", "tenant", p.TenantID, map[string]any{
		"devices": len(devices),
		"maps":    len(fullMaps),
	}, clientIP(r))

	w.Header().Set("Content-Disposition", `attachment; filename="monitorloom-backup-`+time.Now().UTC().Format("20060102-150405")+`.json"`)
	writeJSON(w, http.StatusOK, map[string]any{
		"schema_version": 1,
		"exported_at":    time.Now().UTC(),
		"tenant_id":      p.TenantID,
		"sites":          sites,
		"devices":        devices,
		"maps":           fullMaps,
		"monitors":       monitors,
		"alert_rules":    rules,
		"vpn_services":   vpns,
	})
}

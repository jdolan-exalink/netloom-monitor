package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/monitorloom/monitorloom/internal/model"
)

func scanMap(row pgx.Row) (*model.Map, error) {
	var m model.Map
	var siteID, parentID string
	var background []byte
	err := row.Scan(&m.ID, &m.TenantID, &siteID, &m.Name, &parentID, &background, &m.CreatedAt, &m.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if siteID != "" {
		m.SiteID = &siteID
	}
	if parentID != "" {
		m.ParentMapID = &parentID
	}
	if len(background) == 0 {
		background = []byte(`{"variant":"dots"}`)
	}
	m.Background = json.RawMessage(background)
	return &m, nil
}

func (s *Store) Maps(ctx context.Context, tenantID string) ([]model.MapSummary, error) {
	rows, err := s.Pool.Query(ctx, `
		select m.id::text, m.name, coalesce(m.parent_map_id::text,''), coalesce(m.site_id::text,''), m.updated_at,
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id),
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id and e.device_id is not null),
		       (select count(*) from map_links l where l.map_id=m.id and l.tenant_id=m.tenant_id)
		from maps m where m.tenant_id=$1::uuid order by m.name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.MapSummary{}
	mapIDs := []string{}
	for rows.Next() {
		var m model.MapSummary
		var parentID, siteID string
		if err := rows.Scan(&m.ID, &m.Name, &parentID, &siteID, &m.UpdatedAt, &m.ElementCount, &m.DeviceCount, &m.LinkCount); err != nil {
			return nil, err
		}
		if parentID != "" {
			m.ParentMapID = &parentID
		}
		if siteID != "" {
			m.SiteID = &siteID
		}
		out = append(out, m)
		mapIDs = append(mapIDs, m.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(mapIDs) > 0 {
		healthByMap, _ := s.mapHealthByIDs(ctx, tenantID, mapIDs)
		previewByMap, _ := s.mapPreviewsByIDs(ctx, tenantID, mapIDs)
		for idx := range out {
			if h, ok := healthByMap[out[idx].ID]; ok {
				out[idx].Health = h
			} else {
				out[idx].Health = &model.MapHealth{}
			}
			if p, ok := previewByMap[out[idx].ID]; ok {
				out[idx].Preview = p
			}
		}
	}
	return out, nil
}

func (s *Store) mapHealthByIDs(ctx context.Context, tenantID string, mapIDs []string) (map[string]*model.MapHealth, error) {
	rows, err := s.Pool.Query(ctx, `
		select e.map_id::text, d.status, count(*)
		from map_elements e
		join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid and e.map_id::text = any($2) and e.device_id is not null
		group by e.map_id, d.status`, tenantID, mapIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]*model.MapHealth{}
	for rows.Next() {
		var mapID, status string
		var cnt int
		if err := rows.Scan(&mapID, &status, &cnt); err != nil {
			return nil, err
		}
		h := out[mapID]
		if h == nil {
			h = &model.MapHealth{}
			out[mapID] = h
		}
		switch status {
		case "up":
			h.Up += cnt
		case "down":
			h.Down += cnt
		case "degraded":
			h.Degraded += cnt
		case "maintenance":
			h.Maintenance += cnt
		case "unreachable":
			h.Unreachable += cnt
		default:
			h.Unknown += cnt
		}
	}
	return out, rows.Err()
}

func (s *Store) mapPreviewsByIDs(ctx context.Context, tenantID string, mapIDs []string) (map[string]*model.MapPreview, error) {
	out := map[string]*model.MapPreview{}
	rows, err := s.Pool.Query(ctx, `
		select e.map_id::text, e.id::text, e.x, e.y, e.kind, coalesce(d.status,'')
		from map_elements e
		left join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid and e.map_id::text = any($2)
		  and e.kind in ('device','network','portal')
		order by e.created_at`, tenantID, mapIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var mapID string
		var n model.MapPreviewNode
		if err := rows.Scan(&mapID, &n.ID, &n.X, &n.Y, &n.Kind, &n.Status); err != nil {
			return nil, err
		}
		p := out[mapID]
		if p == nil {
			p = &model.MapPreview{Nodes: []model.MapPreviewNode{}, Links: []model.MapPreviewLink{}}
			out[mapID] = p
		}
		if len(p.Nodes) < 120 {
			p.Nodes = append(p.Nodes, n)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	lrows, err := s.Pool.Query(ctx, `
		select map_id::text, source_element_id::text, target_element_id::text
		from map_links
		where tenant_id=$1::uuid and map_id::text = any($2)`, tenantID, mapIDs)
	if err != nil {
		return out, nil
	}
	defer lrows.Close()
	for lrows.Next() {
		var mapID string
		var l model.MapPreviewLink
		if err := lrows.Scan(&mapID, &l.Source, &l.Target); err != nil {
			return out, nil
		}
		if p := out[mapID]; p != nil && len(p.Links) < 200 {
			p.Links = append(p.Links, l)
		}
	}
	return out, nil
}

func (s *Store) Map(ctx context.Context, tenantID, id string) (*model.Map, error) {
	return scanMap(s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, coalesce(site_id::text,''), name, coalesce(parent_map_id::text,''),
		       background, created_at, updated_at
		from maps where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID))
}

func (s *Store) MapBelongsToTenant(ctx context.Context, tenantID, id string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `select exists(select 1 from maps where id=$1::uuid and tenant_id=$2::uuid)`, id, tenantID).Scan(&ok)
	return ok, err
}

type CreateMapInput struct {
	Name        string
	SiteID      string
	ParentMapID string
	Background  json.RawMessage
}

func (s *Store) CreateMap(ctx context.Context, tenantID string, in CreateMapInput) (*model.Map, error) {
	if in.SiteID != "" {
		ok, err := s.SiteBelongsToTenant(ctx, tenantID, in.SiteID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrNotFound
		}
	}
	if in.ParentMapID != "" {
		ok, err := s.MapBelongsToTenant(ctx, tenantID, in.ParentMapID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrNotFound
		}
	}
	if len(in.Background) == 0 {
		in.Background = json.RawMessage(`{"variant":"dots"}`)
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into maps(tenant_id, site_id, name, parent_map_id, background)
		values($1::uuid, nullif($2,'')::uuid, $3, nullif($4,'')::uuid, $5::jsonb)
		returning id::text`, tenantID, in.SiteID, in.Name, in.ParentMapID, string(in.Background)).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrConflict
		}
		return nil, err
	}
	return s.Map(ctx, tenantID, id)
}

func (s *Store) UpdateMap(ctx context.Context, tenantID, id, name string, background json.RawMessage) (*model.Map, error) {
	var bg any
	if len(background) > 0 {
		bg = string(background)
	}
	tag, err := s.Pool.Exec(ctx, `
		update maps set name=coalesce(nullif($3,''), name),
		       background=coalesce($4::jsonb, background), updated_at=now()
		where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID, name, bg)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.Map(ctx, tenantID, id)
}

func (s *Store) LoadMap(ctx context.Context, tenantID, id string) (*model.MapView, error) {
	m, err := s.Map(ctx, tenantID, id)
	if err != nil {
		return nil, err
	}
	view := &model.MapView{Map: *m, Elements: []model.MapElement{}, Links: []model.MapLink{}, ChildMaps: []model.MapSummary{}}

	elements, deviceIDs, err := s.mapElements(ctx, tenantID, id)
	if err != nil {
		return nil, err
	}
	view.Elements = elements

	if len(deviceIDs) > 0 {
		latest, err := s.latestDeviceMetrics(ctx, tenantID, deviceIDs)
		if err != nil {
			return nil, err
		}
		sec, err := s.securityCountsByDevice(ctx, tenantID, deviceIDs)
		if err != nil {
			return nil, err
		}
		monSummary, _ := s.monitorSummaryByDevice(ctx, tenantID, deviceIDs)
		for idx := range view.Elements {
			if view.Elements[idx].DeviceID == nil {
				continue
			}
			devID := *view.Elements[idx].DeviceID
			if metrics, ok := latest[devID]; ok {
				view.Elements[idx].Metrics = metrics
			}
			if counts, ok := sec[devID]; ok {
				view.Elements[idx].Security = &model.ElementSecurity{Last24h: counts.total, Incidents: counts.incidents}
			}
			if ms, ok := monSummary[devID]; ok {
				view.Elements[idx].Monitors = ms
			}
		}
	}

	// Attach target map health rollup to portal elements.
	portalTargets := []string{}
	portalIdx := map[int]string{}
	for idx, el := range view.Elements {
		if el.Kind != "portal" || len(el.Config) == 0 {
			continue
		}
		var cfg struct {
			TargetMapID string `json:"target_map_id"`
		}
		if err := json.Unmarshal(el.Config, &cfg); err == nil && isUUID(cfg.TargetMapID) {
			portalIdx[idx] = cfg.TargetMapID
			portalTargets = append(portalTargets, cfg.TargetMapID)
		}
	}
	if len(portalTargets) > 0 {
		if ph, err := s.mapHealthByIDs(ctx, tenantID, portalTargets); err == nil {
			for idx, targetID := range portalIdx {
				if h, ok := ph[targetID]; ok {
					view.Elements[idx].PortalHealth = h
				} else {
					view.Elements[idx].PortalHealth = &model.MapHealth{}
				}
			}
		}
		if pp, err := s.mapPreviewsByIDs(ctx, tenantID, portalTargets); err == nil {
			for idx, targetID := range portalIdx {
				if prev, ok := pp[targetID]; ok {
					view.Elements[idx].PortalPreview = prev
				}
			}
		}
	}

	links, err := s.mapLinks(ctx, tenantID, id)
	if err != nil {
		return nil, err
	}
	if err := s.attachLinkMetrics(ctx, tenantID, links); err != nil {
		return nil, err
	}
	view.Links = links

	children, err := s.ChildMaps(ctx, tenantID, id)
	if err != nil {
		return nil, err
	}
	view.ChildMaps = children
	if m.ParentMapID != nil {
		parent, err := s.MapSummary(ctx, tenantID, *m.ParentMapID)
		if err == nil {
			view.ParentMap = parent
		}
	}
	return view, nil
}

func (s *Store) monitorSummaryByDevice(ctx context.Context, tenantID string, deviceIDs []string) (map[string]*model.ElementMonitors, error) {
	rows, err := s.Pool.Query(ctx, `
		select device_id::text, id::text, name, kind,
		       coalesce(last_status,'unknown'), last_value, coalesce(last_error,'')
		from monitors
		where tenant_id=$1::uuid and enabled=true and device_id::text = any($2)
		order by device_id,
		         case when last_status='down' then 0 when last_status='up' then 2 else 1 end,
		         name`, tenantID, deviceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]*model.ElementMonitors{}
	for rows.Next() {
		var devID string
		var item model.ElementMonitorItem
		if err := rows.Scan(&devID, &item.ID, &item.Name, &item.Kind, &item.Status, &item.ValueMs, &item.Error); err != nil {
			return nil, err
		}
		summary := out[devID]
		if summary == nil {
			summary = &model.ElementMonitors{}
			out[devID] = summary
		}
		summary.Total++
		switch item.Status {
		case "up":
			summary.Up++
		case "down":
			summary.Down++
		}
		if len(summary.Items) < 16 {
			summary.Items = append(summary.Items, item)
		}
	}
	return out, rows.Err()
}

func (s *Store) mapElements(ctx context.Context, tenantID, mapID string) ([]model.MapElement, []string, error) {
	rows, err := s.Pool.Query(ctx, `
		select e.id::text, e.tenant_id::text, e.map_id::text, coalesce(e.device_id::text,''), e.kind, e.label,
		       e.x, e.y, e.width, e.height, e.config, e.created_at,
		       coalesce(d.site_id::text,''), coalesce(d.name,''), coalesce(d.hostname,''), coalesce(d.vendor,''),
		       coalesce(d.model,''), coalesce(d.os,''), coalesce(host(d.primary_ip),''), coalesce(d.mac,''),
		       coalesce(d.status,''), coalesce(d.security_status,''), coalesce(d.source,''), coalesce(d.approved,false),
		       coalesce(d.parent_device_id::text,''), d.lat, d.lng, d.maintenance_until, coalesce(d.config,'{}'::jsonb),
		       d.last_seen_at, coalesce(d.created_at, now())
		from map_elements e
		left join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.map_id=$1::uuid and e.tenant_id=$2::uuid
		order by e.created_at`, mapID, tenantID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	out := []model.MapElement{}
	deviceIDs := []string{}
	for rows.Next() {
		var e model.MapElement
		var deviceID, parentDevID string
		var dev model.Device
		var lastSeen *time.Time
		if err := rows.Scan(&e.ID, &e.TenantID, &e.MapID, &deviceID, &e.Kind, &e.Label, &e.X, &e.Y, &e.Width, &e.Height,
			&e.Config, &e.CreatedAt, &dev.SiteID, &dev.Name, &dev.Hostname, &dev.Vendor, &dev.Model, &dev.OS, &dev.PrimaryIP,
			&dev.MAC, &dev.Status, &dev.SecurityStatus, &dev.Source, &dev.Approved,
			&parentDevID, &dev.Lat, &dev.Lng, &dev.MaintenanceUntil, &dev.Config,
			&lastSeen, &dev.CreatedAt); err != nil {
			return nil, nil, err
		}
		if deviceID != "" {
			e.DeviceID = &deviceID
			dev.ID = deviceID
			dev.TenantID = tenantID
			dev.LastSeenAt = lastSeen
			if parentDevID != "" {
				dev.ParentDeviceID = &parentDevID
			}
			e.Device = &dev
			deviceIDs = append(deviceIDs, deviceID)
		}
		out = append(out, e)
	}
	return out, deviceIDs, rows.Err()
}

func (s *Store) mapLinks(ctx context.Context, tenantID, mapID string) ([]model.MapLink, error) {
	rows, err := s.Pool.Query(ctx, `
		select l.id::text, l.tenant_id::text, l.map_id::text, l.source_element_id::text, l.target_element_id::text,
		       coalesce(l.physical_link_id::text,''),
		       coalesce(l.source_interface_id::text, pl.a_interface_id::text, ''),
		       coalesce(l.target_interface_id::text, pl.b_interface_id::text, ''),
		       coalesce(si.name, ''), coalesce(ti.name, ''),
		       l.source_handle, l.target_handle, l.label, coalesce(l.config, '{}'::jsonb), l.created_at,
		       coalesce(nullif(pl.capacity_bps,0), nullif(si.speed_bps,0), nullif(ti.speed_bps,0), 0),
		       case
		         when si.status='down' or ti.status='down' then 'down'
		         when si.status='up' or ti.status='up' then 'up'
		         else 'unknown'
		       end
		from map_links l
		left join physical_links pl on pl.id=l.physical_link_id and pl.tenant_id=l.tenant_id
		left join interfaces si on si.id=l.source_interface_id and si.tenant_id=l.tenant_id
		left join interfaces ti on ti.id=l.target_interface_id and ti.tenant_id=l.tenant_id
		where l.map_id=$1::uuid and l.tenant_id=$2::uuid
		order by l.created_at`, mapID, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.MapLink{}
	for rows.Next() {
		var l model.MapLink
		var physID, srcIface, dstIface, ifStatus string
		var capacity int64
		if err := rows.Scan(&l.ID, &l.TenantID, &l.MapID, &l.SourceElementID, &l.TargetElementID,
			&physID, &srcIface, &dstIface, &l.SourceInterfaceName, &l.TargetInterfaceName,
			&l.SourceHandle, &l.TargetHandle, &l.Label, &l.Config, &l.CreatedAt, &capacity, &ifStatus); err != nil {
			return nil, err
		}
		if physID != "" {
			l.PhysicalLinkID = &physID
		}
		if srcIface != "" {
			l.SourceInterfaceID = &srcIface
		}
		if dstIface != "" {
			l.TargetInterfaceID = &dstIface
		}
		// Allow explicit config.capacity_bps to fill in capacity when interfaces lack speed.
		if capacity == 0 && len(l.Config) > 0 {
			var cfg struct {
				CapacityBps int64 `json:"capacity_bps"`
			}
			if err := json.Unmarshal(l.Config, &cfg); err == nil && cfg.CapacityBps > 0 {
				capacity = cfg.CapacityBps
			}
		}
		l.Metrics = &model.LinkMetrics{CapacityBps: capacity, Status: ifStatus}
		out = append(out, l)
	}
	return out, rows.Err()
}

func (s *Store) attachLinkMetrics(ctx context.Context, tenantID string, links []model.MapLink) error {
	if len(links) == 0 {
		return nil
	}
	ids := []string{}
	seen := map[string]bool{}
	for _, l := range links {
		for _, id := range []*string{l.SourceInterfaceID, l.TargetInterfaceID} {
			if id != nil && !seen[*id] {
				seen[*id] = true
				ids = append(ids, *id)
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := s.Pool.Query(ctx, `
		select interface_id::text, metric, value, source, recorded_at
		from (
			select distinct on (interface_id, metric) interface_id, metric, value, source, recorded_at
			from metric_samples
			where tenant_id=$1::uuid and interface_id::text = any($2)
			  and metric in ('rx_bps','tx_bps','utilization')
			  and recorded_at > now() - interval '10 minutes'
			order by interface_id, metric, recorded_at desc
		) latest`, tenantID, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	type ifaceMetric struct {
		value  float64
		source string
		at     time.Time
	}
	metrics := map[string]map[string]ifaceMetric{}
	for rows.Next() {
		var iface, metric, source string
		var value float64
		var at time.Time
		if err := rows.Scan(&iface, &metric, &value, &source, &at); err != nil {
			return err
		}
		if metrics[iface] == nil {
			metrics[iface] = map[string]ifaceMetric{}
		}
		metrics[iface][metric] = ifaceMetric{value: value, source: source, at: at}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for idx := range links {
		l := &links[idx]
		if l.Metrics == nil {
			l.Metrics = &model.LinkMetrics{Status: "unknown"}
		}
		// Never mask a down physical/bridge interface with stale traffic samples.
		if l.Metrics.Status == "down" {
			l.Metrics.RxBps = 0
			l.Metrics.TxBps = 0
			l.Metrics.Utilization = 0
			continue
		}
		iface := l.SourceInterfaceID
		if iface == nil {
			iface = l.TargetInterfaceID
		}
		if iface == nil {
			continue
		}
		m := metrics[*iface]
		if m == nil && l.TargetInterfaceID != nil && *l.TargetInterfaceID != *iface {
			m = metrics[*l.TargetInterfaceID]
		}
		if m == nil {
			continue
		}
		if v, ok := m["rx_bps"]; ok {
			l.Metrics.RxBps = v.value
			l.Metrics.Source = v.source
			l.Metrics.RecordedAt = &v.at
			l.Metrics.Status = "up"
		}
		if v, ok := m["tx_bps"]; ok {
			l.Metrics.TxBps = v.value
			if v.source != "" {
				l.Metrics.Source = v.source
			}
		}
		if v, ok := m["utilization"]; ok {
			l.Metrics.Utilization = v.value
		}
	}
	return nil
}

func (s *Store) latestDeviceMetrics(ctx context.Context, tenantID string, deviceIDs []string) (map[string]map[string]float64, error) {
	rows, err := s.Pool.Query(ctx, `
		select device_id::text, metric, value
		from (
			select distinct on (device_id, metric) device_id, metric, value, recorded_at
			from metric_samples
			where tenant_id=$1::uuid and device_id::text = any($2) and interface_id is null
			  and metric in ('cpu_percent','mem_percent','latency_ms','uptime_seconds')
			  and recorded_at > now() - interval '10 minutes'
			order by device_id, metric, recorded_at desc
		) latest`, tenantID, deviceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[string]float64{}
	for rows.Next() {
		var deviceID, metric string
		var value float64
		if err := rows.Scan(&deviceID, &metric, &value); err != nil {
			return nil, err
		}
		if out[deviceID] == nil {
			out[deviceID] = map[string]float64{}
		}
		out[deviceID][metric] = value
	}
	return out, rows.Err()
}

type securityCounts struct {
	total     int
	incidents int
}

func (s *Store) securityCountsByDevice(ctx context.Context, tenantID string, deviceIDs []string) (map[string]securityCounts, error) {
	rows, err := s.Pool.Query(ctx, `
		select device_id::text, count(*), count(*) filter (where kind='incident')
		from security_events
		where tenant_id=$1::uuid and device_id::text = any($2) and occurred_at > now() - interval '24 hours'
		group by device_id`, tenantID, deviceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]securityCounts{}
	for rows.Next() {
		var deviceID string
		var c securityCounts
		if err := rows.Scan(&deviceID, &c.total, &c.incidents); err != nil {
			return nil, err
		}
		out[deviceID] = c
	}
	return out, rows.Err()
}

func (s *Store) MapSummary(ctx context.Context, tenantID, id string) (*model.MapSummary, error) {
	var m model.MapSummary
	var parentID, siteID string
	err := s.Pool.QueryRow(ctx, `
		select m.id::text, m.name, coalesce(m.parent_map_id::text,''), coalesce(m.site_id::text,''), m.updated_at,
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id),
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id and e.device_id is not null),
		       (select count(*) from map_links l where l.map_id=m.id and l.tenant_id=m.tenant_id)
		from maps m where m.id=$1::uuid and m.tenant_id=$2::uuid`, id, tenantID).
		Scan(&m.ID, &m.Name, &parentID, &siteID, &m.UpdatedAt, &m.ElementCount, &m.DeviceCount, &m.LinkCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if parentID != "" {
		m.ParentMapID = &parentID
	}
	if siteID != "" {
		m.SiteID = &siteID
	}
	return &m, err
}

func (s *Store) ChildMaps(ctx context.Context, tenantID, parentID string) ([]model.MapSummary, error) {
	rows, err := s.Pool.Query(ctx, `
		select m.id::text, m.name, coalesce(m.parent_map_id::text,''), coalesce(m.site_id::text,''), m.updated_at,
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id),
		       (select count(*) from map_elements e where e.map_id=m.id and e.tenant_id=m.tenant_id and e.device_id is not null),
		       (select count(*) from map_links l where l.map_id=m.id and l.tenant_id=m.tenant_id)
		from maps m where m.tenant_id=$1::uuid and m.parent_map_id=$2::uuid order by m.name`, tenantID, parentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.MapSummary{}
	for rows.Next() {
		var m model.MapSummary
		var parent, site string
		if err := rows.Scan(&m.ID, &m.Name, &parent, &site, &m.UpdatedAt, &m.ElementCount, &m.DeviceCount, &m.LinkCount); err != nil {
			return nil, err
		}
		if parent != "" {
			m.ParentMapID = &parent
		}
		if site != "" {
			m.SiteID = &site
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

type LayoutUpdate struct {
	ID string  `json:"id"`
	X  float64 `json:"x"`
	Y  float64 `json:"y"`
}

func (s *Store) SaveLayout(ctx context.Context, tenantID, mapID string, updates []LayoutUpdate) error {
	if len(updates) == 0 {
		return nil
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, u := range updates {
		tag, err := tx.Exec(ctx, `
			update map_elements set x=$1, y=$2
			where id=$3::uuid and map_id=$4::uuid and tenant_id=$5::uuid`, u.X, u.Y, u.ID, mapID, tenantID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
	}
	if _, err := tx.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type AddElementInput struct {
	Kind     string
	DeviceID string
	Label    string
	X        float64
	Y        float64
	Width    float64
	Height   float64
	Config   json.RawMessage
}

func (s *Store) AddElement(ctx context.Context, tenantID, mapID string, in AddElementInput) (*model.MapElement, error) {
	ok, err := s.MapBelongsToTenant(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrNotFound
	}
	if in.Kind == "device" {
		if in.DeviceID == "" {
			return nil, fmt.Errorf("%w: device_id is required for device elements", ErrInvalid)
		}
		device, err := s.Device(ctx, tenantID, in.DeviceID)
		if err != nil {
			return nil, err
		}
		if !device.Approved {
			return nil, fmt.Errorf("%w: device must be approved before adding it to a map", ErrInvalid)
		}
	}
	if in.Kind == "portal" && len(in.Config) > 0 {
		var cfg struct {
			TargetMapID string `json:"target_map_id"`
		}
		if err := json.Unmarshal(in.Config, &cfg); err != nil || cfg.TargetMapID == "" {
			return nil, fmt.Errorf("%w: portal elements require config.target_map_id", ErrInvalid)
		}
		if !isUUID(cfg.TargetMapID) {
			return nil, fmt.Errorf("%w: target map not found", ErrInvalid)
		}
		ok, err := s.MapBelongsToTenant(ctx, tenantID, cfg.TargetMapID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, fmt.Errorf("%w: target map not found", ErrInvalid)
		}
	}
	if in.Width <= 0 {
		in.Width = 180
	}
	if in.Height <= 0 {
		in.Height = 80
	}
	if err := validateElementExtent(in.Width, in.Height); err != nil {
		return nil, err
	}
	if in.Label != "" && utf8.RuneCountInString(in.Label) > maxElementLabelRunes {
		return nil, fmt.Errorf("%w: label must be at most %d characters", ErrInvalid, maxElementLabelRunes)
	}
	if len(in.Config) > maxElementConfigSize {
		return nil, fmt.Errorf("%w: config exceeds %d bytes", ErrInvalid, maxElementConfigSize)
	}
	if len(in.Config) == 0 {
		in.Config = json.RawMessage(`{}`)
	}
	var id string
	err = s.Pool.QueryRow(ctx, `
		insert into map_elements(tenant_id, map_id, device_id, kind, label, x, y, width, height, config)
		values($1::uuid,$2::uuid,nullif($3,'')::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)
		returning id::text`,
		tenantID, mapID, in.DeviceID, in.Kind, in.Label, in.X, in.Y, in.Width, in.Height, string(in.Config)).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrConflict
		}
		return nil, err
	}
	view, err := s.LoadMap(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	for _, element := range view.Elements {
		if element.ID == id {
			return &element, nil
		}
	}
	return nil, ErrNotFound
}

func (s *Store) DeleteElement(ctx context.Context, tenantID, mapID, elementID string) error {
	tag, err := s.Pool.Exec(ctx, `
		delete from map_elements where id=$1::uuid and map_id=$2::uuid and tenant_id=$3::uuid`, elementID, mapID, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	return nil
}

// Limits enforced when an element is created or patched (PRD §4.1).
const (
	maxElementLabelRunes = 200
	maxElementConfigSize = 64 << 10 // 64 KiB of JSON
	maxElementExtent     = 20000
)

type UpdateElementInput struct {
	// Every field is optional; nil means "leave unchanged".
	Label  *string
	X      *float64
	Y      *float64
	Width  *float64
	Height *float64
	Config json.RawMessage
}

func validateElementExtent(width, height float64) error {
	if width <= 0 || height <= 0 || width > maxElementExtent || height > maxElementExtent {
		return fmt.Errorf("%w: width and height must be between 1 and %d", ErrInvalid, maxElementExtent)
	}
	return nil
}

// UpdateElement patches the editable attributes of a map element. The element
// must belong to the given map and tenant; nothing outside that scope can be
// reached through this call.
func (s *Store) UpdateElement(ctx context.Context, tenantID, mapID, elementID string, in UpdateElementInput) (*model.MapElement, error) {
	var kind string
	var currentWidth, currentHeight float64
	err := s.Pool.QueryRow(ctx, `
		select kind, width, height from map_elements
		where id=$1::uuid and map_id=$2::uuid and tenant_id=$3::uuid`,
		elementID, mapID, tenantID).Scan(&kind, &currentWidth, &currentHeight)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if in.Label != nil && utf8.RuneCountInString(*in.Label) > maxElementLabelRunes {
		return nil, fmt.Errorf("%w: label must be at most %d characters", ErrInvalid, maxElementLabelRunes)
	}
	width, height := currentWidth, currentHeight
	if in.Width != nil {
		width = *in.Width
	}
	if in.Height != nil {
		height = *in.Height
	}
	if in.Width != nil || in.Height != nil {
		if err := validateElementExtent(width, height); err != nil {
			return nil, err
		}
	}
	if len(in.Config) > maxElementConfigSize {
		return nil, fmt.Errorf("%w: config exceeds %d bytes", ErrInvalid, maxElementConfigSize)
	}
	if kind == "portal" && len(in.Config) > 0 {
		var cfg struct {
			TargetMapID string `json:"target_map_id"`
		}
		if err := json.Unmarshal(in.Config, &cfg); err != nil || cfg.TargetMapID == "" {
			return nil, fmt.Errorf("%w: portal elements require config.target_map_id", ErrInvalid)
		}
		if !isUUID(cfg.TargetMapID) {
			return nil, fmt.Errorf("%w: target map not found", ErrInvalid)
		}
		ok, err := s.MapBelongsToTenant(ctx, tenantID, cfg.TargetMapID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, fmt.Errorf("%w: target map not found", ErrInvalid)
		}
	}
	if in.Label != nil && kind == "device" && strings.TrimSpace(*in.Label) == "" {
		return nil, fmt.Errorf("%w: device elements keep their device name", ErrInvalid)
	}

	set := []string{}
	args := []any{}
	add := func(column string, value any, cast string) {
		args = append(args, value)
		set = append(set, fmt.Sprintf("%s=$%d%s", column, len(args), cast))
	}
	if in.Label != nil {
		add("label", *in.Label, "")
	}
	if in.X != nil {
		add("x", *in.X, "")
	}
	if in.Y != nil {
		add("y", *in.Y, "")
	}
	if in.Width != nil {
		add("width", *in.Width, "")
	}
	if in.Height != nil {
		add("height", *in.Height, "")
	}
	if len(in.Config) > 0 {
		add("config", string(in.Config), "::jsonb")
	}
	if len(set) == 0 {
		return s.elementByID(ctx, tenantID, mapID, elementID)
	}
	args = append(args, elementID, mapID, tenantID)
	query := fmt.Sprintf(`
		update map_elements set %s
		where id=$%d::uuid and map_id=$%d::uuid and tenant_id=$%d::uuid`,
		strings.Join(set, ", "), len(args)-2, len(args)-1, len(args))
	tag, err := s.Pool.Exec(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	return s.elementByID(ctx, tenantID, mapID, elementID)
}

// elementByID reloads one element through the map view so the response carries
// the same shape (device, metrics, security) as GET /maps/{id}.
func (s *Store) elementByID(ctx context.Context, tenantID, mapID, elementID string) (*model.MapElement, error) {
	view, err := s.LoadMap(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	for _, element := range view.Elements {
		if element.ID == elementID {
			return &element, nil
		}
	}
	return nil, ErrNotFound
}

// ErrMapInUse is returned when a map still has submaps or portal elements
// pointing at it; deleting it would leave the topology inconsistent.
var ErrMapInUse = errors.New("map in use")

// DeleteMap removes a map together with its elements and links. Submaps and
// portals that reference the map block the deletion instead of being orphaned.
func (s *Store) DeleteMap(ctx context.Context, tenantID, mapID string) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var children, portals int
	if err := tx.QueryRow(ctx, `
		select count(*) from maps where parent_map_id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID).Scan(&children); err != nil {
		return err
	}
	if err := tx.QueryRow(ctx, `
		select count(*) from map_elements
		where kind='portal' and tenant_id=$2::uuid and config->>'target_map_id'=$1`, mapID, tenantID).Scan(&portals); err != nil {
		return err
	}
	if children > 0 || portals > 0 {
		return fmt.Errorf("%w: %d submap(s) and %d portal(s) reference this map", ErrMapInUse, children, portals)
	}
	tag, err := tx.Exec(ctx, `delete from maps where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

type CreateLinkInput struct {
	SourceElementID   string
	TargetElementID   string
	SourceInterfaceID string
	TargetInterfaceID string
	SourceHandle      string
	TargetHandle      string
	Label             string
	Config            json.RawMessage
}

type UpdateLinkInput struct {
	SourceInterfaceID *string
	TargetInterfaceID *string
	SourceHandle      *string
	TargetHandle      *string
	Label             *string
	Config            json.RawMessage
}

// requireInterfaceDevice checks that the bound interface belongs to the
// device the element points at, so a link never samples someone else's port.
func (s *Store) requireInterfaceDevice(ctx context.Context, tenantID, interfaceID, deviceID string) error {
	iface, err := s.Interface(ctx, tenantID, interfaceID)
	if err != nil {
		return err
	}
	if iface.DeviceID != deviceID {
		return fmt.Errorf("interface does not belong to the linked device")
	}
	return nil
}

func (s *Store) CreateLink(ctx context.Context, tenantID, mapID string, in CreateLinkInput) (*model.MapLink, error) {
	if in.SourceElementID == in.TargetElementID {
		return nil, fmt.Errorf("source and target elements must differ")
	}
	var srcKind, srcDevice, dstKind, dstDevice string
	err := s.Pool.QueryRow(ctx, `
		select kind, coalesce(device_id::text,'') from map_elements
		where id=$1::uuid and map_id=$2::uuid and tenant_id=$3::uuid`, in.SourceElementID, mapID, tenantID).Scan(&srcKind, &srcDevice)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	err = s.Pool.QueryRow(ctx, `
		select kind, coalesce(device_id::text,'') from map_elements
		where id=$1::uuid and map_id=$2::uuid and tenant_id=$3::uuid`, in.TargetElementID, mapID, tenantID).Scan(&dstKind, &dstDevice)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	connectable := func(kind, dev string) bool {
		return (kind == "device" && dev != "") || kind == "network" || kind == "portal"
	}
	if !connectable(srcKind, srcDevice) || !connectable(dstKind, dstDevice) {
		return nil, fmt.Errorf("links must connect device, network, or portal elements")
	}
	if srcDevice != "" && srcDevice == dstDevice {
		return nil, fmt.Errorf("a device cannot link to itself")
	}

	// A link can be bound on both ends (agent/UI discovered) or on the
	// measured side only (The Dude names just one side through its tx
	// monitor), or unbound (logical / cloud link).
	var physID string
	if in.SourceInterfaceID != "" && in.TargetInterfaceID != "" {
		if srcDevice == "" || dstDevice == "" {
			return nil, fmt.Errorf("interfaces can only be bound to device elements")
		}
		srcIface, err := s.Interface(ctx, tenantID, in.SourceInterfaceID)
		if err != nil {
			return nil, err
		}
		dstIface, err := s.Interface(ctx, tenantID, in.TargetInterfaceID)
		if err != nil {
			return nil, err
		}
		if srcIface.DeviceID != srcDevice || dstIface.DeviceID != dstDevice {
			return nil, fmt.Errorf("interfaces do not belong to the linked devices")
		}
		err = s.Pool.QueryRow(ctx, `
			insert into physical_links(tenant_id, a_interface_id, b_interface_id, capacity_bps)
			values($1::uuid,$2::uuid,$3::uuid, least(nullif($4,0), nullif($5,0)))
			on conflict (a_interface_id, b_interface_id) do update set capacity_bps=excluded.capacity_bps
			returning id::text`,
			tenantID, srcIface.ID, dstIface.ID, srcIface.SpeedBps, dstIface.SpeedBps).Scan(&physID)
		if err != nil {
			return nil, err
		}
	} else if in.SourceInterfaceID != "" {
		if srcDevice == "" {
			return nil, fmt.Errorf("source interface requires a device element")
		}
		if err := s.requireInterfaceDevice(ctx, tenantID, in.SourceInterfaceID, srcDevice); err != nil {
			return nil, err
		}
	} else if in.TargetInterfaceID != "" {
		if dstDevice == "" {
			return nil, fmt.Errorf("target interface requires a device element")
		}
		if err := s.requireInterfaceDevice(ctx, tenantID, in.TargetInterfaceID, dstDevice); err != nil {
			return nil, err
		}
	}

	cfg := string(in.Config)
	if cfg == "" {
		cfg = "{}"
	}
	var linkID string
	err = s.Pool.QueryRow(ctx, `
		insert into map_links(tenant_id, map_id, source_element_id, target_element_id, physical_link_id,
		                      source_interface_id, target_interface_id, source_handle, target_handle, label, config)
		values($1::uuid,$2::uuid,$3::uuid,$4::uuid,nullif($5,'')::uuid,
		       nullif($6,'')::uuid, nullif($7,'')::uuid, $8, $9, $10, $11::jsonb)
		returning id::text`,
		tenantID, mapID, in.SourceElementID, in.TargetElementID, physID,
		in.SourceInterfaceID, in.TargetInterfaceID,
		in.SourceHandle, in.TargetHandle, in.Label, cfg).Scan(&linkID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrConflict
		}
		return nil, err
	}
	_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	links, err := s.mapLinks(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	if err := s.attachLinkMetrics(ctx, tenantID, links); err != nil {
		return nil, err
	}
	for _, link := range links {
		if link.ID == linkID {
			return &link, nil
		}
	}
	return nil, ErrNotFound
}

// UpdateLink patches an existing map link's label, interfaces, handles or visual config.
func (s *Store) UpdateLink(ctx context.Context, tenantID, mapID, linkID string, in UpdateLinkInput) (*model.MapLink, error) {
	var srcEl, dstEl, srcDev, dstDev string
	err := s.Pool.QueryRow(ctx, `
		select l.source_element_id::text, l.target_element_id::text,
		       coalesce(se.device_id::text,''), coalesce(te.device_id::text,'')
		from map_links l
		join map_elements se on se.id=l.source_element_id
		join map_elements te on te.id=l.target_element_id
		where l.id=$1::uuid and l.map_id=$2::uuid and l.tenant_id=$3::uuid`,
		linkID, mapID, tenantID).Scan(&srcEl, &dstEl, &srcDev, &dstDev)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if in.SourceInterfaceID != nil && *in.SourceInterfaceID != "" {
		if srcDev == "" {
			return nil, fmt.Errorf("%w: source element has no device", ErrInvalid)
		}
		if err := s.requireInterfaceDevice(ctx, tenantID, *in.SourceInterfaceID, srcDev); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	if in.TargetInterfaceID != nil && *in.TargetInterfaceID != "" {
		if dstDev == "" {
			return nil, fmt.Errorf("%w: target element has no device", ErrInvalid)
		}
		if err := s.requireInterfaceDevice(ctx, tenantID, *in.TargetInterfaceID, dstDev); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	if len(in.Config) > maxElementConfigSize {
		return nil, fmt.Errorf("%w: config exceeds %d bytes", ErrInvalid, maxElementConfigSize)
	}

	set := []string{}
	args := []any{}
	add := func(col string, val any, cast string) {
		args = append(args, val)
		set = append(set, fmt.Sprintf("%s=$%d%s", col, len(args), cast))
	}
	if in.Label != nil {
		add("label", strings.TrimSpace(*in.Label), "")
	}
	if in.SourceHandle != nil {
		add("source_handle", strings.TrimSpace(*in.SourceHandle), "")
	}
	if in.TargetHandle != nil {
		add("target_handle", strings.TrimSpace(*in.TargetHandle), "")
	}
	if in.SourceInterfaceID != nil {
		args = append(args, *in.SourceInterfaceID)
		set = append(set, fmt.Sprintf("source_interface_id=nullif($%d,'')::uuid", len(args)))
	}
	if in.TargetInterfaceID != nil {
		args = append(args, *in.TargetInterfaceID)
		set = append(set, fmt.Sprintf("target_interface_id=nullif($%d,'')::uuid", len(args)))
	}
	if len(in.Config) > 0 {
		add("config", string(in.Config), "::jsonb")
	}
	if len(set) > 0 {
		args = append(args, linkID, mapID, tenantID)
		q := fmt.Sprintf(`update map_links set %s where id=$%d::uuid and map_id=$%d::uuid and tenant_id=$%d::uuid`,
			strings.Join(set, ", "), len(args)-2, len(args)-1, len(args))
		if _, err := s.Pool.Exec(ctx, q, args...); err != nil {
			return nil, err
		}
		_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	}
	links, err := s.mapLinks(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	if err := s.attachLinkMetrics(ctx, tenantID, links); err != nil {
		return nil, err
	}
	for _, link := range links {
		if link.ID == linkID {
			return &link, nil
		}
	}
	return nil, ErrNotFound
}

// CloneMap duplicates a map together with all its elements (remapping group_ids) and links.
func (s *Store) CloneMap(ctx context.Context, tenantID, sourceMapID, newName string) (*model.Map, error) {
	src, err := s.LoadMap(ctx, tenantID, sourceMapID)
	if err != nil {
		return nil, err
	}
	siteID := ""
	if src.Map.SiteID != nil {
		siteID = *src.Map.SiteID
	}
	parentID := ""
	if src.Map.ParentMapID != nil {
		parentID = *src.Map.ParentMapID
	}
	cloned, err := s.CreateMap(ctx, tenantID, CreateMapInput{
		Name:        newName,
		SiteID:      siteID,
		ParentMapID: parentID,
		Background:  src.Map.Background,
	})
	if err != nil {
		return nil, err
	}
	// Create groups first so member group_ids remap cleanly.
	idMap := map[string]string{}
	ordered := make([]model.MapElement, 0, len(src.Elements))
	for _, el := range src.Elements {
		if el.Kind == "group" {
			ordered = append(ordered, el)
		}
	}
	for _, el := range src.Elements {
		if el.Kind != "group" {
			ordered = append(ordered, el)
		}
	}
	for _, el := range ordered {
		devID := ""
		if el.DeviceID != nil {
			devID = *el.DeviceID
		}
		cfg := el.Config
		if len(cfg) > 0 {
			var m map[string]any
			if json.Unmarshal(cfg, &m) == nil {
				if gid, ok := m["group_id"].(string); ok {
					if mapped, exists := idMap[gid]; exists {
						m["group_id"] = mapped
						if raw, err := json.Marshal(m); err == nil {
							cfg = raw
						}
					}
				}
			}
		}
		created, err := s.AddElement(ctx, tenantID, cloned.ID, AddElementInput{
			Kind: el.Kind, DeviceID: devID, Label: el.Label,
			X: el.X, Y: el.Y, Width: el.Width, Height: el.Height, Config: cfg,
		})
		if err != nil {
			return nil, err
		}
		idMap[el.ID] = created.ID
	}
	for _, l := range src.Links {
		newSrc, okA := idMap[l.SourceElementID]
		newDst, okB := idMap[l.TargetElementID]
		if !okA || !okB {
			continue
		}
		srcIf, dstIf := "", ""
		if l.SourceInterfaceID != nil {
			srcIf = *l.SourceInterfaceID
		}
		if l.TargetInterfaceID != nil {
			dstIf = *l.TargetInterfaceID
		}
		_, _ = s.CreateLink(ctx, tenantID, cloned.ID, CreateLinkInput{
			SourceElementID: newSrc, TargetElementID: newDst,
			SourceInterfaceID: srcIf, TargetInterfaceID: dstIf,
			SourceHandle: l.SourceHandle, TargetHandle: l.TargetHandle,
			Label: l.Label, Config: l.Config,
		})
	}
	return cloned, nil
}

func (s *Store) DeleteLink(ctx context.Context, tenantID, mapID, linkID string) error {
	tag, err := s.Pool.Exec(ctx, `
		delete from map_links where id=$1::uuid and map_id=$2::uuid and tenant_id=$3::uuid`, linkID, mapID, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
	return nil
}

func (s *Store) TouchMap(ctx context.Context, tenantID, mapID string) {
	_, _ = s.Pool.Exec(ctx, `update maps set updated_at=now() where id=$1::uuid and tenant_id=$2::uuid`, mapID, tenantID)
}

package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/monitorloom/monitorloom/internal/model"
)

type DeviceFilter struct {
	SiteID   string
	Status   string
	Query    string
	Approved *bool
}

func (s *Store) Devices(ctx context.Context, tenantID string, f DeviceFilter) ([]model.Device, error) {
	query := `
		select id::text, tenant_id::text, site_id::text, name, hostname, vendor, model, os,
		       coalesce(host(primary_ip),''), mac, status, security_status, source, approved,
		       coalesce(parent_device_id::text,''), lat, lng, maintenance_until, config,
		       last_seen_at, created_at
		from devices where tenant_id=$1::uuid`
	args := []any{tenantID}
	n := 2
	if f.SiteID != "" {
		query += fmt.Sprintf(` and site_id=$%d::uuid`, n)
		args = append(args, f.SiteID)
		n++
	}
	if f.Status != "" {
		query += fmt.Sprintf(` and status=$%d`, n)
		args = append(args, f.Status)
		n++
	}
	if f.Approved != nil {
		query += fmt.Sprintf(` and approved=$%d`, n)
		args = append(args, *f.Approved)
		n++
	}
	if f.Query != "" {
		query += fmt.Sprintf(` and (name ilike $%d or hostname ilike $%d or coalesce(host(primary_ip),'') ilike $%d or mac ilike $%d)`, n, n, n, n)
		args = append(args, "%"+f.Query+"%")
		n++
	}
	query += ` order by name`
	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Device{}
	for rows.Next() {
		var d model.Device
		var parentID string
		if err := rows.Scan(&d.ID, &d.TenantID, &d.SiteID, &d.Name, &d.Hostname, &d.Vendor, &d.Model, &d.OS,
			&d.PrimaryIP, &d.MAC, &d.Status, &d.SecurityStatus, &d.Source, &d.Approved,
			&parentID, &d.Lat, &d.Lng, &d.MaintenanceUntil, &d.Config,
			&d.LastSeenAt, &d.CreatedAt); err != nil {
			return nil, err
		}
		if parentID != "" {
			d.ParentDeviceID = &parentID
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) Device(ctx context.Context, tenantID, id string) (*model.Device, error) {
	var d model.Device
	var parentID string
	err := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, site_id::text, name, hostname, vendor, model, os,
		       coalesce(host(primary_ip),''), mac, status, security_status, source, approved,
		       coalesce(parent_device_id::text,''), lat, lng, maintenance_until, config,
		       last_seen_at, created_at
		from devices where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID).
		Scan(&d.ID, &d.TenantID, &d.SiteID, &d.Name, &d.Hostname, &d.Vendor, &d.Model, &d.OS,
			&d.PrimaryIP, &d.MAC, &d.Status, &d.SecurityStatus, &d.Source, &d.Approved,
			&parentID, &d.Lat, &d.Lng, &d.MaintenanceUntil, &d.Config,
			&d.LastSeenAt, &d.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if parentID != "" {
		d.ParentDeviceID = &parentID
	}
	return &d, err
}

// DeviceIDByPrimaryIP resolves the approved inventory device with this exact
// primary IP inside the tenant. The setup wizard uses it to pin the sealed
// MikroTik configuration to the row that The Dude imported. A non-IP host
// simply matches nothing (ErrNotFound).
func (s *Store) DeviceIDByPrimaryIP(ctx context.Context, tenantID, ip string) (string, error) {
	var id string
	err := s.Pool.QueryRow(ctx, `
		select id::text from devices
		where tenant_id=$1::uuid and approved and host(primary_ip)=lower($2)
		limit 1`, tenantID, ip).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return id, err
}

type CreateDeviceInput struct {
	SiteID         string
	Name           string
	Hostname       string
	Vendor         string
	Model          string
	OS             string
	PrimaryIP      string
	MAC            string
	Source         string
	Approved       bool
	ParentDeviceID string
	Lat            *float64
	Lng            *float64
	Config         json.RawMessage
}

func (s *Store) CreateDevice(ctx context.Context, tenantID string, in CreateDeviceInput) (*model.Device, error) {
	cfg := string(in.Config)
	if cfg == "" {
		cfg = "{}"
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into devices(tenant_id, site_id, name, hostname, vendor, model, os, primary_ip, mac, source, approved, status, parent_device_id, lat, lng, config)
		values($1::uuid,$2::uuid,$3,$4,$5,$6,$7,nullif($8,'')::inet,$9,$10,$11,'unknown',nullif($12,'')::uuid,$13,$14,$15::jsonb)
		returning id::text`,
		tenantID, in.SiteID, in.Name, in.Hostname, in.Vendor, in.Model, in.OS, in.PrimaryIP, in.MAC, in.Source, in.Approved, in.ParentDeviceID, in.Lat, in.Lng, cfg).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrConflict
		}
		return nil, err
	}
	return s.Device(ctx, tenantID, id)
}

type UpdateDeviceInput struct {
	Name             *string
	Hostname         *string
	Vendor           *string
	Model            *string
	OS               *string
	PrimaryIP        *string
	MAC              *string
	Status           *string
	SecurityStatus   *string
	ParentDeviceID   *string // empty string clears parent
	Lat              *float64
	Lng              *float64
	ClearGeo         bool
	MaintenanceUntil *time.Time
	ClearMaintenance bool
	Config           json.RawMessage
}

func (s *Store) UpdateDevice(ctx context.Context, tenantID, id string, in UpdateDeviceInput) (*model.Device, error) {
	if in.ParentDeviceID != nil && *in.ParentDeviceID != "" {
		if *in.ParentDeviceID == id {
			return nil, fmt.Errorf("%w: device cannot depend on itself", ErrInvalid)
		}
		if _, err := s.Device(ctx, tenantID, *in.ParentDeviceID); err != nil {
			return nil, fmt.Errorf("%w: parent device not found", ErrInvalid)
		}
	}
	set := []string{}
	args := []any{}
	add := func(col string, val any, cast string) {
		args = append(args, val)
		set = append(set, fmt.Sprintf("%s=$%d%s", col, len(args), cast))
	}
	if in.Name != nil {
		add("name", strings.TrimSpace(*in.Name), "")
	}
	if in.Hostname != nil {
		add("hostname", strings.TrimSpace(*in.Hostname), "")
	}
	if in.Vendor != nil {
		add("vendor", strings.TrimSpace(*in.Vendor), "")
	}
	if in.Model != nil {
		add("model", strings.TrimSpace(*in.Model), "")
	}
	if in.OS != nil {
		add("os", strings.TrimSpace(*in.OS), "")
	}
	if in.PrimaryIP != nil {
		args = append(args, strings.TrimSpace(*in.PrimaryIP))
		set = append(set, fmt.Sprintf("primary_ip=nullif($%d,'')::inet", len(args)))
	}
	if in.MAC != nil {
		add("mac", strings.TrimSpace(*in.MAC), "")
	}
	if in.Status != nil && *in.Status != "" {
		add("status", *in.Status, "")
	}
	if in.SecurityStatus != nil && *in.SecurityStatus != "" {
		add("security_status", *in.SecurityStatus, "")
	}
	if in.ParentDeviceID != nil {
		args = append(args, *in.ParentDeviceID)
		set = append(set, fmt.Sprintf("parent_device_id=nullif($%d,'')::uuid", len(args)))
	}
	if in.ClearGeo {
		set = append(set, "lat=null", "lng=null")
	} else {
		if in.Lat != nil {
			add("lat", *in.Lat, "")
		}
		if in.Lng != nil {
			add("lng", *in.Lng, "")
		}
	}
	if in.ClearMaintenance {
		set = append(set, "maintenance_until=null")
	} else if in.MaintenanceUntil != nil {
		add("maintenance_until", *in.MaintenanceUntil, "")
	}
	if len(in.Config) > 0 {
		add("config", string(in.Config), "::jsonb")
	}
	if len(set) == 0 {
		return s.Device(ctx, tenantID, id)
	}
	args = append(args, id, tenantID)
	query := fmt.Sprintf(`update devices set %s where id=$%d::uuid and tenant_id=$%d::uuid`,
		strings.Join(set, ", "), len(args)-1, len(args))
	tag, err := s.Pool.Exec(ctx, query, args...)
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.Device(ctx, tenantID, id)
}

func (s *Store) UpsertInterface(ctx context.Context, tenantID, deviceID, name string, ifIndex int, mac string, speedBps int64, status string) (*model.Interface, error) {
	if status != "up" && status != "down" {
		status = "unknown"
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into interfaces(tenant_id, device_id, name, if_index, mac, speed_bps, status)
		values($1::uuid, $2::uuid, $3, $4, $5, $6, $7)
		on conflict (device_id, if_index) do update
		  set name=excluded.name,
		      mac=case when excluded.mac<>'' then excluded.mac else interfaces.mac end,
		      speed_bps=case when excluded.speed_bps>0 then excluded.speed_bps else interfaces.speed_bps end,
		      status=excluded.status
		returning id::text`,
		tenantID, deviceID, name, ifIndex, mac, speedBps, status).Scan(&id)
	if err != nil {
		return nil, err
	}
	return s.Interface(ctx, tenantID, id)
}

// UpsertInterfaceByName updates an existing interface matching lower(name) on
// the device (preserving its UUID and bound map links), or inserts a new row
// using preferredIfIndex if available (otherwise next free if_index).
func (s *Store) UpsertInterfaceByName(ctx context.Context, tenantID, deviceID, name string, preferredIfIndex int, mac string, speedBps int64, status string) (*model.Interface, error) {
	if status != "up" && status != "down" {
		status = "unknown"
	}
	var existingID string
	err := s.Pool.QueryRow(ctx, `
		select id::text from interfaces
		where tenant_id=$1::uuid and device_id=$2::uuid and lower(name)=lower($3)
		order by if_index asc
		limit 1`, tenantID, deviceID, name).Scan(&existingID)
	if err == nil && existingID != "" {
		_, err = s.Pool.Exec(ctx, `
			update interfaces
			set name=$1,
			    mac=case when $2<>'' then $2 else mac end,
			    speed_bps=case when $3>0 then $3 else speed_bps end,
			    status=$4
			where id=$5::uuid and tenant_id=$6::uuid`,
			name, mac, speedBps, status, existingID, tenantID)
		if err != nil {
			return nil, err
		}
		return s.Interface(ctx, tenantID, existingID)
	}
	ifIdx := preferredIfIndex
	if ifIdx <= 0 {
		ifIdx = 1
	}
	var taken bool
	_ = s.Pool.QueryRow(ctx, `
		select exists(select 1 from interfaces where device_id=$1::uuid and if_index=$2)`,
		deviceID, ifIdx).Scan(&taken)
	if taken {
		_ = s.Pool.QueryRow(ctx, `
			select coalesce(max(if_index), 0) + 1 from interfaces where device_id=$1::uuid`,
			deviceID).Scan(&ifIdx)
	}
	return s.UpsertInterface(ctx, tenantID, deviceID, name, ifIdx, mac, speedBps, status)
}

// PruneDeviceInterfaces removes duplicate same-name interfaces and any stale
// interface rows not in keepNames (skipping rows still bound to map_links).
func (s *Store) PruneDeviceInterfaces(ctx context.Context, tenantID, deviceID string, keepNames []string) error {
	if len(keepNames) == 0 {
		return nil
	}
	lowerKeep := make([]string, 0, len(keepNames))
	for _, n := range keepNames {
		if t := strings.ToLower(strings.TrimSpace(n)); t != "" {
			lowerKeep = append(lowerKeep, t)
		}
	}
	if len(lowerKeep) == 0 {
		return nil
	}
	// Remove duplicate rows sharing the same lower(name), keeping the lowest if_index (or linked row).
	_, _ = s.Pool.Exec(ctx, `
		delete from interfaces i
		where i.tenant_id=$1::uuid and i.device_id=$2::uuid
		  and not exists (select 1 from map_links l where l.source_interface_id=i.id or l.target_interface_id=i.id)
		  and (
		    lower(i.name) <> all($3)
		    or i.id <> (
		      select i2.id from interfaces i2
		      where i2.tenant_id=i.tenant_id and i2.device_id=i.device_id and lower(i2.name)=lower(i.name)
		      order by exists(select 1 from map_links l where l.source_interface_id=i2.id or l.target_interface_id=i2.id) desc, i2.if_index asc
		      limit 1
		    )
		  )`, tenantID, deviceID, lowerKeep)
	return nil
}

func (s *Store) UpdateDeviceStatus(ctx context.Context, tenantID, id, status, securityStatus string) (*model.Device, error) {
	if status != "" {
		tag, err := s.Pool.Exec(ctx, `update devices set status=$1 where id=$2::uuid and tenant_id=$3::uuid`, status, id, tenantID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrNotFound
		}
	}
	if securityStatus != "" {
		tag, err := s.Pool.Exec(ctx, `update devices set security_status=$1 where id=$2::uuid and tenant_id=$3::uuid`, securityStatus, id, tenantID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrNotFound
		}
	}
	return s.Device(ctx, tenantID, id)
}

func (s *Store) ApproveDevice(ctx context.Context, tenantID, id string) (*model.Device, error) {
	tag, err := s.Pool.Exec(ctx, `
		update devices set approved=true, status=case when status='unknown' then 'up' else status end
		where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.Device(ctx, tenantID, id)
}

func (s *Store) Interfaces(ctx context.Context, tenantID, deviceID string) ([]model.Interface, error) {
	rows, err := s.Pool.Query(ctx, `
		select i.id::text, i.tenant_id::text, i.device_id::text, i.name, i.if_index, i.mac,
		       i.speed_bps, i.status, i.created_at
		from interfaces i
		where i.tenant_id=$1::uuid and i.device_id=$2::uuid
		order by i.if_index`, tenantID, deviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Interface{}
	for rows.Next() {
		var it model.Interface
		if err := rows.Scan(&it.ID, &it.TenantID, &it.DeviceID, &it.Name, &it.IfIndex, &it.MAC, &it.SpeedBps, &it.Status, &it.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	latest, err := s.LatestInterfaceMetrics(ctx, tenantID, deviceID)
	if err != nil {
		return nil, err
	}
	for idx := range out {
		if m, ok := latest[out[idx].ID]; ok {
			out[idx].RxBps = m["rx_bps"]
			out[idx].TxBps = m["tx_bps"]
			out[idx].Utilization = m["utilization"]
		}
	}
	return out, nil
}

// LatestInterfaceMetrics returns the most recent rx/tx/utilization values per
// interface. Only fresh samples (10 minutes) are considered.
func (s *Store) LatestInterfaceMetrics(ctx context.Context, tenantID, deviceID string) (map[string]map[string]float64, error) {
	rows, err := s.Pool.Query(ctx, `
		select interface_id::text, metric, value
		from (
			select distinct on (interface_id, metric) interface_id, metric, value, recorded_at
			from metric_samples
			where tenant_id=$1::uuid and device_id=$2::uuid and interface_id is not null
			  and metric in ('rx_bps','tx_bps','utilization')
			  and recorded_at > now() - interval '10 minutes'
			order by interface_id, metric, recorded_at desc
		) latest`, tenantID, deviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[string]float64{}
	for rows.Next() {
		var iface, metric string
		var value float64
		if err := rows.Scan(&iface, &metric, &value); err != nil {
			return nil, err
		}
		if out[iface] == nil {
			out[iface] = map[string]float64{}
		}
		out[iface][metric] = value
	}
	return out, rows.Err()
}

func (s *Store) Interface(ctx context.Context, tenantID, id string) (*model.Interface, error) {
	var it model.Interface
	err := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, device_id::text, name, if_index, mac, speed_bps, status, created_at
		from interfaces where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID).
		Scan(&it.ID, &it.TenantID, &it.DeviceID, &it.Name, &it.IfIndex, &it.MAC, &it.SpeedBps, &it.Status, &it.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &it, err
}

func (s *Store) MetricSeries(ctx context.Context, tenantID, deviceID, interfaceID string, minutes int) ([]model.MetricSeries, error) {
	if minutes <= 0 || minutes > 30*24*60 {
		minutes = 30
	}
	args := []any{tenantID, deviceID, minutes}
	ifaceFilter := ""
	if interfaceID != "" {
		ifaceFilter = ` and interface_id=$4::uuid`
		args = append(args, interfaceID)
	}
	var query string
	if minutes > 24*60 {
		// Multi-day windows (7d / 30d): aggregate into 1-hour buckets inside
		// PostgreSQL using max() for monotonic octet counters and avg() for rates.
		query = `
			select coalesce(interface_id::text,'') as iface,
			       metric,
			       max(unit) as unit,
			       max(source) as source,
			       date_trunc('hour', recorded_at) as bucket,
			       case
			         when metric in ('if_in_octets', 'if_out_octets') then max(value)
			         else avg(value)
			       end as val
			from metric_samples
			where tenant_id=$1::uuid and device_id=$2::uuid
			  and recorded_at > now() - make_interval(mins => $3)` + ifaceFilter + `
			group by 1, 2, 5
			order by 5 asc`
	} else {
		inner := `
			select coalesce(interface_id::text,'') as iface, metric, unit, source, recorded_at, value
			from metric_samples
			where tenant_id=$1::uuid and device_id=$2::uuid
			  and recorded_at > now() - make_interval(mins => $3)` + ifaceFilter
		query = `select iface, metric, unit, source, recorded_at, value from (` + inner + ` order by recorded_at desc limit 50000) sub order by recorded_at asc`
	}
	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type key struct{ iface, metric string }
	series := map[key]*model.MetricSeries{}
	order := []key{}
	for rows.Next() {
		var iface, metric, unit, source string
		var t = utcNow()
		var v float64
		if err := rows.Scan(&iface, &metric, &unit, &source, &t, &v); err != nil {
			return nil, err
		}
		k := key{iface, metric}
		if _, ok := series[k]; !ok {
			series[k] = &model.MetricSeries{Metric: metric, Unit: unit, Source: source, Points: []model.MetricPoint{}}
			if iface != "" {
				id := iface
				series[k].InterfaceID = &id
			}
			series[k].DeviceID = deviceID
			order = append(order, k)
		}
		series[k].Source = source
		series[k].Points = append(series[k].Points, model.MetricPoint{T: t, V: v})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]model.MetricSeries, 0, len(order))
	for _, k := range order {
		item := series[k]
		if len(item.Points) > 600 {
			item.Points = downsample(item.Points, 600)
		}
		out = append(out, *item)
	}
	return out, nil
}

func downsample(points []model.MetricPoint, max int) []model.MetricPoint {
	if len(points) <= max {
		return points
	}
	stride := float64(len(points)) / float64(max)
	out := make([]model.MetricPoint, 0, max)
	for i := 0; i < max; i++ {
		out = append(out, points[int(float64(i)*stride)])
	}
	out[len(out)-1] = points[len(points)-1]
	return out
}

func (s *Store) DevicesBySite(ctx context.Context, tenantID, siteID string) ([]model.Device, error) {
	return s.Devices(ctx, tenantID, DeviceFilter{SiteID: siteID, Approved: boolPtr(true)})
}

func boolPtr(v bool) *bool { return &v }

func IsValidStatus(v string) bool {
	switch v {
	case "up", "down", "degraded", "unknown", "maintenance", "unreachable":
		return true
	}
	return false
}

func normalizeIP(raw string) string { return strings.TrimSpace(raw) }

package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

/* ----------------------------------------------------- Maintenance Windows */

type MaintenanceWindow struct {
	ID             string    `json:"id"`
	TenantID       string    `json:"tenant_id"`
	Name           string    `json:"name"`
	Scope          string    `json:"scope"`
	DeviceID       *string   `json:"device_id,omitempty"`
	DeviceName     string    `json:"device_name,omitempty"`
	SiteID         *string   `json:"site_id,omitempty"`
	StartsAt       time.Time `json:"starts_at"`
	EndsAt         time.Time `json:"ends_at"`
	Reason         string    `json:"reason"`
	SuppressAlerts bool      `json:"suppress_alerts"`
	CreatedBy      string    `json:"created_by"`
	CreatedAt      time.Time `json:"created_at"`
	Active         bool      `json:"active"`
}

func (s *Store) MaintenanceWindows(ctx context.Context, tenantID string) ([]MaintenanceWindow, error) {
	rows, err := s.Pool.Query(ctx, `
		select
			m.id::text, m.tenant_id::text, m.name, m.scope,
			m.device_id::text, coalesce(d.name, ''), m.site_id::text,
			m.starts_at, m.ends_at, m.reason, m.suppress_alerts, m.created_by, m.created_at
		from maintenance_windows m
		left join devices d on d.id = m.device_id
		where m.tenant_id = $1::uuid
		order by m.ends_at desc
		limit 100`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	now := time.Now().UTC()
	out := make([]MaintenanceWindow, 0)
	for rows.Next() {
		var m MaintenanceWindow
		if err := rows.Scan(
			&m.ID, &m.TenantID, &m.Name, &m.Scope,
			&m.DeviceID, &m.DeviceName, &m.SiteID,
			&m.StartsAt, &m.EndsAt, &m.Reason, &m.SuppressAlerts, &m.CreatedBy, &m.CreatedAt,
		); err != nil {
			return nil, err
		}
		m.Active = !now.Before(m.StartsAt) && now.Before(m.EndsAt)
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) CreateMaintenanceWindow(
	ctx context.Context, tenantID, name, scope string,
	deviceID, siteID *string, startsAt, endsAt time.Time,
	reason string, suppressAlerts bool, createdBy string,
) (*MaintenanceWindow, error) {
	var m MaintenanceWindow
	err := s.Pool.QueryRow(ctx, `
		insert into maintenance_windows
			(tenant_id, name, scope, device_id, site_id, starts_at, ends_at, reason, suppress_alerts, created_by)
		values ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10)
		returning id::text, tenant_id::text, name, scope, device_id::text, site_id::text,
		          starts_at, ends_at, reason, suppress_alerts, created_by, created_at`,
		tenantID, name, scope, deviceID, siteID, startsAt, endsAt, reason, suppressAlerts, createdBy,
	).Scan(
		&m.ID, &m.TenantID, &m.Name, &m.Scope, &m.DeviceID, &m.SiteID,
		&m.StartsAt, &m.EndsAt, &m.Reason, &m.SuppressAlerts, &m.CreatedBy, &m.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	m.Active = !now.Before(m.StartsAt) && now.Before(m.EndsAt)
	return &m, nil
}

func (s *Store) DeleteMaintenanceWindow(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `delete from maintenance_windows where tenant_id=$1::uuid and id=$2::uuid`, tenantID, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// IsUnderMaintenance returns true when an active maintenance window with
// suppress_alerts=true covers either the whole tenant or the given deviceID.
func (s *Store) IsUnderMaintenance(ctx context.Context, tenantID, deviceID string, at time.Time) (bool, string) {
	var name string
	var devParam *string
	if strings.TrimSpace(deviceID) != "" {
		// Only pass valid UUID-like strings to Postgres uuid cast.
		if len(deviceID) == 36 && strings.Count(deviceID, "-") == 4 {
			devParam = &deviceID
		}
	}
	err := s.Pool.QueryRow(ctx, `
		select name
		from maintenance_windows
		where tenant_id = $1::uuid
		  and suppress_alerts = true
		  and starts_at <= $2
		  and ends_at > $2
		  and (
		    scope = 'global'
		    or (scope = 'device' and $3::uuid is not null and device_id = $3::uuid)
		    or (scope = 'site' and $3::uuid is not null and site_id = (select site_id from devices where id = $3::uuid))
		  )
		limit 1`, tenantID, at, devParam).Scan(&name)
	if err != nil {
		return false, ""
	}
	return true, name
}

/* -------------------------------------------------- Syslog & SNMP Traps */

type SyslogMessage struct {
	ID         int64     `json:"id"`
	TenantID   string    `json:"tenant_id"`
	DeviceID   *string   `json:"device_id,omitempty"`
	DeviceName string    `json:"device_name,omitempty"`
	SourceIP   string    `json:"source_ip"`
	Protocol   string    `json:"protocol"`
	Facility   string    `json:"facility"`
	Severity   string    `json:"severity"`
	Tag        string    `json:"tag"`
	Message    string    `json:"message"`
	ReceivedAt time.Time `json:"received_at"`
}

func (s *Store) InsertSyslogMessage(ctx context.Context, m SyslogMessage) (*SyslogMessage, error) {
	if m.ReceivedAt.IsZero() {
		m.ReceivedAt = time.Now().UTC()
	}
	err := s.Pool.QueryRow(ctx, `
		insert into syslog_messages
			(tenant_id, device_id, source_ip, protocol, facility, severity, tag, message, received_at)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)
		returning id, received_at`,
		m.TenantID, m.DeviceID, m.SourceIP, m.Protocol, m.Facility, m.Severity, m.Tag, m.Message, m.ReceivedAt,
	).Scan(&m.ID, &m.ReceivedAt)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Store) SyslogMessages(ctx context.Context, tenantID, protocol, severity, query string, limit int) ([]SyslogMessage, error) {
	if limit <= 0 || limit > 500 {
		limit = 120
	}
	rows, err := s.Pool.Query(ctx, `
		select
			sm.id, sm.tenant_id::text, sm.device_id::text, coalesce(d.name, ''),
			sm.source_ip, sm.protocol, sm.facility, sm.severity, sm.tag, sm.message, sm.received_at
		from syslog_messages sm
		left join devices d on d.id = sm.device_id
		where sm.tenant_id = $1::uuid
		  and ($2 = '' or sm.protocol = $2)
		  and ($3 = '' or sm.severity = $3)
		  and ($4 = '' or sm.message ilike '%' || $4 || '%' or sm.source_ip ilike '%' || $4 || '%' or sm.tag ilike '%' || $4 || '%' or coalesce(d.name, '') ilike '%' || $4 || '%')
		order by sm.received_at desc, sm.id desc
		limit $5`, tenantID, protocol, severity, query, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SyslogMessage, 0, limit)
	for rows.Next() {
		var m SyslogMessage
		if err := rows.Scan(
			&m.ID, &m.TenantID, &m.DeviceID, &m.DeviceName,
			&m.SourceIP, &m.Protocol, &m.Facility, &m.Severity, &m.Tag, &m.Message, &m.ReceivedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ResolveDeviceBySourceIP matches an incoming Syslog/Trap source IP to a tenant + device.
func (s *Store) ResolveDeviceBySourceIP(ctx context.Context, ip string) (tenantID string, deviceID *string, deviceName string, err error) {
	var devID string
	err = s.Pool.QueryRow(ctx, `
		select tenant_id::text, id::text, name
		from devices
		where host(primary_ip) = $1
		limit 1`, ip).Scan(&tenantID, &devID, &deviceName)
	if err == nil {
		return tenantID, &devID, deviceName, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", nil, "", err
	}
	// Fallback to the primary tenant when the source IP is not yet in devices.
	err = s.Pool.QueryRow(ctx, `select id::text from tenants order by created_at asc limit 1`).Scan(&tenantID)
	if err != nil {
		return "", nil, "", err
	}
	return tenantID, nil, "", nil
}

/* --------------------------------------------------------- Config Backups */

type ConfigBackupSummary struct {
	ID              string    `json:"id"`
	TenantID        string    `json:"tenant_id"`
	DeviceID        *string   `json:"device_id,omitempty"`
	DeviceName      string    `json:"device_name"`
	Host            string    `json:"host"`
	Vendor          string    `json:"vendor"`
	Source          string    `json:"source"`
	SHA256          string    `json:"sha256"`
	SizeBytes       int       `json:"size_bytes"`
	ChangedFromPrev bool      `json:"changed_from_prev"`
	CreatedAt       time.Time `json:"created_at"`
}

type ConfigBackupDetail struct {
	ConfigBackupSummary
	ConfigText     string `json:"config_text"`
	PrevBackupID   string `json:"prev_backup_id,omitempty"`
	PrevConfigText string `json:"prev_config_text,omitempty"`
}

func (s *Store) ConfigBackups(ctx context.Context, tenantID string, limit int) ([]ConfigBackupSummary, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	rows, err := s.Pool.Query(ctx, `
		select
			id::text, tenant_id::text, device_id::text, device_name, host, vendor,
			source, sha256, size_bytes, changed_from_prev, created_at
		from config_backups
		where tenant_id = $1::uuid
		order by created_at desc
		limit $2`, tenantID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ConfigBackupSummary, 0, limit)
	for rows.Next() {
		var b ConfigBackupSummary
		if err := rows.Scan(
			&b.ID, &b.TenantID, &b.DeviceID, &b.DeviceName, &b.Host, &b.Vendor,
			&b.Source, &b.SHA256, &b.SizeBytes, &b.ChangedFromPrev, &b.CreatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) ConfigBackup(ctx context.Context, tenantID, id string) (*ConfigBackupDetail, error) {
	var b ConfigBackupDetail
	err := s.Pool.QueryRow(ctx, `
		select
			id::text, tenant_id::text, device_id::text, device_name, host, vendor,
			source, sha256, size_bytes, changed_from_prev, created_at, config_text
		from config_backups
		where tenant_id = $1::uuid and id = $2::uuid`, tenantID, id,
	).Scan(
		&b.ID, &b.TenantID, &b.DeviceID, &b.DeviceName, &b.Host, &b.Vendor,
		&b.Source, &b.SHA256, &b.SizeBytes, &b.ChangedFromPrev, &b.CreatedAt, &b.ConfigText,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	// Load immediately preceding backup of the same device/host for diffing.
	_ = s.Pool.QueryRow(ctx, `
		select id::text, config_text
		from config_backups
		where tenant_id = $1::uuid
		  and device_name = $2
		  and created_at < $3
		order by created_at desc
		limit 1`, tenantID, b.DeviceName, b.CreatedAt,
	).Scan(&b.PrevBackupID, &b.PrevConfigText)
	return &b, nil
}

func (s *Store) InsertConfigBackup(
	ctx context.Context, tenantID string, deviceID *string,
	deviceName, host, vendor, source, sha256Hex, configText string,
) (*ConfigBackupSummary, error) {
	var prevSHA string
	_ = s.Pool.QueryRow(ctx, `
		select sha256 from config_backups
		where tenant_id = $1::uuid and device_name = $2
		order by created_at desc limit 1`, tenantID, deviceName).Scan(&prevSHA)

	changed := prevSHA != "" && prevSHA != sha256Hex
	var b ConfigBackupSummary
	err := s.Pool.QueryRow(ctx, `
		insert into config_backups
			(tenant_id, device_id, device_name, host, vendor, source, sha256, size_bytes, config_text, changed_from_prev)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10)
		returning id::text, tenant_id::text, device_id::text, device_name, host, vendor,
		          source, sha256, size_bytes, changed_from_prev, created_at`,
		tenantID, deviceID, deviceName, host, vendor, source, sha256Hex, len(configText), configText, changed,
	).Scan(
		&b.ID, &b.TenantID, &b.DeviceID, &b.DeviceName, &b.Host, &b.Vendor,
		&b.Source, &b.SHA256, &b.SizeBytes, &b.ChangedFromPrev, &b.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &b, nil
}

/* ------------------------------------------------------- Report Schedules */

type ReportSchedule struct {
	ID         string     `json:"id"`
	TenantID   string     `json:"tenant_id"`
	Name       string     `json:"name"`
	Frequency  string     `json:"frequency"`
	DayOfWeek  int        `json:"day_of_week"`
	HourUTC    int        `json:"hour_utc"`
	DaysWindow int        `json:"days_window"`
	ChannelIDs []string   `json:"channel_ids"`
	Enabled    bool       `json:"enabled"`
	LastSentAt *time.Time `json:"last_sent_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

func (s *Store) ReportSchedules(ctx context.Context, tenantID string) ([]ReportSchedule, error) {
	rows, err := s.Pool.Query(ctx, `
		select
			id::text, tenant_id::text, name, frequency, day_of_week, hour_utc,
			days_window, coalesce(channel_ids::text[], '{}'), enabled, last_sent_at, created_at
		from report_schedules
		where ($1 = '' or tenant_id = $1::uuid)
		order by created_at desc`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ReportSchedule, 0)
	for rows.Next() {
		var r ReportSchedule
		if err := rows.Scan(
			&r.ID, &r.TenantID, &r.Name, &r.Frequency, &r.DayOfWeek, &r.HourUTC,
			&r.DaysWindow, &r.ChannelIDs, &r.Enabled, &r.LastSentAt, &r.CreatedAt,
		); err != nil {
			return nil, err
		}
		if r.ChannelIDs == nil {
			r.ChannelIDs = []string{}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) CreateReportSchedule(
	ctx context.Context, tenantID, name, frequency string,
	dayOfWeek, hourUTC, daysWindow int, channelIDs []string, enabled bool,
) (*ReportSchedule, error) {
	if channelIDs == nil {
		channelIDs = []string{}
	}
	var r ReportSchedule
	err := s.Pool.QueryRow(ctx, `
		insert into report_schedules
			(tenant_id, name, frequency, day_of_week, hour_utc, days_window, channel_ids, enabled)
		values ($1::uuid, $2, $3, $4, $5, $6, $7::uuid[], $8)
		returning id::text, tenant_id::text, name, frequency, day_of_week, hour_utc,
		          days_window, coalesce(channel_ids::text[], '{}'), enabled, last_sent_at, created_at`,
		tenantID, name, frequency, dayOfWeek, hourUTC, daysWindow, channelIDs, enabled,
	).Scan(
		&r.ID, &r.TenantID, &r.Name, &r.Frequency, &r.DayOfWeek, &r.HourUTC,
		&r.DaysWindow, &r.ChannelIDs, &r.Enabled, &r.LastSentAt, &r.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Store) DeleteReportSchedule(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `delete from report_schedules where tenant_id=$1::uuid and id=$2::uuid`, tenantID, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) MarkReportScheduleSent(ctx context.Context, id string, sentAt time.Time) error {
	_, err := s.Pool.Exec(ctx, `update report_schedules set last_sent_at=$2 where id=$1::uuid`, id, sentAt)
	return err
}

func (s *Store) AllTenantIDs(ctx context.Context) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `select id::text from tenants`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

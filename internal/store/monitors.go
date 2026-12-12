package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/monitorloom/monitorloom/internal/model"
)

type CreateMonitorInput struct {
	DeviceID        string
	Name            string
	Kind            string
	Target          string
	IntervalSeconds int
	TimeoutMS       int
	Enabled         bool
	Config          json.RawMessage
}

type UpdateMonitorInput struct {
	Name            *string
	Kind            *string
	Target          *string
	IntervalSeconds *int
	TimeoutMS       *int
	Enabled         *bool
	Config          json.RawMessage
}

func (s *Store) Monitor(ctx context.Context, tenantID, id string) (*model.Monitor, error) {
	var m model.Monitor
	var deviceID string
	err := s.Pool.QueryRow(ctx, `
		select m.id::text, m.tenant_id::text, coalesce(m.device_id::text,''), coalesce(d.name,''),
		       m.name, m.kind, m.target, m.interval_seconds, m.timeout_ms, m.enabled, m.config,
		       m.last_status, m.last_value, m.last_error, m.last_checked_at
		from monitors m
		left join devices d on d.id=m.device_id and d.tenant_id=m.tenant_id
		where m.id=$1::uuid and m.tenant_id=$2::uuid`, id, tenantID).
		Scan(&m.ID, &m.TenantID, &deviceID, &m.DeviceName, &m.Name, &m.Kind, &m.Target,
			&m.IntervalSeconds, &m.TimeoutMS, &m.Enabled, &m.Config,
			&m.LastStatus, &m.LastValue, &m.LastError, &m.LastCheckedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if deviceID != "" {
		m.DeviceID = &deviceID
	}
	return &m, err
}

func (s *Store) CreateMonitor(ctx context.Context, tenantID string, in CreateMonitorInput) (*model.Monitor, error) {
	if strings.TrimSpace(in.Name) == "" {
		return nil, fmt.Errorf("%w: monitor name is required", ErrInvalid)
	}
	if in.IntervalSeconds <= 0 {
		in.IntervalSeconds = 60
	}
	if in.TimeoutMS <= 0 {
		in.TimeoutMS = 3000
	}
	cfg := string(in.Config)
	if cfg == "" {
		cfg = "{}"
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into monitors(tenant_id, device_id, name, kind, target, interval_seconds, timeout_ms, enabled, config)
		values($1::uuid, nullif($2,'')::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb)
		returning id::text`,
		tenantID, in.DeviceID, strings.TrimSpace(in.Name), strings.ToLower(strings.TrimSpace(in.Kind)),
		strings.TrimSpace(in.Target), in.IntervalSeconds, in.TimeoutMS, in.Enabled, cfg).Scan(&id)
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	return s.Monitor(ctx, tenantID, id)
}

func (s *Store) UpsertDeviceMonitor(ctx context.Context, tenantID string, in CreateMonitorInput) (bool, error) {
	if in.IntervalSeconds <= 0 {
		in.IntervalSeconds = 60
	}
	if in.TimeoutMS <= 0 {
		in.TimeoutMS = 3000
	}
	cfg := string(in.Config)
	if cfg == "" {
		cfg = "{}"
	}
	var inserted bool
	err := s.Pool.QueryRow(ctx, `
		insert into monitors(tenant_id, device_id, name, kind, target, interval_seconds, timeout_ms, enabled, config)
		values($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb)
		on conflict (tenant_id, device_id, name) where device_id is not null do update
		  set kind=excluded.kind, target=excluded.target, interval_seconds=excluded.interval_seconds,
		      config=excluded.config
		returning (xmax = 0) as inserted`,
		tenantID, in.DeviceID, strings.TrimSpace(in.Name), strings.ToLower(strings.TrimSpace(in.Kind)),
		strings.TrimSpace(in.Target), in.IntervalSeconds, in.TimeoutMS, in.Enabled, cfg).Scan(&inserted)
	return inserted, err
}

func (s *Store) UpdateMonitor(ctx context.Context, tenantID, id string, in UpdateMonitorInput) (*model.Monitor, error) {
	set := []string{}
	args := []any{}
	add := func(col string, val any, cast string) {
		args = append(args, val)
		set = append(set, fmt.Sprintf("%s=$%d%s", col, len(args), cast))
	}
	if in.Name != nil {
		add("name", strings.TrimSpace(*in.Name), "")
	}
	if in.Kind != nil {
		add("kind", strings.ToLower(strings.TrimSpace(*in.Kind)), "")
	}
	if in.Target != nil {
		add("target", strings.TrimSpace(*in.Target), "")
	}
	if in.IntervalSeconds != nil && *in.IntervalSeconds > 0 {
		add("interval_seconds", *in.IntervalSeconds, "")
	}
	if in.TimeoutMS != nil && *in.TimeoutMS > 0 {
		add("timeout_ms", *in.TimeoutMS, "")
	}
	if in.Enabled != nil {
		add("enabled", *in.Enabled, "")
	}
	if len(in.Config) > 0 {
		add("config", string(in.Config), "::jsonb")
	}
	if len(set) == 0 {
		return s.Monitor(ctx, tenantID, id)
	}
	args = append(args, id, tenantID)
	q := fmt.Sprintf(`update monitors set %s where id=$%d::uuid and tenant_id=$%d::uuid`,
		strings.Join(set, ", "), len(args)-1, len(args))
	tag, err := s.Pool.Exec(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.Monitor(ctx, tenantID, id)
}

func (s *Store) DeleteMonitor(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `delete from monitors where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) RecordMonitorResult(ctx context.Context, monitorID, status string, value *float64, errMsg string, at time.Time) error {
	_, err := s.Pool.Exec(ctx, `
		update monitors set last_status=$2, last_value=$3, last_error=$4, last_checked_at=$5
		where id=$1::uuid`, monitorID, status, value, errMsg, at)
	return err
}

// DueMonitors returns enabled monitors across all tenants whose interval has elapsed.
func (s *Store) DueMonitors(ctx context.Context, limit int) ([]model.Monitor, error) {
	if limit <= 0 {
		limit = 200
	}
	rows, err := s.Pool.Query(ctx, `
		select m.id::text, m.tenant_id::text, coalesce(m.device_id::text,''), coalesce(d.name,''),
		       m.name, m.kind,
		       case when m.target<>'' then m.target else coalesce(host(d.primary_ip),'') end,
		       m.interval_seconds, m.timeout_ms, m.enabled, m.config,
		       m.last_status, m.last_value, m.last_error, m.last_checked_at
		from monitors m
		left join devices d on d.id=m.device_id and d.tenant_id=m.tenant_id
		where m.enabled = true
		  and (m.last_checked_at is null or m.last_checked_at + make_interval(secs => greatest(m.interval_seconds, 10)) <= now())
		  and (d.id is null or (d.status <> 'maintenance' and (d.maintenance_until is null or d.maintenance_until <= now())))
		order by m.last_checked_at nulls first
		limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Monitor{}
	for rows.Next() {
		var m model.Monitor
		var deviceID string
		if err := rows.Scan(&m.ID, &m.TenantID, &deviceID, &m.DeviceName, &m.Name, &m.Kind, &m.Target,
			&m.IntervalSeconds, &m.TimeoutMS, &m.Enabled, &m.Config,
			&m.LastStatus, &m.LastValue, &m.LastError, &m.LastCheckedAt); err != nil {
			return nil, err
		}
		if deviceID != "" {
			m.DeviceID = &deviceID
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// Notification Channels & Alert Rules

func (s *Store) NotificationChannels(ctx context.Context, tenantID string) ([]model.NotificationChannel, error) {
	rows, err := s.Pool.Query(ctx, `
		select id::text, tenant_id::text, name, kind, config, enabled, created_at, updated_at
		from notification_channels where tenant_id=$1::uuid order by name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.NotificationChannel{}
	for rows.Next() {
		var c model.NotificationChannel
		if err := rows.Scan(&c.ID, &c.TenantID, &c.Name, &c.Kind, &c.Config, &c.Enabled, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) NotificationChannel(ctx context.Context, tenantID, id string) (*model.NotificationChannel, error) {
	var c model.NotificationChannel
	err := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, name, kind, config, enabled, created_at, updated_at
		from notification_channels where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID).
		Scan(&c.ID, &c.TenantID, &c.Name, &c.Kind, &c.Config, &c.Enabled, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &c, err
}

func (s *Store) CreateNotificationChannel(ctx context.Context, tenantID, name, kind string, config json.RawMessage, enabled bool) (*model.NotificationChannel, error) {
	if len(config) == 0 {
		config = json.RawMessage(`{}`)
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into notification_channels(tenant_id, name, kind, config, enabled)
		values($1::uuid, $2, $3, $4::jsonb, $5)
		returning id::text`, tenantID, strings.TrimSpace(name), kind, string(config), enabled).Scan(&id)
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	return s.NotificationChannel(ctx, tenantID, id)
}

func (s *Store) DeleteNotificationChannel(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `delete from notification_channels where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) AlertRules(ctx context.Context, tenantID string) ([]model.AlertRule, error) {
	rows, err := s.Pool.Query(ctx, `
		select id::text, tenant_id::text, name, condition, severity, enabled,
		       coalesce(array(select x::text from unnest(channel_ids) x), '{}'),
		       cooldown_seconds, created_at
		from alert_rules where tenant_id=$1::uuid order by created_at desc`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.AlertRule{}
	for rows.Next() {
		var r model.AlertRule
		if err := rows.Scan(&r.ID, &r.TenantID, &r.Name, &r.Condition, &r.Severity, &r.Enabled, &r.ChannelIDs, &r.CooldownSeconds, &r.CreatedAt); err != nil {
			return nil, err
		}
		if r.ChannelIDs == nil {
			r.ChannelIDs = []string{}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) CreateAlertRule(ctx context.Context, tenantID, name, severity string, condition json.RawMessage, channelIDs []string, cooldown int, enabled bool) (*model.AlertRule, error) {
	if len(condition) == 0 {
		condition = json.RawMessage(`{}`)
	}
	if cooldown <= 0 {
		cooldown = 300
	}
	if channelIDs == nil {
		channelIDs = []string{}
	}
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into alert_rules(tenant_id, name, condition, severity, enabled, channel_ids, cooldown_seconds)
		values($1::uuid, $2, $3::jsonb, $4, $5, $6::uuid[], $7)
		returning id::text`, tenantID, strings.TrimSpace(name), string(condition), severity, enabled, channelIDs, cooldown).Scan(&id)
	if err != nil {
		return nil, err
	}
	rules, err := s.AlertRules(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	for _, r := range rules {
		if r.ID == id {
			return &r, nil
		}
	}
	return nil, ErrNotFound
}

func (s *Store) ToggleAlertRule(ctx context.Context, tenantID, id string, enabled bool) error {
	tag, err := s.Pool.Exec(ctx, `update alert_rules set enabled=$3 where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID, enabled)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) DeleteAlertRule(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `delete from alert_rules where id=$1::uuid and tenant_id=$2::uuid`, id, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) EnqueueNotification(ctx context.Context, tenantID, channel, status string, payload map[string]any, sentAt *time.Time) (int64, error) {
	raw, _ := json.Marshal(payload)
	var id int64
	attempts := 0
	if status == "sent" || status == "failed" {
		attempts = 1
	}
	err := s.Pool.QueryRow(ctx, `
		insert into notification_outbox(tenant_id, channel, payload, status, attempts, sent_at)
		values($1::uuid, $2, $3::jsonb, $4, $5, $6)
		returning id`, tenantID, channel, string(raw), status, attempts, sentAt).Scan(&id)
	return id, err
}

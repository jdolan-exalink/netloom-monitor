package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/monitorloom/monitorloom/internal/model"
)

var ErrNotFound = errors.New("not found")
var ErrConflict = errors.New("conflict")

// ErrLastAdmin is returned when an update would leave a tenant without an
// enabled manage-capable user.
var ErrLastAdmin = errors.New("last administrator")

// ErrInvalid is returned for input rejected before touching the database. The
// API surfaces it as a 400 with the wrapped message, which therefore must not
// contain secrets.
var ErrInvalid = errors.New("invalid input")

// isUniqueViolation reports whether err is a PostgreSQL uniqueness violation
// (SQLSTATE 23505), which callers surface as ErrConflict.
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

type Store struct {
	Pool *pgxpool.Pool
}

// isUUID reports whether v is a syntactically valid UUID. Postgres rejects a
// malformed uuid literal with a database error, so identity-shaped strings
// that arrive inside JSON are checked before they reach a query.
func isUUID(v string) bool {
	_, err := uuid.Parse(v)
	return err == nil
}

func New(pool *pgxpool.Pool) *Store { return &Store{Pool: pool} }

func (s *Store) UserByEmail(ctx context.Context, email string) (*model.User, error) {
	row := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, email, password_hash, role, display_name, disabled
		from users where lower(email)=lower($1)`, email)
	var u model.User
	if err := row.Scan(&u.ID, &u.TenantID, &u.Email, &u.PasswordHash, &u.Role, &u.DisplayName, &u.Disabled); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &u, nil
}

func (s *Store) UserByID(ctx context.Context, tenantID, userID string) (*model.User, error) {
	row := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, email, role, display_name
		from users where id=$1::uuid and tenant_id=$2::uuid`, userID, tenantID)
	var u model.User
	if err := row.Scan(&u.ID, &u.TenantID, &u.Email, &u.Role, &u.DisplayName); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &u, nil
}

func (s *Store) Tenant(ctx context.Context, tenantID string) (*model.Tenant, error) {
	var t model.Tenant
	err := s.Pool.QueryRow(ctx, `select id::text, name, slug from tenants where id=$1::uuid`, tenantID).
		Scan(&t.ID, &t.Name, &t.Slug)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &t, err
}

func (s *Store) Sites(ctx context.Context, tenantID string) ([]model.Site, error) {
	rows, err := s.Pool.Query(ctx, `
		select id::text, tenant_id::text, name from sites
		where tenant_id=$1::uuid order by name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Site{}
	for rows.Next() {
		var site model.Site
		if err := rows.Scan(&site.ID, &site.TenantID, &site.Name); err != nil {
			return nil, err
		}
		out = append(out, site)
	}
	return out, rows.Err()
}

func (s *Store) SiteBelongsToTenant(ctx context.Context, tenantID, siteID string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `select exists(select 1 from sites where id=$1::uuid and tenant_id=$2::uuid)`, siteID, tenantID).Scan(&ok)
	return ok, err
}

func (s *Store) AddEvent(ctx context.Context, tenantID string, deviceID *string, kind, severity, message, source string) error {
	var dev any
	if deviceID != nil {
		dev = *deviceID
	}
	_, err := s.Pool.Exec(ctx, `
		insert into event_log(tenant_id, device_id, kind, severity, message, source)
		values($1::uuid, $2::uuid, $3, $4, $5, $6)`, tenantID, dev, kind, severity, message, source)
	return err
}

func (s *Store) Events(ctx context.Context, tenantID string, deviceID string, limit int) ([]model.Event, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	query := `
		select e.id, e.tenant_id::text, coalesce(e.device_id::text,''), coalesce(d.name,''),
		       e.kind, e.severity, e.message, e.source, e.occurred_at, e.payload
		from event_log e
		left join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid`
	args := []any{tenantID}
	if deviceID != "" {
		query += ` and e.device_id=$2::uuid`
		args = append(args, deviceID)
	}
	query += fmt.Sprintf(` order by e.occurred_at desc limit %d`, limit)
	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Event{}
	for rows.Next() {
		var e model.Event
		if err := rows.Scan(&e.ID, &e.TenantID, &e.DeviceID, &e.DeviceName, &e.Kind, &e.Severity, &e.Message, &e.Source, &e.OccurredAt, &e.Payload); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) Monitors(ctx context.Context, tenantID string) ([]model.Monitor, error) {
	rows, err := s.Pool.Query(ctx, `
		select m.id::text, m.tenant_id::text, coalesce(m.device_id::text,''), coalesce(d.name,''),
		       m.name, m.kind, m.target, m.interval_seconds, m.timeout_ms, m.enabled, m.config,
		       m.last_status, m.last_value, m.last_error, m.last_checked_at
		from monitors m
		left join devices d on d.id=m.device_id and d.tenant_id=m.tenant_id
		where m.tenant_id=$1::uuid order by d.name nulls last, m.name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Monitor{}
	for rows.Next() {
		var m model.Monitor
		var deviceID string
		if err := rows.Scan(&m.ID, &m.TenantID, &deviceID, &m.DeviceName, &m.Name, &m.Kind, &m.Target, &m.IntervalSeconds, &m.TimeoutMS, &m.Enabled, &m.Config,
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

func (s *Store) Notifications(ctx context.Context, tenantID string, limit int) ([]model.Notification, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.Pool.Query(ctx, `
		select id, channel, status, attempts, payload, created_at, sent_at
		from notification_outbox where tenant_id=$1::uuid
		order by created_at desc limit $2`, tenantID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Notification{}
	for rows.Next() {
		var n model.Notification
		if err := rows.Scan(&n.ID, &n.Channel, &n.Status, &n.Attempts, &n.Payload, &n.CreatedAt, &n.SentAt); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func ptrString(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}

func utcNow() time.Time { return time.Now().UTC() }

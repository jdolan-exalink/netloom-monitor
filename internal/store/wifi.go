package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// WiFiController stores one monitored UniFi or Omada wireless controller,
// its last poll status and the latest AP + connected client snapshots.
// Credentials live sealed in credentials (kind='wifi_controller_secret', name='wifi_controller:<id>').
type WiFiController struct {
	ID              string          `json:"id"`
	TenantID        string          `json:"tenant_id"`
	Name            string          `json:"name"`
	Kind            string          `json:"kind"` // "unifi" | "omada"
	BaseURL         string          `json:"base_url"`
	SiteName        string          `json:"site_name"`
	VerifyTLS       bool            `json:"verify_tls"`
	IntervalSeconds int             `json:"interval_seconds"`
	Enabled         bool            `json:"enabled"`
	LastStatus      string          `json:"last_status"`
	LastError       string          `json:"last_error"`
	LastCheckedAt   *time.Time      `json:"last_checked_at,omitempty"`
	APsOnline       int             `json:"aps_online"`
	APsTotal        int             `json:"aps_total"`
	ClientsOnline   int             `json:"clients_online"`
	RXBytes         int64           `json:"rx_bytes"`
	TXBytes         int64           `json:"tx_bytes"`
	RXBps           float64         `json:"rx_bps"`
	TXBps           float64         `json:"tx_bps"`
	APs             json.RawMessage `json:"aps"`
	Clients         json.RawMessage `json:"clients"`
	CreatedAt       time.Time       `json:"created_at"`
	UpdatedAt       time.Time       `json:"updated_at"`
	HasCredential   bool            `json:"has_credential"`
}

const wifiControllerColumns = `id::text, tenant_id::text, name, kind, base_url, site_name,
	verify_tls, interval_seconds, enabled, last_status, last_error, last_checked_at,
	aps_online, aps_total, clients_online, rx_bytes, tx_bytes, rx_bps, tx_bps,
	aps, clients, created_at, updated_at,
	exists(select 1 from credentials c
	       where c.tenant_id = wifi_controllers.tenant_id
	         and c.name = 'wifi_controller:' || wifi_controllers.id::text)`

func scanWiFiController(row pgx.Row) (*WiFiController, error) {
	var c WiFiController
	err := row.Scan(
		&c.ID, &c.TenantID, &c.Name, &c.Kind, &c.BaseURL, &c.SiteName,
		&c.VerifyTLS, &c.IntervalSeconds, &c.Enabled, &c.LastStatus, &c.LastError, &c.LastCheckedAt,
		&c.APsOnline, &c.APsTotal, &c.ClientsOnline, &c.RXBytes, &c.TXBytes, &c.RXBps, &c.TXBps,
		&c.APs, &c.Clients, &c.CreatedAt, &c.UpdatedAt, &c.HasCredential,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if len(c.APs) == 0 {
		c.APs = json.RawMessage(`[]`)
	}
	if len(c.Clients) == 0 {
		c.Clients = json.RawMessage(`[]`)
	}
	return &c, nil
}

func (s *Store) WiFiControllers(ctx context.Context, tenantID string) ([]WiFiController, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+wifiControllerColumns+`
		from wifi_controllers
		where tenant_id = $1::uuid
		order by created_at desc, name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]WiFiController, 0)
	for rows.Next() {
		var c WiFiController
		if err := rows.Scan(
			&c.ID, &c.TenantID, &c.Name, &c.Kind, &c.BaseURL, &c.SiteName,
			&c.VerifyTLS, &c.IntervalSeconds, &c.Enabled, &c.LastStatus, &c.LastError, &c.LastCheckedAt,
			&c.APsOnline, &c.APsTotal, &c.ClientsOnline, &c.RXBytes, &c.TXBytes, &c.RXBps, &c.TXBps,
			&c.APs, &c.Clients, &c.CreatedAt, &c.UpdatedAt, &c.HasCredential,
		); err != nil {
			return nil, err
		}
		if len(c.APs) == 0 {
			c.APs = json.RawMessage(`[]`)
		}
		if len(c.Clients) == 0 {
			c.Clients = json.RawMessage(`[]`)
		}
		items = append(items, c)
	}
	return items, rows.Err()
}

func (s *Store) WiFiController(ctx context.Context, tenantID, id string) (*WiFiController, error) {
	return scanWiFiController(s.Pool.QueryRow(ctx, `
		select `+wifiControllerColumns+`
		from wifi_controllers
		where tenant_id = $1::uuid and id = $2::uuid`, tenantID, id))
}

func (s *Store) EnabledWiFiControllers(ctx context.Context) ([]WiFiController, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+wifiControllerColumns+`
		from wifi_controllers
		where enabled = true
		order by created_at desc`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]WiFiController, 0)
	for rows.Next() {
		var c WiFiController
		if err := rows.Scan(
			&c.ID, &c.TenantID, &c.Name, &c.Kind, &c.BaseURL, &c.SiteName,
			&c.VerifyTLS, &c.IntervalSeconds, &c.Enabled, &c.LastStatus, &c.LastError, &c.LastCheckedAt,
			&c.APsOnline, &c.APsTotal, &c.ClientsOnline, &c.RXBytes, &c.TXBytes, &c.RXBps, &c.TXBps,
			&c.APs, &c.Clients, &c.CreatedAt, &c.UpdatedAt, &c.HasCredential,
		); err != nil {
			return nil, err
		}
		if len(c.APs) == 0 {
			c.APs = json.RawMessage(`[]`)
		}
		if len(c.Clients) == 0 {
			c.Clients = json.RawMessage(`[]`)
		}
		items = append(items, c)
	}
	return items, rows.Err()
}

func (s *Store) CreateWiFiController(
	ctx context.Context,
	tenantID, name, kind, baseURL, siteName string,
	verifyTLS bool,
	intervalSec int,
	enabled bool,
) (*WiFiController, error) {
	return scanWiFiController(s.Pool.QueryRow(ctx, `
		insert into wifi_controllers
			(tenant_id, name, kind, base_url, site_name, verify_tls, interval_seconds, enabled)
		values ($1::uuid, $2, $3, $4, $5, $6, $7, $8)
		returning `+wifiControllerColumns,
		tenantID, name, kind, baseURL, siteName, verifyTLS, intervalSec, enabled))
}

func (s *Store) UpdateWiFiController(
	ctx context.Context,
	tenantID, id, name, kind, baseURL, siteName string,
	verifyTLS bool,
	intervalSec int,
	enabled bool,
) (*WiFiController, error) {
	return scanWiFiController(s.Pool.QueryRow(ctx, `
		update wifi_controllers
		set name = $3,
		    kind = $4,
		    base_url = $5,
		    site_name = $6,
		    verify_tls = $7,
		    interval_seconds = $8,
		    enabled = $9,
		    updated_at = now()
		where tenant_id = $1::uuid and id = $2::uuid
		returning `+wifiControllerColumns,
		tenantID, id, name, kind, baseURL, siteName, verifyTLS, intervalSec, enabled))
}

func (s *Store) DeleteWiFiController(ctx context.Context, tenantID, id string) error {
	tag, err := s.Pool.Exec(ctx, `
		delete from wifi_controllers
		where tenant_id = $1::uuid and id = $2::uuid`, tenantID, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) RecordWiFiPoll(
	ctx context.Context,
	tenantID, id, status, lastErr string,
	apsOnline, apsTotal, clientsOnline int,
	rxBytes, txBytes int64,
	rxBps, txBps float64,
	apsJSON, clientsJSON []byte,
	checkedAt time.Time,
) error {
	if len(apsJSON) == 0 {
		apsJSON = []byte("[]")
	}
	if len(clientsJSON) == 0 {
		clientsJSON = []byte("[]")
	}
	_, err := s.Pool.Exec(ctx, `
		update wifi_controllers
		set last_status = $3,
		    last_error = $4,
		    last_checked_at = $5,
		    aps_online = case when $3 = 'ok' then $6 else aps_online end,
		    aps_total = case when $3 = 'ok' then $7 else aps_total end,
		    clients_online = case when $3 = 'ok' then $8 else clients_online end,
		    rx_bytes = case when $3 = 'ok' then $9 else rx_bytes end,
		    tx_bytes = case when $3 = 'ok' then $10 else tx_bytes end,
		    rx_bps = case when $3 = 'ok' then $11 else rx_bps end,
		    tx_bps = case when $3 = 'ok' then $12 else tx_bps end,
		    aps = case when $3 = 'ok' then $13::jsonb else aps end,
		    clients = case when $3 = 'ok' then $14::jsonb else clients end,
		    updated_at = now()
		where tenant_id = $1::uuid and id = $2::uuid`,
		tenantID, id, status, lastErr, checkedAt,
		apsOnline, apsTotal, clientsOnline,
		rxBytes, txBytes, rxBps, txBps,
		string(apsJSON), string(clientsJSON))
	return err
}

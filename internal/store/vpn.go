package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// VPNService is one monitored VPN control plane: its non-secret settings,
// the last poll outcome and the latest peer snapshot. Credentials live in
// the vault under kind 'vpn_service_secret', name 'vpn_service:<id>'.
type VPNService struct {
	ID       string `json:"id"`
	TenantID string `json:"tenant_id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	// AuthMode is 'pat' or 'oauth' (NetBird only); it tells the form which
	// credentials to ask for without ever exposing the stored secret.
	AuthMode        string          `json:"auth_mode"`
	BaseURL         string          `json:"base_url"`
	DeviceID        *string         `json:"device_id,omitempty"`
	VerifyTLS       bool            `json:"verify_tls"`
	IntervalSeconds int             `json:"interval_seconds"`
	Enabled         bool            `json:"enabled"`
	LastStatus      string          `json:"last_status"`
	LastError       string          `json:"last_error"`
	LastCheckedAt   *time.Time      `json:"last_checked_at,omitempty"`
	PeersOnline     int             `json:"peers_online"`
	PeersTotal      int             `json:"peers_total"`
	RXBytes         int64           `json:"rx_bytes"`
	TXBytes         int64           `json:"tx_bytes"`
	Capabilities    json.RawMessage `json:"capabilities"`
	Peers           json.RawMessage `json:"peers"`
	CreatedAt       time.Time       `json:"created_at"`
	UpdatedAt       time.Time       `json:"updated_at"`
	// HasCredential is false when the sealed secret is missing (deleted
	// vault row): the poller skips the service instead of failing.
	HasCredential bool `json:"has_credential"`
}

const vpnServiceColumns = `id::text, tenant_id::text, name, kind, auth_mode, base_url, device_id::text,
	verify_tls, interval_seconds, enabled, last_status, last_error, last_checked_at,
	peers_online, peers_total, rx_bytes, tx_bytes, capabilities, peers,
	created_at, updated_at,
	exists(select 1 from credentials c
	       where c.tenant_id = vpn_services.tenant_id
	         and c.name = 'vpn_service:' || vpn_services.id::text)`

func scanVPNService(row pgx.Row) (*VPNService, error) {
	var s VPNService
	err := row.Scan(&s.ID, &s.TenantID, &s.Name, &s.Kind, &s.AuthMode, &s.BaseURL, &s.DeviceID,
		&s.VerifyTLS, &s.IntervalSeconds, &s.Enabled, &s.LastStatus, &s.LastError, &s.LastCheckedAt,
		&s.PeersOnline, &s.PeersTotal, &s.RXBytes, &s.TXBytes, &s.Capabilities, &s.Peers,
		&s.CreatedAt, &s.UpdatedAt, &s.HasCredential)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if len(s.Capabilities) == 0 {
		s.Capabilities = json.RawMessage(`{}`)
	}
	if len(s.Peers) == 0 {
		s.Peers = json.RawMessage(`[]`)
	}
	return &s, nil
}

// VPNServices lists every VPN service of a tenant, newest first.
func (s *Store) VPNServices(ctx context.Context, tenantID string) ([]VPNService, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+vpnServiceColumns+`
		from vpn_services where tenant_id=$1::uuid
		order by created_at desc, name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]VPNService, 0)
	for rows.Next() {
		var svc VPNService
		if err := rows.Scan(&svc.ID, &svc.TenantID, &svc.Name, &svc.Kind, &svc.AuthMode, &svc.BaseURL, &svc.DeviceID,
			&svc.VerifyTLS, &svc.IntervalSeconds, &svc.Enabled, &svc.LastStatus, &svc.LastError, &svc.LastCheckedAt,
			&svc.PeersOnline, &svc.PeersTotal, &svc.RXBytes, &svc.TXBytes, &svc.Capabilities, &svc.Peers,
			&svc.CreatedAt, &svc.UpdatedAt, &svc.HasCredential); err != nil {
			return nil, err
		}
		if len(svc.Capabilities) == 0 {
			svc.Capabilities = json.RawMessage(`{}`)
		}
		if len(svc.Peers) == 0 {
			svc.Peers = json.RawMessage(`[]`)
		}
		items = append(items, svc)
	}
	return items, rows.Err()
}

// VPNService returns one service of the tenant.
func (s *Store) VPNService(ctx context.Context, tenantID, serviceID string) (*VPNService, error) {
	row := s.Pool.QueryRow(ctx, `
		select `+vpnServiceColumns+`
		from vpn_services where id=$1::uuid and tenant_id=$2::uuid`, serviceID, tenantID)
	return scanVPNService(row)
}

// EnabledVPNServices lists the services the background poller must visit,
// across tenants (the poller runs without a request context).
func (s *Store) EnabledVPNServices(ctx context.Context) ([]VPNService, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+vpnServiceColumns+`
		from vpn_services where enabled
		order by created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]VPNService, 0)
	for rows.Next() {
		var svc VPNService
		if err := rows.Scan(&svc.ID, &svc.TenantID, &svc.Name, &svc.Kind, &svc.AuthMode, &svc.BaseURL, &svc.DeviceID,
			&svc.VerifyTLS, &svc.IntervalSeconds, &svc.Enabled, &svc.LastStatus, &svc.LastError, &svc.LastCheckedAt,
			&svc.PeersOnline, &svc.PeersTotal, &svc.RXBytes, &svc.TXBytes, &svc.Capabilities, &svc.Peers,
			&svc.CreatedAt, &svc.UpdatedAt, &svc.HasCredential); err != nil {
			return nil, err
		}
		if len(svc.Capabilities) == 0 {
			svc.Capabilities = json.RawMessage(`{}`)
		}
		if len(svc.Peers) == 0 {
			svc.Peers = json.RawMessage(`[]`)
		}
		items = append(items, svc)
	}
	return items, rows.Err()
}

// VPNServiceInput is the writable part of a VPN service.
type VPNServiceInput struct {
	Name            string  `json:"name"`
	Kind            string  `json:"kind"`
	AuthMode        string  `json:"auth_mode"`
	BaseURL         string  `json:"base_url"`
	DeviceID        *string `json:"device_id"`
	VerifyTLS       bool    `json:"verify_tls"`
	IntervalSeconds int     `json:"interval_seconds"`
	Enabled         *bool   `json:"enabled"`
}

// CreateVPNService inserts a service for the tenant and returns it with the
// generated id.
func (s *Store) CreateVPNService(ctx context.Context, tenantID string, in VPNServiceInput) (*VPNService, error) {
	interval := in.IntervalSeconds
	if interval == 0 {
		interval = 60
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	authMode := authModeOrDefault(in.AuthMode)
	row := s.Pool.QueryRow(ctx, `
		insert into vpn_services(tenant_id, name, kind, auth_mode, base_url, device_id, verify_tls,
		                         interval_seconds, enabled)
		values($1::uuid, $2, $3, $4, $5, $6::uuid, $7, $8, $9)
		returning id::text, tenant_id::text`,
		tenantID, in.Name, in.Kind, authMode, in.BaseURL,
		in.DeviceID, in.VerifyTLS, interval, enabled)
	var id, ownerTenant string
	if err := row.Scan(&id, &ownerTenant); err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	return s.VPNService(ctx, ownerTenant, id)
}

// UpdateVPNService applies the editable settings of a service.
func (s *Store) UpdateVPNService(ctx context.Context, tenantID, serviceID string, in VPNServiceInput) (*VPNService, error) {
	interval := in.IntervalSeconds
	if interval == 0 {
		interval = 60
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	tag, err := s.Pool.Exec(ctx, `
		update vpn_services
		set name=$3,
		    auth_mode = case when $4 = '' then auth_mode else $4 end,
		    base_url=$5, device_id=$6::uuid, verify_tls=$7,
		    interval_seconds=$8, enabled=$9, updated_at=now()
		where id=$1::uuid and tenant_id=$2::uuid`,
		serviceID, tenantID, in.Name, authModeOrDefault(in.AuthMode), in.BaseURL,
		in.DeviceID, in.VerifyTLS, interval, enabled)
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.VPNService(ctx, tenantID, serviceID)
}

// DeleteVPNService removes a service and, through the cascade, its samples.
// The sealed credential is deleted by the caller (it lives in the vault).
func (s *Store) DeleteVPNService(ctx context.Context, tenantID, serviceID string) error {
	tag, err := s.Pool.Exec(ctx, `
		delete from vpn_services where id=$1::uuid and tenant_id=$2::uuid`,
		serviceID, tenantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// VPNPollResult is the outcome of one poll the handler persists.
type VPNPollResult struct {
	Status       string
	Error        string
	Online       int
	Total        int
	RXBytes      int64
	TXBytes      int64
	Capabilities json.RawMessage
	Peers        json.RawMessage
	CheckedAt    time.Time
}

// RecordVPNPoll stores the outcome and the peer snapshot of one poll.
func (s *Store) RecordVPNPoll(ctx context.Context, tenantID, serviceID string, result VPNPollResult) error {
	if result.CheckedAt.IsZero() {
		result.CheckedAt = time.Now().UTC()
	}
	if len(result.Capabilities) == 0 {
		result.Capabilities = json.RawMessage(`{}`)
	}
	if len(result.Peers) == 0 {
		result.Peers = json.RawMessage(`[]`)
	}
	tag, err := s.Pool.Exec(ctx, `
		update vpn_services
		set last_status=$3, last_error=$4, last_checked_at=$5,
		    peers_online=$6, peers_total=$7, rx_bytes=$8, tx_bytes=$9,
		    capabilities=$10::jsonb, peers=$11::jsonb, updated_at=now()
		where id=$1::uuid and tenant_id=$2::uuid`,
		serviceID, tenantID, result.Status, result.Error, result.CheckedAt,
		result.Online, result.Total, result.RXBytes, result.TXBytes,
		string(result.Capabilities), string(result.Peers))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// VPNSample is one peer measurement point.
type VPNSample struct {
	TenantID   string    `json:"tenant_id"`
	ServiceID  string    `json:"service_id"`
	PeerID     string    `json:"peer_id"`
	UserName   string    `json:"user_name,omitempty"`
	PeerName   string    `json:"peer_name,omitempty"`
	Online     bool      `json:"online"`
	RXBytes    *int64    `json:"rx_bytes,omitempty"`
	TXBytes    *int64    `json:"tx_bytes,omitempty"`
	RecordedAt time.Time `json:"recorded_at"`
}

// InsertVPNSamples appends the measurements of one poll.
func (s *Store) InsertVPNSamples(ctx context.Context, samples []VPNSample) error {
	if len(samples) == 0 {
		return nil
	}
	batch := &pgx.Batch{}
	for _, sample := range samples {
		at := sample.RecordedAt
		if at.IsZero() {
			at = time.Now().UTC()
		}
		batch.Queue(`
			insert into vpn_peer_samples(tenant_id, vpn_service_id, peer_id, user_name,
			                             peer_name, online, rx_bytes, tx_bytes, recorded_at)
			values($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
			sample.TenantID, sample.ServiceID, sample.PeerID, sample.UserName,
			sample.PeerName, sample.Online, sample.RXBytes, sample.TXBytes, at)
	}
	return s.Pool.SendBatch(ctx, batch).Close()
}

// LastVPNSamples returns the newest counters per peer so windowed providers
// (NetBird) can be converted into cumulative totals.
func (s *Store) LastVPNSamples(ctx context.Context, serviceID string) (map[string]VPNSample, error) {
	rows, err := s.Pool.Query(ctx, `
		select distinct on (peer_id) peer_id, rx_bytes, tx_bytes, recorded_at
		from vpn_peer_samples where vpn_service_id=$1::uuid
		order by peer_id, recorded_at desc`, serviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]VPNSample{}
	for rows.Next() {
		var sample VPNSample
		if err := rows.Scan(&sample.PeerID, &sample.RXBytes, &sample.TXBytes, &sample.RecordedAt); err != nil {
			return nil, err
		}
		out[sample.PeerID] = sample
	}
	return out, rows.Err()
}

// VPNSamples returns the history of one service since `since`, oldest first.
func (s *Store) VPNSamples(ctx context.Context, tenantID, serviceID string, since time.Time) ([]VPNSample, error) {
	rows, err := s.Pool.Query(ctx, `
		select peer_id, user_name, peer_name, online, rx_bytes, tx_bytes, recorded_at
		from vpn_peer_samples
		where tenant_id=$1::uuid and vpn_service_id=$2::uuid and recorded_at >= $3
		order by recorded_at asc`, tenantID, serviceID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]VPNSample, 0)
	for rows.Next() {
		var sample VPNSample
		if err := rows.Scan(&sample.PeerID, &sample.UserName, &sample.PeerName,
			&sample.Online, &sample.RXBytes, &sample.TXBytes, &sample.RecordedAt); err != nil {
			return nil, err
		}
		items = append(items, sample)
	}
	return items, rows.Err()
}

// PurgeVPNSamples drops history older than `before` and reports how many
// rows went away. Retention keeps vpn_peer_samples bounded without an
// external job.
func (s *Store) PurgeVPNSamples(ctx context.Context, before time.Time) (int64, error) {
	tag, err := s.Pool.Exec(ctx, `delete from vpn_peer_samples where recorded_at < $1`, before)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// authModeOrDefault falls back to the personal access token mode when the
// caller says nothing (older payloads, API scripts).
func authModeOrDefault(mode string) string {
	if mode == "" {
		return "pat"
	}
	return mode
}

// LatestVPNBandwidth returns the live aggregate interface bandwidth (rx_bps,
// tx_bps) of the device linked to a VPN service — or, when no explicit
// device_id is set, of the inventory gateway devices matching the VPN kind
// (e.g. netbird-server / netbird-router). Only fresh samples (last 5 min) are
// counted so stale readings never pose as live traffic.
func (s *Store) LatestVPNBandwidth(ctx context.Context, tenantID string, deviceID *string, kind string) (rxBps, txBps float64, ok bool) {
	if deviceID != nil && *deviceID != "" {
		return s.sumDeviceBandwidth(ctx, tenantID, `d.id = $2::uuid`, *deviceID)
	}
	var pattern string
	switch kind {
	case "netbird":
		pattern = "%netbird%"
	case "netloom":
		pattern = "%netloom%"
	case "opnsense_wg":
		pattern = "%opnsense%"
	default:
		return 0, 0, false
	}
	return s.sumDeviceBandwidth(ctx, tenantID, `lower(d.name) like $2`, pattern)
}

func (s *Store) sumDeviceBandwidth(ctx context.Context, tenantID, filter string, arg any) (rxBps, txBps float64, ok bool) {
	query := `
		with latest as (
			select distinct on (ms.interface_id, ms.metric)
				ms.metric, ms.value
			from metric_samples ms
			join interfaces i on i.id = ms.interface_id
			join devices d on d.id = i.device_id
			where ms.tenant_id = $1::uuid
			  and ms.metric in ('rx_bps', 'tx_bps')
			  and ms.recorded_at >= now() - interval '5 minutes'
			  and ` + filter + `
			order by ms.interface_id, ms.metric, ms.recorded_at desc
		)
		select
			coalesce(sum(case when metric = 'rx_bps' then value else 0 end), 0),
			coalesce(sum(case when metric = 'tx_bps' then value else 0 end), 0),
			count(*)
		from latest`
	var count int
	if err := s.Pool.QueryRow(ctx, query, tenantID, arg).Scan(&rxBps, &txBps, &count); err != nil || count == 0 {
		return 0, 0, false
	}
	return rxBps, txBps, true
}

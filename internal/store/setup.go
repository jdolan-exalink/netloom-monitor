package store

import "context"

// SetupStatus drives the first-run wizard. It is public (no tenant context)
// and exposes aggregate numbers only — never names or identifiers.
type SetupStatus struct {
	Initialized        bool `json:"initialized"`
	MikroTikConfigured bool `json:"mikrotik_configured"`
	OPNsenseConfigured bool `json:"opnsense_configured"`
	DeviceCount        int  `json:"device_count"`
	MapCount           int  `json:"map_count"`
}

// SetupStatus reads the wizard facts in one round trip.
func (s *Store) SetupStatus(ctx context.Context) (*SetupStatus, error) {
	var status SetupStatus
	err := s.Pool.QueryRow(ctx, `
		select (select count(*) from users) > 0,
		       exists(select 1 from credentials where kind in ('mikrotik_api','mikrotik_device')),
		       exists(select 1 from credentials where kind='opnsense_api'),
		       (select count(*) from devices),
		       (select count(*) from maps)`).
		Scan(&status.Initialized, &status.MikroTikConfigured, &status.OPNsenseConfigured,
			&status.DeviceCount, &status.MapCount)
	if err != nil {
		return nil, err
	}
	return &status, nil
}

// OnlyTenantID resolves the single tenant of a single-tenant installation so
// machine callers (the AttackMap worker) need no tenant configuration.
// It returns ErrNotFound when there is no tenant and ErrConflict when the
// installation is multi-tenant (the caller must then pass tenant_id).
func (s *Store) OnlyTenantID(ctx context.Context) (string, error) {
	rows, err := s.Pool.Query(ctx, `select id::text from tenants order by created_at limit 2`)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return "", err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	switch len(ids) {
	case 0:
		return "", ErrNotFound
	case 1:
		return ids[0], nil
	default:
		return "", ErrConflict
	}
}

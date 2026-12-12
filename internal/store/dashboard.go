package store

import (
	"context"

	"github.com/monitorloom/monitorloom/internal/model"
)

type Dashboard struct {
	DevicesTotal    int              `json:"devices_total"`
	DevicesByStatus map[string]int   `json:"devices_by_status"`
	PendingApproval int              `json:"pending_approval"`
	Maps            int              `json:"maps"`
	Monitors        int              `json:"monitors"`
	AgentsOnline    int              `json:"agents_online"`
	AgentsTotal     int              `json:"agents_total"`
	Security        *SecuritySummary `json:"security"`
	RecentEvents    []model.Event    `json:"recent_events"`
}

func (s *Store) Dashboard(ctx context.Context, tenantID string) (*Dashboard, error) {
	out := &Dashboard{DevicesByStatus: map[string]int{}}
	rows, err := s.Pool.Query(ctx, `select status, count(*) from devices where tenant_id=$1::uuid group by status`, tenantID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var status string
		var count int
		if err := rows.Scan(&status, &count); err != nil {
			rows.Close()
			return nil, err
		}
		out.DevicesByStatus[status] = count
		out.DevicesTotal += count
	}
	rows.Close()

	if err := s.Pool.QueryRow(ctx, `select count(*) from devices where tenant_id=$1::uuid and approved=false`, tenantID).Scan(&out.PendingApproval); err != nil {
		return nil, err
	}
	if err := s.Pool.QueryRow(ctx, `select count(*) from maps where tenant_id=$1::uuid`, tenantID).Scan(&out.Maps); err != nil {
		return nil, err
	}
	if err := s.Pool.QueryRow(ctx, `select count(*) from monitors where tenant_id=$1::uuid`, tenantID).Scan(&out.Monitors); err != nil {
		return nil, err
	}
	if err := s.Pool.QueryRow(ctx, `select count(*), count(*) filter (where status='online') from agents where tenant_id=$1::uuid`, tenantID).Scan(&out.AgentsTotal, &out.AgentsOnline); err != nil {
		return nil, err
	}
	sec, err := s.SecuritySummary(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	out.Security = sec
	events, err := s.Events(ctx, tenantID, "", 8)
	if err != nil {
		return nil, err
	}
	out.RecentEvents = events
	return out, nil
}

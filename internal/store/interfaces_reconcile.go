package store

import (
	"context"
	"strings"
)

// ReconcileInterfacesReport summarizes duplicate Dude-imported synthetic
// interfaces merged into their real SNMP counterparts.
type ReconcileInterfacesReport struct {
	MergedCount  int      `json:"merged_count"`
	LinksMoved   int64    `json:"links_moved"`
	SamplesMoved int64    `json:"samples_moved"`
	MergedNames  []string `json:"merged_names"`
}

func normIfaceName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '_', '-', '.', '/':
			return -1
		}
		return r
	}, s)
}

// ReconcileDuplicateInterfaces finds synthetic Dude-imported interfaces
// (if_index >= 100000) that have a real SNMP counterpart (if_index < 100000)
// with the same normalized name on the same device. It atomically rebinds
// map_links, physical_links, and metric_samples to the real interface and
// removes the duplicate row with zero history loss.
func (s *Store) ReconcileDuplicateInterfaces(ctx context.Context, tenantID, deviceID string) (*ReconcileInterfacesReport, error) {
	query := `
		select id::text, device_id::text, name, if_index
		from interfaces
		where tenant_id = $1::uuid`
	args := []any{tenantID}
	if strings.TrimSpace(deviceID) != "" {
		query += ` and device_id = $2::uuid`
		args = append(args, deviceID)
	}
	query += ` order by device_id, if_index asc`

	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	type ifaceRow struct {
		id       string
		deviceID string
		name     string
		ifIndex  int
	}
	byDevice := map[string][]ifaceRow{}
	for rows.Next() {
		var r ifaceRow
		if err := rows.Scan(&r.id, &r.deviceID, &r.name, &r.ifIndex); err != nil {
			rows.Close()
			return nil, err
		}
		byDevice[r.deviceID] = append(byDevice[r.deviceID], r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	report := &ReconcileInterfacesReport{MergedNames: []string{}}
	for _, list := range byDevice {
		realByNorm := map[string]ifaceRow{}
		for _, it := range list {
			if it.ifIndex > 0 && it.ifIndex < 100000 {
				k := normIfaceName(it.name)
				if k != "" {
					if _, exists := realByNorm[k]; !exists {
						realByNorm[k] = it
					}
				}
			}
		}
		for _, dup := range list {
			if dup.ifIndex < 100000 {
				continue
			}
			k := normIfaceName(dup.name)
			realIface, ok := realByNorm[k]
			if !ok || realIface.id == dup.id {
				continue
			}
			tx, err := s.Pool.Begin(ctx)
			if err != nil {
				return report, err
			}
			t1, err := tx.Exec(ctx, `update map_links set source_interface_id=$1::uuid where tenant_id=$2::uuid and source_interface_id=$3::uuid`, realIface.id, tenantID, dup.id)
			if err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			t2, err := tx.Exec(ctx, `update map_links set target_interface_id=$1::uuid where tenant_id=$2::uuid and target_interface_id=$3::uuid`, realIface.id, tenantID, dup.id)
			if err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			_, err = tx.Exec(ctx, `update physical_links set a_interface_id=$1::uuid where tenant_id=$2::uuid and a_interface_id=$3::uuid`, realIface.id, tenantID, dup.id)
			if err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			_, err = tx.Exec(ctx, `update physical_links set b_interface_id=$1::uuid where tenant_id=$2::uuid and b_interface_id=$3::uuid`, realIface.id, tenantID, dup.id)
			if err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			ts, err := tx.Exec(ctx, `update metric_samples set interface_id=$1::uuid where tenant_id=$2::uuid and interface_id=$3::uuid`, realIface.id, tenantID, dup.id)
			if err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			if _, err := tx.Exec(ctx, `delete from interfaces where tenant_id=$1::uuid and id=$2::uuid`, tenantID, dup.id); err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			if err := tx.Commit(ctx); err != nil {
				return report, err
			}
			report.MergedCount++
			report.LinksMoved += t1.RowsAffected() + t2.RowsAffected()
			report.SamplesMoved += ts.RowsAffected()
			report.MergedNames = append(report.MergedNames, dup.name)
		}
	}
	return report, nil
}

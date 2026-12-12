package store

import "context"

// LinkTrafficTarget is one map link bound to an inventory interface so the
// real SNMP LinkPoller can read live 64-bit octet counters and operStatus from
// the device. AgentLive reports whether an external agent already delivered a
// fresh sample recently so core does not double-poll the same interface.
type LinkTrafficTarget struct {
	TenantID      string
	DeviceID      string
	PrimaryIP     string
	SNMPCommunity string
	InterfaceID   string
	InterfaceName string
	IfIndex       int
	SpeedBps      int64
	AgentLive     bool
}

// LinkTrafficTargets returns every map link bound to an interface on a device
// that has an IP address, joined with the interface metadata and per-device
// SNMP community (if set in devices.config).
func (s *Store) LinkTrafficTargets(ctx context.Context) ([]LinkTrafficTarget, error) {
	rows, err := s.Pool.Query(ctx, `
		select distinct on (i.id)
		       l.tenant_id::text,
		       i.device_id::text,
		       coalesce(host(d.primary_ip), ''),
		       coalesce(d.config->>'snmp_community', ''),
		       i.id::text,
		       i.name,
		       i.if_index,
		       i.speed_bps,
		       exists (
		         select 1 from metric_samples m
		         where m.interface_id = i.id
		           and m.source in ('agent', 'routeros', 'proxmox_api')
		           and m.recorded_at > now() - interval '45 seconds'
		       ) as agent_live
		from map_links l
		left join physical_links p on p.id = l.physical_link_id
		join interfaces i on i.id = coalesce(
		    l.source_interface_id, l.target_interface_id,
		    p.a_interface_id, p.b_interface_id)
		join devices d on d.id = i.device_id and d.tenant_id = i.tenant_id
		where d.primary_ip is not null
		  and d.status <> 'maintenance'
		  and (d.maintenance_until is null or d.maintenance_until <= now())
		order by i.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]LinkTrafficTarget, 0)
	for rows.Next() {
		var t LinkTrafficTarget
		if err := rows.Scan(
			&t.TenantID, &t.DeviceID, &t.PrimaryIP, &t.SNMPCommunity,
			&t.InterfaceID, &t.InterfaceName, &t.IfIndex, &t.SpeedBps, &t.AgentLive,
		); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

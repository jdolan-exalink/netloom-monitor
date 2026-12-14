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

// MapWanLiveTargets resolves the WAN interfaces on a map (or an explicit list
// of interface IDs scoped to tenantID) for 1-second live SNMP telemetry.
func (s *Store) MapWanLiveTargets(ctx context.Context, tenantID, mapID string, interfaceIDs []string) ([]LinkTrafficTarget, error) {
	return s.mapLiveTargets(ctx, tenantID, mapID, interfaceIDs, true)
}

// MapLinkLiveTargets resolves all bound link interfaces on a map (or an
// explicit list of up to 64 interface IDs scoped to tenantID) for 1-second
// live SNMP telemetry across every link meter on the topology.
func (s *Store) MapLinkLiveTargets(ctx context.Context, tenantID, mapID string, interfaceIDs []string) ([]LinkTrafficTarget, error) {
	return s.mapLiveTargets(ctx, tenantID, mapID, interfaceIDs, false)
}

func (s *Store) mapLiveTargets(ctx context.Context, tenantID, mapID string, interfaceIDs []string, wanOnly bool) ([]LinkTrafficTarget, error) {
	var exists bool
	if err := s.Pool.QueryRow(ctx, `select exists(select 1 from maps where id=$1::uuid and tenant_id=$2::uuid)`, mapID, tenantID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrNotFound
	}

	if len(interfaceIDs) > 0 {
		if len(interfaceIDs) > 64 {
			interfaceIDs = interfaceIDs[:64]
		}
		rows, err := s.Pool.Query(ctx, `
			select i.tenant_id::text,
			       i.device_id::text,
			       coalesce(host(d.primary_ip), ''),
			       coalesce(d.config->>'snmp_community', ''),
			       i.id::text,
			       i.name,
			       i.if_index,
			       i.speed_bps,
			       false as agent_live
			from interfaces i
			join devices d on d.id = i.device_id and d.tenant_id = i.tenant_id
			where i.tenant_id = $1::uuid
			  and i.id = any($2::uuid[])`, tenantID, interfaceIDs)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make([]LinkTrafficTarget, 0, len(interfaceIDs))
		for rows.Next() {
			var t LinkTrafficTarget
			if err := rows.Scan(
				&t.TenantID, &t.DeviceID, &t.PrimaryIP, &t.SNMPCommunity,
				&t.InterfaceID, &t.InterfaceName, &t.IfIndex, &t.SpeedBps, &t.AgentLive,
			); err != nil {
				return nil, err
			}
			out = append(out, t)
		}
		return out, rows.Err()
	}

	wanFilter := ""
	if wanOnly {
		wanFilter = "and (se.kind = 'network' or te.kind = 'network')"
	}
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
		       false as agent_live
		from map_links l
		join map_elements se on se.id = l.source_element_id
		join map_elements te on te.id = l.target_element_id
		left join physical_links p on p.id = l.physical_link_id
		join interfaces i on i.id = coalesce(
		    l.source_interface_id, l.target_interface_id,
		    p.a_interface_id, p.b_interface_id)
		join devices d on d.id = i.device_id and d.tenant_id = i.tenant_id
		where l.tenant_id = $1::uuid
		  and l.map_id = $2::uuid
		  `+wanFilter+`
		order by i.id
		limit 64`, tenantID, mapID)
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
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

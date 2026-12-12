package seed

import (
	"context"
	"fmt"
	"math"
	"math/rand"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/store"
)

const (
	DemoTenantID = "10000000-0000-4000-8000-000000000001"
	AcmeTenantID = "10000000-0000-4000-8000-000000000002"
	DemoSiteID   = "20000000-0000-4000-8000-000000000001"
	AcmeSiteID   = "20000000-0000-4000-8000-000000000002"
	DemoUserID   = "30000000-0000-4000-8000-000000000001"
	AcmeUserID   = "30000000-0000-4000-8000-000000000002"
	DemoAgentID  = "90000000-0000-4000-8000-000000000001"

	DemoMainMapID = "60000000-0000-4000-8000-000000000001"
	DemoSubMapID  = "60000000-0000-4000-8000-000000000002"
	AcmeMapID     = "60000000-0000-4000-8000-000000000003"

	// DemoDeviceMikroTik is the stable device id used by the AttackMap worker.
	DemoDeviceMikroTik = "40000000-0000-4000-8000-000000000001"
	DemoDeviceOPNsense = "40000000-0000-4000-8000-000000000002"
)

func deviceID(n int) string    { return fmt.Sprintf("40000000-0000-4000-8000-%012d", n) }
func interfaceID(n int) string { return fmt.Sprintf("50000000-0000-4000-8000-%012d", n) }
func elementID(n int) string   { return fmt.Sprintf("70000000-0000-4000-8000-%012d", n) }
func physicalID(n int) string  { return fmt.Sprintf("80000000-0000-4000-8000-%012d", n) }
func mapLinkID(n int) string   { return fmt.Sprintf("81000000-0000-4000-8000-%012d", n) }
func monitorID(n int) string   { return fmt.Sprintf("c1000000-0000-4000-8000-%012d", n) }

type deviceSeed struct {
	N        int
	Name     string
	Hostname string
	Vendor   string
	Model    string
	OS       string
	IP       string
	Status   string
	Security string
	SiteID   string
	Approved bool
	Source   string
}

func Run(ctx context.Context, pool *pgxpool.Pool, password, agentToken string) error {
	var exists bool
	if err := pool.QueryRow(ctx, `select exists(select 1 from tenants where slug='demo')`).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return err
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	exec := func(sql string, args ...any) error {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			return fmt.Errorf("seed: %w", err)
		}
		return nil
	}

	if err := exec(`insert into tenants(id, name, slug) values
		($1::uuid,'Demo ISP','demo'), ($2::uuid,'Acme Corp','acme')`, DemoTenantID, AcmeTenantID); err != nil {
		return err
	}
	if err := exec(`insert into sites(id, tenant_id, name) values
		($1::uuid,$2::uuid,'Datacenter Central'), ($3::uuid,$4::uuid,'Casa Central')`,
		DemoSiteID, DemoTenantID, AcmeSiteID, AcmeTenantID); err != nil {
		return err
	}
	if err := exec(`insert into users(id, tenant_id, email, password_hash, role, display_name) values
		($1::uuid,$2::uuid,'admin@monitorloom.local',$3,'tenant_admin','Operador Demo'),
		($4::uuid,$5::uuid,'admin@acme.local',$3,'tenant_admin','Operador Acme')`,
		DemoUserID, DemoTenantID, hash, AcmeUserID, AcmeTenantID); err != nil {
		return err
	}

	devices := []deviceSeed{
		{1, "MikroTik CCR2004", "ccr2004", "MikroTik", "CCR2004-1G-12S+2XS", "RouterOS 7.15", "192.0.2.1", "up", "watch", DemoSiteID, true, "manual"},
		{2, "OPNsense Edge", "opnsense-edge", "OPNsense", "Virtual", "OPNsense 24.7", "192.0.2.2", "up", "incident", DemoSiteID, true, "manual"},
		{3, "Switch Core", "sw-core", "Arista", "DCS-7050", "EOS 4.31", "192.0.2.3", "up", "clear", DemoSiteID, true, "manual"},
		{4, "AP Sucursal", "ap-norte", "Ubiquiti", "U6-Pro", "UniFi 7.0", "192.0.2.4", "degraded", "clear", DemoSiteID, true, "manual"},
		{5, "Servidor Monitoreo", "monitor-01", "Dell", "PowerEdge R650", "Debian 13", "192.0.2.5", "up", "clear", DemoSiteID, true, "manual"},
		{6, "Router Sucursal", "rb-norte", "MikroTik", "hEX S", "RouterOS 7.15", "192.0.2.6", "down", "clear", DemoSiteID, true, "manual"},
		{7, "NVR Depósito", "nvr-deposito", "Hikvision", "DS-7608", "Firmware 4.30", "192.0.2.7", "maintenance", "clear", DemoSiteID, true, "manual"},
		{8, "Cámara IP Hall", "cam-hall", "Hikvision", "DS-2CD2143", "Firmware 5.7", "192.0.2.77", "unknown", "clear", DemoSiteID, false, "discovered"},
	}
	for _, d := range devices {
		if err := exec(`insert into devices(id, tenant_id, site_id, name, hostname, vendor, model, os, primary_ip,
			status, security_status, source, approved, last_seen_at)
			values($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9::inet,$10,$11,$12,$13,
			       case when $10='down' then now()-interval '17 minutes' else now() end)`,
			deviceID(d.N), DemoTenantID, d.SiteID, d.Name, d.Hostname, d.Vendor, d.Model, d.OS, d.IP,
			d.Status, d.Security, d.Source, d.Approved); err != nil {
			return err
		}
	}

	// The Acme tenant intentionally uses the same IP to prove that addresses
	// are not global identifiers.
	if err := exec(`insert into devices(id, tenant_id, site_id, name, hostname, vendor, model, os, primary_ip, status, source)
		values('40000000-0000-4000-8000-000000000099'::uuid,$1::uuid,$2::uuid,'Firewall Acme','fw-acme','OPNsense','Virtual','OPNsense 24.7','192.0.2.1','up','manual')`,
		AcmeTenantID, AcmeSiteID); err != nil {
		return err
	}

	type ifaceSeed struct {
		N       int
		Device  int
		Name    string
		IfIndex int
		Speed   int64
		Status  string
	}
	ifaces := []ifaceSeed{
		{101, 1, "ether1 (WAN)", 1, 1_000_000_000, "up"},
		{102, 1, "sfp-sfpplus1 (LAN)", 2, 10_000_000_000, "up"},
		{103, 1, "sfp-sfpplus2 (Norte)", 3, 10_000_000_000, "up"},
		{201, 2, "wan", 1, 1_000_000_000, "up"},
		{202, 2, "lan", 2, 10_000_000_000, "up"},
		{301, 3, "Ethernet1/1", 1, 10_000_000_000, "up"},
		{302, 3, "Ethernet1/5", 5, 1_000_000_000, "up"},
		{303, 3, "Ethernet1/10", 10, 1_000_000_000, "up"},
		{401, 4, "eth0", 1, 1_000_000_000, "up"},
		{501, 5, "eno1", 1, 1_000_000_000, "up"},
		{601, 6, "ether1", 1, 1_000_000_000, "down"},
		{602, 6, "sfp1", 2, 1_000_000_000, "down"},
	}
	for _, it := range ifaces {
		if err := exec(`insert into interfaces(id, tenant_id, device_id, name, if_index, speed_bps, status)
			values($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7)`,
			interfaceID(it.N), DemoTenantID, deviceID(it.Device), it.Name, it.IfIndex, it.Speed, it.Status); err != nil {
			return err
		}
	}
	if err := exec(`insert into interfaces(id, tenant_id, device_id, name, if_index, speed_bps, status)
		values('50000000-0000-4000-8000-000000000099'::uuid,$1::uuid,'40000000-0000-4000-8000-000000000099'::uuid,'wan',1,1000000000,'up')`,
		AcmeTenantID); err != nil {
		return err
	}

	if err := exec(`insert into agents(id, tenant_id, site_id, name, token_hash, status, version)
		values($1::uuid,$2::uuid,$3::uuid,'agent-datacenter',$4,'offline','0.1.0-spike')`,
		DemoAgentID, DemoTenantID, DemoSiteID, store.HashToken(agentToken)); err != nil {
		return err
	}

	if err := exec(`insert into maps(id, tenant_id, site_id, name, parent_map_id, background) values
		($1::uuid,$2::uuid,$3::uuid,'Red Central',null,'{"variant":"dots"}'::jsonb),
		($4::uuid,$2::uuid,$3::uuid,'Sucursal Norte',$1::uuid,'{"variant":"lines"}'::jsonb)`,
		DemoMainMapID, DemoTenantID, DemoSiteID, DemoSubMapID); err != nil {
		return err
	}
	if err := exec(`insert into maps(id, tenant_id, site_id, name) values($1::uuid,$2::uuid,$3::uuid,'Oficina Acme')`,
		AcmeMapID, AcmeTenantID, AcmeSiteID); err != nil {
		return err
	}

	type elementSeed struct {
		N      int
		MapID  string
		Device int
		Kind   string
		Label  string
		X, Y   float64
		W, H   float64
		Config string
	}
	elements := []elementSeed{
		{1, DemoMainMapID, 1, "device", "", 120, 120, 190, 92, `{}`},
		{2, DemoMainMapID, 2, "device", "", 420, 120, 190, 92, `{}`},
		{3, DemoMainMapID, 3, "device", "", 270, 310, 190, 92, `{}`},
		{4, DemoMainMapID, 4, "device", "", 540, 320, 190, 92, `{}`},
		{5, DemoMainMapID, 5, "device", "", 80, 380, 190, 92, `{}`},
		{6, DemoMainMapID, 6, "device", "", 770, 120, 190, 92, `{}`},
		{7, DemoMainMapID, 7, "device", "", 780, 320, 190, 92, `{}`},
		{8, DemoMainMapID, 0, "portal", "Sucursal Norte", 790, 470, 190, 70, fmt.Sprintf(`{"target_map_id":%q}`, DemoSubMapID)},
		{9, DemoMainMapID, 0, "note", "Datos de telemetría simulados — Fase 00", 80, 40, 360, 50, `{"text":"Datos de telemetría simulados — Fase 00"}`},
		{11, DemoSubMapID, 1, "device", "", 190, 170, 190, 92, `{}`},
		{12, DemoSubMapID, 6, "device", "", 520, 170, 190, 92, `{}`},
		{13, DemoSubMapID, 4, "device", "", 350, 340, 190, 92, `{}`},
		{14, DemoSubMapID, 0, "portal", "Red Central", 760, 60, 190, 70, fmt.Sprintf(`{"target_map_id":%q}`, DemoMainMapID)},
	}
	for _, e := range elements {
		var dev any
		if e.Device > 0 {
			dev = deviceID(e.Device)
		}
		if err := exec(`insert into map_elements(id, tenant_id, map_id, device_id, kind, label, x, y, width, height, config)
			values($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
			elementID(e.N), DemoTenantID, e.MapID, dev, e.Kind, e.Label, e.X, e.Y, e.W, e.H, e.Config); err != nil {
			return err
		}
	}
	if err := exec(`insert into map_elements(id, tenant_id, map_id, device_id, kind, x, y)
		values('70000000-0000-4000-8000-000000000099'::uuid,$1::uuid,$2::uuid,'40000000-0000-4000-8000-000000000099'::uuid,'device',120,120)`,
		AcmeTenantID, AcmeMapID); err != nil {
		return err
	}

	type linkSeed struct {
		N           int
		MapID       string
		SrcElement  int
		DstElement  int
		SrcIface    int
		DstIface    int
		SrcHandle   string
		DstHandle   string
		Label       string
		CapacityBps int64
	}
	links := []linkSeed{
		{1, DemoMainMapID, 1, 2, 101, 201, "right", "left", "WAN", 1_000_000_000},
		{2, DemoMainMapID, 1, 3, 102, 301, "right", "left", "LAN 10G", 10_000_000_000},
		{3, DemoMainMapID, 3, 4, 302, 401, "right", "left", "PoE", 1_000_000_000},
		{4, DemoMainMapID, 3, 5, 303, 501, "left", "right", "Server", 1_000_000_000},
		{5, DemoMainMapID, 2, 6, 202, 601, "right", "left", "VPN Norte", 1_000_000_000},
		{11, DemoSubMapID, 11, 12, 103, 602, "right", "left", "Fibra Norte", 10_000_000_000},
	}
	for _, l := range links {
		if err := exec(`insert into physical_links(id, tenant_id, a_interface_id, b_interface_id, capacity_bps)
			values($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5)`,
			physicalID(l.N), DemoTenantID, interfaceID(l.SrcIface), interfaceID(l.DstIface), l.CapacityBps); err != nil {
			return err
		}
		if err := exec(`insert into map_links(id, tenant_id, map_id, source_element_id, target_element_id,
			physical_link_id, source_handle, target_handle, label)
			values($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,$7,$8,$9)`,
			mapLinkID(l.N), DemoTenantID, l.MapID, elementID(l.SrcElement), elementID(l.DstElement),
			physicalID(l.N), l.SrcHandle, l.DstHandle, l.Label); err != nil {
			return err
		}
	}

	monitors := []struct {
		N      int
		Device int
		Name   string
		Kind   string
		Target string
	}{
		{1, 2, "OPNsense HTTPS", "http", "https://192.0.2.2"},
		{2, 1, "MikroTik API-SSL", "tcp", "192.0.2.1:8729"},
		{3, 3, "Switch Core ICMP", "icmp", "192.0.2.3"},
		{4, 5, "DNS interno", "dns", "192.0.2.5:53"},
	}
	for _, m := range monitors {
		if err := exec(`insert into monitors(id, tenant_id, device_id, name, kind, target)
			values($1::uuid,$2::uuid,$3::uuid,$4,$5,$6)`,
			monitorID(m.N), DemoTenantID, deviceID(m.Device), m.Name, m.Kind, m.Target); err != nil {
			return err
		}
	}

	// Historical metric samples so charts are populated on first login.
	rng := rand.New(rand.NewSource(42))
	now := time.Now().UTC().Truncate(time.Minute)
	for _, it := range ifaces {
		speed := it.Speed
		if speed <= 0 {
			speed = 1_000_000_000
		}
		for i := 30; i >= 0; i-- {
			at := now.Add(-time.Duration(i) * time.Minute)
			wave := 0.18 + 0.12*math.Sin(float64(i)/4.0) + rng.Float64()*0.08
			rxBps := float64(speed) * wave
			txBps := float64(speed) * (wave * 0.55)
			util := math.Min(100, math.Max(rxBps, txBps)/float64(speed)*100)
			if err := exec(`insert into metric_samples(tenant_id, device_id, interface_id, metric, value, unit, source, recorded_at)
				values($1::uuid,$2::uuid,$3::uuid,'rx_bps',$4,'bps','simulated',$5),
				       ($1::uuid,$2::uuid,$3::uuid,'tx_bps',$6,'bps','simulated',$5),
				       ($1::uuid,$2::uuid,$3::uuid,'utilization',$7,'percent','simulated',$5)`,
				DemoTenantID, deviceID(it.Device), interfaceID(it.N), rxBps, at, txBps, util); err != nil {
				return err
			}
		}
	}
	for n := 1; n <= 7; n++ {
		for i := 30; i >= 0; i-- {
			at := now.Add(-time.Duration(i) * time.Minute)
			if err := exec(`insert into metric_samples(tenant_id, device_id, metric, value, unit, source, recorded_at)
				values($1::uuid,$2::uuid,'cpu_percent',$3,'percent','simulated',$6),
				       ($1::uuid,$2::uuid,'mem_percent',$4,'percent','simulated',$6),
				       ($1::uuid,$2::uuid,'latency_ms',$5,'ms','simulated',$6)`,
				DemoTenantID, deviceID(n), 18+rng.Float64()*48, 30+rng.Float64()*38, 1+rng.Float64()*22, at); err != nil {
				return err
			}
		}
	}

	// Security history, explicitly labelled simulated. Drops are not attacks.
	securitySources := []struct {
		IP      string
		Country string
		ASN     string
	}{
		{"45.155.205.233", "NL", "AS208091"},
		{"185.220.101.44", "DE", "AS205100"},
		{"103.145.13.10", "SG", "AS135377"},
		{"91.240.118.172", "RU", "AS208046"},
		{"194.26.135.77", "SE", "AS204601"},
	}
	kinds := []string{"drop", "drop", "scan", "block", "incident"}
	for i := 1; i <= 60; i++ {
		src := securitySources[rng.Intn(len(securitySources))]
		kind := kinds[rng.Intn(len(kinds))]
		severity := "low"
		switch kind {
		case "scan":
			severity = "medium"
		case "block":
			severity = "high"
		case "incident":
			severity = "critical"
		}
		dev := 1
		if i%3 == 0 {
			dev = 2
		}
		port := []int{22, 80, 443, 445, 3389, 8291}[rng.Intn(6)]
		at := now.Add(-time.Duration(rng.Intn(24*60)) * time.Minute)
		eventID := fmt.Sprintf("a1000000-0000-4000-8000-%012d", i)
		if err := exec(`insert into security_events(id, tenant_id, device_id, source_event_id, kind, severity, src_ip, dst_ip,
			dst_port, country, asn, action, source, occurred_at, payload)
			values($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7::inet,'192.0.2.10'::inet,$8,$9,$10,$5,'attackmap-simulated',$11,'{"simulated":true,"note":"Phase 00 demo event; not a confirmed attack"}'::jsonb)`,
			eventID, DemoTenantID, deviceID(dev), fmt.Sprintf("seed-%d", i), kind, severity, src.IP, port, src.Country, src.ASN, at); err != nil {
			return err
		}
	}
	for _, ip := range []string{"45.155.205.233", "185.220.101.44", "103.145.13.10"} {
		if err := exec(`insert into block_snapshots(tenant_id, device_id, alias, ip, active, captured_at)
			values($1::uuid,$2::uuid,'attackmap-blocked',$3::inet,true,now())`,
			DemoTenantID, DemoDeviceOPNsense, ip); err != nil {
			return err
		}
	}

	return tx.Commit(ctx)
}

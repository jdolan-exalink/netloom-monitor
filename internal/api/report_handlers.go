package api

import (
	"math"
	"net/http"
	"strconv"
	"time"
)

type slaReportDevice struct {
	DeviceID     string   `json:"device_id"`
	Name         string   `json:"name"`
	PrimaryIP    string   `json:"primary_ip"`
	Vendor       string   `json:"vendor"`
	Status       string   `json:"status"`
	SLAPct       float64  `json:"sla_pct"`
	AvgLatencyMs *float64 `json:"avg_latency_ms,omitempty"`
	AvgCPUPct    *float64 `json:"avg_cpu_pct,omitempty"`
	Samples      int      `json:"samples"`
}

type slaReportBandwidth struct {
	DeviceID      string  `json:"device_id"`
	DeviceName    string  `json:"device_name"`
	InterfaceName string  `json:"interface_name"`
	RXBytes       int64   `json:"rx_bytes"`
	TXBytes       int64   `json:"tx_bytes"`
	TotalBytes    int64   `json:"total_bytes"`
	PeakBps       float64 `json:"peak_bps"`
}

type slaReportVPN struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Status      string `json:"status"`
	PeersOnline int    `json:"peers_online"`
	PeersTotal  int    `json:"peers_total"`
	RXBytes     int64  `json:"rx_bytes"`
	TXBytes     int64  `json:"tx_bytes"`
}

type slaReportResponse struct {
	Days                int                  `json:"days"`
	GeneratedAt         time.Time            `json:"generated_at"`
	DevicesTotal        int                  `json:"devices_total"`
	DevicesUp           int                  `json:"devices_up"`
	DevicesDegraded     int                  `json:"devices_degraded"`
	DevicesDown         int                  `json:"devices_down"`
	OverallSLAPct       float64              `json:"overall_sla_pct"`
	TotalRXBytes        int64                `json:"total_rx_bytes"`
	TotalTXBytes        int64                `json:"total_tx_bytes"`
	VPNOnline           int                  `json:"vpn_online"`
	VPNTotal            int                  `json:"vpn_total"`
	SecurityEventsTotal int                  `json:"security_events_total"`
	SecurityIncidents   int                  `json:"security_incidents"`
	Devices             []slaReportDevice    `json:"devices"`
	Bandwidth           []slaReportBandwidth `json:"bandwidth"`
	VPNs                []slaReportVPN       `json:"vpns"`
}

// slaReport generates an executive availability (SLA), bandwidth consumption
// (GBs transferred), VPN and security summary for the requested day window.
func (a *API) slaReport(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	days := 30
	if raw := r.URL.Query().Get("days"); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 1 && parsed <= 90 {
			days = parsed
		}
	}

	ctx := r.Context()
	since := time.Now().UTC().Add(-time.Duration(days) * 24 * time.Hour)
	out := slaReportResponse{
		Days:        days,
		GeneratedAt: time.Now().UTC(),
		Devices:     []slaReportDevice{},
		Bandwidth:   []slaReportBandwidth{},
		VPNs:        []slaReportVPN{},
	}

	// 1) Per-device SLA + avg latency & CPU from metric_samples in the window.
	devRows, err := a.store.Pool.Query(ctx, `
		with dev_metrics as (
			select
				device_id,
				count(*) filter (where metric = 'latency_ms') as lat_samples,
				avg(value) filter (where metric = 'latency_ms' and value >= 0) as avg_lat,
				avg(value) filter (where metric = 'cpu_percent' and value >= 0) as avg_cpu,
				count(*) filter (where metric = 'packet_loss' and value < 100) as loss_ok,
				count(*) filter (where metric = 'packet_loss') as loss_total
			from metric_samples
			where tenant_id = $1::uuid
			  and recorded_at >= $2
			  and metric in ('latency_ms', 'cpu_percent', 'packet_loss')
			group by device_id
		)
		select
			d.id::text,
			d.name,
			coalesce(host(d.primary_ip), ''),
			d.vendor,
			d.status,
			coalesce(m.lat_samples, 0),
			m.avg_lat,
			m.avg_cpu,
			coalesce(m.loss_ok, 0),
			coalesce(m.loss_total, 0)
		from devices d
		left join dev_metrics m on m.device_id = d.id
		where d.tenant_id = $1::uuid
		order by case d.status when 'down' then 0 when 'degraded' then 1 when 'up' then 2 else 3 end, d.name`,
		p.TenantID, since)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	var slaSum float64
	for devRows.Next() {
		var d slaReportDevice
		var lossOK, lossTotal int
		if err := devRows.Scan(&d.DeviceID, &d.Name, &d.PrimaryIP, &d.Vendor, &d.Status, &d.Samples, &d.AvgLatencyMs, &d.AvgCPUPct, &lossOK, &lossTotal); err != nil {
			devRows.Close()
			a.handleStoreError(w, err)
			return
		}
		out.DevicesTotal++
		switch d.Status {
		case "up":
			out.DevicesUp++
		case "degraded":
			out.DevicesDegraded++
		case "down":
			out.DevicesDown++
		}
		switch {
		case lossTotal > 0:
			d.SLAPct = math.Round((float64(lossOK)/float64(lossTotal))*1000) / 10
		case d.Status == "up":
			d.SLAPct = 100
		case d.Status == "degraded":
			d.SLAPct = 95
		case d.Status == "down":
			d.SLAPct = 0
		default:
			d.SLAPct = 0
		}
		slaSum += d.SLAPct
		out.Devices = append(out.Devices, d)
	}
	devRows.Close()
	if out.DevicesTotal > 0 {
		out.OverallSLAPct = math.Round((slaSum/float64(out.DevicesTotal))*10) / 10
	} else {
		out.OverallSLAPct = 100
	}

	// 2) Top 15 interfaces by estimated GBs transferred (hourly average bps * 3600 / 8).
	bwRows, err := a.store.Pool.Query(ctx, `
		with hourly as (
			select
				device_id,
				interface_id,
				date_trunc('hour', recorded_at) as hr,
				coalesce(avg(value) filter (where metric = 'rx_bps'), 0) as rx_bps,
				coalesce(avg(value) filter (where metric = 'tx_bps'), 0) as tx_bps,
				coalesce(max(value) filter (where metric in ('rx_bps', 'tx_bps')), 0) as peak_bps
			from metric_samples
			where tenant_id = $1::uuid
			  and recorded_at >= $2
			  and metric in ('rx_bps', 'tx_bps')
			group by device_id, interface_id, date_trunc('hour', recorded_at)
		),
		totals as (
			select
				device_id,
				interface_id,
				sum(greatest(rx_bps, 0) * 3600.0 / 8.0)::bigint as rx_bytes,
				sum(greatest(tx_bps, 0) * 3600.0 / 8.0)::bigint as tx_bytes,
				max(peak_bps) as peak_bps
			from hourly
			group by device_id, interface_id
		)
		select
			t.device_id::text,
			d.name,
			coalesce(i.name, 'Total'),
			t.rx_bytes,
			t.tx_bytes,
			t.peak_bps
		from totals t
		join devices d on d.id = t.device_id
		left join interfaces i on i.id = t.interface_id
		where (t.rx_bytes + t.tx_bytes) > 0
		  and lower(coalesce(i.name, '')) not in ('lo', 'loopback', 'lo0', 'null0')
		order by (t.rx_bytes + t.tx_bytes) desc
		limit 15`, p.TenantID, since)
	if err == nil {
		for bwRows.Next() {
			var b slaReportBandwidth
			if err := bwRows.Scan(&b.DeviceID, &b.DeviceName, &b.InterfaceName, &b.RXBytes, &b.TXBytes, &b.PeakBps); err == nil {
				b.TotalBytes = b.RXBytes + b.TXBytes
				out.TotalRXBytes += b.RXBytes
				out.TotalTXBytes += b.TXBytes
				out.Bandwidth = append(out.Bandwidth, b)
			}
		}
		bwRows.Close()
	}

	// 3) VPN services snapshot.
	if svcs, err := a.store.VPNServices(ctx, p.TenantID); err == nil {
		for _, svc := range svcs {
			out.VPNOnline += svc.PeersOnline
			out.VPNTotal += svc.PeersTotal
			out.VPNs = append(out.VPNs, slaReportVPN{
				Name:        svc.Name,
				Kind:        svc.Kind,
				Status:      svc.LastStatus,
				PeersOnline: svc.PeersOnline,
				PeersTotal:  svc.PeersTotal,
				RXBytes:     svc.RXBytes,
				TXBytes:     svc.TXBytes,
			})
		}
	}

	// 4) Security event totals in the window.
	_ = a.store.Pool.QueryRow(ctx, `
		select
			count(*),
			count(*) filter (where kind = 'incident')
		from security_events
		where tenant_id = $1::uuid
		  and occurred_at >= $2`, p.TenantID, since).Scan(&out.SecurityEventsTotal, &out.SecurityIncidents)

	writeJSON(w, http.StatusOK, out)
}

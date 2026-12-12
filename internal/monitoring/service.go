package monitoring

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/realtime"
)

const maxCounter64 = 18446744073709551615.0

var allowedMetrics = map[string]string{
	"if_in_octets":   "octets",
	"if_out_octets":  "octets",
	"rx_bps":         "bps",
	"tx_bps":         "bps",
	"utilization":    "percent",
	"cpu_percent":    "percent",
	"mem_percent":    "percent",
	"latency_ms":     "ms",
	"uptime_seconds": "s",
	"temperature_c":  "celsius",
}

type Service struct {
	pool  *pgxpool.Pool
	hub   *realtime.Hub
	rates *RateCalculator
	log   *slog.Logger
}

func NewService(pool *pgxpool.Pool, hub *realtime.Hub, log *slog.Logger) *Service {
	return &Service{pool: pool, hub: hub, rates: NewRateCalculator(), log: log}
}

type ifaceInfo struct {
	deviceID string
	speedBps int64
}

type broadcastSample struct {
	DeviceID    string    `json:"device_id"`
	InterfaceID string    `json:"interface_id,omitempty"`
	Metric      string    `json:"metric"`
	Value       float64   `json:"value"`
	Unit        string    `json:"unit"`
	Source      string    `json:"source"`
	Simulated   bool      `json:"simulated"`
	RecordedAt  time.Time `json:"recorded_at"`
}

// RecordBatch validates, persists and publishes a batch of samples. The
// derived rx/tx rates are computed from raw counters with reset/wrap handling.
func (s *Service) RecordBatch(ctx context.Context, tenantID, source string, samples []protocol.Sample) (int, error) {
	if len(samples) == 0 {
		return 0, nil
	}
	if source == "" {
		source = "agent"
	}
	if len(samples) > 5000 {
		return 0, fmt.Errorf("sample batch exceeds 5000 items")
	}

	ifaces := map[string]*ifaceInfo{}
	devices := map[string]bool{}
	statuses := map[string]string{}
	accepted := 0
	events := []broadcastSample{}
	derived := map[string]*struct {
		rxBps float64
		txBps float64
		at    time.Time
	}{}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	now := time.Now().UTC()
	for _, sample := range samples {
		metric, ok := allowedMetrics[sample.Metric]
		if !ok {
			continue
		}
		at := sample.RecordedAt.UTC()
		if sample.RecordedAt.IsZero() {
			at = now
		}
		if at.Before(now.Add(-24*time.Hour)) || at.After(now.Add(10*time.Minute)) {
			continue
		}
		if sample.InterfaceID != "" {
			info, ok := ifaces[sample.InterfaceID]
			if !ok {
				var deviceID string
				var speed int64
				err := tx.QueryRow(ctx, `
					select device_id::text, speed_bps from interfaces
					where id=$1::uuid and tenant_id=$2::uuid and device_id=$3::uuid`,
					sample.InterfaceID, tenantID, sample.DeviceID).Scan(&deviceID, &speed)
				if err != nil {
					continue
				}
				info = &ifaceInfo{deviceID: deviceID, speedBps: speed}
				ifaces[sample.InterfaceID] = info
			}
			if info.deviceID != sample.DeviceID {
				continue
			}
		}
		if !devices[sample.DeviceID] {
			var status string
			err := tx.QueryRow(ctx, `select status from devices where id=$1::uuid and tenant_id=$2::uuid`, sample.DeviceID, tenantID).Scan(&status)
			if err != nil {
				return accepted, fmt.Errorf("unknown device %s", sample.DeviceID)
			}
			devices[sample.DeviceID] = true
			statuses[sample.DeviceID] = status
		}
		if _, err := tx.Exec(ctx, `
			insert into metric_samples(tenant_id, device_id, interface_id, metric, value, unit, source, recorded_at)
			values($1::uuid,$2::uuid,nullif($3,'')::uuid,$4,$5,$6,$7,$8)`,
			tenantID, sample.DeviceID, sample.InterfaceID, sample.Metric, sample.Value, metric, source, at); err != nil {
			return accepted, err
		}
		accepted++

		if sample.Metric == "if_in_octets" || sample.Metric == "if_out_octets" {
			if sample.InterfaceID == "" {
				continue
			}
			bps, ok := s.rates.Derive(tenantID, sample.InterfaceID, sample.Metric, sample.Value, at, maxCounter64)
			if !ok {
				continue
			}
			derivedMetric := "rx_bps"
			if sample.Metric == "if_out_octets" {
				derivedMetric = "tx_bps"
			}
			if _, err := tx.Exec(ctx, `
				insert into metric_samples(tenant_id, device_id, interface_id, metric, value, unit, source, recorded_at)
				values($1::uuid,$2::uuid,$3::uuid,$4,$5,'bps',$6,$7)`,
				tenantID, sample.DeviceID, sample.InterfaceID, derivedMetric, bps, source, at); err != nil {
				return accepted, err
			}
			d := derived[sample.InterfaceID]
			if d == nil {
				d = &struct {
					rxBps float64
					txBps float64
					at    time.Time
				}{}
				derived[sample.InterfaceID] = d
			}
			if derivedMetric == "rx_bps" {
				d.rxBps = bps
			} else {
				d.txBps = bps
			}
			d.at = at
			events = append(events, broadcastSample{
				DeviceID: sample.DeviceID, InterfaceID: sample.InterfaceID, Metric: derivedMetric,
				Value: bps, Unit: "bps", Source: source, Simulated: isSimulated(source), RecordedAt: at,
			})
			continue
		}
		if sample.Metric == "rx_bps" || sample.Metric == "tx_bps" {
			if sample.InterfaceID != "" {
				d := derived[sample.InterfaceID]
				if d == nil {
					d = &struct {
						rxBps float64
						txBps float64
						at    time.Time
					}{}
					derived[sample.InterfaceID] = d
				}
				if sample.Metric == "rx_bps" {
					d.rxBps = sample.Value
				} else {
					d.txBps = sample.Value
				}
				d.at = at
			}
		}
		events = append(events, broadcastSample{
			DeviceID: sample.DeviceID, InterfaceID: sample.InterfaceID, Metric: sample.Metric,
			Value: sample.Value, Unit: metric, Source: source, Simulated: isSimulated(source), RecordedAt: at,
		})
	}

	for interfaceID, d := range derived {
		info := ifaces[interfaceID]
		if info == nil || info.speedBps <= 0 {
			continue
		}
		util := math.Max(d.rxBps, d.txBps) / float64(info.speedBps) * 100
		if util > 100 {
			util = 100
		}
		if _, err := tx.Exec(ctx, `
			insert into metric_samples(tenant_id, device_id, interface_id, metric, value, unit, source, recorded_at)
			values($1::uuid,$2::uuid,$3::uuid,'utilization',$4,'percent',$5,$6)`,
			tenantID, info.deviceID, interfaceID, util, source, d.at); err != nil {
			return accepted, err
		}
		events = append(events, broadcastSample{
			DeviceID: info.deviceID, InterfaceID: interfaceID, Metric: "utilization",
			Value: util, Unit: "percent", Source: source, Simulated: isSimulated(source), RecordedAt: d.at,
		})
	}

	statusChanges := []map[string]any{}
	for deviceID, status := range statuses {
		if status == "up" || status == "maintenance" {
			_, _ = tx.Exec(ctx, `update devices set last_seen_at=now() where id=$1::uuid and tenant_id=$2::uuid`, deviceID, tenantID)
			continue
		}
		if _, err := tx.Exec(ctx, `
			update devices set status='up', last_seen_at=now()
			where id=$1::uuid and tenant_id=$2::uuid and status<>'maintenance'`, deviceID, tenantID); err != nil {
			return accepted, err
		}
		statusChanges = append(statusChanges, map[string]any{"device_id": deviceID, "status": "up", "last_seen_at": now})
	}
	if err := tx.Commit(ctx); err != nil {
		return accepted, err
	}

	for _, event := range events {
		s.hub.Broadcast(tenantID, "", "metric.sample", event)
	}
	for _, change := range statusChanges {
		s.hub.Broadcast(tenantID, "", "device.status", change)
	}
	return accepted, nil
}

func isSimulated(source string) bool {
	lower := strings.ToLower(source)
	return strings.Contains(lower, "simulat") || strings.HasPrefix(lower, "sim-")
}

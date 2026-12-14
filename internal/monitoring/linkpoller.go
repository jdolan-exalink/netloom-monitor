package monitoring

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/snmp"
	"github.com/monitorloom/monitorloom/internal/store"
)

// LinkPoller samples real SNMP interface counters (64-bit ifHCInOctets /
// ifHCOutOctets with 32-bit fallback, ifOperStatus, ifHighSpeed) and device
// system resources (CPU, RAM, uptime) for every map link bound to an interface.
// No simulated or synthetic data is ever generated.
// LinkAlertEvaluator receives link/WAN down and sustained saturation events.
type LinkAlertEvaluator interface {
	EvaluateHysteresis(ctx context.Context, tenantID, key, deviceID, deviceName, eventKind, severity, message string, minConsecutive int)
	Resolve(ctx context.Context, tenantID, key, deviceID, deviceName, eventKind, message string)
}

type LinkPoller struct {
	store            *store.Store
	service          *Service
	log              *slog.Logger
	defaultCommunity string
	interval         time.Duration
	timeout          time.Duration
	alerts           LinkAlertEvaluator
}

// SetAlertEvaluator attaches an alert engine for link/WAN outage alerts.
func (p *LinkPoller) SetAlertEvaluator(ev LinkAlertEvaluator) {
	p.alerts = ev
}

func NewLinkPoller(st *store.Store, service *Service, log *slog.Logger, defaultCommunity string, interval time.Duration) *LinkPoller {
	if strings.TrimSpace(defaultCommunity) == "" {
		defaultCommunity = "public"
	}
	if interval < 5*time.Second {
		interval = 15 * time.Second
	}
	return &LinkPoller{
		store:            st,
		service:          service,
		log:              log,
		defaultCommunity: strings.TrimSpace(defaultCommunity),
		interval:         interval,
		timeout:          2500 * time.Millisecond,
	}
}

func (p *LinkPoller) Start(ctx context.Context) {
	ticker := time.NewTicker(p.interval)
	defer ticker.Stop()
	p.log.Info("real SNMP link traffic poller started", "interval", p.interval.String())
	if err := p.Tick(ctx); err != nil {
		p.log.Warn("snmp link poller: initial tick failed", "error", err)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := p.Tick(ctx); err != nil {
				p.log.Warn("snmp link poller: tick failed", "error", err)
			}
		}
	}
}

type devicePollGroup struct {
	tenantID  string
	deviceID  string
	primaryIP string
	community string
	targets   []store.LinkTrafficTarget
}

// Tick queries every device that owns one or more bound map-link interfaces
// (skipping interfaces already fed by a live agent).
func (p *LinkPoller) Tick(ctx context.Context) error {
	targets, err := p.store.LinkTrafficTargets(ctx)
	if err != nil {
		return err
	}
	groups := map[string]*devicePollGroup{}
	for _, t := range targets {
		if t.AgentLive || strings.TrimSpace(t.PrimaryIP) == "" {
			continue
		}
		g := groups[t.DeviceID]
		if g == nil {
			comm := strings.TrimSpace(t.SNMPCommunity)
			if comm == "" {
				comm = p.defaultCommunity
			}
			g = &devicePollGroup{
				tenantID:  t.TenantID,
				deviceID:  t.DeviceID,
				primaryIP: t.PrimaryIP,
				community: comm,
			}
			groups[t.DeviceID] = g
		}
		g.targets = append(g.targets, t)
	}
	if len(groups) == 0 {
		return nil
	}

	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for _, grp := range groups {
		g := grp
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			p.pollDevice(ctx, g)
		}()
	}
	wg.Wait()
	return nil
}

func (p *LinkPoller) pollDevice(ctx context.Context, g *devicePollGroup) {
	client := snmp.New(g.primaryIP, g.community, p.timeout)
	ifaces, err := client.PollInterfaces(ctx)
	if err != nil || len(ifaces) == 0 {
		return
	}
	byIdx := map[int]snmp.InterfaceInfo{}
	byNormName := map[string]snmp.InterfaceInfo{}
	for _, it := range ifaces {
		byIdx[it.IfIndex] = it
		if k := normalizeIfaceKey(it.Name); k != "" {
			byNormName[k] = it
		}
	}

	now := time.Now().UTC()
	samples := []protocol.Sample{}
	for _, target := range g.targets {
		info, ok := byIdx[target.IfIndex]
		if !ok {
			info, ok = byNormName[normalizeIfaceKey(target.InterfaceName)]
		}
		if !ok {
			continue
		}
		// Keep interface speed & operStatus fresh in inventory.
		if info.Status == "up" || info.Status == "down" || info.SpeedBps > 0 {
			_, _ = p.store.UpsertInterface(ctx, g.tenantID, g.deviceID, target.InterfaceName, target.IfIndex, info.MAC, info.SpeedBps, info.Status)
		}
		if p.alerts != nil {
			isWan := strings.Contains(strings.ToLower(target.InterfaceName), "wan") || strings.Contains(strings.ToLower(target.InterfaceName), "isp")
			evKind := "link_down"
			if isWan {
				evKind = "wan_down"
			}
			alertKey := "iface|" + target.InterfaceID
			if info.Status == "down" {
				p.alerts.EvaluateHysteresis(ctx, g.tenantID, alertKey, g.deviceID, target.InterfaceName, evKind, "critical",
					"Interfaz "+target.InterfaceName+" caída (operStatus DOWN)", 2)
			} else if info.Status == "up" {
				p.alerts.Resolve(ctx, g.tenantID, alertKey, g.deviceID, target.InterfaceName, evKind,
					"Interfaz "+target.InterfaceName+" operativa nuevamente (UP)")
			}
		}
		if info.Status == "up" || info.InOctets > 0 || info.OutOctets > 0 {
			samples = append(samples,
				protocol.Sample{
					DeviceID: g.deviceID, InterfaceID: target.InterfaceID,
					Metric: "if_in_octets", Value: float64(info.InOctets), Unit: "octets", RecordedAt: now,
				},
				protocol.Sample{
					DeviceID: g.deviceID, InterfaceID: target.InterfaceID,
					Metric: "if_out_octets", Value: float64(info.OutOctets), Unit: "octets", RecordedAt: now,
				},
			)
		}
	}

	// Best-effort device resource metrics (CPU/RAM/uptime) on the same SNMP sweep.
	if sys, err := client.PollSystem(ctx); err == nil && sys.SysUpTimeSeconds > 0 {
		samples = append(samples, protocol.Sample{
			DeviceID: g.deviceID, Metric: "uptime_seconds", Value: sys.SysUpTimeSeconds, Unit: "s", RecordedAt: now,
		})
	}
	if res, err := client.PollResources(ctx); err == nil {
		if res.CPUPercent != nil {
			samples = append(samples, protocol.Sample{
				DeviceID: g.deviceID, Metric: "cpu_percent", Value: *res.CPUPercent, Unit: "percent", RecordedAt: now,
			})
		}
		if res.MemPercent != nil {
			samples = append(samples, protocol.Sample{
				DeviceID: g.deviceID, Metric: "mem_percent", Value: *res.MemPercent, Unit: "percent", RecordedAt: now,
			})
		}
	}

	if len(samples) > 0 {
		if _, err := p.service.RecordBatch(ctx, g.tenantID, "snmp", samples); err != nil {
			p.log.Warn("snmp link poller: record batch failed", "device", g.deviceID, "error", err)
		}
	}
}

func normalizeIfaceKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '_', '-', '.', '/':
			return -1
		}
		return r
	}, s)
}

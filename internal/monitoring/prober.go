package monitoring

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/realtime"
	"github.com/monitorloom/monitorloom/internal/snmp"
	"github.com/monitorloom/monitorloom/internal/store"
)

// ProbeResult is the outcome of one active monitor check.
type ProbeResult struct {
	OK        bool
	Value     float64
	Metric    string
	Unit      string
	Detail    string
	ErrMsg    string
	Extra     []protocol.Sample
	CheckedAt time.Time
}

var pingTimeRe = regexp.MustCompile(`time[=<]\s*([0-9.]+)\s*ms`)
var pingLossRe = regexp.MustCompile(`([0-9.]+)%\s+packet loss`)

// ExecuteMonitor runs the active probe corresponding to mon.Kind.
func ExecuteMonitor(ctx context.Context, mon model.Monitor) ProbeResult {
	timeout := time.Duration(mon.TimeoutMS) * time.Millisecond
	if timeout <= 0 || timeout > 30*time.Second {
		timeout = 3 * time.Second
	}
	var cfg map[string]any
	if len(mon.Config) > 0 {
		_ = json.Unmarshal(mon.Config, &cfg)
	}
	target := strings.TrimSpace(mon.Target)
	now := time.Now().UTC()
	if target == "" {
		return ProbeResult{OK: false, ErrMsg: "empty monitor target", CheckedAt: now}
	}

	switch strings.ToLower(mon.Kind) {
	case "icmp", "ping":
		return probeICMP(ctx, target, timeout)
	case "tcp":
		port := 0
		if p, ok := cfg["port"].(float64); ok {
			port = int(p)
		}
		return probeTCP(ctx, target, port, timeout)
	case "http", "https":
		return probeHTTP(ctx, target, timeout)
	case "dns":
		return probeDNS(ctx, target, timeout)
	case "tls", "ssl":
		return probeTLS(ctx, target, timeout)
	case "snmp":
		community := "public"
		if c, ok := cfg["community"].(string); ok && strings.TrimSpace(c) != "" {
			community = strings.TrimSpace(c)
		}
		metric, _ := cfg["metric"].(string)
		return probeSNMP(ctx, target, community, metric, timeout)
	default:
		if res, ok := executeExtendedProbe(ctx, mon, cfg, target, timeout); ok {
			return res
		}
		return probeTCP(ctx, target, 0, timeout)
	}
}

func probeICMP(ctx context.Context, host string, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	cleanHost := stripHostPort(host)
	sec := int(timeout.Seconds())
	if sec < 1 {
		sec = 1
	}
	pctx, cancel := context.WithTimeout(ctx, timeout+time.Second)
	defer cancel()
	cmd := exec.CommandContext(pctx, "ping", "-n", "-c", "1", "-W", strconv.Itoa(sec), cleanHost)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	start := time.Now()
	err := cmd.Run()
	elapsed := float64(time.Since(start).Microseconds()) / 1000.0
	output := out.String()
	if err == nil {
		rtt := elapsed
		if m := pingTimeRe.FindStringSubmatch(output); m != nil {
			if parsed, pErr := strconv.ParseFloat(m[1], 64); pErr == nil {
				rtt = parsed
			}
		}
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: output, CheckedAt: now}
	}
	// If ping binary is unavailable or lacks NET_RAW / ping_group_range, fall back to quick TCP connect probe.
	lowerOut := strings.ToLower(output)
	if strings.Contains(err.Error(), "executable file not found") ||
		strings.Contains(lowerOut, "operation not permitted") ||
		strings.Contains(lowerOut, "permission denied") ||
		strings.Contains(lowerOut, "socket:") {
		for _, port := range []int{80, 443, 22, 8291, 8006, 3389} {
			res := probeTCP(ctx, cleanHost, port, timeout/2)
			if res.OK {
				res.Detail = "ICMP sin permiso; alcanzado vía TCP:" + strconv.Itoa(port)
				return res
			}
		}
		return ProbeResult{OK: false, ErrMsg: "ICMP permission denied (" + strings.TrimSpace(output) + ")", Detail: output, CheckedAt: now}
	}
	return ProbeResult{OK: false, ErrMsg: "host unreachable (ICMP timeout)", Detail: output, CheckedAt: now}
}

func probeTCP(ctx context.Context, target string, defaultPort int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := target
	if _, _, err := net.SplitHostPort(target); err != nil {
		if defaultPort <= 0 {
			defaultPort = 80
		}
		addr = net.JoinHostPort(stripHostPort(target), strconv.Itoa(defaultPort))
	}
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	_ = conn.Close()
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", CheckedAt: now}
}

func probeHTTP(ctx context.Context, rawURL string, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	u := rawURL
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		u = "http://" + u
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // monitors self-signed LAN gear
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	start := time.Now()
	resp, err := client.Do(req)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	_ = resp.Body.Close()
	ok := resp.StatusCode >= 200 && resp.StatusCode < 400
	errMsg := ""
	if !ok {
		errMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	return ProbeResult{OK: ok, Value: rtt, Metric: "latency_ms", Unit: "ms", ErrMsg: errMsg, CheckedAt: now}
}

func probeDNS(ctx context.Context, target string, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	host := stripHostPort(target)
	r := &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			d := net.Dialer{Timeout: timeout}
			return d.DialContext(ctx, network, net.JoinHostPort(host, "53"))
		},
	}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	if net.ParseIP(host) != nil {
		// Target is a DNS server IP: test UDP/TCP port 53 reachability or lookup.
		_, err := r.LookupHost(dctx, "example.com")
		rtt := float64(time.Since(start).Microseconds()) / 1000.0
		if err != nil {
			// Fallback: check TCP/53 open
			if tcpRes := probeTCP(ctx, host, 53, timeout); tcpRes.OK {
				return tcpRes
			}
			return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
		}
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", CheckedAt: now}
	}
	addrs, err := net.DefaultResolver.LookupHost(dctx, host)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil || len(addrs) == 0 {
		msg := "no DNS records"
		if err != nil {
			msg = err.Error()
		}
		return ProbeResult{OK: false, ErrMsg: msg, CheckedAt: now}
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", CheckedAt: now}
}

func probeTLS(ctx context.Context, target string, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := target
	if _, _, err := net.SplitHostPort(target); err != nil {
		addr = net.JoinHostPort(stripHostPort(target), "443")
	}
	d := &net.Dialer{Timeout: timeout}
	conn, err := tls.DialWithDialer(d, "tcp", addr, &tls.Config{InsecureSkipVerify: true}) //nolint:gosec // inspecting cert expiry
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	certs := conn.ConnectionState().PeerCertificates
	if len(certs) == 0 {
		return ProbeResult{OK: false, ErrMsg: "no peer certificate", CheckedAt: now}
	}
	daysLeft := time.Until(certs[0].NotAfter).Hours() / 24.0
	return ProbeResult{
		OK:        daysLeft > 0,
		Value:     daysLeft,
		Unit:      "days",
		Detail:    fmt.Sprintf("CN=%s expires=%s (%.1fd)", certs[0].Subject.CommonName, certs[0].NotAfter.Format(time.RFC3339), daysLeft),
		CheckedAt: now,
	}
}

func probeSNMP(ctx context.Context, target, community, metric string, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	host := stripHostPort(target)
	client := snmp.New(host, community, timeout)
	sys, err := client.PollSystem(ctx)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	res := ProbeResult{OK: true, Value: sys.SysUpTimeSeconds, Metric: "uptime_seconds", Unit: "s", Detail: sys.SysDescr, CheckedAt: now}
	if metric == "cpu_percent" || metric == "mem_percent" || metric == "" {
		if rinfo, err := client.PollResources(ctx); err == nil {
			if rinfo.CPUPercent != nil {
				res.Extra = append(res.Extra, protocol.Sample{Metric: "cpu_percent", Value: *rinfo.CPUPercent, Unit: "percent", RecordedAt: now})
				if metric == "cpu_percent" {
					res.Value = *rinfo.CPUPercent
					res.Metric = "cpu_percent"
					res.Unit = "percent"
				}
			}
			if rinfo.MemPercent != nil {
				res.Extra = append(res.Extra, protocol.Sample{Metric: "mem_percent", Value: *rinfo.MemPercent, Unit: "percent", RecordedAt: now})
				if metric == "mem_percent" {
					res.Value = *rinfo.MemPercent
					res.Metric = "mem_percent"
					res.Unit = "percent"
				}
			}
		}
	}
	return res
}

// --- Live Diagnostics for Map Context Menu ---

type DiagnosticOutput struct {
	Tool             string  `json:"tool"`
	Target           string  `json:"target"`
	OK               bool    `json:"ok"`
	RTTMs            float64 `json:"rtt_ms,omitempty"`
	PacketLoss       float64 `json:"packet_loss,omitempty"`
	Output           string  `json:"output"`
	InterfacesSynced int     `json:"interfaces_synced,omitempty"`
	SysDescr         string  `json:"sys_descr,omitempty"`
	SysName          string  `json:"sys_name,omitempty"`
}

func RunPingDiagnostic(ctx context.Context, target string) DiagnosticOutput {
	host := stripHostPort(target)
	pctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(pctx, "ping", "-c", "4", "-W", "2", host)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	text := strings.TrimSpace(out.String())
	res := DiagnosticOutput{Tool: "ping", Target: host, OK: err == nil, Output: text}
	if m := pingTimeRe.FindStringSubmatch(text); m != nil {
		res.RTTMs, _ = strconv.ParseFloat(m[1], 64)
	}
	if m := pingLossRe.FindStringSubmatch(text); m != nil {
		res.PacketLoss, _ = strconv.ParseFloat(m[1], 64)
	}
	if text == "" && err != nil {
		res.Output = err.Error()
	}
	return res
}

func RunTracerouteDiagnostic(ctx context.Context, target string) DiagnosticOutput {
	host := stripHostPort(target)
	pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	bin := "traceroute"
	args := []string{"-n", "-w", "1", "-m", "15", host}
	if _, err := exec.LookPath(bin); err != nil {
		bin = "tracepath"
		args = []string{"-n", "-m", "15", host}
	}
	cmd := exec.CommandContext(pctx, bin, args...)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	text := strings.TrimSpace(out.String())
	if text == "" && err != nil {
		text = err.Error()
	}
	return DiagnosticOutput{Tool: "traceroute", Target: host, OK: err == nil, Output: text}
}

func RunSNMPDiagnostic(ctx context.Context, target, community string) (DiagnosticOutput, *snmp.SystemInfo, []snmp.InterfaceInfo) {
	host := stripHostPort(target)
	client := snmp.New(host, community, 3*time.Second)
	sys, err := client.PollSystem(ctx)
	if err != nil {
		return DiagnosticOutput{Tool: "snmp-walk", Target: host, OK: false, Output: err.Error()}, nil, nil
	}
	ifaces, _ := client.PollInterfaces(ctx)
	var b strings.Builder
	fmt.Fprintf(&b, "sysName: %s\nsysDescr: %s\nsysObjectID: %s\nVendor: %s\nUptime: %.0fs\nInterfaces (%d):\n",
		sys.SysName, sys.SysDescr, sys.SysObjectID, sys.Vendor, sys.SysUpTimeSeconds, len(ifaces))
	for i, it := range ifaces {
		if i >= 24 {
			fmt.Fprintf(&b, "  ... (%d more)\n", len(ifaces)-24)
			break
		}
		fmt.Fprintf(&b, "  [%d] %s (%s) speed=%d bps mac=%s\n", it.IfIndex, it.Name, it.Status, it.SpeedBps, it.MAC)
	}
	return DiagnosticOutput{
		Tool:     "snmp-walk",
		Target:   host,
		OK:       true,
		Output:   b.String(),
		SysDescr: sys.SysDescr,
		SysName:  sys.SysName,
	}, sys, ifaces
}

// --- Active Multi-Vendor Scheduler with Root-Cause Dependency Suppression ---

type AlertHook func(ctx context.Context, tenantID, deviceID, deviceName, eventKind, severity, message string)

type Scheduler struct {
	store     *store.Store
	service   *Service
	hub       *realtime.Hub
	log       *slog.Logger
	alertHook AlertHook
}

func NewScheduler(st *store.Store, svc *Service, hub *realtime.Hub, log *slog.Logger, hook AlertHook) *Scheduler {
	return &Scheduler{store: st, service: svc, hub: hub, log: log, alertHook: hook}
}

func (s *Scheduler) Start(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	s.log.Info("active monitor scheduler started")
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.Tick(ctx)
		}
	}
}

func (s *Scheduler) Tick(ctx context.Context) {
	due, err := s.store.DueMonitors(ctx, 100)
	if err != nil || len(due) == 0 {
		return
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for _, mon := range due {
		m := mon
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			s.runOne(ctx, m)
		}()
	}
	wg.Wait()
}

func (s *Scheduler) runOne(ctx context.Context, mon model.Monitor) {
	res := ExecuteMonitor(ctx, mon)
	status := "down"
	var val *float64
	if res.OK {
		status = "up"
		v := res.Value
		val = &v
	}
	_ = s.store.RecordMonitorResult(ctx, mon.ID, status, val, res.ErrMsg, res.CheckedAt)

	if mon.DeviceID == nil || *mon.DeviceID == "" {
		return
	}
	devID := *mon.DeviceID
	if res.OK {
		samples := []protocol.Sample{}
		if res.Metric != "" {
			samples = append(samples, protocol.Sample{
				DeviceID: devID, Metric: res.Metric, Value: res.Value, Unit: res.Unit, RecordedAt: res.CheckedAt,
			})
		}
		for _, extra := range res.Extra {
			extra.DeviceID = devID
			samples = append(samples, extra)
		}
		if len(samples) > 0 {
			_, _ = s.service.RecordBatch(ctx, mon.TenantID, "prober", samples)
		}
		if mon.LastStatus == "down" {
			_ = s.store.AddEvent(ctx, mon.TenantID, &devID, "monitor.recovered", "info",
				fmt.Sprintf("Monitor %s en %s recuperado", mon.Name, mon.DeviceName), "prober")
		}
		return
	}

	// Probe failed: check dependency tree (root-cause suppression).
	dev, err := s.store.Device(ctx, mon.TenantID, devID)
	if err != nil {
		return
	}
	if dev.Status == "maintenance" || (dev.MaintenanceUntil != nil && dev.MaintenanceUntil.After(time.Now())) {
		return
	}
	parentDown := false
	if dev.ParentDeviceID != nil && *dev.ParentDeviceID != "" {
		if parent, err := s.store.Device(ctx, mon.TenantID, *dev.ParentDeviceID); err == nil {
			if parent.Status == "down" || parent.Status == "unreachable" {
				parentDown = true
			}
		}
	}

	newDevStatus := "degraded"
	if strings.EqualFold(mon.Kind, "icmp") || strings.EqualFold(mon.Kind, "ping") {
		if parentDown {
			newDevStatus = "unreachable"
		} else {
			newDevStatus = "down"
		}
	}
	if dev.Status != newDevStatus {
		_, _ = s.store.UpdateDeviceStatus(ctx, mon.TenantID, devID, newDevStatus, "")
		s.hub.Broadcast(mon.TenantID, "", "device.status", map[string]any{
			"device_id": devID, "status": newDevStatus,
		})
	}
	if mon.LastStatus != "down" && !parentDown {
		msg := fmt.Sprintf("Monitor %s (%s) falló en %s: %s", mon.Name, mon.Kind, dev.Name, res.ErrMsg)
		sev := "medium"
		kind := "monitor_down"
		if newDevStatus == "down" {
			sev = "critical"
			kind = "device_down"
		}
		_ = s.store.AddEvent(ctx, mon.TenantID, &devID, kind, sev, msg, "prober")
		if s.alertHook != nil {
			s.alertHook(ctx, mon.TenantID, devID, dev.Name, kind, sev, msg)
		}
	}
}

func stripHostPort(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "http://")
	s = strings.TrimPrefix(s, "https://")
	if i := strings.IndexByte(s, '/'); i >= 0 {
		s = s[:i]
	}
	if h, _, err := net.SplitHostPort(s); err == nil {
		return h
	}
	return s
}

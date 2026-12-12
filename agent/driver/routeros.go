package driver

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/monitorloom/monitorloom/internal/protocol"
)

// REST paths used by the driver. Only GET is ever issued: monitoring stays
// read-only (PRD §14).
const (
	pathResource  = "/rest/system/resource"
	pathInterface = "/rest/interface"

	// maxResponseBytes caps what is read from the device so a broken or
	// hostile endpoint cannot exhaust memory.
	maxResponseBytes = 4 << 20
)

// RouterOSConfig describes how to reach one MikroTik device over the
// RouterOS 7 REST API with HTTP Basic auth. An empty Host means the driver
// is not configured.
type RouterOSConfig struct {
	Scheme    string // MIKROTIK_SCHEME, default https
	Host      string // MIKROTIK_HOST; empty disables the driver
	Port      string // MIKROTIK_PORT; default 443 with the default https scheme
	Username  string // MIKROTIK_USER
	Password  string // MIKROTIK_PASS; never logged
	VerifyTLS bool   // MIKROTIK_VERIFY_TLS; false (the lab default) accepts the device's own certificate — production MUST set it to true
	// DeviceID optionally pins which assigned inventory device receives the
	// readings (stored by the setup wizard). Empty keeps the legacy
	// first-assignment behaviour used with MIKROTIK_* environments.
	DeviceID string
}

// RouterOS polls a MikroTik RouterOS 7 device through its REST API. Every
// request is a GET with Basic auth, and the client gives up after 5 seconds
// with no retries (the agent already handles failed ticks). Batches are never
// marked Simulated: the readings come from the real device.
type RouterOS struct {
	baseURL string
	user    string
	pass    string
	client  *http.Client
	log     *slog.Logger

	deviceID   string
	configured bool
	warnOnce   sync.Once // "routeros driver not configured" is reported once
	multiOnce  sync.Once // the single-device limitation is reported once
	missingID  sync.Once // pinned device missing from assignments is reported once
}

// NewRouterOS builds the driver from cfg. It never returns nil: when cfg.Host
// is empty the driver reports itself as unconfigured and Next logs
// "routeros driver not configured" once before producing no batches.
func NewRouterOS(cfg RouterOSConfig, log *slog.Logger) *RouterOS {
	if log == nil {
		log = slog.Default()
	}
	scheme := strings.ToLower(strings.TrimSpace(cfg.Scheme))
	if scheme == "" {
		scheme = "https"
	}
	host := strings.TrimSpace(cfg.Host)
	port := strings.TrimSpace(cfg.Port)
	if port == "" {
		// MIKROTIK_PORT defaults to 443, the RouterOS REST port of the
		// default https scheme (80 when MIKROTIK_SCHEME=http is explicit).
		if scheme == "http" {
			port = "80"
		} else {
			port = "443"
		}
	}

	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if !cfg.VerifyTLS {
		// Lab default (MIKROTIK_VERIFY_TLS=false): accept the device's
		// self-signed certificate. Production must set the variable to
		// true; PRD §14 requires secure certificate validation.
		tlsConfig.InsecureSkipVerify = true //nolint:gosec
	}

	if host != "" && !cfg.VerifyTLS {
		log.Warn("mikrotik TLS certificate verification disabled; set MIKROTIK_VERIFY_TLS=true in production")
	}
	if host != "" && strings.TrimSpace(cfg.Username) == "" {
		log.Warn("MIKROTIK_USER is not set; RouterOS REST requires Basic auth")
	}

	d := &RouterOS{
		user:       cfg.Username,
		pass:       cfg.Password,
		client:     &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: tlsConfig, Proxy: http.ProxyFromEnvironment}},
		log:        log,
		deviceID:   strings.TrimSpace(cfg.DeviceID),
		configured: host != "",
	}
	if d.configured {
		d.baseURL = scheme + "://" + net.JoinHostPort(host, port)
	}
	return d
}

// NewRouterOSFromEnv reads the MIKROTIK_* environment variables. ok reports
// whether MIKROTIK_HOST is set; the driver is returned either way and is
// never nil, so callers can wire it unconditionally.
func NewRouterOSFromEnv(log *slog.Logger) (*RouterOS, bool) {
	host := strings.TrimSpace(os.Getenv("MIKROTIK_HOST"))
	cfg := RouterOSConfig{
		Scheme:   envOr("MIKROTIK_SCHEME", "https"),
		Host:     host,
		Port:     strings.TrimSpace(os.Getenv("MIKROTIK_PORT")),
		Username: os.Getenv("MIKROTIK_USER"),
		Password: os.Getenv("MIKROTIK_PASS"),
	}
	// MIKROTIK_VERIFY_TLS defaults to false for labs with self-signed
	// certificates; production must set it to true. An unparsable value
	// keeps the documented default.
	verify, _ := strconv.ParseBool(envOr("MIKROTIK_VERIFY_TLS", "false"))
	cfg.VerifyTLS = verify
	return NewRouterOS(cfg, log), host != ""
}

// Next queries the device and returns one batch of real samples. It never
// panics: transport, status or decoding problems are logged and the tick is
// skipped.
func (d *RouterOS) Next(assignments []protocol.Assignment) (protocol.SampleBatch, bool) {
	if !d.configured {
		d.warnOnce.Do(func() { d.log.Warn("routeros driver not configured") })
		return protocol.SampleBatch{}, false
	}
	if len(assignments) == 0 {
		return protocol.SampleBatch{}, false
	}
	// When the wizard pinned a device (vault configuration), only that
	// inventory row may receive these readings: attributing one router's
	// metrics to another device would fabricate data.
	if d.deviceID != "" {
		matched := false
		for _, assignment := range assignments {
			if assignment.DeviceID == d.deviceID {
				assignments = []protocol.Assignment{assignment}
				matched = true
				break
			}
		}
		if !matched {
			d.missingID.Do(func() {
				d.log.Warn("pinned mikrotik device is not assigned to this agent; no samples",
					"device_id", d.deviceID)
			})
			return protocol.SampleBatch{}, false
		}
	} else if len(assignments) > 1 {
		// The MIKROTIK_* environment describes exactly one device. When the
		// core assigned several devices to this agent, only the first one (the
		// core lists them ordered by name) receives the readings: attributing
		// one router's metrics to other devices would fabricate data.
		// Per-device driver selection arrives with Phase 03.
		d.multiOnce.Do(func() {
			d.log.Warn("routeros driver monitors a single device; only the first assigned device receives samples",
				"assigned", len(assignments))
		})
	}
	assignment := assignments[0]

	now := time.Now().UTC()
	samples := []protocol.Sample{}

	resource, err := d.fetchObjects(pathResource)
	switch {
	case err != nil:
		d.log.Warn("routeros system/resource read failed", "error", err)
	case len(resource) == 0:
		d.log.Warn("routeros system/resource returned no entry")
	default:
		samples = append(samples, deviceSamples(assignment.DeviceID, resource[0], now)...)
	}

	interfaces, err := d.fetchObjects(pathInterface)
	if err != nil {
		d.log.Warn("routeros interface read failed", "error", err)
	} else {
		samples = append(samples, interfaceSamples(assignment, interfaces, now)...)
	}

	if len(samples) == 0 {
		return protocol.SampleBatch{}, false
	}
	// Simulated stays false on purpose: these are real readings and the
	// core must not label them simulated (the mock does the opposite).
	return protocol.SampleBatch{Type: "samples", MsgID: uuid.NewString(), Samples: samples}, true
}

// fetchObjects performs a read-only GET against the RouterOS REST API with
// Basic auth and decodes the JSON array (or single object) the endpoint
// returns.
func (d *RouterOS) fetchObjects(path string) ([]map[string]any, error) {
	req, err := http.NewRequest(http.MethodGet, d.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(d.user, d.pass)
	req.Header.Set("Accept", "application/json")
	resp, err := d.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		// Only the status code is reported: response bodies are not
		// needed for diagnostics and must never leak into logs.
		return nil, fmt.Errorf("routeros %s: unexpected status %d", path, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, err
	}
	var list []map[string]any
	if err := json.Unmarshal(raw, &list); err == nil {
		return list, nil
	}
	var single map[string]any
	if err := json.Unmarshal(raw, &single); err != nil {
		return nil, fmt.Errorf("routeros %s: invalid JSON response", path)
	}
	return []map[string]any{single}, nil
}

// deviceSamples converts /rest/system/resource into device-level samples
// (without InterfaceID). Field names tolerate the naming variants RouterOS
// emits across versions ("cpu-load", "cpu_load", "cpuLoad").
func deviceSamples(deviceID string, obj map[string]any, now time.Time) []protocol.Sample {
	samples := []protocol.Sample{}
	add := func(metric, unit string, value float64) {
		samples = append(samples, protocol.Sample{
			DeviceID: deviceID, Metric: metric, Value: value, Unit: unit, RecordedAt: now,
		})
	}
	if v, ok := number(obj, "cpu-load"); ok {
		add("cpu_percent", "percent", v)
	}
	free, okFree := number(obj, "free-memory")
	total, okTotal := number(obj, "total-memory")
	if okFree && okTotal && total > 0 {
		used := total - free
		if used < 0 {
			used = 0
		}
		add("mem_percent", "percent", used/total*100)
	}
	if raw, ok := field(obj, "uptime"); ok {
		switch v := raw.(type) {
		case string:
			if seconds, ok := parseRouterOSUptime(v); ok {
				add("uptime_seconds", "s", seconds)
			}
		case float64:
			add("uptime_seconds", "s", v)
		}
	}
	if v, ok := number(obj, "board-temperature"); ok {
		add("temperature_c", "celsius", v)
	}
	return samples
}

// interfaceSamples emits the accumulated rx/tx byte counters of the
// assignment interfaces whose name matches a RouterOS interface (the
// inventory name IS the RouterOS interface name); the core derives bps rates
// from the delta between consecutive counters. The payload also carries
// speed, disabled and running: they are not used for sampling because the
// frozen counters of a disabled port naturally derive a zero rate.
func interfaceSamples(assignment protocol.Assignment, objs []map[string]any, now time.Time) []protocol.Sample {
	byName := make(map[string]map[string]any, len(objs))
	for _, obj := range objs {
		raw, ok := field(obj, "name")
		if !ok {
			continue
		}
		if name, ok := raw.(string); ok && name != "" {
			byName[name] = obj
		}
	}
	samples := []protocol.Sample{}
	for _, it := range assignment.Interfaces {
		obj, ok := byName[it.Name]
		if !ok {
			// RouterOS names are case-sensitive; tolerate a case-only
			// difference coming from the inventory.
			for name, candidate := range byName {
				if strings.EqualFold(name, it.Name) {
					obj, ok = candidate, true
					break
				}
			}
		}
		if !ok {
			continue
		}
		rx, okRX := number(obj, "rx-byte")
		tx, okTX := number(obj, "tx-byte")
		if !okRX || !okTX {
			continue
		}
		samples = append(samples,
			protocol.Sample{DeviceID: assignment.DeviceID, InterfaceID: it.ID, Metric: "if_in_octets", Value: rx, Unit: "octets", RecordedAt: now},
			protocol.Sample{DeviceID: assignment.DeviceID, InterfaceID: it.ID, Metric: "if_out_octets", Value: tx, Unit: "octets", RecordedAt: now},
		)
	}
	return samples
}

// field looks up a property in a RouterOS REST object, accepting the naming
// variants RouterOS emits ("cpu-load", "cpu_load", "cpuLoad"): an exact
// match first, then a normalized comparison that ignores case, dashes and
// underscores.
func field(obj map[string]any, names ...string) (any, bool) {
	for _, name := range names {
		if v, ok := obj[name]; ok {
			return v, true
		}
	}
	for _, name := range names {
		want := normalizeKey(name)
		for k, v := range obj {
			if normalizeKey(k) == want {
				return v, true
			}
		}
	}
	return nil, false
}

func normalizeKey(s string) string {
	s = strings.ToLower(s)
	s = strings.ReplaceAll(s, "-", "")
	s = strings.ReplaceAll(s, "_", "")
	return s
}

// number coerces the value of a property to float64; RouterOS builds differ
// between numeric and string-encoded properties.
func number(obj map[string]any, names ...string) (float64, bool) {
	v, ok := field(obj, names...)
	if !ok {
		return 0, false
	}
	return asFloat(v)
}

func asFloat(v any) (float64, bool) {
	switch t := v.(type) {
	case float64:
		return t, true
	case json.Number:
		f, err := t.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(t), 64)
		return f, err == nil
	}
	return 0, false
}

// parseRouterOSUptime converts a RouterOS duration such as "1w2d3h4m5s" or
// "1d2h3m" into seconds. Unknown characters or a trailing number without a
// unit make the parse fail instead of guessing.
func parseRouterOSUptime(raw string) (float64, bool) {
	var seconds, value float64
	var digits, seen bool
	for _, r := range raw {
		switch {
		case r >= '0' && r <= '9':
			value = value*10 + float64(r-'0')
			digits = true
		case r == ' ' || r == '\t':
			// Tolerate stray whitespace between segments.
		case r == 'w' || r == 'd' || r == 'h' || r == 'm' || r == 's':
			if !digits {
				return 0, false
			}
			switch r {
			case 'w':
				seconds += value * 7 * 24 * 3600
			case 'd':
				seconds += value * 24 * 3600
			case 'h':
				seconds += value * 3600
			case 'm':
				seconds += value * 60
			case 's':
				seconds += value
			}
			value, digits = 0, false
			seen = true
		default:
			return 0, false
		}
	}
	if digits || !seen {
		return 0, false
	}
	return seconds, true
}

// envOr reads a trimmed environment variable, falling back when it is unset
// or empty.
func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

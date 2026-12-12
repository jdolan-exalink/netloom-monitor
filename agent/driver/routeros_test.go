package driver

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/monitorloom/monitorloom/internal/protocol"
)

// discardLog returns a logger that swallows output; individual tests capture
// it when they assert on log lines.
func discardLog() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// testAssignment mirrors what the core sends for one MikroTik: ether1 and
// sfp1 exist on the device, ether9 does not, and ether2 exists on the device
// but is not part of this assignment.
func testAssignment() []protocol.Assignment {
	return []protocol.Assignment{{
		DeviceID:   "40000000-0000-4000-8000-000000000001",
		DeviceName: "MikroTik CCR2004",
		Interfaces: []protocol.AssignmentInterface{
			{ID: "50000000-0000-4000-8000-000000000001", Name: "ether1", IfIndex: 1, SpeedBps: 1_000_000_000},
			{ID: "50000000-0000-4000-8000-000000000003", Name: "sfp1", IfIndex: 3, SpeedBps: 10_000_000_000},
			{ID: "50000000-0000-4000-8000-000000000009", Name: "ether9", IfIndex: 9, SpeedBps: 1_000_000_000},
		},
	}}
}

const (
	fixtureResource = `[{
		"board-name": "CCR2004-1G-12S+2XS",
		"version": "7.15.2",
		"cpu-load": 25,
		"free-memory": 268435456,
		"total-memory": 536870912,
		"uptime": "1d2h3m",
		"board-temperature": 42
	}]`
	fixtureInterfaces = `[
		{"name":"ether1","type":"ether","rx-byte":1000,"tx-byte":500,"speed":1000000000,"disabled":false,"running":true},
		{"name":"ether2","type":"ether","rx-byte":2000,"tx-byte":700,"speed":1000000000,"disabled":false,"running":true},
		{"name":"sfp1","type":"sfp","rx-byte":123456,"tx-byte":654321,"speed":10000000000,"disabled":true,"running":false}
	]`
)

func sampleOf(t *testing.T, samples []protocol.Sample, metric, interfaceID string) protocol.Sample {
	t.Helper()
	for _, s := range samples {
		if s.Metric == metric && s.InterfaceID == interfaceID {
			return s
		}
	}
	t.Fatalf("missing sample metric=%q interface=%q in %+v", metric, interfaceID, samples)
	return protocol.Sample{}
}

func countOf(samples []protocol.Sample, metric, interfaceID string) int {
	n := 0
	for _, s := range samples {
		if s.Metric == metric && s.InterfaceID == interfaceID {
			n++
		}
	}
	return n
}

// TestRouterOSNextFromEnv drives the full driver through the environment
// configuration against a fake RouterOS REST endpoint.
func TestRouterOSNextFromEnv(t *testing.T) {
	handler := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("driver must only issue GET requests, got %s", r.Method)
		}
		user, pass, ok := r.BasicAuth()
		if !ok || user != "monitor" || pass != "lab-secret" {
			t.Errorf("expected Basic auth for user monitor, got ok=%v user=%q", ok, user)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/rest/system/resource":
			_, _ = io.WriteString(w, fixtureResource)
		case "/rest/interface":
			_, _ = io.WriteString(w, fixtureInterfaces)
		default:
			http.NotFound(w, r)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(handler))
	defer srv.Close()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}

	t.Setenv("MIKROTIK_HOST", u.Hostname())
	t.Setenv("MIKROTIK_PORT", u.Port())
	t.Setenv("MIKROTIK_SCHEME", u.Scheme)
	t.Setenv("MIKROTIK_USER", "monitor")
	t.Setenv("MIKROTIK_PASS", "lab-secret")
	t.Setenv("MIKROTIK_VERIFY_TLS", "false")

	d, ok := NewRouterOSFromEnv(discardLog())
	if !ok {
		t.Fatal("driver must be configured when MIKROTIK_HOST is set")
	}
	batch, has := d.Next(testAssignment())
	if !has {
		t.Fatal("expected a sample batch")
	}
	if batch.Type != "samples" || batch.MsgID == "" {
		t.Fatalf("unexpected batch envelope: %+v", batch)
	}
	if batch.Simulated {
		t.Fatal("real RouterOS samples must not be marked Simulated")
	}
	if raw, _ := json.Marshal(batch); strings.Contains(string(raw), `"simulated"`) {
		t.Fatalf("wire format must not carry simulated=true: %s", raw)
	}
	if len(batch.Samples) != 8 {
		t.Fatalf("expected 8 samples, got %d: %+v", len(batch.Samples), batch.Samples)
	}

	// Device-level samples carry no interface id.
	for _, s := range batch.Samples {
		if s.Metric != "if_in_octets" && s.Metric != "if_out_octets" && s.InterfaceID != "" {
			t.Fatalf("device sample %q must not carry an interface id: %+v", s.Metric, s)
		}
	}
	if s := sampleOf(t, batch.Samples, "cpu_percent", ""); s.Value != 25 || s.Unit != "percent" {
		t.Fatalf("cpu_percent = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "mem_percent", ""); s.Value != 50 || s.Unit != "percent" {
		t.Fatalf("mem_percent = %+v", s)
	}
	// "1d2h3m" = 86400 + 7200 + 180 seconds.
	if s := sampleOf(t, batch.Samples, "uptime_seconds", ""); s.Value != 93780 || s.Unit != "s" {
		t.Fatalf("uptime_seconds = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "temperature_c", ""); s.Value != 42 || s.Unit != "celsius" {
		t.Fatalf("temperature_c = %+v", s)
	}

	// Interface counters are sampled only for names bound in the
	// assignment: ether2 (not assigned) and ether9 (not on the device)
	// must not appear.
	if s := sampleOf(t, batch.Samples, "if_in_octets", "50000000-0000-4000-8000-000000000001"); s.Value != 1000 {
		t.Fatalf("ether1 rx = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "if_out_octets", "50000000-0000-4000-8000-000000000001"); s.Value != 500 {
		t.Fatalf("ether1 tx = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "if_in_octets", "50000000-0000-4000-8000-000000000003"); s.Value != 123456 {
		t.Fatalf("sfp1 rx = %+v", s)
	}
	if countOf(batch.Samples, "if_in_octets", "50000000-0000-4000-8000-000000000009") != 0 {
		t.Fatal("ether9 is not present on the device and must not be sampled")
	}
	for _, s := range batch.Samples {
		if s.DeviceID != "40000000-0000-4000-8000-000000000001" {
			t.Fatalf("sample attributed to the wrong device: %+v", s)
		}
	}
}

// TestRouterOSFieldVariants proves that the parser accepts the casing and
// separator variants RouterOS emits across versions.
func TestRouterOSFieldVariants(t *testing.T) {
	handler := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/rest/system/resource":
			_, _ = io.WriteString(w, `[{"CPU_Load":7,"free_memory":100,"total_memory":400,"uptime":"30s"}]`)
		case "/rest/interface":
			_, _ = io.WriteString(w, `[{"name":"ether1","rx_byte":10,"tx_byte":20}]`)
		default:
			http.NotFound(w, r)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(handler))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)

	d := NewRouterOS(RouterOSConfig{
		Scheme: u.Scheme, Host: u.Hostname(), Port: u.Port(),
		Username: "monitor", Password: "lab-secret", VerifyTLS: true,
	}, discardLog())
	assignments := []protocol.Assignment{{
		DeviceID:   "40000000-0000-4000-8000-000000000001",
		Interfaces: []protocol.AssignmentInterface{{ID: "if-1", Name: "ether1"}},
	}}
	batch, has := d.Next(assignments)
	if !has {
		t.Fatal("expected a sample batch")
	}
	if s := sampleOf(t, batch.Samples, "cpu_percent", ""); s.Value != 7 {
		t.Fatalf("cpu_percent from CPU_Load = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "mem_percent", ""); s.Value != 75 {
		t.Fatalf("mem_percent from free_memory/total_memory = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "uptime_seconds", ""); s.Value != 30 {
		t.Fatalf("uptime_seconds = %+v", s)
	}
	if countOf(batch.Samples, "temperature_c", "") != 0 {
		t.Fatal("board-temperature is absent and must not be invented")
	}
	if s := sampleOf(t, batch.Samples, "if_in_octets", "if-1"); s.Value != 10 {
		t.Fatalf("rx from rx_byte = %+v", s)
	}
	if s := sampleOf(t, batch.Samples, "if_out_octets", "if-1"); s.Value != 20 {
		t.Fatalf("tx from tx_byte = %+v", s)
	}
}

func TestParseRouterOSUptime(t *testing.T) {
	valid := map[string]float64{
		"1w2d3h4m5s": 604800 + 172800 + 10800 + 240 + 5,
		"1d2h3m":     86400 + 7200 + 180,
		"45s":        45,
		"2h":         7200,
		"10w":        10 * 7 * 24 * 3600,
		"0s":         0,
	}
	for raw, want := range valid {
		got, ok := parseRouterOSUptime(raw)
		if !ok || got != want {
			t.Fatalf("parseRouterOSUptime(%q) = (%v, %v), want (%v, true)", raw, got, ok, want)
		}
	}
	for _, raw := range []string{"", "abc", "10", "1x", "s", "1d2h3x"} {
		if got, ok := parseRouterOSUptime(raw); ok {
			t.Fatalf("parseRouterOSUptime(%q) = %v, want failure", raw, got)
		}
	}
}

// TestRouterOSNotConfigured covers an empty MIKROTIK_HOST: the driver must
// stay silent after the first warning and never panic or produce batches.
func TestRouterOSNotConfigured(t *testing.T) {
	t.Setenv("MIKROTIK_HOST", "")
	t.Setenv("MIKROTIK_USER", "")
	t.Setenv("MIKROTIK_PASS", "")

	var buf bytes.Buffer
	d, ok := NewRouterOSFromEnv(slog.New(slog.NewTextHandler(&buf, nil)))
	if ok {
		t.Fatal("driver must not be configured without MIKROTIK_HOST")
	}
	if d == nil {
		t.Fatal("constructor must never return a nil driver")
	}
	for i := 0; i < 2; i++ {
		batch, has := d.Next(testAssignment())
		if has || len(batch.Samples) != 0 {
			t.Fatalf("unconfigured driver must not produce samples: %+v", batch)
		}
	}
	if n := strings.Count(buf.String(), "routeros driver not configured"); n != 1 {
		t.Fatalf("expected exactly one 'routeros driver not configured' log line, got %d", n)
	}
}

// TestRouterOSPartialFailure keeps the tick alive when one endpoint fails:
// the other endpoint's samples are still delivered, and a total failure
// returns false without panicking.
func TestRouterOSPartialFailure(t *testing.T) {
	newDriver := func(t *testing.T, failResource bool) *RouterOS {
		t.Helper()
		handler := func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/rest/system/resource" && failResource {
				http.Error(w, "boom", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/rest/system/resource" {
				_, _ = io.WriteString(w, fixtureResource)
				return
			}
			_, _ = io.WriteString(w, fixtureInterfaces)
		}
		srv := httptest.NewServer(http.HandlerFunc(handler))
		t.Cleanup(srv.Close)
		u, _ := url.Parse(srv.URL)
		return NewRouterOS(RouterOSConfig{
			Scheme: u.Scheme, Host: u.Hostname(), Port: u.Port(),
			Username: "monitor", Password: "lab-secret", VerifyTLS: true,
		}, discardLog())
	}

	t.Run("resource fails, interfaces survive", func(t *testing.T) {
		batch, has := newDriver(t, true).Next(testAssignment())
		if !has {
			t.Fatal("interface samples must survive a resource failure")
		}
		if len(batch.Samples) != 4 {
			t.Fatalf("expected only the 4 interface samples, got %d", len(batch.Samples))
		}
	})

	t.Run("everything fails", func(t *testing.T) {
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "down", http.StatusServiceUnavailable)
		})
		srv := httptest.NewServer(handler)
		defer srv.Close()
		u, _ := url.Parse(srv.URL)
		d := NewRouterOS(RouterOSConfig{
			Scheme: u.Scheme, Host: u.Hostname(), Port: u.Port(),
			Username: "monitor", Password: "lab-secret", VerifyTLS: true,
		}, discardLog())
		if batch, has := d.Next(testAssignment()); has || len(batch.Samples) != 0 {
			t.Fatalf("a dead device must not produce samples: %+v", batch)
		}
	})
}

// TestRouterOSLabTLS proves the MIKROTIK_VERIFY_TLS=false lab default
// accepts a self-signed certificate while the production setting rejects it.
func TestRouterOSLabTLS(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/rest/system/resource" {
			_, _ = io.WriteString(w, fixtureResource)
			return
		}
		_, _ = io.WriteString(w, fixtureInterfaces)
	})
	srv := httptest.NewTLSServer(handler)
	defer srv.Close()
	u, _ := url.Parse(srv.URL)

	lab := NewRouterOS(RouterOSConfig{
		Scheme: u.Scheme, Host: u.Hostname(), Port: u.Port(),
		Username: "monitor", Password: "lab-secret", VerifyTLS: false,
	}, discardLog())
	if batch, has := lab.Next(testAssignment()); !has || len(batch.Samples) == 0 {
		t.Fatal("lab default must accept the device's self-signed certificate")
	}

	strict := NewRouterOS(RouterOSConfig{
		Scheme: u.Scheme, Host: u.Hostname(), Port: u.Port(),
		Username: "monitor", Password: "lab-secret", VerifyTLS: true,
	}, discardLog())
	if batch, has := strict.Next(testAssignment()); has || len(batch.Samples) != 0 {
		t.Fatalf("strict TLS must reject the self-signed certificate: %+v", batch)
	}
}

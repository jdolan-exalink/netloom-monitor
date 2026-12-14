package routeros

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

// fakeRouterOS is a minimal stateful RouterOS REST stub: it serves the
// endpoints the wizard reads and records the writes it receives.
type fakeRouterOS struct {
	t           *testing.T
	memoryLines string
	filter      []map[string]any
	raw         []map[string]any
	patches     []map[string]any
	posts       []map[string]any
	failAuth    bool
}

func (f *fakeRouterOS) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if f.failAuth {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"invalid user name or password"}`))
		return
	}
	user, pass, ok := r.BasicAuth()
	if !ok || user != "monitorloom" || pass != "secret" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"invalid user name or password"}`))
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/rest")
	write := func(v any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	get := r.Method == http.MethodGet
	switch {
	case get && path == "/system/resource":
		write([]map[string]any{{"version": "7.15.2", "board-name": "CCR2004"}})
	case get && path == "/ip/service":
		write([]map[string]any{
			{"name": "www-ssl", "disabled": "no", "address": "10.87.0.251/32", ".id": "*1"},
			{"name": "api", "disabled": "yes", ".id": "*2"},
		})
	case get && path == "/system/logging/action":
		write([]map[string]any{{"name": "memory", "memory-lines": f.memoryLines, ".id": "*A"}})
	case get && path == "/ip/firewall/filter":
		write(f.filter)
	case get && path == "/ip/firewall/raw":
		write(f.raw)
	case r.Method == http.MethodPut && path == "/ip/firewall/filter":
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		body[".id"] = "*NEW"
		f.filter = append(f.filter, body)
		f.posts = append(f.posts, body)
		w.WriteHeader(http.StatusCreated)
		write(body)
	case r.Method == http.MethodPatch:
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		// RouterOS 7 REST API expects PATCH /rest/<collection>/<id> without .id in body.
		if _, hasIDInBody := body[".id"]; hasIDInBody {
			w.WriteHeader(http.StatusBadRequest)
			write(map[string]any{"error": 400, "message": "Bad Request", "detail": "unknown parameter .id"})
			return
		}
		f.patches = append(f.patches, body)
		switch {
		case strings.HasPrefix(path, "/system/logging/action/"):
			id := strings.TrimPrefix(path, "/system/logging/action/")
			if v, ok := body["memory-lines"].(string); ok {
				f.memoryLines = v
			}
			write(map[string]any{".id": id})
		case strings.HasPrefix(path, "/ip/firewall/filter/"):
			id := strings.TrimPrefix(path, "/ip/firewall/filter/")
			for i, rule := range f.filter {
				if rid, _ := rule[".id"].(string); rid == id {
					for k, v := range body {
						rule[k] = v
					}
					f.filter[i] = rule
				}
			}
			write(map[string]any{".id": id})
		default:
			w.WriteHeader(http.StatusBadRequest)
			write(map[string]any{"error": 400, "message": "Bad Request", "detail": "missing id in path"})
		}
	default:
		w.WriteHeader(http.StatusNotFound)
		write(map[string]string{"message": "no such path"})
	}
}

func newTestClient(t *testing.T) (*fakeRouterOS, *Client) {
	t.Helper()
	fake := &fakeRouterOS{t: t, memoryLines: "100"}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	parsed, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(parsed.Port())
	return fake, New(parsed.Hostname(), port, parsed.Scheme, "monitorloom", "secret", false)
}

func TestAuditReportsMissingPrerequisites(t *testing.T) {
	fake, client := newTestClient(t)
	fake.filter = []map[string]any{
		{".id": "*10", "comment": "SCAN: honeypot", "log": "yes", "log-prefix": "PORTSCAN"},
		{".id": "*11", "comment": "SCAN: flags", "log": "no"},
		{".id": "*12", "comment": "accept LAN"},
	}

	report := Audit(context.Background(), client)
	if !report.Reachable {
		t.Fatalf("expected reachable, error: %s", report.Error)
	}
	if report.Version != "7.15.2" {
		t.Fatalf("version: %q", report.Version)
	}
	byID := map[string]Check{}
	for _, check := range report.Checks {
		byID[check.ID] = check
	}
	if !byID[CheckService].OK {
		t.Fatalf("service should be ok: %+v", byID[CheckService])
	}
	if byID[CheckLogBuffer].OK || !byID[CheckLogBuffer].Fixable {
		t.Fatalf("log buffer should be failing and fixable: %+v", byID[CheckLogBuffer])
	}
	if byID[CheckScanRules].OK || !byID[CheckScanRules].Fixable {
		t.Fatalf("scan rules should be failing and fixable: %+v", byID[CheckScanRules])
	}
	// SCAN rules exist, so detection itself is satisfied.
	if !byID[CheckDetection].OK {
		t.Fatalf("detection should be ok when SCAN rules exist: %+v", byID[CheckDetection])
	}
	if len(report.ProposedChanges) != 2 {
		t.Fatalf("expected 2 proposed changes, got %+v", report.ProposedChanges)
	}
}

func TestApplyIsIdempotent(t *testing.T) {
	fake, client := newTestClient(t)
	fake.filter = []map[string]any{
		{".id": "*10", "comment": "SCAN: honeypot", "log": "yes", "log-prefix": "PORTSCAN"},
		{".id": "*11", "comment": "SCAN: flags", "log": "no"},
	}

	applied, err := Apply(context.Background(), client)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if len(applied) != 2 {
		t.Fatalf("expected 2 applied changes, got %+v", applied)
	}
	if fake.memoryLines != "5000" {
		t.Fatalf("memory-lines not updated: %q", fake.memoryLines)
	}
	for _, rule := range fake.filter {
		if strings.HasPrefix(rule["comment"].(string), "SCAN") && rule["log"] != "yes" {
			t.Fatalf("scan rule not logged: %+v", rule)
		}
	}

	// Second run: nothing left to do, no writes.
	appliedAgain, err := Apply(context.Background(), client)
	if err != nil {
		t.Fatalf("apply again: %v", err)
	}
	if len(appliedAgain) != 0 {
		t.Fatalf("expected no changes on second apply, got %+v", appliedAgain)
	}
	if len(fake.posts) != 0 {
		t.Fatalf("no rules should be created on second apply: %+v", fake.posts)
	}
}

func TestApplyCreatesDetectionWhenNothingExists(t *testing.T) {
	fake, client := newTestClient(t)
	fake.memoryLines = "5000"
	fake.filter = []map[string]any{{".id": "*9", "comment": "accept LAN"}}
	fake.raw = nil

	applied, err := Apply(context.Background(), client)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if len(applied) != 1 || applied[0].ID != CheckDetection {
		t.Fatalf("expected only the detection change, got %+v", applied)
	}
	if len(fake.filter) != 2 {
		t.Fatalf("expected created filter PSD rule, got %+v", fake.filter)
	}
	rule := fake.filter[1]
	if rule["comment"] != DetectionComment {
		t.Fatalf("rule must be tagged: %+v", rule)
	}
	if rule["action"] != "add-src-to-address-list" {
		t.Fatalf("wizard must never create drop rules: %+v", rule)
	}
	if rule["address-list"] != "port_scanners" {
		t.Fatalf("address-list: %+v", rule)
	}

	// Idempotent: the created rule satisfies detection.
	appliedAgain, err := Apply(context.Background(), client)
	if err != nil || len(appliedAgain) != 0 {
		t.Fatalf("second apply must be a no-op: %v %+v", err, appliedAgain)
	}
}

func TestAuditUnreachableAndAuthFailures(t *testing.T) {
	fake, client := newTestClient(t)
	fake.failAuth = true
	report := Audit(context.Background(), client)
	if report.Reachable {
		t.Fatal("401 must not be reported as reachable")
	}
	if !strings.Contains(report.Error, "policy") {
		t.Fatalf("auth hint expected, got %q", report.Error)
	}

	client = New("127.0.0.1", 1, "http", "u", "p", false) // closed port
	report = Audit(context.Background(), client)
	if report.Reachable {
		t.Fatal("connection failure must not be reachable")
	}
	if !strings.Contains(report.Error, "www-ssl") {
		t.Fatalf("manual instructions expected, got %q", report.Error)
	}
}

func TestAuditRouterOS7TrueFalseBooleans(t *testing.T) {
	// Real RouterOS 7.20+ REST API returns "true"/"false" strings (not "yes"/"no")
	// and lists "api" before "www-ssl" in /ip/service.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/rest")
		w.Header().Set("Content-Type", "application/json")
		switch path {
		case "/system/resource":
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "7.24.4 (stable)"})
		case "/ip/service":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"name": "api", "disabled": "true", ".id": "*1"},
				{"name": "www-ssl", "disabled": "false", "address": "10.0.0.5/32", ".id": "*2"},
			})
		case "/system/logging/action":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"name": "memory", "memory-lines": "5000", ".id": "*A"},
			})
		case "/ip/firewall/filter":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{".id": "*10", "comment": "SCAN: honeypot", "log": "true", "log-prefix": "PORTSCAN", "disabled": "false"},
			})
		case "/ip/firewall/raw":
			_ = json.NewEncoder(w).Encode([]map[string]any{})
		}
	}))
	defer srv.Close()
	parsed, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(parsed.Port())
	client := New(parsed.Hostname(), port, parsed.Scheme, "u", "p", false)

	report := Audit(context.Background(), client)
	if !report.Reachable || report.Version != "7.24.4 (stable)" {
		t.Fatalf("unexpected report: %+v", report)
	}
	for _, ch := range report.Checks {
		if !ch.OK {
			t.Errorf("check %s should be OK with RouterOS 7 true/false strings: %+v", ch.ID, ch)
		}
		if ch.ID == CheckService && !strings.Contains(ch.Detail, "www-ssl") {
			t.Errorf("service check should prefer enabled www-ssl over disabled api, got %q", ch.Detail)
		}
	}
	if len(report.ProposedChanges) != 0 {
		t.Errorf("expected 0 proposed changes, got %+v", report.ProposedChanges)
	}
}

package integration

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
)

// fakeOPNsense answers the firmware status endpoint the way an OPNsense
// firewall behind API key/secret basic auth does.
type fakeOPNsense struct {
	key     string
	secret  string
	version string
}

func (f *fakeOPNsense) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path != "/api/core/firmware/status" {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"message":"not found"}`))
		return
	}
	user, pass, ok := r.BasicAuth()
	if !ok || user != f.key || pass != f.secret {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"authentication failed"}`))
		return
	}
	_, _ = w.Write([]byte(`{"product_version":"` + f.version + `","status":"success"}`))
}

// TestOPNsenseConfiguration covers the settings integration end to end
// against a fake firewall: the read-only probe, the sealed credential, the
// aggregate status flag and the disclosure to the AttackMap worker token.
func TestOPNsenseConfiguration(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"
	admin := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")

	fake := &fakeOPNsense{key: "key-123", secret: "secret-456", version: "24.7.11"}
	device := httptest.NewServer(fake)
	defer device.Close()
	parsed, _ := url.Parse(device.URL)
	port, _ := strconv.Atoi(parsed.Port())

	payload := map[string]any{
		"host": parsed.Hostname(), "port": port, "scheme": parsed.Scheme,
		"verify_tls": false, "api_key": "key-123", "api_secret": "secret-456",
	}

	// ---1) Read-only probe ------------------------------------------------
	status, body := requestBody(t, http.MethodPost, base+"/setup/opnsense/check",
		admin, setupBody(t, payload))
	if status != http.StatusOK {
		t.Fatalf("check: %d %s", status, body)
	}
	var report struct {
		Reachable  bool   `json:"reachable"`
		Authorized bool   `json:"authorized"`
		Version    string `json:"version"`
		Error      string `json:"error"`
	}
	if err := json.Unmarshal(body, &report); err != nil {
		t.Fatal(err)
	}
	if !report.Reachable || !report.Authorized || report.Version != "24.7.11" {
		t.Fatalf("report: %+v (%s)", report, body)
	}

	// Wrong secret: reachable, but the credentials are rejected.
	bad := map[string]any{
		"host": parsed.Hostname(), "port": port, "scheme": parsed.Scheme,
		"api_key": "key-123", "api_secret": "wrong",
	}
	status, body = requestBody(t, http.MethodPost, base+"/setup/opnsense/check",
		admin, setupBody(t, bad))
	if status != http.StatusOK {
		t.Fatalf("check with bad secret: %d %s", status, body)
	}
	if err := json.Unmarshal(body, &report); err != nil {
		t.Fatal(err)
	}
	if !report.Reachable || report.Authorized {
		t.Fatalf("bad secret must be reachable but unauthorized: %+v", report)
	}

	// Missing credentials are a validation error, not a probe.
	status, _ = requestBody(t, http.MethodPost, base+"/setup/opnsense/check",
		admin, setupBody(t, map[string]any{"host": parsed.Hostname()}))
	if status != http.StatusBadRequest {
		t.Fatalf("check without credentials must be 400, got %d", status)
	}

	// ---2) Sealed credential ---------------------------------------------
	status, body = requestBody(t, http.MethodPost, base+"/setup/opnsense/credential",
		admin, setupBody(t, payload))
	if status != http.StatusCreated {
		t.Fatalf("credential: %d %s", status, body)
	}
	if bytes.Contains(body, []byte("secret-456")) || bytes.Contains(body, []byte("api_secret")) {
		t.Fatalf("credential response leaks the secret: %s", body)
	}

	// The aggregate status now reports the integration as configured.
	status, body = request(t, http.MethodGet, base+"/setup/status", admin)
	if status != http.StatusOK || !bytes.Contains(body, []byte(`"opnsense_configured":true`)) {
		t.Fatalf("status must report opnsense_configured: %d %s", status, body)
	}

	// The secret never comes back through the credentials listing either.
	status, body = request(t, http.MethodGet, base+"/credentials", admin)
	if status != http.StatusOK || bytes.Contains(body, []byte("secret-456")) {
		t.Fatalf("credentials listing leaks the secret: %d %s", status, body)
	}

	// ---3) Disclosure to the AttackMap worker ------------------------------
	workerURL := base + "/internal/opnsense-config?tenant_id=" + demoTenant
	status, body = doRequest(t, http.MethodGet, workerURL, "",
		nil, "X-Worker-Token", "test-worker-token")
	if status != http.StatusOK {
		t.Fatalf("worker config: %d %s", status, body)
	}
	var stored struct {
		Host      string `json:"host"`
		APIKey    string `json:"api_key"`
		APISecret string `json:"api_secret"`
		TenantID  string `json:"tenant_id"`
	}
	if err := json.Unmarshal(body, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Host != parsed.Hostname() || stored.APIKey != "key-123" ||
		stored.APISecret != "secret-456" || stored.TenantID != demoTenant {
		t.Fatalf("vault roundtrip failed: %+v", stored)
	}
	if status, _ := doRequest(t, http.MethodGet, workerURL, "",
		nil, "X-Worker-Token", "nope"); status != http.StatusUnauthorized {
		t.Fatalf("bad worker token must be 401, got %d", status)
	}
	// Without tenant_id a multi-tenant install must refuse to guess.
	if status, _ := doRequest(t, http.MethodGet, base+"/internal/opnsense-config", "",
		nil, "X-Worker-Token", "test-worker-token"); status != http.StatusBadRequest {
		t.Fatalf("multi-tenant request without tenant_id must be 400, got %d", status)
	}

	// ---4) Reconfiguration keeps a single row ------------------------------
	second := map[string]any{
		"host": "fw-2.example.test", "port": 443, "scheme": "https",
		"api_key": "key-999", "api_secret": "secret-999",
	}
	if status, body := requestBody(t, http.MethodPost, base+"/setup/opnsense/credential",
		admin, setupBody(t, second)); status != http.StatusCreated {
		t.Fatalf("reconfigure: %d %s", status, body)
	}
	var creds struct {
		Items []struct {
			Kind string `json:"kind"`
		} `json:"items"`
	}
	if err := json.Unmarshal(getJSON(t, base+"/credentials", admin), &creds); err != nil {
		t.Fatal(err)
	}
	configured := 0
	for _, cred := range creds.Items {
		if cred.Kind == "opnsense_api" {
			configured++
		}
	}
	if configured != 1 {
		t.Fatalf("a tenant keeps exactly one OPNsense credential, got %d", configured)
	}

	// ---5) Roles: only manage may configure -------------------------------
	created, body := requestBody(t, http.MethodPost, base+"/users", admin, setupBody(t,
		map[string]string{"email": "opn-viewer@monitorloom.test", "password": "viewer-pass-123",
			"role": "viewer", "display_name": "OPN Viewer"}))
	if created != http.StatusCreated && created != http.StatusConflict {
		t.Fatalf("create viewer: %d %s", created, body)
	}
	viewer := login(t, server.URL, "opn-viewer@monitorloom.test", "viewer-pass-123")
	if status, _ := requestBody(t, http.MethodPost, base+"/setup/opnsense/credential",
		viewer, setupBody(t, payload)); status != http.StatusForbidden {
		t.Fatalf("viewer must not configure OPNsense, got %d", status)
	}
}

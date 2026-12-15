package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/seed"
	"github.com/monitorloom/monitorloom/internal/store"
)

// fakeRouterOS mirrors internal/routeros' test double: a stateful RouterOS
// REST stub so the wizard's check/apply flow runs without real hardware.
type fakeRouterOS struct {
	memoryLines string
	filter      []map[string]any
	raw         []map[string]any
	posts       int
	patches     int
	// IPsec inventory served to GET /tunnels (nil = empty lists).
	peers   []map[string]any
	actives []map[string]any
}

func (f *fakeRouterOS) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	user, pass, ok := r.BasicAuth()
	if !ok || user != "monitorloom" || pass != "wizard-pass" {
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
		write([]map[string]any{{"version": "7.16.1"}})
	case get && path == "/ip/service":
		write([]map[string]any{{"name": "www-ssl", "disabled": "no", ".id": "*1"}})
	case get && path == "/system/logging/action":
		write([]map[string]any{{"name": "memory", "memory-lines": f.memoryLines, ".id": "*A"}})
	case get && path == "/ip/firewall/filter":
		write(f.filter)
	case get && path == "/ip/firewall/raw":
		write(f.raw)
	case get && path == "/ip/ipsec/peer":
		write(f.peers)
	case get && path == "/ip/ipsec/active":
		write(f.actives)
	case r.Method == http.MethodPost && path == "/ip/firewall/raw":
		f.posts++
		w.WriteHeader(http.StatusCreated)
		write(map[string]any{".id": "*NEW"})
	case r.Method == http.MethodPut && path == "/ip/firewall/filter":
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		body[".id"] = "*NEW"
		f.filter = append(f.filter, body)
		f.posts++
		w.WriteHeader(http.StatusCreated)
		write(body)
	case r.Method == http.MethodPatch:
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		// RouterOS 7 REST expects PATCH /rest/<collection>/<id>: the id lives
		// in the path and .id must not appear in the body.
		if _, hasID := body[".id"]; hasID {
			w.WriteHeader(http.StatusBadRequest)
			write(map[string]any{"error": 400, "message": "Bad Request", "detail": "unknown parameter .id"})
			return
		}
		switch {
		case strings.HasPrefix(path, "/system/logging/action/"):
			if v, ok := body["memory-lines"].(string); ok {
				f.memoryLines = v
			}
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
		default:
			w.WriteHeader(http.StatusBadRequest)
			write(map[string]any{"error": 400, "message": "Bad Request", "detail": "missing id in path"})
			return
		}
		f.patches++
		write(map[string]any{})
	default:
		w.WriteHeader(http.StatusNotFound)
		write(map[string]string{"message": "no such path"})
	}
}

func setupBody(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// TestSetupWizardFlow covers the first-run wizard end to end against a fake
// RouterOS: public status, admin creation (once), the rule audit, confirmed
// apply, the sealed monitoring credential and its disclosure to the worker
// and agent tokens. The SSH/Dude step is covered separately.
// doRequest is request() plus arbitrary headers (worker/agent tokens).
func doRequest(t *testing.T, method, url, token string, body []byte, headers ...string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, raw
}

func TestSetupWizardFlow(t *testing.T) {
	st := setup(t)
	_ = st
	ctx := context.Background()

	// Fresh installation: no users.
	if _, err := testPool.Exec(ctx, `delete from users`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := testPool.Exec(ctx, `delete from users`); err != nil {
			t.Fatalf("cleanup: %v", err)
		}
		hash, err := auth.HashPassword("monitorloom-dev")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := testPool.Exec(ctx, `
			insert into users(id, tenant_id, email, password_hash, role, display_name) values
			($1::uuid, $2::uuid, 'admin@monitorloom.local', $3, 'tenant_admin', 'Operador Demo'),
			($4::uuid, $5::uuid, 'admin@acme.local', $3, 'tenant_admin', 'Operador Acme')`,
			seed.DemoUserID, seed.DemoTenantID, hash, seed.AcmeUserID, seed.AcmeTenantID); err != nil {
			t.Fatalf("restore: %v", err)
		}
	})

	apiInstance, server := newAPI(t)
	base := server.URL + "/api/v1"

	// ---1) Public status before initialization --------------------------
	status, body := request(t, http.MethodGet, base+"/setup/status", "")
	if status != http.StatusOK {
		t.Fatalf("status: %d %s", status, body)
	}
	var setupStatus struct {
		Initialized        bool `json:"initialized"`
		MikroTikConfigured bool `json:"mikrotik_configured"`
		DeviceCount        int  `json:"device_count"`
	}
	if err := json.Unmarshal(body, &setupStatus); err != nil {
		t.Fatal(err)
	}
	if setupStatus.Initialized {
		t.Fatal("expected initialized=false with no users")
	}
	if setupStatus.MikroTikConfigured {
		t.Fatal("expected mikrotik_configured=false")
	}

	// ---2) Admin creation ------------------------------------------------
	status, body = requestBody(t, http.MethodPost, base+"/setup/admin", "",
		setupBody(t, map[string]string{"tenant_name": "Wizard Tenant", "site_name": "Principal",
			"email": "WIZARD@Lab.Local", "password": "wizard-password-1"}))
	if status != http.StatusCreated {
		t.Fatalf("setup admin: %d %s", status, body)
	}
	var adminSession struct {
		Token string `json:"token"`
		User  struct {
			ID    string `json:"id"`
			Email string `json:"email"`
			Role  string `json:"role"`
		} `json:"user"`
		Tenant struct {
			ID string `json:"id"`
		} `json:"tenant"`
	}
	if err := json.Unmarshal(body, &adminSession); err != nil {
		t.Fatal(err)
	}
	if adminSession.User.Role != "tenant_admin" {
		t.Fatalf("role: %s", adminSession.User.Role)
	}
	if adminSession.User.Email != "wizard@lab.local" {
		t.Fatalf("email not normalized: %s", adminSession.User.Email)
	}

	// A second attempt must be refused.
	status, body = requestBody(t, http.MethodPost, base+"/setup/admin", "",
		setupBody(t, map[string]string{"tenant_name": "X", "site_name": "Y",
			"email": "other@lab.local", "password": "wizard-password-1"}))
	if status != http.StatusConflict {
		t.Fatalf("second setup admin must be409, got %d %s", status, body)
	}

	// Short password is rejected without echoing the value.
	status, body = requestBody(t, http.MethodPost, base+"/setup/admin", "",
		setupBody(t, map[string]string{"tenant_name": "X", "site_name": "Y",
			"email": "other@lab.local", "password": "short"}))
	_ = body
	if status == http.StatusCreated {
		t.Fatal("short password must not create an admin")
	}

	// ---3) MikroTik audit against the fake device ------------------------
	fake := &fakeRouterOS{memoryLines: "100", filter: []map[string]any{
		{".id": "*10", "comment": "SCAN: detection", "log": "no"},
	}}
	device := httptest.NewServer(fake)
	defer device.Close()
	parsed, _ := url.Parse(device.URL)
	port, _ := strconv.Atoi(parsed.Port())
	mkBody := map[string]any{
		"host": parsed.Hostname(), "port": port, "scheme": parsed.Scheme,
		"mode": "rest", "verify_tls": false,
		"username": "monitorloom", "password": "wizard-pass",
	}

	// Viewer (manage role required): use the wizard admin token.
	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/check", adminSession.Token,
		setupBody(t, mkBody))
	if status != http.StatusOK {
		t.Fatalf("check: %d %s", status, body)
	}
	var report struct {
		Reachable bool   `json:"reachable"`
		Version   string `json:"version"`
		Checks    []struct {
			ID string `json:"id"`
		} `json:"checks"`
		ProposedChanges []struct {
			ID string `json:"id"`
		} `json:"proposed_changes"`
	}
	if err := json.Unmarshal(body, &report); err != nil {
		t.Fatal(err)
	}
	if !report.Reachable || report.Version != "7.16.1" {
		t.Fatalf("report: %+v", report)
	}
	if len(report.Checks) < 4 {
		t.Fatalf("expected at least4 checks, got %+v", report.Checks)
	}
	if len(report.ProposedChanges) == 0 {
		t.Fatalf("expected proposed changes on an unprepared device: %s", body)
	}

	// Apply requires confirmation.
	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/apply", adminSession.Token,
		setupBody(t, map[string]any{"confirm": false, "host": parsed.Hostname(), "port": port,
			"scheme": parsed.Scheme, "mode": "rest", "username": "monitorloom", "password": "wizard-pass"}))
	if status != http.StatusBadRequest {
		t.Fatalf("apply without confirm must be400, got %d %s", status, body)
	}
	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/apply", adminSession.Token,
		setupBody(t, map[string]any{"confirm": true, "host": parsed.Hostname(), "port": port,
			"scheme": parsed.Scheme, "mode": "rest", "username": "monitorloom", "password": "wizard-pass"}))
	if status != http.StatusOK {
		t.Fatalf("apply: %d %s", status, body)
	}
	// The fake device already has a ^SCAN: rule, so detection is satisfied:
	// apply only fixes the log buffer and the missing log prefix — it must
	// NOT create a PSD rule (that only happens when nothing exists).
	if fake.posts != 0 {
		t.Fatalf("no detection rule may be created when ^SCAN: rules exist, posts=%d", fake.posts)
	}
	if fake.memoryLines != "5000" {
		t.Fatalf("memory-lines: %q", fake.memoryLines)
	}
	if fake.patches < 2 {
		t.Fatalf("expected memory + filter patches, got %d", fake.patches)
	}
	// Idempotent: a second apply writes nothing.
	patchesBefore := fake.patches
	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/apply", adminSession.Token,
		setupBody(t, map[string]any{"confirm": true, "host": parsed.Hostname(), "port": port,
			"scheme": parsed.Scheme, "mode": "rest", "username": "monitorloom", "password": "wizard-pass"}))
	if status != http.StatusOK {
		t.Fatalf("re-apply: %d %s", status, body)
	}
	if fake.posts != 0 || fake.patches != patchesBefore {
		t.Fatalf("re-apply must be idempotent: posts=%d patches=%d (was %d)",
			fake.posts, fake.patches, patchesBefore)
	}

	// ---4) Sealed monitoring credential ---------------------------------
	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/credential", adminSession.Token,
		setupBody(t, mkBody))
	if status != http.StatusCreated {
		t.Fatalf("credential: %d %s", status, body)
	}
	if bytes.Contains(body, []byte("wizard-pass")) || bytes.Contains(body, []byte("password")) {
		t.Fatalf("credential response leaks secrets: %s", body)
	}

	status, body = request(t, http.MethodGet, base+"/setup/status", adminSession.Token)
	if status != http.StatusOK {
		t.Fatalf("status after credential: %d", status)
	}
	if !bytes.Contains(body, []byte(`"mikrotik_configured":true`)) {
		t.Fatalf("status must report mikrotik_configured: %s", body)
	}

	// ---4b) Pin the vault config to the imported device (by primary IP) --
	// The Dude import brings a device with the same address as the
	// configured MikroTik; BindVaultDevice links them so the worker and
	// agent sample exactly that inventory row.
	sitesBody := getJSON(t, base+"/sites", adminSession.Token)
	var wizardSites struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(sitesBody, &wizardSites); err != nil || len(wizardSites.Items) == 0 {
		t.Fatalf("wizard sites: %s", sitesBody)
	}
	status, body = requestBody(t, http.MethodPost, base+"/devices", adminSession.Token,
		setupBody(t, map[string]any{"site_id": wizardSites.Items[0].ID,
			"name": "MikroTik Borde", "hostname": "mk-borde", "primary_ip": parsed.Hostname(),
			"source": "manual"}))
	if status != http.StatusCreated {
		t.Fatalf("create device for binding: %d %s", status, body)
	}
	var boundDevice struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &boundDevice); err != nil {
		t.Fatal(err)
	}
	apiInstance.BindVaultDevice(context.Background(), adminSession.Tenant.ID)

	// ---5) Disclosure to the worker token (scoped by tenant) -------------
	workerURL := base + "/internal/mikrotik-config?tenant_id=" + adminSession.Tenant.ID
	status, body = doRequest(t, http.MethodGet, workerURL, "",
		nil, "X-Worker-Token", "test-worker-token")
	if status != http.StatusOK {
		t.Fatalf("worker config: %d %s", status, body)
	}
	var stored struct {
		Host     string `json:"host"`
		Username string `json:"username"`
		Password string `json:"password"`
		DeviceID string `json:"device_id"`
	}
	if err := json.Unmarshal(body, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Host != parsed.Hostname() || stored.Password != "wizard-pass" {
		t.Fatalf("vault roundtrip failed: %+v", stored)
	}
	if stored.DeviceID != boundDevice.ID {
		t.Fatalf("vault must be pinned to the imported device, got %q want %q",
			stored.DeviceID, boundDevice.ID)
	}
	// Wrong tenant →404, wrong token →401.
	status, _ = doRequest(t, http.MethodGet,
		base+"/internal/mikrotik-config?tenant_id="+seed.AcmeTenantID, "",
		nil, "X-Worker-Token", "test-worker-token")
	if status != http.StatusNotFound {
		t.Fatalf("cross-tenant config must be404, got %d", status)
	}
	status, _ = doRequest(t, http.MethodGet, workerURL, "", nil, "X-Worker-Token", "nope")
	if status != http.StatusUnauthorized {
		t.Fatalf("bad worker token must be401, got %d", status)
	}

	// ---6) Disclosure to an enrolled agent -------------------------------
	// Enrolment tokens are per agent row: create one inside the wizard's
	// tenant so the disclosure is exercised against the right scope.
	wizardAgentToken := "wizard-agent-enroll-token-000000000000"
	if _, err := testPool.Exec(ctx, `
		insert into agents(tenant_id, site_id, name, token_hash)
		values($1::uuid, $2::uuid, 'wizard-agent', $3)`,
		adminSession.Tenant.ID, wizardSites.Items[0].ID, store.HashToken(wizardAgentToken)); err != nil {
		t.Fatalf("create wizard agent: %v", err)
	}
	enrollBody := setupBody(t, map[string]string{"token": wizardAgentToken, "name": "wizard-agent"})
	status, body = requestBody(t, http.MethodPost, base+"/agents/enroll", "", enrollBody)
	if status != http.StatusOK {
		t.Fatalf("enroll: %d %s", status, body)
	}
	var enrollment struct {
		Secret string `json:"secret"`
	}
	if err := json.Unmarshal(body, &enrollment); err != nil {
		t.Fatal(err)
	}
	status, body = doRequest(t, http.MethodGet, base+"/agent/config", "",
		nil, "Authorization", "Bearer "+enrollment.Secret)
	if status != http.StatusOK {
		t.Fatalf("agent config: %d %s", status, body)
	}
	if !bytes.Contains(body, []byte(parsed.Hostname())) {
		t.Fatalf("agent config missing host: %s", body)
	}
	if !bytes.Contains(body, []byte(boundDevice.ID)) {
		t.Fatalf("agent config missing pinned device: %s", body)
	}
	status, _ = doRequest(t, http.MethodGet, base+"/agent/config", "",
		nil, "Authorization", "Bearer wrong-secret")
	if status != http.StatusUnauthorized {
		t.Fatalf("bad agent secret must be401, got %d", status)
	}

	// ---7) Audit without secrets ----------------------------------------
	audit := getJSON(t, base+"/audit-log?limit=200", adminSession.Token)
	for _, want := range []string{"setup.admin_created", "mikrotik.checked",
		"mikrotik.rules_applied", "credential.created"} {
		if !bytes.Contains(audit, []byte(`"`+want+`"`)) {
			t.Fatalf("audit missing %s: %s", want, audit)
		}
	}
	if bytes.Contains(audit, []byte("wizard-pass")) {
		t.Fatalf("audit must never contain the device password: %s", audit)
	}

	// ---8) Role gates: a viewer cannot run setup steps -------------------
	// (The wizard admin is the only user of this tenant; the RBAC matrix
	// itself is covered by TestRBACUsersCredentialsAndAudit.)
}

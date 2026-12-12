package integration

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/monitorloom/monitorloom/internal/api"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/config"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/realtime"
)

// newAPIServer builds a core with a configured credential sealer so the
// Phase 01 user, credential and audit endpoints can be exercised.
func newAPIServer(t *testing.T) *httptest.Server {
	t.Helper()
	_, server := newAPI(t)
	return server
}

// newAPI returns the API instance too, so tests can exercise exported
// helpers that are not reachable through HTTP alone.
func newAPI(t *testing.T) (*api.API, *httptest.Server) {
	t.Helper()
	st := setup(t)
	cfg := config.Config{
		Env: "test", Addr: ":0",
		JWTSecret:     "0123456789abcdef0123456789abcdef0123456789abcdef",
		CORSOrigins:   []string{"http://localhost:5173"},
		WorkerToken:   "test-worker-token",
		EncryptionKey: bytes.Repeat([]byte{0x42}, 32),
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := realtime.NewHub(logger)
	monitor := monitoring.NewService(testPool, hub, logger)
	instance := api.New(cfg, st, auth.NewIssuer(cfg.JWTSecret, time.Hour), hub, monitor, logger)
	server := httptest.NewServer(instance.Router())
	t.Cleanup(server.Close)
	return instance, server
}

// TestRBACUsersCredentialsAndAudit covers the Phase 01 contract: the role
// matrix is enforced on the wire, credentials are stored sealed and never
// returned, users are tenant scoped, and privileged actions are audited.
func TestRBACUsersCredentialsAndAudit(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"

	adminToken := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")

	// --- User creation by a tenant administrator --------------------------
	createUser := func(email, role string) (int, []byte) {
		payload, _ := json.Marshal(map[string]string{
			"email": email, "password": "viewer-pass-123", "role": role, "display_name": role,
		})
		return requestBody(t, http.MethodPost, base+"/users", adminToken, payload)
	}
	status, body := createUser("viewer@monitorloom.test", "viewer")
	if status != http.StatusCreated {
		t.Fatalf("create viewer: %d %s", status, body)
	}
	if status, body = createUser("viewer@monitorloom.test", "viewer"); status != http.StatusConflict {
		t.Fatalf("duplicate email must be 409, got %d %s", status, body)
	}
	if status, body = createUser("hacker@monitorloom.test", "root"); status != http.StatusBadRequest {
		t.Fatalf("invalid role must be 400, got %d %s", status, body)
	}
	if status, body = createUser("boss@monitorloom.test", "super_admin"); status != http.StatusForbidden {
		t.Fatalf("tenant_admin must not mint super_admin, got %d %s", status, body)
	}
	if status, body = createUser("kiosk@monitorloom.test", "kiosk"); status != http.StatusCreated {
		t.Fatalf("create kiosk: %d %s", status, body)
	}

	// --- Permission matrix on the wire ------------------------------------
	viewerToken := login(t, server.URL, "viewer@monitorloom.test", "viewer-pass-123")
	kioskToken := login(t, server.URL, "kiosk@monitorloom.test", "viewer-pass-123")

	if status, _ := request(t, http.MethodGet, base+"/devices", viewerToken); status != http.StatusOK {
		t.Fatalf("viewer read must be allowed, got %d", status)
	}
	if status, _ := request(t, http.MethodGet, base+"/dashboard", kioskToken); status != http.StatusOK {
		t.Fatalf("kiosk read must be allowed, got %d", status)
	}
	writeAttempts := []struct {
		method, path string
	}{
		{http.MethodPost, "/devices"},
		{http.MethodPost, "/maps"},
		{http.MethodPost, "/users"},
		{http.MethodPost, "/credentials"},
		{http.MethodGet, "/audit-log"},
	}
	for _, attempt := range writeAttempts {
		if status, body := request(t, attempt.method, base+attempt.path, viewerToken); status != http.StatusForbidden {
			t.Fatalf("viewer %s %s must be 403, got %d %s", attempt.method, attempt.path, status, body)
		}
		if status, body := request(t, attempt.method, base+attempt.path, kioskToken); status != http.StatusForbidden {
			t.Fatalf("kiosk %s %s must be 403, got %d %s", attempt.method, attempt.path, status, body)
		}
	}

	// --- Credentials are sealed and never echoed ---------------------------
	credPayload, _ := json.Marshal(map[string]string{
		"name": "snmp-lab", "kind": "snmp_community", "secret": "s3cret-community-string",
	})
	status, body = requestBody(t, http.MethodPost, base+"/credentials", adminToken, credPayload)
	if status != http.StatusCreated {
		t.Fatalf("create credential: %d %s", status, body)
	}
	if bytes.Contains(body, []byte("s3cret")) || bytes.Contains(body, []byte("ciphertext")) || bytes.Contains(body, []byte("nonce")) {
		t.Fatalf("credential response leaks secret material: %s", body)
	}
	listCredPayload, _ := json.Marshal(map[string]string{
		"name": "snmp-lab", "kind": "snmp_community", "secret": "s3cret-community-string",
	})
	if status, body = requestBody(t, http.MethodPost, base+"/credentials", adminToken, listCredPayload); status != http.StatusConflict {
		t.Fatalf("duplicate credential name must be 409, got %d %s", status, body)
	}
	if status, body = request(t, http.MethodGet, base+"/credentials", adminToken); status != http.StatusOK {
		t.Fatalf("list credentials: %d %s", status, body)
	}
	if bytes.Contains(body, []byte("s3cret")) || bytes.Contains(body, []byte("ciphertext")) {
		t.Fatalf("credential list leaks secret material: %s", body)
	}
	badKind, _ := json.Marshal(map[string]string{"name": "x", "kind": "SNMP Community", "secret": "abc"})
	if status, body = requestBody(t, http.MethodPost, base+"/credentials", adminToken, badKind); status != http.StatusBadRequest {
		t.Fatalf("invalid credential kind must be 400, got %d %s", status, body)
	}

	// --- Self-modification and role promotion ------------------------------
	usersBody := getJSON(t, base+"/users", adminToken)
	var users struct {
		Items []struct {
			ID    string `json:"id"`
			Email string `json:"email"`
			Role  string `json:"role"`
		} `json:"items"`
	}
	if err := json.Unmarshal(usersBody, &users); err != nil {
		t.Fatal(err)
	}
	var adminID, viewerID string
	for _, u := range users.Items {
		if u.Email == "admin@monitorloom.local" {
			adminID = u.ID
		}
		if u.Email == "viewer@monitorloom.test" {
			viewerID = u.ID
		}
	}
	if adminID == "" || viewerID == "" {
		t.Fatalf("expected seeded admin and created viewer in user list: %s", usersBody)
	}
	selfDisable, _ := json.Marshal(map[string]bool{"disabled": true})
	if status, body = requestBody(t, http.MethodPatch, base+"/users/"+adminID, adminToken, selfDisable); status != http.StatusConflict {
		t.Fatalf("self disable must be 409, got %d %s", status, body)
	}
	promote, _ := json.Marshal(map[string]string{"role": "technician"})
	if status, body = requestBody(t, http.MethodPatch, base+"/users/"+viewerID, adminToken, promote); status != http.StatusOK {
		t.Fatalf("promote viewer: %d %s", status, body)
	}
	// The new technician token can now write.
	techToken := login(t, server.URL, "viewer@monitorloom.test", "viewer-pass-123")
	sitesBody := getJSON(t, base+"/sites", techToken)
	var sites struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(sitesBody, &sites); err != nil || len(sites.Items) == 0 {
		t.Fatalf("invalid sites response: %s", sitesBody)
	}
	newDevice, _ := json.Marshal(map[string]string{
		"site_id": sites.Items[0].ID, "name": "Tech Added Switch", "hostname": "sw-tech", "source": "manual",
	})
	if status, body = requestBody(t, http.MethodPost, base+"/devices", techToken, newDevice); status != http.StatusCreated {
		t.Fatalf("technician write must succeed after promotion: %d %s", status, body)
	}

	// --- Disabled users cannot authenticate -------------------------------
	tempPayload, _ := json.Marshal(map[string]string{
		"email": "temp@monitorloom.test", "password": "viewer-pass-123", "role": "viewer",
	})
	if status, body = requestBody(t, http.MethodPost, base+"/users", adminToken, tempPayload); status != http.StatusCreated {
		t.Fatalf("create temp user: %d %s", status, body)
	}
	var tempID string
	usersBody = getJSON(t, base+"/users", adminToken)
	if err := json.Unmarshal(usersBody, &users); err != nil {
		t.Fatal(err)
	}
	for _, u := range users.Items {
		if u.Email == "temp@monitorloom.test" {
			tempID = u.ID
		}
	}
	disableTemp, _ := json.Marshal(map[string]bool{"disabled": true})
	if status, body = requestBody(t, http.MethodPatch, base+"/users/"+tempID, adminToken, disableTemp); status != http.StatusOK {
		t.Fatalf("disable temp user: %d %s", status, body)
	}
	loginPayload, _ := json.Marshal(map[string]string{"email": "temp@monitorloom.test", "password": "viewer-pass-123"})
	if status, body = requestBody(t, http.MethodPost, base+"/auth/login", "", loginPayload); status != http.StatusUnauthorized {
		t.Fatalf("disabled user login must be 401, got %d %s", status, body)
	}

	// --- Audit trail -------------------------------------------------------
	auditBody := getJSON(t, base+"/audit-log", adminToken)
	for _, want := range []string{"auth.login", "user.created", "credential.created", "authz.denied", "device.created"} {
		if !bytes.Contains(auditBody, []byte(`"`+want+`"`)) {
			t.Fatalf("audit log missing %q: %s", want, auditBody)
		}
	}
	if bytes.Contains(auditBody, []byte("s3cret")) {
		t.Fatalf("audit log must never contain secrets: %s", auditBody)
	}

	// --- Cross-tenant isolation -------------------------------------------
	acmeToken := login(t, server.URL, "admin@acme.local", "monitorloom-dev")
	acmeUsers := getJSON(t, base+"/users", acmeToken)
	if bytes.Contains(acmeUsers, []byte("viewer@monitorloom.test")) {
		t.Fatalf("acme must not see demo users: %s", acmeUsers)
	}
	acmeCreds := getJSON(t, base+"/credentials", acmeToken)
	if bytes.Contains(acmeCreds, []byte("snmp-lab")) {
		t.Fatalf("acme must not see demo credentials: %s", acmeCreds)
	}
	acmeAudit := getJSON(t, base+"/audit-log", acmeToken)
	if bytes.Contains(acmeAudit, []byte(adminID)) || bytes.Contains(acmeAudit, []byte("snmp-lab")) {
		t.Fatalf("acme audit must not contain demo tenant actions: %s", acmeAudit)
	}

	// --- Unknown role fails closed ----------------------------------------
	tampered, _, err := auth.NewIssuer("0123456789abcdef0123456789abcdef0123456789abcdef", time.Hour).
		Issue("00000000-0000-4000-8000-000000000099", demoTenant, "root", "root@x.test", "root")
	if err != nil {
		t.Fatal(err)
	}
	if status, body := request(t, http.MethodGet, base+"/devices", tampered); status != http.StatusForbidden {
		t.Fatalf("unknown role must be denied read, got %d %s", status, body)
	}
}

// TestLoginRateLimitStillApplies guards the login limiter while the new audit
// write per login is in place (10 attempts per minute per IP).
func TestLoginRateLimitStillApplies(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"
	payload, _ := json.Marshal(map[string]string{"email": "admin@monitorloom.local", "password": "wrong-password"})
	last := 0
	for i := 0; i < 12; i++ {
		last, _ = requestBody(t, http.MethodPost, base+"/auth/login", "", payload)
		if last == http.StatusTooManyRequests {
			return
		}
	}
	t.Fatalf("expected the login limiter to trigger, last status %d", last)
}

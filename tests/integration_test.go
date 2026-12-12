// Package integration exercises the persisted core against a real PostgreSQL
// database. It is skipped unless TEST_DATABASE_URL points at a database whose
// name contains "test"; the test drops and recreates the public schema.
package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/monitorloom/monitorloom/internal/api"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/config"
	"github.com/monitorloom/monitorloom/internal/db"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/realtime"
	"github.com/monitorloom/monitorloom/internal/seed"
	"github.com/monitorloom/monitorloom/internal/store"
)

const (
	demoTenant = "10000000-0000-4000-8000-000000000001"
	acmeTenant = "10000000-0000-4000-8000-000000000002"
	demoMap    = "60000000-0000-4000-8000-000000000001"
	subMap     = "60000000-0000-4000-8000-000000000002"
	acmeMap    = "60000000-0000-4000-8000-000000000003"
	demoDevice = "40000000-0000-4000-8000-000000000001"
	acmeDevice = "40000000-0000-4000-8000-000000000099"
)

var (
	setupOnce sync.Once
	testPool  *pgxpool.Pool
	testStore *store.Store
	setupErr  error
)

func setup(t *testing.T) *store.Store {
	t.Helper()
	setupOnce.Do(func() {
		url := os.Getenv("TEST_DATABASE_URL")
		if url == "" {
			setupErr = errors.New("TEST_DATABASE_URL is not set")
			return
		}
		cfg, err := pgxpool.ParseConfig(url)
		if err != nil {
			setupErr = err
			return
		}
		if !strings.Contains(strings.ToLower(cfg.ConnConfig.Database), "test") {
			setupErr = fmt.Errorf("refusing to reset database %q: name must contain test", cfg.ConnConfig.Database)
			return
		}
		ctx := context.Background()
		testPool, err = db.Open(ctx, url)
		if err != nil {
			setupErr = err
			return
		}
		if _, err := testPool.Exec(ctx, `drop schema public cascade; create schema public`); err != nil {
			setupErr = err
			return
		}
		if err := db.Migrate(ctx, testPool); err != nil {
			setupErr = err
			return
		}
		if err := seed.Run(ctx, testPool, "monitorloom-dev", "test-agent-enroll-token"); err != nil {
			setupErr = err
			return
		}
		testStore = store.New(testPool)
	})
	if setupErr != nil {
		t.Skipf("integration database unavailable: %v", setupErr)
	}
	return testStore
}

func TestSameIPAcrossTenantsAndIsolation(t *testing.T) {
	st := setup(t)
	ctx := context.Background()

	demoDevices, err := st.Devices(ctx, demoTenant, store.DeviceFilter{})
	if err != nil {
		t.Fatal(err)
	}
	acmeDevices, err := st.Devices(ctx, acmeTenant, store.DeviceFilter{})
	if err != nil {
		t.Fatal(err)
	}
	demoHasIP, acmeHasIP := false, false
	for _, d := range demoDevices {
		if d.PrimaryIP == "192.0.2.1" {
			demoHasIP = true
		}
	}
	for _, d := range acmeDevices {
		if d.PrimaryIP == "192.0.2.1" {
			acmeHasIP = true
		}
	}
	if !demoHasIP || !acmeHasIP {
		t.Fatalf("expected the same IP in both tenants, demo=%v acme=%v", demoHasIP, acmeHasIP)
	}

	if _, err := st.Device(ctx, acmeTenant, demoDevice); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("cross-tenant device read must return ErrNotFound, got %v", err)
	}
	if _, err := st.LoadMap(ctx, acmeTenant, demoMap); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("cross-tenant map read must return ErrNotFound, got %v", err)
	}
	if _, err := st.Device(ctx, demoTenant, acmeDevice); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("reverse cross-tenant read must return ErrNotFound, got %v", err)
	}
}

func TestTwoMapsShareOneDevice(t *testing.T) {
	st := setup(t)
	ctx := context.Background()

	main, err := st.LoadMap(ctx, demoTenant, demoMap)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := st.LoadMap(ctx, demoTenant, subMap)
	if err != nil {
		t.Fatal(err)
	}
	contains := func(view any, deviceID string) bool {
		raw, _ := json.Marshal(view)
		return bytes.Contains(raw, []byte(deviceID))
	}
	if !contains(main.Elements, demoDevice) {
		t.Fatal("main map must contain the MikroTik device")
	}
	if !contains(sub.Elements, demoDevice) {
		t.Fatal("submap must contain the same MikroTik device without duplicating inventory")
	}
	if len(main.Links) == 0 || len(sub.Links) == 0 {
		t.Fatal("both maps must expose links")
	}
}

func TestLayoutPersists(t *testing.T) {
	st := setup(t)
	ctx := context.Background()
	view, err := st.LoadMap(ctx, demoTenant, demoMap)
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Elements) == 0 {
		t.Fatal("seed map has no elements")
	}
	target := view.Elements[0]
	if err := st.SaveLayout(ctx, demoTenant, demoMap, []store.LayoutUpdate{{ID: target.ID, X: 333, Y: 444}}); err != nil {
		t.Fatal(err)
	}
	reloaded, err := st.LoadMap(ctx, demoTenant, demoMap)
	if err != nil {
		t.Fatal(err)
	}
	for _, element := range reloaded.Elements {
		if element.ID == target.ID {
			if element.X != 333 || element.Y != 444 {
				t.Fatalf("layout not persisted: %f,%f", element.X, element.Y)
			}
			return
		}
	}
	t.Fatal("element disappeared after layout save")
}

func TestSecurityIngestIsIdempotentAndTenantScoped(t *testing.T) {
	st := setup(t)
	ctx := context.Background()
	batch := store.IngestBatchInput{
		TenantID: demoTenant, DeviceID: demoDevice, BatchID: "it-batch-1", Source: "attackmap-simulated",
		Events: []store.IngestEvent{{
			SourceEventID: "it-event-1", Kind: "scan", Severity: "medium",
			SrcIP: "203.0.113.200", DstIP: "192.0.2.1", Country: "AR", ASN: "AS64500",
			Action: "scan", OccurredAt: time.Now().UTC(), Payload: json.RawMessage(`{"simulated":true}`),
		}},
	}
	first, err := st.IngestBatch(ctx, batch)
	if err != nil {
		t.Fatal(err)
	}
	if first.Accepted != 1 || first.AlreadyProcessed {
		t.Fatalf("unexpected first ingest result: %+v", first)
	}
	second, err := st.IngestBatch(ctx, batch)
	if err != nil {
		t.Fatal(err)
	}
	if !second.AlreadyProcessed {
		t.Fatalf("replayed batch must be reported as already processed: %+v", second)
	}
	events, err := st.SecurityEvents(ctx, demoTenant, store.SecurityFilter{SrcIP: "203.0.113.200"})
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || !events[0].Simulated {
		t.Fatalf("expected one simulated event, got %+v", events)
	}
	acmeEvents, err := st.SecurityEvents(ctx, acmeTenant, store.SecurityFilter{SrcIP: "203.0.113.200"})
	if err != nil {
		t.Fatal(err)
	}
	if len(acmeEvents) != 0 {
		t.Fatalf("security events leaked across tenants: %+v", acmeEvents)
	}
}

func TestAgentEnrollmentRotatesToken(t *testing.T) {
	st := setup(t)
	ctx := context.Background()
	enrolled, err := st.EnrollAgent(ctx, "test-agent-enroll-token", "it-agent", "0.1.0-test")
	if err != nil {
		t.Fatal(err)
	}
	if enrolled.Secret == "" || enrolled.AgentID == "" {
		t.Fatalf("incomplete enrollment: %+v", enrolled)
	}
	identity, err := st.AgentBySecret(ctx, enrolled.Secret)
	if err != nil {
		t.Fatal(err)
	}
	if identity.TenantID != demoTenant {
		t.Fatalf("agent bound to wrong tenant: %s", identity.TenantID)
	}
	if _, err := st.EnrollAgent(ctx, "test-agent-enroll-token", "again", ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("enrollment token must be single use, got %v", err)
	}
	if err := st.SetAgentPresence(ctx, identity.ID, "offline", ""); err != nil {
		t.Fatal(err)
	}
}

func TestAPILoginIsolationAndWebSocket(t *testing.T) {
	st := setup(t)
	cfg := config.Config{
		Env: "test", Addr: ":0",
		JWTSecret:   "0123456789abcdef0123456789abcdef0123456789abcdef",
		CORSOrigins: []string{"http://localhost:5173"},
		WorkerToken: "test-worker-token",
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := realtime.NewHub(logger)
	monitor := monitoring.NewService(testPool, hub, logger)
	router := api.New(cfg, st, auth.NewIssuer(cfg.JWTSecret, time.Hour), hub, monitor, logger).Router()
	server := httptest.NewServer(router)
	defer server.Close()

	demoToken := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")
	acmeToken := login(t, server.URL, "admin@acme.local", "monitorloom-dev")

	body := getJSON(t, server.URL+"/api/v1/maps", demoToken)
	if !bytes.Contains(body, []byte(demoMap)) {
		t.Fatalf("demo map missing from response: %s", body)
	}
	status, _ := request(t, http.MethodGet, server.URL+"/api/v1/maps/"+demoMap, acmeToken)
	if status != http.StatusNotFound {
		t.Fatalf("cross-tenant map must be 404, got %d", status)
	}
	status, _ = request(t, http.MethodGet, server.URL+"/api/v1/security/summary", acmeToken)
	if status != http.StatusOK {
		t.Fatalf("acme summary failed: %d", status)
	}

	// One-time ticket, then a real WebSocket subscribe/snapshot round trip.
	status, ticketBody := request(t, http.MethodPost, server.URL+"/api/v1/ws/ticket", demoToken)
	if status != http.StatusOK {
		t.Fatalf("ticket request failed: %d %s", status, ticketBody)
	}
	var ticket struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(ticketBody, &ticket); err != nil || ticket.Ticket == "" {
		t.Fatalf("invalid ticket response: %s", ticketBody)
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/v1/ws?ticket=" + ticket.Ticket
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var hello map[string]any
	if err := conn.ReadJSON(&hello); err != nil || hello["type"] != "hello" {
		t.Fatalf("expected hello, got %v (%v)", hello, err)
	}
	if err := conn.WriteJSON(map[string]any{"type": "subscribe", "map_id": demoMap}); err != nil {
		t.Fatal(err)
	}
	var snapshot map[string]any
	if err := conn.ReadJSON(&snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot["type"] != "map.snapshot" {
		t.Fatalf("expected map.snapshot, got %v", snapshot["type"])
	}
	data, _ := snapshot["data"].(map[string]any)
	elements, _ := data["elements"].([]any)
	if len(elements) < 5 {
		t.Fatalf("snapshot has too few elements: %d", len(elements))
	}

	// The same ticket must not be reusable.
	_, _, err = websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil {
		t.Fatal("websocket ticket must be single use")
	}
}

func login(t *testing.T, baseURL, email, password string) string {
	t.Helper()
	payload, _ := json.Marshal(map[string]string{"email": email, "password": password})
	status, body := requestBody(t, http.MethodPost, baseURL+"/api/v1/auth/login", "", payload)
	if status != http.StatusOK {
		t.Fatalf("login failed for %s: %d %s", email, status, body)
	}
	var response struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &response); err != nil || response.Token == "" {
		t.Fatalf("invalid login response: %s", body)
	}
	return response.Token
}

func getJSON(t *testing.T, url, token string) []byte {
	t.Helper()
	status, body := request(t, http.MethodGet, url, token)
	if status != http.StatusOK {
		t.Fatalf("GET %s failed: %d %s", url, status, body)
	}
	return body
}

func request(t *testing.T, method, url, token string) (int, []byte) {
	t.Helper()
	return requestBody(t, method, url, token, nil)
}

func requestBody(t *testing.T, method, url, token string, body []byte) (int, []byte) {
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

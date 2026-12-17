package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestVPNServicesEndpoint covers the multi-provider VPN module end to end
// against a fake NetBird management API: ad-hoc check, create with a sealed
// secret, live refresh, per-user traffic history, RBAC and deletion.
func TestVPNServicesEndpoint(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"
	admin := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")
	ctx := context.Background()

	// A NetBird-shaped API: two peers, one online, plus users and events.
	netbird := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Token ") {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/peers":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "p1", "hostname": "notebook-ana", "ip": "100.64.0.7",
					"connected": true, "user_id": "u1",
					"last_seen": time.Now().UTC().Format(time.RFC3339)},
				{"id": "p2", "hostname": "pc-taller", "ip": "100.64.0.8", "connected": false},
			})
		case "/api/users":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"id": "u1", "email": "ana@example.com"}})
		case "/api/events/network-traffic":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"reporter_id": "p1", "rx_bytes": 2048, "tx_bytes": 512}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer netbird.Close()

	// --- Empty list -------------------------------------------------------
	status, body := request(t, http.MethodGet, base+"/vpn/services", admin)
	if status != http.StatusOK {
		t.Fatalf("list: %d %s", status, body)
	}
	var list struct {
		Items []json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 0 {
		t.Fatalf("expected no vpn services yet: %s", body)
	}

	// --- Ad-hoc check does not store anything ----------------------------
	checkPayload := setupBody(t, map[string]any{
		"kind": "netbird", "base_url": netbird.URL, "api_key": "nbp_supersecret",
	})
	status, body = requestBody(t, http.MethodPost, base+"/vpn/check", admin, checkPayload)
	if status != http.StatusOK {
		t.Fatalf("check: %d %s", status, body)
	}
	var report struct {
		OK         bool `json:"ok"`
		Online     int  `json:"online"`
		Total      int  `json:"total"`
		HasTraffic bool `json:"has_traffic"`
	}
	if err := json.Unmarshal(body, &report); err != nil {
		t.Fatal(err)
	}
	if !report.OK || report.Online != 1 || report.Total != 2 || !report.HasTraffic {
		t.Fatalf("unexpected check report: %s", body)
	}
	if _, err := testPool.Exec(ctx, `delete from credentials where kind='vpn_service_secret'`); err != nil {
		t.Fatal(err)
	}
	if status, _ := request(t, http.MethodGet, base+"/vpn/services", admin); status != http.StatusOK {
		t.Fatal("a check must not create a service")
	}

	// --- Create stores settings and seals the token ----------------------
	createPayload := setupBody(t, map[string]any{
		"name": "NetBird LAB", "kind": "netbird", "base_url": netbird.URL,
		"api_key": "nbp_supersecret", "interval_seconds": 60,
	})
	status, body = requestBody(t, http.MethodPost, base+"/vpn/services", admin, createPayload)
	if status != http.StatusCreated {
		t.Fatalf("create: %d %s", status, body)
	}
	if bytes.Contains(body, []byte("nbp_supersecret")) || bytes.Contains(body, []byte("ciphertext")) {
		t.Fatalf("create response leaks the api token: %s", body)
	}
	var created struct {
		ID            string `json:"id"`
		Kind          string `json:"kind"`
		HasCredential bool   `json:"has_credential"`
		LastStatus    string `json:"last_status"`
	}
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.Kind != "netbird" || !created.HasCredential {
		t.Fatalf("unexpected service: %s", body)
	}
	if created.LastStatus != "unknown" {
		t.Fatalf("a fresh service has not been polled yet: %s", body)
	}
	var sealed int
	if err := testPool.QueryRow(ctx,
		`select count(*) from credentials where kind='vpn_service_secret' and name=$1`,
		"vpn_service:"+created.ID).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if sealed != 1 {
		t.Fatalf("expected one sealed credential, got %d", sealed)
	}

	// Duplicate names are rejected.
	status, body = requestBody(t, http.MethodPost, base+"/vpn/services", admin, createPayload)
	if status != http.StatusConflict {
		t.Fatalf("duplicate name must be 409, got %d %s", status, body)
	}

	// --- Refresh polls and records the snapshot --------------------------
	status, body = requestBody(t, http.MethodPost, base+"/vpn/services/"+created.ID+"/refresh", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("refresh: %d %s", status, body)
	}
	var refreshed struct {
		OK       bool `json:"ok"`
		Recorded bool `json:"recorded"`
		Online   int  `json:"online"`
	}
	if err := json.Unmarshal(body, &refreshed); err != nil {
		t.Fatal(err)
	}
	if !refreshed.OK || !refreshed.Recorded || refreshed.Online != 1 {
		t.Fatalf("unexpected refresh report: %s", body)
	}

	// --- Detail carries the peers the UI lists ---------------------------
	status, body = request(t, http.MethodGet, base+"/vpn/services/"+created.ID, admin)
	if status != http.StatusOK {
		t.Fatalf("detail: %d %s", status, body)
	}
	var detail struct {
		PeersOnline int             `json:"peers_online"`
		PeersTotal  int             `json:"peers_total"`
		LastStatus  string          `json:"last_status"`
		Peers       json.RawMessage `json:"peers"`
	}
	if err := json.Unmarshal(body, &detail); err != nil {
		t.Fatal(err)
	}
	if detail.LastStatus != "ok" || detail.PeersOnline != 1 || detail.PeersTotal != 2 {
		t.Fatalf("unexpected detail: %s", body)
	}
	var peers []struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		User       string `json:"user"`
		Online     bool   `json:"online"`
		RXBytes    int64  `json:"rx_bytes"`
		HasTraffic bool   `json:"has_traffic"`
	}
	if err := json.Unmarshal(detail.Peers, &peers); err != nil {
		t.Fatal(err)
	}
	if len(peers) != 2 {
		t.Fatalf("expected two peers: %s", detail.Peers)
	}
	if peers[0].User != "ana@example.com" || !peers[0].Online || peers[0].RXBytes != 2048 {
		t.Fatalf("peer=%+v", peers[0])
	}

	// --- Traffic history --------------------------------------------------
	status, body = request(t, http.MethodGet,
		base+"/vpn/services/"+created.ID+"/traffic?hours=24", admin)
	if status != http.StatusOK {
		t.Fatalf("traffic: %d %s", status, body)
	}
	var traffic struct {
		Peers []struct {
			ID      string `json:"id"`
			RXBytes int64  `json:"rx_bytes"`
			Samples []struct {
				T time.Time `json:"t"`
			} `json:"samples"`
		} `json:"peers"`
	}
	if err := json.Unmarshal(body, &traffic); err != nil {
		t.Fatal(err)
	}
	if len(traffic.Peers) != 2 || len(traffic.Peers[0].Samples) == 0 {
		t.Fatalf("expected one sample per peer: %s", body)
	}
	var withTraffic *struct {
		ID      string `json:"id"`
		RXBytes int64  `json:"rx_bytes"`
		Samples []struct {
			T time.Time `json:"t"`
		} `json:"samples"`
	}
	for i := range traffic.Peers {
		if traffic.Peers[i].ID == "p1" {
			withTraffic = &traffic.Peers[i]
		}
	}
	if withTraffic == nil || len(withTraffic.Samples) == 0 {
		t.Fatalf("peer p1 missing from the history: %s", body)
	}
	if withTraffic.RXBytes != 2048 {
		t.Fatalf("history must carry the cumulative total: %s", body)
	}

	// --- RBAC: viewers read, only writers configure ----------------------
	// The viewer may already exist from another test: 409 is fine.
	viewerPayload := setupBody(t, map[string]string{
		"email": "viewer@monitorloom.test", "password": "viewer-pass-123",
		"role": "viewer", "display_name": "viewer",
	})
	if status, _ := requestBody(t, http.MethodPost, base+"/users", admin, viewerPayload); status != http.StatusCreated &&
		status != http.StatusConflict {
		t.Fatalf("could not ensure a viewer user: %d", status)
	}
	viewerToken := login(t, server.URL, "viewer@monitorloom.test", "viewer-pass-123")
	if status, _ := request(t, http.MethodGet, base+"/vpn/services", viewerToken); status != http.StatusOK {
		t.Fatalf("viewer read must be allowed, got %d", status)
	}
	if status, body := requestBody(t, http.MethodPost, base+"/vpn/services", viewerToken, createPayload); status != http.StatusForbidden {
		t.Fatalf("viewer create must be 403, got %d %s", status, body)
	}

	// --- Delete removes the service and its secret -----------------------
	status, body = request(t, http.MethodDelete, base+"/vpn/services/"+created.ID, admin)
	if status != http.StatusOK {
		t.Fatalf("delete: %d %s", status, body)
	}
	if err := testPool.QueryRow(ctx,
		`select count(*) from credentials where name=$1`,
		"vpn_service:"+created.ID).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if sealed != 0 {
		t.Fatalf("deleting the service must drop its credential, got %d", sealed)
	}
	status, _ = request(t, http.MethodGet, base+"/vpn/services/"+created.ID, admin)
	if status != http.StatusNotFound {
		t.Fatalf("deleted service must 404, got %d", status)
	}
}

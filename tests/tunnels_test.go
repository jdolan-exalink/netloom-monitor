package integration

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"
)

// TestTunnelsEndpoint covers GET /api/v1/tunnels: without a stored MikroTik
// the settings card reports configured=false instead of failing, and with one
// it mirrors the device's IPsec peers including the live phase-2 state.
func TestTunnelsEndpoint(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"
	admin := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")
	ctx := context.Background()

	// Start from a clean slate: another test may have stored a config.
	if _, err := testPool.Exec(ctx, `delete from credentials where kind='mikrotik_api'`); err != nil {
		t.Fatal(err)
	}

	status, body := request(t, http.MethodGet, base+"/tunnels", admin)
	if status != http.StatusOK {
		t.Fatalf("tunnels: %d %s", status, body)
	}
	var empty struct {
		Items      []json.RawMessage `json:"items"`
		Configured bool              `json:"configured"`
	}
	if err := json.Unmarshal(body, &empty); err != nil {
		t.Fatal(err)
	}
	if empty.Configured || len(empty.Items) != 0 {
		t.Fatalf("without a stored MikroTik the card must be empty: %s", body)
	}

	// A device with two peers: one established, one disabled.
	fake := &fakeRouterOS{
		peers: []map[string]any{
			{".id": "*1", "comment": "VPN Norte", "address": "198.51.100.10",
				"local-address": "203.0.113.5", "exchange-mode": "main", "disabled": "false"},
			{".id": "*2", "comment": "VPN Sur", "address": "198.51.100.20", "disabled": "true"},
		},
		actives: []map[string]any{
			{"src-address": "203.0.113.5", "dst-address": "198.51.100.10", "uptime": "1d02:03:04"},
		},
	}
	device := httptest.NewServer(fake)
	defer device.Close()
	parsed, _ := url.Parse(device.URL)
	port, _ := strconv.Atoi(parsed.Port())

	status, body = requestBody(t, http.MethodPost, base+"/setup/mikrotik/credential", admin,
		setupBody(t, map[string]any{
			"host": parsed.Hostname(), "port": port, "scheme": parsed.Scheme,
			"mode": "rest", "verify_tls": false,
			"username": "monitorloom", "password": "wizard-pass",
		}))
	if status != http.StatusCreated {
		t.Fatalf("store mikrotik config: %d %s", status, body)
	}

	status, body = request(t, http.MethodGet, base+"/tunnels", admin)
	if status != http.StatusOK {
		t.Fatalf("tunnels after store: %d %s", status, body)
	}
	var list struct {
		Items []struct {
			ID             string     `json:"id"`
			Name           string     `json:"name"`
			Remote         string     `json:"remote"`
			Local          string     `json:"local"`
			Mode           string     `json:"mode"`
			Disabled       bool       `json:"disabled"`
			Active         bool       `json:"active"`
			Uptime         string     `json:"uptime"`
			ConnectedSince *time.Time `json:"connected_since"`
			Source         string     `json:"source"`
		} `json:"items"`
		Configured bool   `json:"configured"`
		Device     string `json:"device"`
		Error      string `json:"error"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatal(err)
	}
	if !list.Configured || list.Error != "" {
		t.Fatalf("configured state: %s", body)
	}
	if len(list.Items) != 2 {
		t.Fatalf("expected 2 tunnels, got %d: %s", len(list.Items), body)
	}

	up := list.Items[0]
	if up.Name != "VPN Norte" || up.Remote != "198.51.100.10" || up.Local != "203.0.113.5" {
		t.Fatalf("up tunnel: %+v", up)
	}
	if up.Mode != "main" || up.Disabled || !up.Active || up.Source != "mikrotik" {
		t.Fatalf("up tunnel state: %+v", up)
	}
	if up.Uptime != "1d02:03:04" || up.ConnectedSince == nil {
		t.Fatalf("up tunnel must expose its uptime: %+v", up)
	}
	// 1d02:03:04 = 26h3m4s ago, give or take the test runtime.
	if age := time.Since(*up.ConnectedSince); age < 26*time.Hour || age > 27*time.Hour {
		t.Fatalf("connected_since = %v (want ~26h ago)", age)
	}

	down := list.Items[1]
	if down.Name != "VPN Sur" || !down.Disabled || down.Active || down.ConnectedSince != nil {
		t.Fatalf("down tunnel: %+v", down)
	}
}

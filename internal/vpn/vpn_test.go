package vpn

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestNetBirdFetch covers the happy path: peers with their owner, online
// state and traffic folded from the events endpoint.
func TestNetBirdFetch(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Token ") {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/peers":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "peer1", "hostname": "laptop-nicolas", "ip": "100.64.0.5",
					"os": "darwin 15.0", "connected": true, "user_id": "u1",
					"last_seen": time.Now().UTC().Format(time.RFC3339)},
				{"id": "peer2", "hostname": "pc-oficina", "ip": "100.64.0.9",
					"connected": false, "user_id": "u2"},
			})
		case "/api/users":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "u1", "email": "nicolas@example.com"},
				{"id": "u2", "email": "sop@example.com"},
			})
		case "/api/events/network-traffic":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"reporter_id": "peer1", "rx_bytes": 1000, "tx_bytes": 200},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	snapshot, err := New(Config{Kind: KindNetBird, BaseURL: server.URL, VerifyTLS: false, APIKey: "nbp_test"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := snapshot.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.Online != 1 || len(got.Peers) != 2 {
		t.Fatalf("online=%d peers=%d", got.Online, len(got.Peers))
	}
	if got.Cumulative {
		t.Fatal("netbird counters are windowed, not cumulative")
	}
	if !got.HasTraffic {
		t.Fatal("traffic endpoint answered, so per-user traffic must be reported")
	}
	peer := got.Peers[0]
	if peer.User != "nicolas@example.com" || !peer.Online || peer.RXBytes != 1000 || peer.TXBytes != 200 {
		t.Fatalf("peer=%+v", peer)
	}
	if peer.LastHandshake.IsZero() {
		t.Fatal("last_seen must map to last_handshake")
	}
}

// TestNetBirdWithoutTrafficEvents proves the driver degrades instead of
// failing when the instance does not expose traffic events (self-hosted).
func TestNetBirdWithoutTrafficEvents(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/peers":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "peer1", "hostname": "srv", "connected": true},
			})
		case "/api/users":
			_ = json.NewEncoder(w).Encode([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	driver, err := New(Config{Kind: KindNetBird, BaseURL: server.URL, APIKey: "nbp_test"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.HasTraffic || got.Peers[0].HasTraffic {
		t.Fatal("a 404 on traffic events must not be reported as available traffic")
	}
	if got.Online != 1 {
		t.Fatalf("online=%d", got.Online)
	}
}

// TestNetLoomFetch logs in once (cookie session) and reads the dashboard.
func TestNetLoomFetch(t *testing.T) {
	logins := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		logins++
		http.SetCookie(w, &http.Cookie{Name: "netloom_token", Value: "session-abc"})
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "session-abc", "expires_in": 3600})
	})
	mux.HandleFunc("/api/dashboard/peers-status", func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie("netloom_token")
		if err != nil || cookie.Value != "session-abc" {
			http.Error(w, "no session", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": 7, "name": "notebook-lucia", "assigned_ip": "100.169.0.4",
				"is_enabled": true, "is_online": true, "last_handshake": time.Now().Unix(),
				"rx_bytes": 5000, "tx_bytes": 700, "os": "linux"},
			{"id": 8, "name": "sucursal-norte", "assigned_ip": "100.169.0.8",
				"is_enabled": true, "is_online": false, "rx_bytes": 10, "tx_bytes": 20},
		})
	})
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": 7, "name": "notebook-lucia", "owner": "lucia@example.com"},
		})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	driver, err := New(Config{Kind: KindNetLoom, BaseURL: server.URL, Username: "admin", Password: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !got.Cumulative || !got.HasTraffic {
		t.Fatalf("netloom reports cumulative wireguard counters: %+v", got)
	}
	if got.Online != 1 || len(got.Peers) != 2 {
		t.Fatalf("online=%d peers=%d", got.Online, len(got.Peers))
	}
	peer := got.Peers[0]
	if peer.User != "lucia@example.com" || peer.RXBytes != 5000 || peer.LastHandshake.IsZero() {
		t.Fatalf("peer=%+v", peer)
	}
	// A second fetch must reuse the cached session cookie.
	if _, err := driver.Fetch(context.Background()); err != nil {
		t.Fatal(err)
	}
	if logins != 1 {
		t.Fatalf("expected a single login, got %d", logins)
	}
}

// TestOPNsenseFetch checks basic auth and the wg show dump mapping.
func TestOPNsenseFetch(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "key123" || pass != "secret456" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/api/wireguard/service/show" || r.URL.Query().Get("type") != "peer" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"rows": []map[string]any{
			{"type": "peer", "public-key": "PUB1", "name": "telcel-juan",
				"allowed-ips": "10.10.0.2/32", "endpoint": "189.1.2.3:51820",
				"latest-handshake": time.Now().Add(-40 * time.Second).Unix(),
				"transfer-rx":      4096, "transfer-tx": 512, "peer-status": "online"},
			{"type": "peer", "public-key": "PUB2", "name": "casa-maria",
				"allowed-ips": "10.10.0.3/32", "latest-handshake": nil,
				"transfer-rx": 0, "transfer-tx": 0, "peer-status": "offline"},
		}, "total": 2})
	}))
	defer server.Close()

	driver, err := New(Config{Kind: KindOPNsense, BaseURL: server.URL, APIKey: "key123", APISecret: "secret456"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.Online != 1 || len(got.Peers) != 2 || !got.Cumulative {
		t.Fatalf("online=%d peers=%d cumulative=%v", got.Online, len(got.Peers), got.Cumulative)
	}
	peer := got.Peers[0]
	if peer.ID != "PUB1" || peer.IP != "10.10.0.2" || peer.RXBytes != 4096 || !peer.Online {
		t.Fatalf("peer=%+v", peer)
	}
	if got.Peers[1].Online {
		t.Fatal("an offline peer must not be reported as online")
	}
}

// TestMikroTikFetch maps RouterOS WireGuard peers, including the stale
// handshake rule that decides who is still connected.
func TestMikroTikFetch(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/interface/wireguard/peers" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{".id": "*1", "public-key": "KEY1", "comment": "cliente-pablo",
				"allowed-address": "10.8.0.2/32", "endpoint": "200.1.2.3:51820",
				"last-handshake": time.Now().Add(-60 * time.Second).Unix(),
				"rx-byte":        "12345", "tx-byte": "678", "disabled": "false"},
			{".id": "*2", "public-key": "KEY2", "comment": "cliente-vera",
				"allowed-address": "10.8.0.3/32",
				"last-handshake":  time.Now().Add(-30 * time.Minute).Unix(),
				"rx-byte":         "10", "tx-byte": "20", "disabled": "false"},
			{".id": "*3", "public-key": "KEY3", "comment": "baja",
				"allowed-address": "10.8.0.4/32", "disabled": "true"},
		})
	}))
	defer server.Close()

	driver, err := New(Config{Kind: KindMikroTik, BaseURL: server.URL, Username: "admin", Password: "x"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Peers) != 3 || got.Online != 1 {
		t.Fatalf("peers=%d online=%d", len(got.Peers), got.Online)
	}
	peer := got.Peers[0]
	if peer.ID != "KEY1" || peer.IP != "10.8.0.2" || peer.RXBytes != 12345 || !peer.Online {
		t.Fatalf("peer=%+v", peer)
	}
	if got.Peers[1].Online {
		t.Fatal("a handshake older than five minutes means the user is gone")
	}
	if !got.Peers[2].Disabled {
		t.Fatal("disabled peers must be flagged")
	}
}

// TestNetBirdPasswordGrant replays the dashboard's own user and password
// against the identity provider, which is what an operator expects when the
// NetBird login is a plain user and password.
func TestNetBirdPasswordGrant(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil ||
			r.Form.Get("grant_type") != "password" ||
			r.Form.Get("username") != "ana@example.com" ||
			r.Form.Get("password") != "secreta" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "jwt-ropc", "token_type": "Bearer", "expires_in": 300,
		})
	})
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer jwt-ropc" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": "p1", "hostname": "notebook-ana", "connected": true, "user_id": "u1"},
		})
	})
	mux.HandleFunc("/api/users", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{{"id": "u1", "email": "ana@example.com"}})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	driver, err := New(Config{
		Kind: KindNetBird, BaseURL: server.URL, AuthMode: AuthModePassword,
		TokenURL: server.URL + "/oauth/token",
		Username: "ana@example.com", Password: "secreta", ClientID: "netbird",
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.Online != 1 || got.Peers[0].User != "ana@example.com" {
		t.Fatalf("snapshot=%+v", got)
	}
}

// TestNetBirdOAuthClientCredentials exchanges client credentials for a JWT
// at the identity provider and reuses it across polls.
func TestNetBirdOAuthClientCredentials(t *testing.T) {
	tokenCalls := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		tokenCalls++
		if err := r.ParseForm(); err != nil ||
			r.Form.Get("grant_type") != "client_credentials" ||
			r.Form.Get("client_id") != "netbird-monitor" ||
			r.Form.Get("client_secret") != "s3cret" {
			http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "jwt-from-idp", "token_type": "Bearer", "expires_in": 300,
		})
	})
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer jwt-from-idp" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": "p1", "hostname": "srv", "connected": true},
		})
	})
	mux.HandleFunc("/api/users", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	driver, err := New(Config{
		Kind: KindNetBird, BaseURL: server.URL, AuthMode: AuthModeOAuth,
		TokenURL: server.URL + "/oauth/token",
		ClientID: "netbird-monitor", ClientSecret: "s3cret",
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		got, err := driver.Fetch(context.Background())
		if err != nil {
			t.Fatalf("fetch %d: %v", i, err)
		}
		if got.Online != 1 {
			t.Fatalf("online=%d", got.Online)
		}
	}
	if tokenCalls != 1 {
		t.Fatalf("the JWT must be cached, token endpoint was called %d times", tokenCalls)
	}
}

// TestNetBirdOAuthBadClient proves a rejected grant surfaces as an error
// instead of an empty snapshot.
func TestNetBirdOAuthBadClient(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
	}))
	defer server.Close()

	driver, err := New(Config{
		Kind: KindNetBird, BaseURL: server.URL, AuthMode: AuthModeOAuth,
		TokenURL: server.URL + "/oauth/token", ClientID: "wrong", ClientSecret: "nope",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := driver.Fetch(context.Background()); err == nil {
		t.Fatal("a rejected client-credentials grant must fail the poll")
	}
}

// TestNewRejectsUnknownKind keeps a typo from reaching a real endpoint.
func TestNewRejectsUnknownKind(t *testing.T) {
	if _, err := New(Config{Kind: "openvpn", BaseURL: "https://x"}); err == nil {
		t.Fatal("expected an error for an unknown kind")
	}
	if _, err := New(Config{Kind: KindNetBird, BaseURL: ""}); err != nil {
		t.Fatalf("netbird defaults to the cloud API: %v", err)
	}
}

// TestOPNsenseAdminWebLoginFallback verifies that OPNsense works transparently
// with a plain admin username and password (root + password) via web session
// cookie when HTTP Basic Auth rejects non-API-key credentials.
func TestOPNsenseAdminWebLoginFallback(t *testing.T) {
	logins := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		if r.Method == http.MethodGet {
			http.SetCookie(w, &http.Cookie{Name: "PHPSESSID", Value: "pre-auth-sid"})
			_, _ = w.Write([]byte(`<html><form method="post"><input type="hidden" name="csrf_tok_99" value="val_abc" autocomplete="off" /><input name="usernamefld" /><input name="passwordfld" /></form></html>`))
			return
		}
		logins++
		if err := r.ParseForm(); err != nil ||
			r.Form.Get("csrf_tok_99") != "val_abc" ||
			r.Form.Get("usernamefld") != "root" ||
			r.Form.Get("passwordfld") != "adminpass" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`<form><input name="usernamefld" /></form>`))
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "PHPSESSID", Value: "authed-sid-123"})
		http.Redirect(w, r, "/ui/core/dashboard", http.StatusFound)
	})
	mux.HandleFunc("/api/wireguard/service/show", func(w http.ResponseWriter, r *http.Request) {
		// Reject Basic Auth for plain GUI credentials just like real OPNsense.
		c, err := r.Cookie("PHPSESSID")
		if err != nil || c.Value != "authed-sid-123" {
			http.Error(w, `{"status":401,"message":"Authentication Failed"}`, http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"rows": []map[string]any{
			{"type": "peer", "public-key": "PUB_ADMIN", "name": "oficina-central",
				"allowed-ips": "10.20.0.2/32", "endpoint": "190.1.2.3:51820",
				"latest-handshake": time.Now().Add(-30 * time.Second).Unix(),
				"transfer-rx":      8192, "transfer-tx": 1024, "peer-status": "online"},
		}})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	driver, err := New(Config{Kind: KindOPNsense, BaseURL: server.URL, Username: "root", Password: "adminpass"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatalf("first fetch failed: %v", err)
	}
	if got.Online != 1 || len(got.Peers) != 1 || got.Peers[0].Name != "oficina-central" {
		t.Fatalf("unexpected snapshot: %+v", got)
	}
	// Second poll reuses the cached PHPSESSID.
	if _, err := driver.Fetch(context.Background()); err != nil {
		t.Fatalf("second fetch failed: %v", err)
	}
	if logins != 1 {
		t.Fatalf("expected 1 web login, got %d", logins)
	}

	// Wrong password must NOT reuse the cached session for root.
	badDriver, _ := New(Config{Kind: KindOPNsense, BaseURL: server.URL, Username: "root", Password: "wrong"})
	if _, err := badDriver.Fetch(context.Background()); err == nil {
		t.Fatal("wrong password must fail instead of hitting cached session")
	}
}

// TestMikroTikRouterOS7DurationAndEndpoint covers RouterOS 7's relative
// last-handshake durations ("45s", "1m20s", "2h5m", "never") and active
// current-endpoint-address/port fields.
func TestMikroTikRouterOS7DurationAndEndpoint(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{".id": "*1", "public-key": "K1", "comment": "juan",
				"allowed-address":          "10.8.0.2/32",
				"current-endpoint-address": "181.10.20.30",
				"current-endpoint-port":    "51820",
				"last-handshake":           "1m20s",
				"rx":                       "5000", "tx": "1000", "disabled": "false"},
			{".id": "*2", "public-key": "K2", "comment": "maria",
				"allowed-address": "10.8.0.3/32",
				"last-handshake":  "2h15m3s",
				"rx":              "100", "tx": "200", "disabled": "false"},
			{".id": "*3", "public-key": "K3", "comment": "nunca",
				"allowed-address": "10.8.0.4/32",
				"last-handshake":  "never",
				"disabled":        "false"},
		})
	}))
	defer server.Close()

	driver, err := New(Config{Kind: KindMikroTik, BaseURL: server.URL, Username: "admin", Password: "pw"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.Online != 1 || len(got.Peers) != 3 {
		t.Fatalf("online=%d peers=%d", got.Online, len(got.Peers))
	}
	if got.Peers[0].Endpoint != "181.10.20.30:51820" || !got.Peers[0].Online || got.Peers[0].LastHandshake.IsZero() {
		t.Fatalf("peer0=%+v", got.Peers[0])
	}
	if got.Peers[1].Online || got.Peers[1].LastHandshake.IsZero() {
		t.Fatalf("peer1 should be offline with parsed timestamp: %+v", got.Peers[1])
	}
	if got.Peers[2].Online || !got.Peers[2].LastHandshake.IsZero() {
		t.Fatalf("peer2 should have zero handshake: %+v", got.Peers[2])
	}
}

// TestNetLoomWrongPasswordDoesNotReuseCache ensures credential changes cannot
// hit a cached cookie belonging to an earlier password.
func TestNetLoomWrongPasswordDoesNotReuseCache(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		var creds map[string]string
		_ = json.NewDecoder(r.Body).Decode(&creds)
		if creds["password"] != "good-pass" {
			http.Error(w, "invalid credentials", http.StatusUnauthorized)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "netloom_token", Value: "tok-ok"})
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "tok-ok"})
	})
	mux.HandleFunc("/api/dashboard/peers-status", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{})
	})
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{})
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	good, _ := New(Config{Kind: KindNetLoom, BaseURL: server.URL, Username: "admin", Password: "good-pass"})
	if _, err := good.Fetch(context.Background()); err != nil {
		t.Fatal(err)
	}
	bad, _ := New(Config{Kind: KindNetLoom, BaseURL: server.URL, Username: "admin", Password: "wrong-pass"})
	if _, err := bad.Fetch(context.Background()); err == nil {
		t.Fatal("wrong password must not reuse cached token")
	}
}

// TestClassifyError checks the actionable error codes returned to the UI.
func TestClassifyError(t *testing.T) {
	if code, hint := ClassifyError(KindMikroTik, &APIError{Status: 401, Message: "unauthorized"}); code != ErrCodeAuth || hint == "" {
		t.Fatalf("expected auth_error, got %q %q", code, hint)
	}
	if code, hint := ClassifyError(KindOPNsense, &APIError{Message: "x509: certificate signed by unknown authority"}); code != ErrCodeTLS || hint == "" {
		t.Fatalf("expected tls_error, got %q %q", code, hint)
	}
	if code, hint := ClassifyError(KindOPNsense, &APIError{Status: 404, Message: "not found"}); code != ErrCodeNotFound || hint == "" {
		t.Fatalf("expected not_found, got %q %q", code, hint)
	}
	if code, hint := ClassifyError(KindMikroTik, &APIError{Message: "dial tcp 192.168.88.1:443: connect: connection refused"}); code != ErrCodeUnreachable || hint == "" {
		t.Fatalf("expected unreachable, got %q %q", code, hint)
	}
	if code, hint := ClassifyError(KindNetBird, &APIError{Status: 400, Message: `{"error":"unsupported_grant_type"}`}); code != ErrCodeAuth || !strings.Contains(hint, "Token de acceso") {
		t.Fatalf("expected self-hosted netbird token hint, got %q %q", code, hint)
	}
}

// TestNetBirdPasswordAutoDiscoversFromBaseURL verifies that self-hosted
// NetBird password login works with just BaseURL + user + password (no TokenURL).
func TestNetBirdPasswordAutoDiscoversFromBaseURL(t *testing.T) {
	var server *httptest.Server
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":         server.URL,
			"token_endpoint": server.URL + "/oauth2/token",
		})
	})
	mux.HandleFunc("/oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil ||
			r.Form.Get("grant_type") != "password" ||
			r.Form.Get("username") != "admin@local" ||
			r.Form.Get("password") != "secret123" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "jwt-auto", "expires_in": 300,
		})
	})
	mux.HandleFunc("/api/peers", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer jwt-auto" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": "p1", "hostname": "pc-admin", "connected": true},
		})
	})
	mux.HandleFunc("/api/users", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{})
	})
	server = httptest.NewServer(mux)
	defer server.Close()

	driver, err := New(Config{
		Kind: KindNetBird, BaseURL: server.URL, AuthMode: AuthModePassword,
		Username: "admin@local", Password: "secret123",
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := driver.Fetch(context.Background())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got.Online != 1 {
		t.Fatalf("online=%d", got.Online)
	}
}

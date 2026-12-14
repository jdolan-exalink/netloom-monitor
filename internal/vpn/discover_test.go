package vpn

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestDiscoverFromIssuer walks the OpenID discovery document the way the
// wizard does when an operator pastes only the issuer.
func TestDiscoverFromIssuer(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/realms/netbird/.well-known/openid-configuration" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":         "https://sso.example.com/realms/netbird",
			"token_endpoint": "https://sso.example.com/realms/netbird/protocol/openid-connect/token",
		})
	}))
	defer server.Close()

	issuer, token, err := Discover(context.Background(), server.URL+"/realms/netbird", false)
	if err != nil {
		t.Fatal(err)
	}
	if issuer != "https://sso.example.com/realms/netbird" {
		t.Fatalf("issuer=%q", issuer)
	}
	if !strings.HasSuffix(token, "/protocol/openid-connect/token") {
		t.Fatalf("token endpoint=%q", token)
	}
}

// TestDiscoverAcceptsAnyShape makes sure pasting the well-known URL or the
// token endpoint itself never breaks the button.
func TestDiscoverAcceptsAnyShape(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/.well-known/openid-configuration") {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer":         "https://auth.example.com",
				"token_endpoint": "https://auth.example.com/oauth/token",
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	// The well-known document URL directly.
	_, token, err := Discover(context.Background(),
		server.URL+"/.well-known/openid-configuration", false)
	if err != nil {
		t.Fatal(err)
	}
	if token != "https://auth.example.com/oauth/token" {
		t.Fatalf("token=%q", token)
	}

	// The token endpoint already: passed through untouched.
	_, token, err = Discover(context.Background(), "https://idp.local/oauth/token", false)
	if err != nil {
		t.Fatal(err)
	}
	if token != "https://idp.local/oauth/token" {
		t.Fatalf("token=%q", token)
	}
}

// TestDiscoverFailureIsExplicit covers an issuer that does not speak OIDC.
func TestDiscoverFailureIsExplicit(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer server.Close()

	if _, _, err := Discover(context.Background(), server.URL, false); err == nil {
		t.Fatal("a provider without discovery metadata must fail")
	}
	if _, _, err := Discover(context.Background(), "  ", false); err == nil {
		t.Fatal("an empty issuer must fail")
	}
}

// TestDiscoverFromNetBirdAutoDetectsEmbeddedIdP checks that a self-hosted
// NetBird URL with an embedded Dex (/oauth2/.well-known/openid-configuration)
// resolves its token endpoint without asking the operator for an IdP URL.
func TestDiscoverFromNetBirdAutoDetectsEmbeddedIdP(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/oauth2/.well-known/openid-configuration" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer":         "https://vpn.local/oauth2",
				"token_endpoint": "https://vpn.local/oauth2/token",
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	endpoint, _, err := DiscoverFromNetBird(context.Background(), server.URL, false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if endpoint != "https://vpn.local/oauth2/token" {
		t.Fatalf("endpoint=%q", endpoint)
	}
}

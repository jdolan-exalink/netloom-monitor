package vpn

import (
	"context"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Discover resolves the OpenID metadata of an identity provider so the
// connection form can fill the token endpoint by itself.
//
// `input` accepts any of the shapes an operator is likely to paste: the
// issuer (https://sso.example.com/realms/netbird), the well-known document
// URL, or the token endpoint directly. It returns the issuer and the token
// endpoint.
func Discover(ctx context.Context, input string, verifyTLS bool) (issuer, tokenEndpoint string, err error) {
	raw := strings.TrimSpace(strings.TrimRight(strings.TrimSpace(input), "/"))
	if raw == "" {
		return "", "", &APIError{Message: "issuer is required"}
	}
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		raw = "https://" + raw
	}

	// Already the token endpoint: nothing to discover.
	if looksLikeTokenEndpoint(raw) {
		return raw, raw, nil
	}

	document := raw
	if !strings.Contains(raw, "/.well-known/") {
		document = raw + "/.well-known/openid-configuration"
	}

	client := httpClient(verifyTLS, 10*time.Second)
	var metadata struct {
		Issuer        string `json:"issuer"`
		TokenEndpoint string `json:"token_endpoint"`
	}
	if err := doJSON(ctx, client, http.MethodGet, document, nil, nil, &metadata); err != nil {
		return "", "", err
	}
	if metadata.TokenEndpoint == "" {
		return "", "", &APIError{Message: "the provider did not advertise a token endpoint"}
	}
	if metadata.Issuer == "" {
		metadata.Issuer = raw
	}
	return metadata.Issuer, metadata.TokenEndpoint, nil
}

var (
	authAuthorityRE = regexp.MustCompile(`(?i)AUTH_AUTHORITY["']?\s*[:=]\s*["'](https?://[^"'\\]+)["']`)
	authClientIDRE  = regexp.MustCompile(`(?i)AUTH_CLIENT_ID["']?\s*[:=]\s*["']([^"'\\]+)["']`)
)

// DiscoverFromNetBird automatically locates the OIDC token endpoint (and
// optional client_id) of a self-hosted NetBird instance directly from its
// base URL, so operators don't have to hunt down IdP URLs by hand.
func DiscoverFromNetBird(ctx context.Context, baseURL string, verifyTLS bool) (tokenEndpoint, clientID string, err error) {
	base := strings.TrimSpace(strings.TrimRight(baseURL, "/"))
	if base == "" {
		return "", "", &APIError{Message: "netbird url is required"}
	}
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "https://" + base
	}

	// 1) Embedded Dex / same-domain Zitadel: /.well-known/openid-configuration
	//    or /oauth2/.well-known/openid-configuration.
	for _, candidate := range []string{base, base + "/oauth2"} {
		if _, endpoint, dErr := Discover(ctx, candidate, verifyTLS); dErr == nil && endpoint != "" {
			return endpoint, "", nil
		}
	}

	// 2) External IdP configured on the NetBird dashboard: inspect the root
	//    HTML/config for AUTH_AUTHORITY / AUTH_CLIENT_ID.
	client := httpClient(verifyTLS, 8*time.Second)
	req, reqErr := http.NewRequestWithContext(ctx, http.MethodGet, base+"/", nil)
	if reqErr == nil {
		if resp, doErr := client.Do(req); doErr == nil {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
			_ = resp.Body.Close()
			text := string(body)
			if m := authClientIDRE.FindStringSubmatch(text); len(m) >= 2 {
				clientID = strings.TrimSpace(m[1])
			}
			if m := authAuthorityRE.FindStringSubmatch(text); len(m) >= 2 {
				authority := strings.TrimSpace(m[1])
				if _, endpoint, dErr := Discover(ctx, authority, verifyTLS); dErr == nil && endpoint != "" {
					return endpoint, clientID, nil
				}
			}
		}
	}

	return "", "", &APIError{
		Message: "netbird_password_grant_unavailable: could not auto-detect an OIDC password login endpoint on " + base,
	}
}

// looksLikeTokenEndpoint recognises the well known token endpoint shapes
// (Keycloak, Auth0, Okta, Authentik, Zitadel, Dex).
func looksLikeTokenEndpoint(value string) bool {
	lower := strings.ToLower(value)
	for _, suffix := range []string{
		"/protocol/openid-connect/token",
		"/oauth/v2/token",
		"/oauth/token",
		"/connect/token",
		"/oauth2/token",
		"/token",
	} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}

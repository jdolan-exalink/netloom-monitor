package vpn

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// netBirdDriver reads a NetBird management API (cloud or self-hosted).
//
// The peers endpoint always answers who is online and when they were last
// seen. Byte counters per user only exist on accounts that expose the
// network-traffic events endpoint (cloud, experimental): when it is not
// available the driver reports HasTraffic=false instead of inventing zeros.
type netBirdDriver struct {
	cfg Config
}

func (d *netBirdDriver) Kind() string { return KindNetBird }

func (d *netBirdDriver) Fetch(ctx context.Context) (Snapshot, error) {
	base, err := NormalizeBaseURL(KindNetBird, d.cfg.BaseURL)
	if err != nil {
		return Snapshot{}, err
	}
	headers, err := d.authHeaders(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	client := httpClient(d.cfg.VerifyTLS, 15*time.Second)

	var rawPeers []netBirdPeer
	if err := doJSON(ctx, client, http.MethodGet, base+"/api/peers", headers, nil, &rawPeers); err != nil {
		return Snapshot{}, err
	}

	// User directory is optional: without it peers still show up, only the
	// "user" column stays empty.
	userByID := map[string]string{}
	var rawUsers []netBirdUser
	if err := doJSON(ctx, client, http.MethodGet, base+"/api/users", headers, nil, &rawUsers); err == nil {
		for _, user := range rawUsers {
			if user.ID != "" {
				userByID[user.ID] = user.Email
			}
		}
	}

	snapshot := Snapshot{
		Peers:      make([]Peer, 0, len(rawPeers)),
		Cumulative: false,
		FetchedAt:  time.Now().UTC(),
	}
	byID := map[string]*Peer{}
	byUser := map[string]*Peer{}
	for _, raw := range rawPeers {
		peer := Peer{
			ID:       raw.ID,
			Name:     firstNonEmpty(raw.Hostname, raw.Name, raw.DNSLabel),
			User:     userByID[raw.UserID],
			IP:       raw.IP,
			Endpoint: raw.ConnectionIP,
			OS:       raw.OS,
			Online:   raw.Connected,
		}
		if raw.LastSeen != nil {
			peer.LastHandshake = raw.LastSeen.UTC()
		}
		if raw.Connected && raw.LastLogin != nil && !raw.LastLogin.IsZero() && raw.LastLogin.Year() >= 2000 {
			t := raw.LastLogin.UTC()
			peer.ConnectedSince = &t
		}
		snapshot.Peers = append(snapshot.Peers, peer)
		byID[raw.ID] = &snapshot.Peers[len(snapshot.Peers)-1]
		if peer.User != "" {
			if _, taken := byUser[peer.User]; !taken {
				byUser[peer.User] = byID[raw.ID]
			}
		}
		if peer.Online {
			snapshot.Online++
		}
	}

	// Best effort: cloud-only endpoint, ignored when the instance rejects it.
	if err := d.fetchTraffic(ctx, client, base, headers, byID, byUser); err == nil {
		snapshot.HasTraffic = true
		for i := range snapshot.Peers {
			snapshot.Peers[i].HasTraffic = true
		}
	}
	return snapshot, nil
}

// fetchTraffic folds the traffic events of the polled window into the peers.
// Events are keyed by the reporting peer; events without one fall back to
// the user they belong to.
func (d *netBirdDriver) fetchTraffic(ctx context.Context, client *http.Client, base string, headers map[string]string, byID, byUser map[string]*Peer) error {
	since := d.cfg.Since
	if since.IsZero() {
		since = time.Now().Add(-5 * time.Minute)
	}
	query := url.Values{}
	query.Set("start_date", since.UTC().Format(time.RFC3339))
	query.Set("end_date", time.Now().UTC().Format(time.RFC3339))
	query.Set("page_size", "1000")

	var payload struct {
		Data []struct {
			ReporterID string `json:"reporter_id"`
			RxBytes    int64  `json:"rx_bytes"`
			TxBytes    int64  `json:"tx_bytes"`
			User       struct {
				ID    string `json:"id"`
				Email string `json:"email"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := doJSON(ctx, client, http.MethodGet, base+"/api/events/network-traffic?"+query.Encode(), headers, nil, &payload); err != nil {
		return err
	}
	for _, event := range payload.Data {
		peer := byID[event.ReporterID]
		if peer == nil && event.User.ID != "" {
			peer = byUser[event.User.Email]
		}
		if peer == nil {
			continue
		}
		peer.RXBytes += event.RxBytes
		peer.TXBytes += event.TxBytes
	}
	return nil
}

// authHeaders builds the Authorization header of the configured mode. The
// OAuth2 paths exchange credentials for a JWT and cache it until it expires:
// the poller hits the API every minute and IdP endpoints are rate limited.
func (d *netBirdDriver) authHeaders(ctx context.Context) (map[string]string, error) {
	mode := strings.ToLower(strings.TrimSpace(d.cfg.AuthMode))
	if mode == "" && strings.TrimSpace(d.cfg.ClientID) != "" {
		mode = AuthModeOAuth
	}
	switch mode {
	case AuthModeOAuth:
		token, err := d.clientCredentialsGrant(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]string{"Authorization": "Bearer " + token}, nil
	case AuthModePassword:
		token, err := d.passwordGrant(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]string{"Authorization": "Bearer " + token}, nil
	default:
		token := strings.TrimSpace(d.cfg.APIKey)
		if token == "" {
			token = d.cfg.Password
		}
		if token == "" {
			return nil, &APIError{Message: "netbird api token is required"}
		}
		return map[string]string{"Authorization": "Token " + token}, nil
	}
}

// netBirdTokens caches OAuth sessions per token endpoint + credential hash.
var netBirdTokens sessionCache

// clientCredentialsGrant talks to the identity provider with the
// client_id/client_secret pair (Keycloak, Auth0, Okta, ...).
func (d *netBirdDriver) clientCredentialsGrant(ctx context.Context) (string, error) {
	tokenURL, err := d.requireTokenURL(ctx)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(d.cfg.ClientID) == "" {
		return "", &APIError{Message: "netbird client id is required for oauth"}
	}
	cacheKey := secretFingerprint("nb-cc", tokenURL, d.cfg.ClientID, d.cfg.ClientSecret)
	return d.grant(ctx, tokenURL, cacheKey, func(form url.Values) {
		form.Set("grant_type", "client_credentials")
		form.Set("client_id", d.cfg.ClientID)
		form.Set("client_secret", d.cfg.ClientSecret)
	})
}

// passwordGrant replays the dashboard's own user and password against the
// identity provider (resource-owner password grant). When TokenURL is omitted,
// the driver auto-discovers the embedded or configured IdP from BaseURL.
func (d *netBirdDriver) passwordGrant(ctx context.Context) (string, error) {
	if strings.TrimSpace(d.cfg.Username) == "" || strings.TrimSpace(d.cfg.Password) == "" {
		return "", &APIError{Message: "netbird user and password are required"}
	}
	tokenURL := ""
	clientID := strings.TrimSpace(d.cfg.ClientID)
	if strings.TrimSpace(d.cfg.TokenURL) != "" {
		resolved, err := d.requireTokenURL(ctx)
		if err != nil {
			return "", err
		}
		tokenURL = resolved
	} else {
		base, err := NormalizeBaseURL(KindNetBird, d.cfg.BaseURL)
		if err != nil {
			return "", err
		}
		resolved, discoveredClientID, err := DiscoverFromNetBird(ctx, base, d.cfg.VerifyTLS)
		if err != nil {
			return "", err
		}
		tokenURL = resolved
		if clientID == "" {
			clientID = discoveredClientID
		}
	}
	cacheKey := secretFingerprint("nb-pw", tokenURL, d.cfg.Username, d.cfg.Password, clientID, d.cfg.ClientSecret)
	return d.grant(ctx, tokenURL, cacheKey, func(form url.Values) {
		form.Set("grant_type", "password")
		form.Set("username", d.cfg.Username)
		form.Set("password", d.cfg.Password)
		if clientID != "" {
			form.Set("client_id", clientID)
		}
		if d.cfg.ClientSecret != "" {
			form.Set("client_secret", d.cfg.ClientSecret)
		}
	})
}

// netBirdTokenURLs caches resolved token endpoints per issuer so the poller
// does not repeat OpenID discovery on every tick.
var netBirdTokenURLs sync.Map

// requireTokenURL accepts either the token endpoint itself or anything that
// identifies the provider (issuer, well-known URL): in the second case the
// endpoint is resolved automatically, so pasting the issuer is enough.
func (d *netBirdDriver) requireTokenURL(ctx context.Context) (string, error) {
	raw := strings.TrimSpace(d.cfg.TokenURL)
	if raw == "" {
		return "", &APIError{Message: "netbird token url is required"}
	}
	if looksLikeTokenEndpoint(raw) {
		return raw, nil
	}
	if cached, ok := netBirdTokenURLs.Load(raw); ok {
		if endpoint, ok := cached.(string); ok && endpoint != "" {
			return endpoint, nil
		}
	}
	_, endpoint, err := Discover(ctx, raw, d.cfg.VerifyTLS)
	if err != nil {
		return "", &APIError{Message: fmt.Sprintf(
			"could not resolve the token endpoint from %q (%v) — paste your IdP issuer (Keycloak/Authentik) or the token URL itself",
			raw, err)}
	}
	netBirdTokenURLs.Store(raw, endpoint)
	return endpoint, nil
}

// grant performs one token request, reusing the cached session while it is
// still valid.
func (d *netBirdDriver) grant(ctx context.Context, tokenURL, cacheKey string, fill func(url.Values)) (string, error) {
	if token, ok := netBirdTokens.get(cacheKey); ok {
		return token, nil
	}

	form := url.Values{}
	fill(form)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := httpClient(d.cfg.VerifyTLS, 10*time.Second).Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", &APIError{Status: resp.StatusCode, Message: truncate(string(payload), 300)}
	}
	var token struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(payload, &token); err != nil {
		return "", err
	}
	if token.AccessToken == "" {
		return "", &APIError{Message: "identity provider returned no access_token"}
	}
	// Refresh a minute early so a poll never rides an expired token.
	lifetime := time.Duration(token.ExpiresIn) * time.Second
	if lifetime <= 0 {
		lifetime = time.Hour
	}
	ttl := lifetime / 2
	if lifetime > 2*time.Minute {
		ttl = lifetime - time.Minute
	}
	netBirdTokens.set(cacheKey, token.AccessToken, ttl)
	return token.AccessToken, nil
}

type netBirdPeer struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	Hostname     string     `json:"hostname"`
	DNSLabel     string     `json:"dns_label"`
	IP           string     `json:"ip"`
	ConnectionIP string     `json:"connection_ip"`
	OS           string     `json:"os"`
	Connected    bool       `json:"connected"`
	UserID       string     `json:"user_id"`
	LastSeen     *time.Time `json:"last_seen"`
	LastLogin    *time.Time `json:"last_login"`
}

type netBirdUser struct {
	ID    string `json:"id"`
	Email string `json:"email"`
	Name  string `json:"name"`
}

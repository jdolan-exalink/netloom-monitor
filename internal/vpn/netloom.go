package vpn

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// netLoomDriver reads a NetLoom 2.0 control plane (FastAPI + WireGuard).
//
// Authentication is cookie based (httpOnly netloom_token) and the login
// endpoint is rate limited to ten attempts per minute, so tokens are cached
// in memory keyed by a hash of URL + credentials and refreshed on 401.
type netLoomDriver struct {
	cfg Config
}

func (d *netLoomDriver) Kind() string { return KindNetLoom }

var netLoomTokens sessionCache

func (d *netLoomDriver) Fetch(ctx context.Context) (Snapshot, error) {
	base, err := NormalizeBaseURL(KindNetLoom, d.cfg.BaseURL)
	if err != nil {
		return Snapshot{}, err
	}
	if strings.TrimSpace(d.cfg.Username) == "" || strings.TrimSpace(d.cfg.Password) == "" {
		return Snapshot{}, &APIError{Message: "netloom user and password are required"}
	}
	client := httpClient(d.cfg.VerifyTLS, 15*time.Second)

	var status []netLoomPeerStatus
	token, err := d.token(ctx, client, base, false)
	if err != nil {
		return Snapshot{}, err
	}
	if err := doJSON(ctx, client, http.MethodGet, base+"/api/dashboard/peers-status", cookieHeaders(token), nil, &status); err != nil {
		// Re-authenticate once when a cached session expires on the server.
		if apiErr, ok := err.(*APIError); ok && apiErr.Status == http.StatusUnauthorized {
			token, err = d.token(ctx, client, base, true)
			if err != nil {
				return Snapshot{}, err
			}
			if err := doJSON(ctx, client, http.MethodGet, base+"/api/dashboard/peers-status", cookieHeaders(token), nil, &status); err != nil {
				return Snapshot{}, err
			}
		} else {
			return Snapshot{}, err
		}
	}

	// Owner names live in the peers endpoint; it is optional metadata.
	ownerByID := map[int]string{}
	var rawPeers []netLoomPeer
	if err := doJSON(ctx, client, http.MethodGet, base+"/api/peers", cookieHeaders(token), nil, &rawPeers); err == nil {
		for _, peer := range rawPeers {
			ownerByID[peer.ID] = peer.Owner
		}
	}

	snapshot := Snapshot{
		Peers:      make([]Peer, 0, len(status)),
		Cumulative: true,
		FetchedAt:  time.Now().UTC(),
	}
	for _, item := range status {
		peer := Peer{
			ID:       strconv.Itoa(item.ID),
			Name:     firstNonEmpty(item.Name, strconv.Itoa(item.ID)),
			User:     ownerByID[item.ID],
			IP:       item.AssignedIP,
			Endpoint: item.Endpoint,
			OS:       item.OS,
			Online:   item.IsOnline && item.IsEnabled,
			RXBytes:  item.RXBytes,
			TXBytes:  item.TXBytes,
			// NetLoom always reports counters from `wg show`.
			HasTraffic: true,
		}
		if item.LastHandshake > 0 {
			peer.LastHandshake = time.Unix(item.LastHandshake, 0).UTC()
		}
		snapshot.Peers = append(snapshot.Peers, peer)
		if peer.Online {
			snapshot.Online++
		}
	}
	snapshot.HasTraffic = true
	return snapshot, nil
}

// token returns a cached session cookie, logging in when needed.
func (d *netLoomDriver) token(ctx context.Context, client *http.Client, base string, force bool) (string, error) {
	key := secretFingerprint("netloom", base, d.cfg.Username, d.cfg.Password)
	if !force {
		if cached, ok := netLoomTokens.get(key); ok {
			return cached, nil
		}
	}
	value, err := d.login(ctx, client, base)
	if err != nil {
		netLoomTokens.delete(key)
		return "", err
	}
	netLoomTokens.set(key, value, 15*time.Minute)
	return value, nil
}

// login performs POST /api/auth/login and keeps the httpOnly session cookie.
func (d *netLoomDriver) login(ctx context.Context, client *http.Client, base string) (string, error) {
	body, err := json.Marshal(map[string]string{
		"username": d.cfg.Username,
		"password": d.cfg.Password,
	})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/auth/login", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", &APIError{Status: resp.StatusCode, Message: truncate(string(payload), 300)}
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name == "netloom_token" && cookie.Value != "" {
			return cookie.Value, nil
		}
	}
	var tokens struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal(payload, &tokens); err != nil || tokens.AccessToken == "" {
		return "", &APIError{Message: "netloom login returned no session token"}
	}
	return tokens.AccessToken, nil
}

func cookieHeaders(token string) map[string]string {
	return map[string]string{"Cookie": "netloom_token=" + token}
}

type netLoomPeerStatus struct {
	ID            int    `json:"id"`
	Name          string `json:"name"`
	PeerType      string `json:"peer_type"`
	AssignedIP    string `json:"assigned_ip"`
	IsEnabled     bool   `json:"is_enabled"`
	IsOnline      bool   `json:"is_online"`
	Endpoint      string `json:"endpoint"`
	LastHandshake int64  `json:"last_handshake"`
	RXBytes       int64  `json:"rx_bytes"`
	TXBytes       int64  `json:"tx_bytes"`
	OS            string `json:"os"`
}

type netLoomPeer struct {
	ID    int    `json:"id"`
	Name  string `json:"name"`
	Owner string `json:"owner"`
}

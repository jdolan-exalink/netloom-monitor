package vpn

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// opnsenseDriver reads the WireGuard plugin of an OPNsense firewall through
// /api/wireguard/service/show?type=peer.
//
// Operators can enter EITHER:
//   - An admin GUI username and password (e.g. root + password), authenticated
//     transparently via an OPNsense web session cookie (PHPSESSID), OR
//   - An OPNsense API key and API secret, authenticated via HTTP Basic Auth.
type opnsenseDriver struct {
	cfg Config
}

func (d *opnsenseDriver) Kind() string { return KindOPNsense }

var opnsenseSessions sessionCache

func (d *opnsenseDriver) credentials() (user, secret string) {
	if strings.TrimSpace(d.cfg.APIKey) != "" || strings.TrimSpace(d.cfg.APISecret) != "" {
		return strings.TrimSpace(d.cfg.APIKey), d.cfg.APISecret
	}
	return strings.TrimSpace(d.cfg.Username), d.cfg.Password
}

func (d *opnsenseDriver) Fetch(ctx context.Context) (Snapshot, error) {
	base, err := NormalizeBaseURL(KindOPNsense, d.cfg.BaseURL)
	if err != nil {
		return Snapshot{}, err
	}
	user, pass := d.credentials()
	if user == "" || strings.TrimSpace(pass) == "" {
		return Snapshot{}, &APIError{Message: "opnsense user/password or api key/secret are required"}
	}
	client := httpClient(d.cfg.VerifyTLS, 15*time.Second)

	payload, err := d.fetchRawPeers(ctx, client, base, user, pass)
	if err != nil {
		return Snapshot{}, err
	}
	rows, err := wgRows(payload)
	if err != nil {
		return Snapshot{}, err
	}

	now := time.Now().UTC()
	snapshot := Snapshot{
		Peers:      make([]Peer, 0, len(rows)),
		Cumulative: true,
		HasTraffic: true,
		FetchedAt:  now,
	}
	for _, row := range rows {
		if kind := fieldString(row, "type"); kind != "" && kind != "peer" {
			continue
		}
		publicKey := fieldString(row, "public-key", "public_key")
		if publicKey == "" {
			continue
		}
		peer := Peer{
			ID:         publicKey,
			Name:       fieldString(row, "name"),
			IP:         firstHost(fieldString(row, "allowed-ips", "allowed_ips")),
			Endpoint:   fieldString(row, "endpoint"),
			RXBytes:    fieldInt64(row, "transfer-rx", "transfer_rx"),
			TXBytes:    fieldInt64(row, "transfer-tx", "transfer_tx"),
			HasTraffic: true,
		}
		if peer.Name == "" {
			peer.Name = peer.IP
		}
		if handshake := parseEpoch(fieldRaw(row, "latest-handshake", "latest_handshake")); !handshake.IsZero() {
			peer.LastHandshake = handshake
		}
		switch fieldString(row, "peer-status", "peer_status") {
		case "online":
			peer.Online = true
		case "stale":
			peer.Online = !peer.LastHandshake.IsZero() && now.Sub(peer.LastHandshake) <= staleHandshake
		}
		snapshot.Peers = append(snapshot.Peers, peer)
		if peer.Online {
			snapshot.Online++
		}
	}
	return snapshot, nil
}

// fetchRawPeers tries a cached GUI session first when present, otherwise tries
// Basic Auth (API key/secret) and automatically falls back to OPNsense admin
// web login (username/password) on 401/403.
func (d *opnsenseDriver) fetchRawPeers(ctx context.Context, client *http.Client, base, user, pass string) (json.RawMessage, error) {
	endpoint := base + "/api/wireguard/service/show?type=peer"
	cacheKey := secretFingerprint("opnsense", base, user, pass)

	if sid, ok := opnsenseSessions.get(cacheKey); ok {
		var payload json.RawMessage
		err := doJSON(ctx, client, http.MethodGet, endpoint, map[string]string{"Cookie": "PHPSESSID=" + sid}, nil, &payload)
		if err == nil {
			return payload, nil
		}
		if status := httpStatusOf(err); status != http.StatusUnauthorized && status != http.StatusForbidden {
			return nil, err
		}
		opnsenseSessions.delete(cacheKey)
		sid, loginErr := d.webLogin(ctx, base, user, pass)
		if loginErr != nil {
			return nil, loginErr
		}
		opnsenseSessions.set(cacheKey, sid, 15*time.Minute)
		if err := doJSON(ctx, client, http.MethodGet, endpoint, map[string]string{"Cookie": "PHPSESSID=" + sid}, nil, &payload); err != nil {
			return nil, err
		}
		return payload, nil
	}

	basicHeaders := map[string]string{
		"Authorization": "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass)),
	}
	var payload json.RawMessage
	err := doJSON(ctx, client, http.MethodGet, endpoint, basicHeaders, nil, &payload)
	if err == nil {
		return payload, nil
	}
	if status := httpStatusOf(err); status != http.StatusUnauthorized && status != http.StatusForbidden {
		return nil, err
	}

	// Basic Auth was rejected: try OPNsense admin web login (root/admin + password).
	sid, loginErr := d.webLogin(ctx, base, user, pass)
	if loginErr != nil {
		return nil, err
	}
	opnsenseSessions.set(cacheKey, sid, 15*time.Minute)
	if err := doJSON(ctx, client, http.MethodGet, endpoint, map[string]string{"Cookie": "PHPSESSID=" + sid}, nil, &payload); err != nil {
		opnsenseSessions.delete(cacheKey)
		return nil, err
	}
	return payload, nil
}

// webLogin performs the standard OPNsense GUI login (GET / for CSRF token +
// PHPSESSID, then POST / with usernamefld & passwordfld) and returns the
// authenticated PHPSESSID cookie value.
func (d *opnsenseDriver) webLogin(ctx context.Context, base, user, pass string) (string, error) {
	noRedirect := httpClient(d.cfg.VerifyTLS, 15*time.Second)
	noRedirect.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/", nil)
	if err != nil {
		return "", err
	}
	resp, err := noRedirect.Do(req)
	if err != nil {
		return "", err
	}
	htmlBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	_ = resp.Body.Close()

	sid := cookieValue(resp.Cookies(), "PHPSESSID")
	csrfName, csrfVal := extractHiddenCSRF(string(htmlBytes))
	if csrfName == "" && sid == "" {
		return "", &APIError{Status: http.StatusUnauthorized, Message: "opnsense login page not found"}
	}

	form := url.Values{}
	if csrfName != "" {
		form.Set(csrfName, csrfVal)
	}
	form.Set("usernamefld", user)
	form.Set("passwordfld", pass)
	form.Set("login", "1")

	postReq, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if sid != "" {
		postReq.Header.Set("Cookie", "PHPSESSID="+sid)
	}
	postResp, err := noRedirect.Do(postReq)
	if err != nil {
		return "", err
	}
	postBody, _ := io.ReadAll(io.LimitReader(postResp.Body, 256<<10))
	_ = postResp.Body.Close()

	if updated := cookieValue(postResp.Cookies(), "PHPSESSID"); updated != "" {
		sid = updated
	}
	// Successful OPNsense login responds with a 302 redirect (or 200 without the
	// login form). A 200 that still shows usernamefld means invalid credentials
	// or a TOTP prompt.
	if postResp.StatusCode >= 400 || sid == "" {
		return "", &APIError{Status: http.StatusUnauthorized, Message: "opnsense web login rejected"}
	}
	if postResp.StatusCode == http.StatusOK && strings.Contains(string(postBody), "usernamefld") {
		return "", &APIError{Status: http.StatusUnauthorized, Message: "opnsense web login rejected"}
	}
	return sid, nil
}

func cookieValue(cookies []*http.Cookie, name string) string {
	for _, c := range cookies {
		if c.Name == name && c.Value != "" {
			return c.Value
		}
	}
	return ""
}

var (
	inputTagRE  = regexp.MustCompile(`(?i)<input\b[^>]*>`)
	attrNameRE  = regexp.MustCompile(`(?i)\bname\s*=\s*["']([^"']+)["']`)
	attrValueRE = regexp.MustCompile(`(?i)\bvalue\s*=\s*["']([^"']+)["']`)
	attrTypeRE  = regexp.MustCompile(`(?i)\btype\s*=\s*["']([^"']+)["']`)
)

// extractHiddenCSRF finds the hidden CSRF token input rendered on the OPNsense
// login form (its name is a random per-session token).
func extractHiddenCSRF(html string) (name, value string) {
	for _, tag := range inputTagRE.FindAllString(html, -1) {
		tMatch := attrTypeRE.FindStringSubmatch(tag)
		if len(tMatch) < 2 || !strings.EqualFold(tMatch[1], "hidden") {
			continue
		}
		nMatch := attrNameRE.FindStringSubmatch(tag)
		vMatch := attrValueRE.FindStringSubmatch(tag)
		if len(nMatch) < 2 || len(vMatch) < 2 {
			continue
		}
		if strings.EqualFold(nMatch[1], "login") {
			continue
		}
		return nMatch[1], vMatch[1]
	}
	return "", ""
}

// wgRows accepts the shapes the OPNsense search controller may return: a
// bare array, {"rows":[...]} or {"records":[...]}.
func wgRows(payload json.RawMessage) ([]map[string]any, error) {
	trimmed := strings.TrimSpace(string(payload))
	if strings.HasPrefix(trimmed, "[") {
		var rows []map[string]any
		if err := json.Unmarshal(payload, &rows); err != nil {
			return nil, err
		}
		return rows, nil
	}
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return nil, &APIError{Message: "unexpected opnsense wireguard response"}
	}
	for _, key := range []string{"rows", "records", "items"} {
		raw, ok := envelope[key]
		if !ok {
			continue
		}
		var rows []map[string]any
		if err := json.Unmarshal(raw, &rows); err != nil {
			return nil, err
		}
		return rows, nil
	}
	return nil, &APIError{Message: "unexpected opnsense wireguard response"}
}

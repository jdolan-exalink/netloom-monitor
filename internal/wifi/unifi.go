package wifi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// pollUniFi supports both UniFi OS (UDM / Cloud Key Gen2 / Express: /api/auth/login + /proxy/network/api/s/{site}/...)
// and self-hosted Classic UniFi Network Application (:8443: /api/login + /api/s/{site}/...).
func pollUniFi(ctx context.Context, cfg Config) (*Snapshot, error) {
	client := newHTTPClient(cfg.VerifyTLS, 15*time.Second)
	base := strings.TrimRight(cfg.BaseURL, "/")
	site := strings.TrimSpace(cfg.SiteName)
	if site == "" {
		site = "default"
	}

	prefix := ""
	useAPIKey := strings.TrimSpace(cfg.APIKey) != ""

	if useAPIKey {
		// UniFi Network API key works on UniFi OS (/proxy/network) and Classic (/api).
		if ok, _ := unifiProbe(ctx, client, base+"/proxy/network/api/self/sites", cfg.APIKey); ok {
			prefix = "/proxy/network"
		}
	} else {
		// Try UniFi OS login first, then Classic UniFi Network Server login.
		isUniFiOS, loginErr := unifiLogin(ctx, client, base, cfg.Username, cfg.Password)
		if loginErr != nil {
			return nil, loginErr
		}
		if isUniFiOS {
			prefix = "/proxy/network"
		}
	}

	// Resolve site slug if configured site fails or user typed a friendly site description.
	resolvedSite, err := unifiResolveSite(ctx, client, base+prefix, site, cfg.APIKey)
	if err == nil && resolvedSite != "" {
		site = resolvedSite
	}

	devicesRaw, err := unifiGetList(ctx, client, fmt.Sprintf("%s%s/api/s/%s/stat/device", base, prefix, site), cfg.APIKey)
	if err != nil {
		return nil, fmt.Errorf("unifi devices: %w", err)
	}
	clientsRaw, err := unifiGetList(ctx, client, fmt.Sprintf("%s%s/api/s/%s/stat/sta", base, prefix, site), cfg.APIKey)
	if err != nil {
		return nil, fmt.Errorf("unifi clients: %w", err)
	}

	snap := &Snapshot{
		SiteResolved: site,
		CheckedAt:    time.Now().UTC(),
		APs:          make([]AccessPoint, 0, len(devicesRaw)),
		Clients:      make([]Client, 0, len(clientsRaw)),
	}

	for _, raw := range devicesRaw {
		devType := strings.ToLower(asStr(raw["type"]))
		if devType != "uap" && !strings.HasPrefix(devType, "uap") && !strings.Contains(strings.ToLower(asStr(raw["model"])), "uap") && !strings.Contains(strings.ToLower(asStr(raw["model"])), "u6") && !strings.Contains(strings.ToLower(asStr(raw["model"])), "u7") {
			continue
		}
		ap := AccessPoint{
			MAC:          NormalizeMAC(asStr(raw["mac"])),
			Name:         firstNonEmpty(asStr(raw["name"]), asStr(raw["hostname"]), asStr(raw["ip"]), asStr(raw["mac"])),
			IP:           asStr(raw["ip"]),
			Model:        asStr(raw["model"]),
			Version:      asStr(raw["version"]),
			Online:       asInt(raw["state"]) == 1,
			ClientsCount: asInt(raw["user-num_sta"]) + asInt(raw["guest-num_sta"]),
			RXBytes:      asInt64(raw["rx_bytes"]),
			TXBytes:      asInt64(raw["tx_bytes"]),
			UptimeSec:    asInt64(raw["uptime"]),
		}
		if ap.ClientsCount == 0 {
			ap.ClientsCount = asInt(raw["num_sta"])
		}
		if stats, ok := raw["system-stats"].(map[string]any); ok {
			ap.CPUPct = asFloat(stats["cpu"])
			ap.MemPct = asFloat(stats["mem"])
		}
		if radios, ok := raw["radio_table_stats"].([]any); ok {
			for _, r := range radios {
				rm, ok := r.(map[string]any)
				if !ok {
					continue
				}
				ch := asInt(rm["channel"])
				radio := strings.ToLower(asStr(rm["radio"]))
				if radio == "ng" || (ch >= 1 && ch <= 14) {
					ap.Channel2G = ch
				} else if radio == "na" || ch >= 36 {
					ap.Channel5G = ch
				}
			}
		}
		snap.APs = append(snap.APs, ap)
	}

	for _, raw := range clientsRaw {
		if asBool(raw["is_wired"]) {
			continue
		}
		rssi := asInt(raw["signal"])
		if rssi == 0 {
			rssi = asInt(raw["rssi"])
			if rssi > 0 {
				rssi = rssi - 95 // UniFi sometimes returns SNR in rssi
			}
		}
		rxBytes := asInt64(raw["rx_bytes"])
		txBytes := asInt64(raw["tx_bytes"])
		// UniFi's stat/sta may include rx_bytes-r / tx_bytes-r (bytes/sec over last 30s)
		rxBps := asFloat(raw["rx_bytes-r"]) * 8
		txBps := asFloat(raw["tx_bytes-r"]) * 8

		c := Client{
			MAC:        NormalizeMAC(asStr(raw["mac"])),
			Name:       firstNonEmpty(asStr(raw["name"]), asStr(raw["hostname"]), asStr(raw["ip"]), asStr(raw["mac"])),
			Hostname:   asStr(raw["hostname"]),
			IP:         asStr(raw["ip"]),
			SSID:       asStr(raw["essid"]),
			VLAN:       asInt(raw["vlan"]),
			Band:       unifiBand(asStr(raw["radio"]), asInt(raw["channel"])),
			Channel:    asInt(raw["channel"]),
			RadioProto: unifiProtoLabel(asStr(raw["radio_proto"])),
			RSSI:       rssi,
			APMac:      NormalizeMAC(asStr(raw["ap_mac"])),
			RXBytes:    rxBytes,
			TXBytes:    txBytes,
			RXBps:      rxBps,
			TXBps:      txBps,
			UptimeSec:  asInt64(raw["uptime"]),
			Vendor:     asStr(raw["oui"]),
			IsGuest:    asBool(raw["is_guest"]),
			Online:     true,
		}
		snap.Clients = append(snap.Clients, c)
	}

	finalizeSnapshot(snap)
	return snap, nil
}

func unifiProbe(ctx context.Context, client *http.Client, endpoint, apiKey string) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return false, err
	}
	if apiKey != "" {
		req.Header.Set("X-API-KEY", apiKey)
	}
	resp, err := client.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode == http.StatusOK, nil
}

func unifiLogin(ctx context.Context, client *http.Client, base, username, password string) (bool, error) {
	payload, _ := json.Marshal(map[string]any{
		"username": username,
		"password": password,
		"remember": true,
	})

	// 1) Try Classic UniFi Network Server (/api/login) first when port is 8443,
	// otherwise try UniFi OS (/api/auth/login) first.
	tryClassicFirst := strings.Contains(base, ":8443")
	attempts := []struct {
		path    string
		unifiOS bool
	}{
		{"/api/auth/login", true},
		{"/api/login", false},
	}
	if tryClassicFirst {
		attempts[0], attempts[1] = attempts[1], attempts[0]
	}

	var lastErr error
	for _, att := range attempts {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+att.path, bytes.NewReader(payload))
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return att.unifiOS, nil
		}
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			lastErr = fmt.Errorf("credenciales inválidas en UniFi (HTTP %d)", resp.StatusCode)
			// Only keep trying the alternate endpoint on 404/405; 401 on /api/auth/login
			// could also happen if the endpoint doesn't exist on classic, so allow fallback.
			continue
		}
		lastErr = fmt.Errorf("UniFi login HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no se pudo iniciar sesión en el controlador UniFi")
	}
	return false, lastErr
}

func unifiResolveSite(ctx context.Context, client *http.Client, basePrefix, wanted, apiKey string) (string, error) {
	sites, err := unifiGetList(ctx, client, basePrefix+"/api/self/sites", apiKey)
	if err != nil || len(sites) == 0 {
		return wanted, err
	}
	wantLow := strings.ToLower(strings.TrimSpace(wanted))
	for _, s := range sites {
		slug := asStr(s["name"])
		desc := asStr(s["desc"])
		if strings.ToLower(slug) == wantLow || strings.ToLower(desc) == wantLow {
			return slug, nil
		}
	}
	// Fallback to first site if "default" wasn't found.
	if first := asStr(sites[0]["name"]); first != "" {
		return first, nil
	}
	return wanted, nil
}

func unifiGetList(ctx context.Context, client *http.Client, endpoint, apiKey string) ([]map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if apiKey != "" {
		req.Header.Set("X-API-KEY", apiKey)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var env struct {
		Meta struct {
			RC  string `json:"rc"`
			Msg string `json:"msg"`
		} `json:"meta"`
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, err
	}
	if env.Meta.RC != "" && env.Meta.RC != "ok" {
		return nil, fmt.Errorf("unifi api error: %s", env.Meta.Msg)
	}
	return env.Data, nil
}

func unifiBand(radio string, ch int) string {
	switch strings.ToLower(radio) {
	case "6e", "6g":
		return "6 GHz"
	case "na", "5g":
		return "5 GHz"
	case "ng", "2g":
		return "2.4 GHz"
	}
	if ch >= 36 {
		return "5 GHz"
	}
	if ch >= 1 && ch <= 14 {
		return "2.4 GHz"
	}
	return ""
}

func unifiProtoLabel(proto string) string {
	switch strings.ToLower(strings.TrimSpace(proto)) {
	case "be":
		return "WiFi 7"
	case "ax":
		return "WiFi 6"
	case "ac":
		return "WiFi 5"
	case "n", "ng", "na":
		return "WiFi 4"
	case "g", "a", "b":
		return strings.ToUpper(proto)
	default:
		return strings.ToUpper(proto)
	}
}

/* --------------------------------------------------------- JSON helpers */

func asStr(v any) string {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case json.Number:
		return t.String()
	default:
		return ""
	}
}

func asInt(v any) int {
	return int(asInt64(v))
}

func asInt64(v any) int64 {
	switch t := v.(type) {
	case float64:
		return int64(t)
	case int64:
		return t
	case int:
		return int64(t)
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(t), 10, 64)
		return n
	default:
		return 0
	}
}

func asFloat(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case int:
		return float64(t)
	case int64:
		return float64(t)
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(t), 64)
		return f
	default:
		return 0
	}
}

func asBool(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		return strings.EqualFold(t, "true") || t == "1"
	default:
		return false
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

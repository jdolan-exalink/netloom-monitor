package wifi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// pollOmada connects to a self-hosted TP-Link Omada SDN Controller (Software Controller :8043,
// OC200 or OC300) using standard local admin credentials via /{omadacId}/api/v2.
func pollOmada(ctx context.Context, cfg Config) (*Snapshot, error) {
	client := newHTTPClient(cfg.VerifyTLS, 15*time.Second)
	base := strings.TrimRight(cfg.BaseURL, "/")

	// 1) Discover omadacId from /api/info
	omadacID, err := omadaGetControllerID(ctx, client, base)
	if err != nil {
		return nil, fmt.Errorf("omada info: %w", err)
	}

	// 2) Login -> CSRF token + cookie
	token, err := omadaLogin(ctx, client, base, omadacID, cfg.Username, cfg.Password)
	if err != nil {
		return nil, err
	}

	// 3) Resolve site ID (matches site_name or falls back to first site)
	siteID, siteLabel, err := omadaResolveSite(ctx, client, base, omadacID, token, cfg.SiteName)
	if err != nil {
		return nil, fmt.Errorf("omada sites: %w", err)
	}

	// 4) Fetch managed devices (filter APs)
	devicesRaw, err := omadaGetPaged(ctx, client,
		fmt.Sprintf("%s/%s/api/v2/sites/%s/devices?currentPage=1&currentPageSize=500", base, omadacID, siteID),
		token,
	)
	if err != nil {
		return nil, fmt.Errorf("omada devices: %w", err)
	}

	// 5) Fetch active wireless clients
	clientsRaw, err := omadaGetPaged(ctx, client,
		fmt.Sprintf("%s/%s/api/v2/sites/%s/clients?currentPage=1&currentPageSize=500&filters.active=true", base, omadacID, siteID),
		token,
	)
	if err != nil {
		return nil, fmt.Errorf("omada clients: %w", err)
	}

	snap := &Snapshot{
		SiteResolved: siteLabel,
		CheckedAt:    time.Now().UTC(),
		APs:          make([]AccessPoint, 0, len(devicesRaw)),
		Clients:      make([]Client, 0, len(clientsRaw)),
	}

	for _, raw := range devicesRaw {
		devType := strings.ToLower(asStr(raw["type"]))
		if devType != "ap" && !strings.Contains(devType, "ap") {
			continue
		}
		// Omada status codes: 14 = Connected, 15 = Connected (isolated), 16 = Connected (wireless)
		statusCode := asInt(raw["status"])
		online := statusCode == 14 || statusCode == 15 || statusCode == 16 || strings.EqualFold(asStr(raw["statusCategory"]), "1")
		ap := AccessPoint{
			MAC:          NormalizeMAC(asStr(raw["mac"])),
			Name:         firstNonEmpty(asStr(raw["name"]), asStr(raw["ip"]), asStr(raw["mac"])),
			IP:           asStr(raw["ip"]),
			Model:        firstNonEmpty(asStr(raw["showModel"]), asStr(raw["model"])),
			Version:      asStr(raw["firmwareVersion"]),
			Online:       online,
			ClientsCount: asInt(raw["clientNum"]),
			RXBytes:      asInt64(raw["download"]),
			TXBytes:      asInt64(raw["upload"]),
			UptimeSec:    asInt64(raw["uptimeLong"]),
			CPUPct:       asFloat(raw["cpuUtil"]),
			MemPct:       asFloat(raw["memUtil"]),
		}
		if w2g, ok := raw["wp2g"].(map[string]any); ok {
			ap.Channel2G = asInt(w2g["actualChannel"])
		}
		if w5g, ok := raw["wp5g"].(map[string]any); ok {
			ap.Channel5G = asInt(w5g["actualChannel"])
		}
		snap.APs = append(snap.APs, ap)
	}

	for _, raw := range clientsRaw {
		// Keep wireless clients only (Omada sets wireless: true or ssid != "")
		if v, exists := raw["wireless"]; exists && !asBool(v) {
			continue
		}
		if asStr(raw["ssid"]) == "" && asStr(raw["apMac"]) == "" {
			continue
		}
		rssi := asInt(raw["rssi"])
		if rssi > 0 {
			rssi = -rssi
		}
		sigPct := asInt(raw["signalRank"])
		if sigPct == 0 {
			sigPct = asInt(raw["signalLevel"])
		}
		// Omada activity is bytes/sec; downPacket/upPacket or trafficDown/trafficUp are total bytes.
		activityBps := asFloat(raw["activity"]) * 8
		rxRateBps := asFloat(raw["rxRate"]) * 1000 // fallback if activity absent? Keep activity for real live throughput!
		_ = rxRateBps

		c := Client{
			MAC:        NormalizeMAC(asStr(raw["mac"])),
			Name:       firstNonEmpty(asStr(raw["name"]), asStr(raw["hostName"]), asStr(raw["ip"]), asStr(raw["mac"])),
			Hostname:   asStr(raw["hostName"]),
			IP:         asStr(raw["ip"]),
			SSID:       asStr(raw["ssid"]),
			VLAN:       asInt(raw["vid"]),
			Band:       omadaBand(asInt(raw["radioId"]), asInt(raw["channel"])),
			Channel:    asInt(raw["channel"]),
			RadioProto: omadaWifiMode(asInt(raw["wifiMode"])),
			RSSI:       rssi,
			SignalPct:  sigPct,
			APMac:      NormalizeMAC(asStr(raw["apMac"])),
			APName:     asStr(raw["apName"]),
			RXBytes:    asInt64(raw["trafficDown"]),
			TXBytes:    asInt64(raw["trafficUp"]),
			RXBps:      activityBps,
			UptimeSec:  asInt64(raw["uptime"]),
			Vendor:     asStr(raw["vendor"]),
			IsGuest:    asBool(raw["guest"]),
			Online:     true,
		}
		snap.Clients = append(snap.Clients, c)
	}

	finalizeSnapshot(snap)
	return snap, nil
}

func omadaGetControllerID(ctx context.Context, client *http.Client, base string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/info", nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var env struct {
		ErrorCode int    `json:"errorCode"`
		Msg       string `json:"msg"`
		Result    struct {
			OmadacID string `json:"omadacId"`
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return "", err
	}
	if env.ErrorCode != 0 || env.Result.OmadacID == "" {
		return "", fmt.Errorf("no se pudo leer omadacId (%s)", env.Msg)
	}
	return env.Result.OmadacID, nil
}

func omadaLogin(ctx context.Context, client *http.Client, base, omadacID, username, password string) (string, error) {
	payload, _ := json.Marshal(map[string]any{
		"username": username,
		"password": password,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fmt.Sprintf("%s/%s/api/v2/login", base, omadacID), bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("Omada login HTTP %d", resp.StatusCode)
	}
	var env struct {
		ErrorCode int    `json:"errorCode"`
		Msg       string `json:"msg"`
		Result    struct {
			Token string `json:"token"`
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return "", err
	}
	if env.ErrorCode != 0 || env.Result.Token == "" {
		return "", fmt.Errorf("Omada login rechazado: %s", firstNonEmpty(env.Msg, "credenciales inválidas"))
	}
	return env.Result.Token, nil
}

func omadaResolveSite(ctx context.Context, client *http.Client, base, omadacID, token, wanted string) (string, string, error) {
	sites, err := omadaGetPaged(ctx, client,
		fmt.Sprintf("%s/%s/api/v2/sites?currentPage=1&currentPageSize=100", base, omadacID),
		token,
	)
	if err != nil {
		return "", "", err
	}
	if len(sites) == 0 {
		return "", "", fmt.Errorf("no se encontraron sitios en Omada")
	}
	wantLow := strings.ToLower(strings.TrimSpace(wanted))
	for _, s := range sites {
		id := firstNonEmpty(asStr(s["id"]), asStr(s["key"]))
		name := asStr(s["name"])
		if wantLow != "" && (strings.ToLower(name) == wantLow || strings.ToLower(id) == wantLow) {
			return id, firstNonEmpty(name, id), nil
		}
	}
	id := firstNonEmpty(asStr(sites[0]["id"]), asStr(sites[0]["key"]))
	name := firstNonEmpty(asStr(sites[0]["name"]), id)
	return id, name, nil
}

func omadaGetPaged(ctx context.Context, client *http.Client, endpoint, token string) ([]map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Csrf-Token", token)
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
		ErrorCode int             `json:"errorCode"`
		Msg       string          `json:"msg"`
		Result    json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, err
	}
	if env.ErrorCode != 0 {
		return nil, fmt.Errorf("omada api error %d: %s", env.ErrorCode, env.Msg)
	}
	// Result can be either an array (devices) or { data: [...] } (paged clients/sites).
	var paged struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(env.Result, &paged); err == nil && paged.Data != nil {
		return paged.Data, nil
	}
	var direct []map[string]any
	if err := json.Unmarshal(env.Result, &direct); err == nil {
		return direct, nil
	}
	return []map[string]any{}, nil
}

func omadaBand(radioID, ch int) string {
	switch radioID {
	case 0:
		return "2.4 GHz"
	case 1:
		return "5 GHz"
	case 2:
		return "6 GHz"
	}
	if ch >= 36 {
		return "5 GHz"
	}
	if ch >= 1 && ch <= 14 {
		return "2.4 GHz"
	}
	return ""
}

func omadaWifiMode(mode int) string {
	switch mode {
	case 6, 7:
		return "WiFi 6"
	case 5:
		return "WiFi 5"
	case 3, 4:
		return "WiFi 4"
	case 8:
		return "WiFi 7"
	default:
		return ""
	}
}

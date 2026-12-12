package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"github.com/monitorloom/monitorloom/internal/routeros"
)

func TestCollectMikrotikLive(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/rest/system/resource":
			// RouterOS 7 often returns a singleton JSON object here.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"board-name":        "RB5009UG+S+",
				"version":           "7.16.1 (stable)",
				"architecture-name": "arm64",
				"platform":          "MikroTik",
				"uptime":            "1w2d03:04:05",
				"cpu-load":          "14",
				"cpu-count":         "4",
				"cpu-frequency":     "1400",
				"cpu":               "ARM64",
				"total-memory":      "1073741824",
				"free-memory":       "644245094",
				"total-hdd-space":   "1073741824",
				"free-hdd-space":    "858993459",
			})
		case "/rest/system/identity":
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "CORE-RB5009"})
		case "/rest/system/routerboard":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model":            "RB5009UG+S+IN",
				"serial-number":    "HG12345678",
				"current-firmware": "7.16.1",
			})
		case "/rest/system/health":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"name": "voltage", "value": "24.2", "type": "V"},
				{"name": "cpu-temperature", "value": "43", "type": "C"},
			})
		case "/rest/interface":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					".id": "*1", "name": "ether1-WAN", "type": "ether",
					"mac-address": "DC:2C:6E:11:22:33", "actual-mtu": "1500",
					"running": "true", "disabled": "false",
					"rx-byte": "123456789", "tx-byte": "98765432", "link-downs": "2",
					"comment": "Fibra ISP",
				},
			})
		case "/rest/interface/ethernet":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"name": "ether1-WAN", "speed": "1Gbps"},
			})
		case "/rest/ip/address":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{".id": "*1", "address": "10.87.0.1/24", "network": "10.87.0.0", "interface": "bridge-LAN"},
			})
		case "/rest/ip/neighbor":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"identity": "SW-CORE", "address": "10.87.0.2", "mac-address": "AA:BB:CC:DD:EE:FF", "interface": "ether2", "board": "CRS326"},
			})
		case "/rest/ip/dhcp-server/lease":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"address": "10.87.0.50", "mac-address": "11:22:33:44:55:66", "host-name": "workstation-1", "server": "dhcp1", "status": "bound"},
			})
		case "/rest/interface/wireguard/peers":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"interface": "wg0", "comment": "Sucursal Sur", "public-key": "abc=", "current-endpoint-address": "198.51.100.10", "current-endpoint-port": "51820", "rx": "5000", "tx": "6000"},
			})
		case "/rest/ip/firewall/filter":
			_ = json.NewEncoder(w).Encode([]map[string]any{{".id": "*1"}, {".id": "*2"}})
		case "/rest/ip/firewall/address-list":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"list": "port_scanners"}, {"list": "port_scanners"}, {"list": "trusted"}})
		case "/rest/log":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"time": "12:00:01", "topics": "system,info", "message": "user admin logged in"},
			})
		default:
			_ = json.NewEncoder(w).Encode([]map[string]any{})
		}
	}))
	defer srv.Close()

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(u.Port())
	client := routeros.New(u.Hostname(), port, "http", "admin", "secret", false)

	res := collectMikrotikLive(context.Background(), client, u.Hostname())
	if !res.Connected {
		t.Fatalf("expected connected=true, got error=%q", res.Error)
	}
	if res.System == nil || res.System.Identity != "CORE-RB5009" || res.System.CPULoad != 14 {
		t.Fatalf("unexpected system info: %+v", res.System)
	}
	if len(res.Health) != 2 {
		t.Fatalf("expected 2 health items, got %d", len(res.Health))
	}
	if len(res.Interfaces) != 1 || res.Interfaces[0].Speed != "1Gbps" || !res.Interfaces[0].Running {
		t.Fatalf("unexpected interfaces: %+v", res.Interfaces)
	}
	if got := parseMikrotikSpeedBps(res.Interfaces[0].Speed, res.Interfaces[0].Type); got != 1_000_000_000 {
		t.Fatalf("expected 1Gbps speed, got %d", got)
	}
	if len(res.Addresses) != 1 || len(res.Neighbors) != 1 || len(res.DHCPLeases) != 1 || len(res.WireGuard) != 1 {
		t.Fatalf("unexpected counts addr=%d neigh=%d dhcp=%d wg=%d", len(res.Addresses), len(res.Neighbors), len(res.DHCPLeases), len(res.WireGuard))
	}
	if res.Firewall.FilterCount != 2 || res.Firewall.AddressLists["port_scanners"] != 2 {
		t.Fatalf("unexpected firewall summary: %+v", res.Firewall)
	}
	if len(res.Logs) != 1 {
		t.Fatalf("expected 1 log entry, got %d", len(res.Logs))
	}
}

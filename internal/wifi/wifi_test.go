package wifi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPollUniFiClassic(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/login":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"meta":{"rc":"ok"},"data":[]}`))
		case "/api/self/sites":
			_, _ = w.Write([]byte(`{"meta":{"rc":"ok"},"data":[{"name":"default","desc":"Oficina"}]}`))
		case "/api/s/default/stat/device":
			_, _ = w.Write([]byte(`{"meta":{"rc":"ok"},"data":[
				{"type":"uap","mac":"aa:bb:cc:dd:ee:01","name":"Unifi AP PB","ip":"10.87.0.21","model":"U6-Pro","version":"6.6.73","state":1,"num_sta":2,"rx_bytes":10000,"tx_bytes":20000,"uptime":86400}
			]}`))
		case "/api/s/default/stat/sta":
			_, _ = w.Write([]byte(`{"meta":{"rc":"ok"},"data":[
				{"mac":"11:22:33:44:55:01","hostname":"iphone-juan","ip":"10.87.1.10","essid":"UOM-Corp","vlan":10,"radio":"na","channel":36,"radio_proto":"ax","signal":-54,"ap_mac":"aa:bb:cc:dd:ee:01","rx_bytes":500000,"tx_bytes":120000,"rx_bytes-r":25000,"tx_bytes-r":5000,"uptime":3600,"oui":"Apple","is_wired":false},
				{"mac":"11:22:33:44:55:02","hostname":"pc-cableada","ip":"10.87.1.11","is_wired":true}
			]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	snap, err := Poll(context.Background(), Config{
		Kind:      KindUniFi,
		BaseURL:   srv.URL,
		SiteName:  "default",
		VerifyTLS: false,
		Username:  "admin",
		Password:  "secret",
	})
	if err != nil {
		t.Fatalf("Poll UniFi failed: %v", err)
	}
	if snap.APsTotal != 1 || snap.APsOnline != 1 {
		t.Fatalf("expected 1 online AP, got %d/%d", snap.APsOnline, snap.APsTotal)
	}
	if snap.ClientsOnline != 1 {
		t.Fatalf("expected 1 wireless client (wired filtered out), got %d", snap.ClientsOnline)
	}
	c := snap.Clients[0]
	if c.SSID != "UOM-Corp" || c.Band != "5 GHz" || c.RadioProto != "WiFi 6" || c.APName != "Unifi AP PB" {
		t.Fatalf("unexpected client fields: %+v", c)
	}
	if c.RXBps != 200000 || c.TXBps != 40000 {
		t.Fatalf("unexpected live bps: rx=%v tx=%v", c.RXBps, c.TXBps)
	}
}

func TestPollOmadaV5(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/info":
			_, _ = w.Write([]byte(`{"errorCode":0,"result":{"omadacId":"ctrl123"}}`))
		case "/ctrl123/api/v2/login":
			_, _ = w.Write([]byte(`{"errorCode":0,"result":{"token":"tok-abc"}}`))
		case "/ctrl123/api/v2/sites":
			_, _ = w.Write([]byte(`{"errorCode":0,"result":{"data":[{"id":"site1","name":"Principal"}]}}`))
		case "/ctrl123/api/v2/sites/site1/devices":
			_, _ = w.Write([]byte(`{"errorCode":0,"result":[
				{"type":"ap","mac":"AA-BB-CC-11-22-33","name":"EAP650 Piso 2","ip":"10.87.0.31","model":"EAP650","firmwareVersion":"1.0.9","status":14,"clientNum":1,"download":50000,"upload":25000,"uptimeLong":7200}
			]}`))
		case "/ctrl123/api/v2/sites/site1/clients":
			resp := map[string]any{
				"errorCode": 0,
				"result": map[string]any{
					"data": []map[string]any{
						{
							"mac": "66-77-88-99-AA-BB", "name": "Notebook-Admin", "ip": "10.87.2.40",
							"ssid": "UOM-WiFi", "vid": 20, "radioId": 1, "channel": 44, "wifiMode": 6,
							"rssi": -61, "signalLevel": 82, "apMac": "AA-BB-CC-11-22-33", "apName": "EAP650 Piso 2",
							"trafficDown": 1200000, "trafficUp": 400000, "activity": 10000, "uptime": 1800,
							"vendor": "Intel", "wireless": true,
						},
					},
				},
			}
			_ = json.NewEncoder(w).Encode(resp)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	snap, err := Poll(context.Background(), Config{
		Kind:      KindOmada,
		BaseURL:   srv.URL,
		SiteName:  "Principal",
		VerifyTLS: false,
		Username:  "admin",
		Password:  "secret",
	})
	if err != nil {
		t.Fatalf("Poll Omada failed: %v", err)
	}
	if snap.APsOnline != 1 || snap.ClientsOnline != 1 {
		t.Fatalf("expected 1 AP and 1 client, got aps=%d clients=%d", snap.APsOnline, snap.ClientsOnline)
	}
	c := snap.Clients[0]
	if c.MAC != "66:77:88:99:aa:bb" || c.APMac != "aa:bb:cc:11:22:33" || c.Band != "5 GHz" || c.RadioProto != "WiFi 6" {
		t.Fatalf("unexpected omada client: %+v", c)
	}

	// Verify delta rate computation when controller only reports byte counters
	prev := &Snapshot{Clients: []Client{{MAC: c.MAC, RXBytes: 1000000, TXBytes: 300000}}}
	curr := &Snapshot{Clients: []Client{{MAC: c.MAC, RXBytes: 1200000, TXBytes: 400000}}}
	ApplyRateDeltas(prev, curr, 20*time.Second)
	if curr.Clients[0].RXBps != 80000 || curr.Clients[0].TXBps != 40000 {
		t.Fatalf("unexpected delta bps: rx=%v tx=%v", curr.Clients[0].RXBps, curr.Clients[0].TXBps)
	}
}

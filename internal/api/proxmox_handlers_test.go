package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/monitorloom/monitorloom/internal/proxmox"
)

func newMockProxmoxServer(t *testing.T, wantAuthMode string) *httptest.Server {
	t.Helper()
	return httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")

		if r.URL.Path == "/api2/json/access/ticket" && r.Method == http.MethodPost {
			if err := r.ParseForm(); err != nil {
				http.Error(w, "bad form", http.StatusBadRequest)
				return
			}
			if r.Form.Get("username") != "root@pam" || r.Form.Get("password") != "secret123" {
				http.Error(w, "invalid creds", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"ticket":              "PVE:root@pam:mockticket",
					"CSRFPreventionToken": "csrf-tok",
				},
			})
			return
		}

		if wantAuthMode == "token" {
			if r.Header.Get("Authorization") != "PVEAPIToken=monitor@pve!loom=tok-secret-xyz" {
				http.Error(w, "unauthorized token", http.StatusUnauthorized)
				return
			}
		} else if wantAuthMode == "password" {
			if r.Header.Get("Cookie") != "PVEAuthCookie=PVE:root@pam:mockticket" {
				http.Error(w, "unauthorized cookie", http.StatusUnauthorized)
				return
			}
		}

		switch r.URL.Path {
		case "/api2/json/version":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"version": "8.2.4", "release": "8.2"},
			})
		case "/api2/json/cluster/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"type": "cluster", "name": "prod-cluster", "quorate": 1, "nodes": 2},
					{"type": "node", "name": "pve01", "ip": "10.10.20.2", "online": 1, "local": 1, "nodeid": 1},
					{"type": "node", "name": "pve02", "ip": "10.10.20.3", "online": 1, "local": 0, "nodeid": 2},
				},
			})
		case "/api2/json/nodes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{
						"node": "pve01", "status": "online", "cpu": 0.235, "maxcpu": 16,
						"mem": 17179869184, "maxmem": 68719476736, "disk": 53687091200, "maxdisk": 536870912000, "uptime": 864000,
					},
					{
						"node": "pve02", "status": "online", "cpu": 0.12, "maxcpu": 16,
						"mem": 8589934592, "maxmem": 68719476736, "disk": 40000000000, "maxdisk": 536870912000, "uptime": 500000,
					},
				},
			})
		case "/api2/json/nodes/pve01/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"pveversion": "pve-manager/8.2.4/faa83925c9641325",
					"kversion":   "Linux 6.8.12-2-pve",
					"cpu":        0.24,
					"uptime":     864000,
					"loadavg":    []string{"0.65", "0.72", "0.58"},
					"cpuinfo":    map[string]any{"model": "AMD EPYC 7313P", "cpus": 16},
					"memory":     map[string]any{"used": 17179869184, "total": 68719476736},
					"rootfs":     map[string]any{"used": 53687091200, "total": 536870912000},
				},
			})
		case "/api2/json/nodes/pve02/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"pveversion": "pve-manager/8.2.4/faa83925c9641325",
					"cpu":        0.12,
					"uptime":     500000,
					"cpuinfo":    map[string]any{"model": "AMD EPYC 7313P", "cpus": 16},
					"memory":     map[string]any{"used": 8589934592, "total": 68719476736},
				},
			})
		case "/api2/json/nodes/pve01/qemu":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{
						"vmid": 101, "name": "win-dc01", "status": "running", "cpu": 0.15, "cpus": 4,
						"mem": 4294967296, "maxmem": 8589934592, "disk": 21474836480, "maxdisk": 107374182400,
						"netin": 1048576, "netout": 2097152, "uptime": 43200, "tags": "prod;ad",
					},
				},
			})
		case "/api2/json/nodes/pve02/qemu":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{
						"vmid": 102, "name": "linux-app02", "status": "running", "cpu": 0.08, "cpus": 2,
						"mem": 2147483648, "maxmem": 4294967296, "uptime": 20000,
					},
				},
			})
		case "/api2/json/nodes/pve01/qemu/101/rrddata":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"netin": 125000.0, "netout": 250000.0},
				},
			})
		case "/api2/json/nodes/pve01/qemu/101/agent/network-get-interfaces":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"result": []map[string]any{
						{
							"name":             "Ethernet",
							"hardware-address": "BC:24:11:AA:BB:01",
							"ip-addresses": []map[string]any{
								{"ip-address-type": "ipv4", "ip-address": "10.10.20.11"},
							},
						},
					},
				},
			})
		case "/api2/json/nodes/pve01/qemu/101/config":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"ostype": "win11"},
			})
		case "/api2/json/nodes/pve01/lxc":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{
						"vmid": 201, "name": "ct-pihole", "status": "running", "cpu": 0.04, "cpus": 2,
						"mem": 268435456, "maxmem": 1073741824, "disk": 1073741824, "maxdisk": 8589934592, "uptime": 120000,
					},
				},
			})
		case "/api2/json/nodes/pve02/lxc":
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{}})
		case "/api2/json/nodes/pve01/lxc/201/interfaces":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"name": "lo", "inet": "127.0.0.1/8"},
					{"name": "eth0", "inet": "10.10.20.53/24", "hwaddr": "BC:24:11:CC:DD:02"},
				},
			})
		case "/api2/json/nodes/pve01/storage":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"storage": "local-lvm", "type": "lvmthin", "content": "images,rootdir", "active": 1, "used": 200000000000, "total": 1000000000000},
				},
			})
		case "/api2/json/nodes/pve01/network":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"iface": "eno1", "type": "eth", "active": 1},
					{"iface": "eno2", "type": "eth", "active": 0},
					{"iface": "vmbr0", "type": "bridge", "active": 1, "address": "10.10.20.2", "cidr": "10.10.20.2/24", "bridge_ports": "eno1"},
					{"iface": "vmbr1", "type": "bridge", "active": 1, "bridge_ports": "eno2"},
				},
			})
		case "/api2/json/nodes/pve01/tasks":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"upid": "UPID:pve01:001", "type": "vzdump", "status": "OK", "user": "root@pam", "starttime": 1700000000, "endtime": 1700000120},
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{}})
		}
	}))
}

func parseTestHostPort(t *testing.T, rawURL string) (string, int) {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	parts := strings.Split(u.Host, ":")
	port, err := strconv.Atoi(parts[1])
	if err != nil {
		t.Fatalf("parse port: %v", err)
	}
	return parts[0], port
}

func TestCollectProxmoxLive_ClusterAndBridgeRollup(t *testing.T) {
	srv := newMockProxmoxServer(t, "token")
	defer srv.Close()

	host, port := parseTestHostPort(t, srv.URL)
	cfg := proxmox.Config{
		Host:        host,
		Port:        port,
		VerifyTLS:   false,
		AuthType:    "token",
		TokenID:     "monitor@pve!loom",
		TokenSecret: "tok-secret-xyz",
	}

	netSettings := ProxmoxNetworkSettings{IgnoreBridgeSlaves: true}
	live := collectProxmoxLive(context.Background(), proxmox.New(cfg), cfg, netSettings)
	if !live.Connected {
		t.Fatalf("expected connected=true, got err=%q", live.Error)
	}
	if !live.Cluster.IsCluster || live.Cluster.Name != "prod-cluster" || live.LocalNode != "pve01" {
		t.Fatalf("unexpected cluster info: %+v", live.Cluster)
	}
	if len(live.Nodes) != 2 {
		t.Fatalf("expected 2 cluster nodes, got %d", len(live.Nodes))
	}
	if len(live.VMs) != 2 {
		t.Fatalf("expected 2 VMs across cluster (1 on pve01, 1 on pve02), got %d", len(live.VMs))
	}
	if live.VMs[0].Node != "pve01" || live.VMs[1].Node != "pve02" {
		t.Fatalf("expected strict per-node ownership, got %+v", live.VMs)
	}
	// Verify RRD live traffic rate conversion (125000 B/s = 1,000,000 bps, 250000 B/s = 2,000,000 bps)
	if live.VMs[0].NetRxBps != 1000000 || live.VMs[0].NetTxBps != 2000000 {
		t.Fatalf("expected live RX/TX bps 1000000/2000000, got %.1f/%.1f", live.VMs[0].NetRxBps, live.VMs[0].NetTxBps)
	}

	// Verify bridge slave suppression & underlying link-down rollup onto vmbr1!
	netByIface := map[string]ProxmoxNetwork{}
	for _, n := range live.Networks {
		netByIface[n.Iface] = n
	}
	if netByIface["eno1"].Monitored || netByIface["eno1"].BridgeMaster != "vmbr0" {
		t.Fatalf("expected eno1 to be unmonitored slave of vmbr0, got %+v", netByIface["eno1"])
	}
	if netByIface["vmbr0"].EffectiveStatus != "up" {
		t.Fatalf("expected vmbr0 up, got %+v", netByIface["vmbr0"])
	}
	if netByIface["vmbr1"].EffectiveStatus != "down" || !netByIface["vmbr1"].UnderlyingDown {
		t.Fatalf("expected vmbr1 to roll up down status from eno2, got %+v", netByIface["vmbr1"])
	}
}

func TestCollectProxmoxLive_PasswordAuth(t *testing.T) {
	srv := newMockProxmoxServer(t, "password")
	defer srv.Close()

	host, port := parseTestHostPort(t, srv.URL)
	cfg := proxmox.Config{
		Host:      host,
		Port:      port,
		VerifyTLS: false,
		AuthType:  "password",
		Username:  "root@pam",
		Password:  "secret123",
	}

	live := collectProxmoxLive(context.Background(), proxmox.New(cfg), cfg, ProxmoxNetworkSettings{IgnoreBridgeSlaves: true})
	if !live.Connected {
		t.Fatalf("expected connected=true with password auth, got err=%q", live.Error)
	}
	if len(live.VMs) != 2 || len(live.LXCs) != 1 {
		t.Fatalf("expected 2 VMs and 1 LXC, got %d / %d", len(live.VMs), len(live.LXCs))
	}
}

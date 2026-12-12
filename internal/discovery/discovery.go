// Package discovery implements subnet Auto-Discovery (CIDR sweep + ICMP/TCP +
// SNMP sysDescr/ifTable + LLDP/CDP neighbor hints) and built-in Device Templates
// for one-click onboarding.
package discovery

import (
	"context"
	"encoding/binary"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/snmp"
)

type DiscoveredInterface struct {
	IfIndex  int    `json:"if_index"`
	Name     string `json:"name"`
	SpeedBps int64  `json:"speed_bps"`
	Status   string `json:"status"`
	MAC      string `json:"mac"`
}

type DiscoveredHost struct {
	IP         string                `json:"ip"`
	Hostname   string                `json:"hostname"`
	MAC        string                `json:"mac"`
	Vendor     string                `json:"vendor"`
	Model      string                `json:"model"`
	OS         string                `json:"os"`
	SysDescr   string                `json:"sys_descr"`
	Template   string                `json:"template"`
	RTTMs      float64               `json:"rtt_ms"`
	SNMPOK     bool                  `json:"snmp_ok"`
	OpenPorts  []int                 `json:"open_ports"`
	Interfaces []DiscoveredInterface `json:"interfaces"`
}

type DiscoveredLink struct {
	SourceIP    string `json:"source_ip"`
	TargetIP    string `json:"target_ip"`
	SourceIface string `json:"source_iface"`
	TargetIface string `json:"target_iface"`
	Protocol    string `json:"protocol"`
}

type ScanResult struct {
	CIDR       string           `json:"cidr"`
	Scanned    int              `json:"scanned"`
	DurationMs int64            `json:"duration_ms"`
	Hosts      []DiscoveredHost `json:"hosts"`
	Links      []DiscoveredLink `json:"links"`
}

type TemplateMonitor struct {
	Name            string `json:"name"`
	Kind            string `json:"kind"`
	Port            int    `json:"port,omitempty"`
	IntervalSeconds int    `json:"interval_seconds"`
	Metric          string `json:"metric,omitempty"`
}

type DeviceTemplate struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Vendor      string            `json:"vendor"`
	Icon        string            `json:"icon"`
	Description string            `json:"description"`
	Monitors    []TemplateMonitor `json:"monitors"`
}

// Templates returns the built-in device templates so any discovered or manually
// added device gets sensible probes in one click.
func Templates() []DeviceTemplate {
	return []DeviceTemplate{
		{
			ID: "mikrotik_router", Name: "Router MikroTik", Vendor: "MikroTik", Icon: "devRouter",
			Description: "ICMP, WinBox (8291), SSH, CPU, Memoria y tráfico de interfaces",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "routeros", Kind: "tcp", Port: 8291, IntervalSeconds: 60},
				{Name: "ssh", Kind: "tcp", Port: 22, IntervalSeconds: 60},
				{Name: "cpu", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "cpu_percent"},
				{Name: "memory", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "mem_percent"},
			},
		},
		{
			ID: "snmp_switch", Name: "Switch Gestionable (SNMP)", Vendor: "Generic", Icon: "devSwitch",
			Description: "ICMP, HTTP/SSH y monitoreo SNMP de puertos y recursos",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "http", Kind: "http", Port: 80, IntervalSeconds: 60},
				{Name: "cpu", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "cpu_percent"},
			},
		},
		{
			ID: "firewall", Name: "Firewall / Gateway", Vendor: "OPNsense", Icon: "devFirewall",
			Description: "ICMP, HTTPS Admin, SSH, CPU y Memoria",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "https", Kind: "http", Port: 443, IntervalSeconds: 60},
				{Name: "ssh", Kind: "tcp", Port: 22, IntervalSeconds: 60},
				{Name: "cpu", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "cpu_percent"},
			},
		},
		{
			ID: "server", Name: "Servidor Windows / Linux", Vendor: "Generic", Icon: "devServer",
			Description: "ICMP, SSH/RDP, HTTP, CPU y Memoria",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "ssh", Kind: "tcp", Port: 22, IntervalSeconds: 60},
				{Name: "http", Kind: "http", Port: 80, IntervalSeconds: 60},
				{Name: "cpu", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "cpu_percent"},
				{Name: "memory", Kind: "snmp", Port: 161, IntervalSeconds: 60, Metric: "mem_percent"},
			},
		},
		{
			ID: "ap_wifi", Name: "Access Point Wi-Fi", Vendor: "Ubiquiti", Icon: "devAp",
			Description: "ICMP y gestión HTTP/SSH",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "ssh", Kind: "tcp", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "printer", Name: "Impresora de Red", Vendor: "HP", Icon: "devPrinter",
			Description: "ICMP, JetDirect (9100) y panel Web (80)",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 60},
				{Name: "printer", Kind: "tcp", Port: 9100, IntervalSeconds: 120},
				{Name: "http", Kind: "http", Port: 80, IntervalSeconds: 120},
			},
		},
		{
			ID: "vpn_netbird", Name: "Salida VPN NetBird", Vendor: "NetBird", Icon: "devVpnNetbird",
			Description: "Gateway / Salida VPN NetBird (ICMP + Management/Signal)",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "netbird", Kind: "netbird", IntervalSeconds: 60},
				{Name: "ssh", Kind: "ssh", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "vpn_wireguard", Name: "Salida VPN WireGuard", Vendor: "WireGuard", Icon: "devVpnWireguard",
			Description: "Gateway / Salida VPN WireGuard (ICMP + UDP 51820)",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "wireguard", Kind: "wireguard", Port: 51820, IntervalSeconds: 60},
			},
		},
		{
			ID: "database_mysql", Name: "Servidor MySQL / MariaDB", Vendor: "MariaDB", Icon: "devDatabase",
			Description: "ICMP, Handshake MySQL/MariaDB (:3306) y SSH",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "mysql", Kind: "mysql", Port: 3306, IntervalSeconds: 60},
				{Name: "ssh", Kind: "ssh", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "database_postgres", Name: "Servidor PostgreSQL", Vendor: "PostgreSQL", Icon: "devDatabase",
			Description: "ICMP, Handshake PostgreSQL (:5432) y SSH",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "postgresql", Kind: "postgresql", Port: 5432, IntervalSeconds: 60},
				{Name: "ssh", Kind: "ssh", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "windows_iis", Name: "Servidor Windows / IIS / AD", Vendor: "Microsoft", Icon: "devServer",
			Description: "ICMP, IIS HTTP/HTTPS, RDP (:3389) y SMB (:445)",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "iis", Kind: "iis", Port: 80, IntervalSeconds: 60},
				{Name: "rdp", Kind: "rdp", Port: 3389, IntervalSeconds: 60},
				{Name: "smb", Kind: "smb", Port: 445, IntervalSeconds: 120},
			},
		},
		{
			ID: "unifi_controller", Name: "Controlador UniFi", Vendor: "Ubiquiti", Icon: "devAp",
			Description: "ICMP, UniFi Controller (:8443/status) y SSH",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "unifi", Kind: "unifi", Port: 8443, IntervalSeconds: 60},
				{Name: "ssh", Kind: "ssh", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "proxmox_host", Name: "Servidor Proxmox VE", Vendor: "Proxmox", Icon: "devProxmox",
			Description: "ICMP, Proxmox API (:8006) y SSH",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 30},
				{Name: "proxmox", Kind: "proxmox", Port: 8006, IntervalSeconds: 60},
				{Name: "ssh", Kind: "ssh", Port: 22, IntervalSeconds: 120},
			},
		},
		{
			ID: "generic", Name: "Equipo Genérico", Vendor: "", Icon: "devGeneric",
			Description: "Monitoreo básico de disponibilidad por ICMP",
			Monitors: []TemplateMonitor{
				{Name: "ping", Kind: "icmp", IntervalSeconds: 60},
			},
		},
	}
}

func FindTemplate(id string) (DeviceTemplate, bool) {
	for _, t := range Templates() {
		if t.ID == id {
			return t, true
		}
	}
	return DeviceTemplate{}, false
}

// ExpandCIDR turns a CIDR (up to /22 = 1024 hosts) or single IP into a host list.
func ExpandCIDR(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if ip := net.ParseIP(raw); ip != nil && ip.To4() != nil {
		return []string{ip.To4().String()}, nil
	}
	_, ipNet, err := net.ParseCIDR(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid CIDR or IPv4 address %q", raw)
	}
	ip4 := ipNet.IP.To4()
	if ip4 == nil {
		return nil, fmt.Errorf("only IPv4 CIDR ranges are supported")
	}
	ones, bits := ipNet.Mask.Size()
	if bits != 32 || ones < 22 {
		return nil, fmt.Errorf("CIDR prefix must be /22 or smaller (max 1024 hosts)")
	}
	total := 1 << uint(32-ones)
	base := binary.BigEndian.Uint32(ip4)
	out := make([]string, 0, total)
	start, end := 0, total
	if total > 2 {
		start, end = 1, total-1 // skip network & broadcast
	}
	for i := start; i < end; i++ {
		var b [4]byte
		binary.BigEndian.PutUint32(b[:], base+uint32(i))
		out = append(out, net.IP(b[:]).String())
	}
	return out, nil
}

// Scan probes every IP in cidr concurrently using ICMP/TCP + optional SNMP.
func Scan(ctx context.Context, cidr, community string, timeoutMS int) (*ScanResult, error) {
	ips, err := ExpandCIDR(cidr)
	if err != nil {
		return nil, err
	}
	if timeoutMS <= 0 || timeoutMS > 10000 {
		timeoutMS = 1200
	}
	timeout := time.Duration(timeoutMS) * time.Millisecond
	start := time.Now()

	type neighPair struct {
		srcIP string
		names []string
	}
	var mu sync.Mutex
	hosts := []DiscoveredHost{}
	neighHints := []neighPair{}

	sem := make(chan struct{}, 64)
	var wg sync.WaitGroup
	for _, ip := range ips {
		ip := ip
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			host, neighbors, alive := probeHost(ctx, ip, community, timeout)
			if !alive {
				return
			}
			mu.Lock()
			hosts = append(hosts, host)
			if len(neighbors) > 0 {
				neighHints = append(neighHints, neighPair{srcIP: ip, names: neighbors})
			}
			mu.Unlock()
		}()
	}
	wg.Wait()

	sort.Slice(hosts, func(i, j int) bool {
		return ipToUint32(hosts[i].IP) < ipToUint32(hosts[j].IP)
	})

	// Resolve LLDP/CDP neighbor names to discovered IPs for automatic L2 links.
	byName := map[string]string{}
	for _, h := range hosts {
		if h.Hostname != "" {
			byName[strings.ToLower(h.Hostname)] = h.IP
		}
	}
	seenLinks := map[string]bool{}
	links := []DiscoveredLink{}
	for _, hint := range neighHints {
		for _, remote := range hint.names {
			if targetIP, ok := byName[strings.ToLower(remote)]; ok && targetIP != hint.srcIP {
				a, b := hint.srcIP, targetIP
				if a > b {
					a, b = b, a
				}
				key := a + "|" + b
				if !seenLinks[key] {
					seenLinks[key] = true
					links = append(links, DiscoveredLink{SourceIP: a, TargetIP: b, Protocol: "lldp/cdp"})
				}
			}
		}
	}

	return &ScanResult{
		CIDR:       cidr,
		Scanned:    len(ips),
		DurationMs: time.Since(start).Milliseconds(),
		Hosts:      hosts,
		Links:      links,
	}, nil
}

func probeHost(ctx context.Context, ip, community string, timeout time.Duration) (DiscoveredHost, []string, bool) {
	pingRes := monitoring.ExecuteMonitor(ctx, model.Monitor{Kind: "icmp", Target: ip, TimeoutMS: int(timeout.Milliseconds())})
	openPorts := []int{}
	for _, port := range []int{22, 80, 443, 8291, 9100, 3389, 445} {
		d := net.Dialer{Timeout: minDuration(timeout/2, 350*time.Millisecond)}
		conn, err := d.DialContext(ctx, "tcp", fmt.Sprintf("%s:%d", ip, port))
		if err == nil {
			_ = conn.Close()
			openPorts = append(openPorts, port)
		}
	}
	if !pingRes.OK && len(openPorts) == 0 {
		return DiscoveredHost{}, nil, false
	}

	h := DiscoveredHost{
		IP:        ip,
		RTTMs:     pingRes.Value,
		OpenPorts: openPorts,
		Template:  "generic",
	}
	var neighborNames []string
	if strings.TrimSpace(community) != "" {
		c := snmp.New(ip, community, timeout)
		if sys, err := c.PollSystem(ctx); err == nil {
			h.SNMPOK = true
			h.Hostname = sys.SysName
			h.SysDescr = sys.SysDescr
			h.Vendor = sys.Vendor
			if ifaces, err := c.PollInterfaces(ctx); err == nil {
				for _, it := range ifaces {
					if h.MAC == "" && it.MAC != "" && it.MAC != "00:00:00:00:00:00" {
						h.MAC = it.MAC
					}
					h.Interfaces = append(h.Interfaces, DiscoveredInterface{
						IfIndex: it.IfIndex, Name: it.Name, SpeedBps: it.SpeedBps, Status: it.Status, MAC: it.MAC,
					})
				}
			}
			for _, n := range c.PollNeighbors(ctx) {
				if n.RemoteName != "" {
					neighborNames = append(neighborNames, n.RemoteName)
				}
			}
		}
	}
	if h.Hostname == "" {
		if names, err := net.LookupAddr(ip); err == nil && len(names) > 0 {
			h.Hostname = strings.TrimSuffix(names[0], ".")
		}
	}
	if h.Vendor == "" && h.MAC != "" {
		h.Vendor = VendorFromOUI(h.MAC)
	}
	h.Template = inferTemplate(h)
	return h, neighborNames, true
}

func inferTemplate(h DiscoveredHost) string {
	low := strings.ToLower(h.Vendor + " " + h.SysDescr + " " + h.Hostname)
	hasPort := func(p int) bool {
		for _, op := range h.OpenPorts {
			if op == p {
				return true
			}
		}
		return false
	}
	switch {
	case strings.Contains(low, "mikrotik") || strings.Contains(low, "routeros") || hasPort(8291):
		return "mikrotik_router"
	case strings.Contains(low, "opnsense") || strings.Contains(low, "pfsense") || strings.Contains(low, "forti"):
		return "firewall"
	case hasPort(9100) || strings.Contains(low, "printer") || strings.Contains(low, "laserjet") || strings.Contains(low, "brother"):
		return "printer"
	case strings.Contains(low, "switch") || strings.Contains(low, "catalyst") || strings.Contains(low, "procurve"):
		return "snmp_switch"
	case strings.Contains(low, "unifi") || strings.Contains(low, "ubiquiti") || strings.Contains(low, "access point"):
		return "ap_wifi"
	case hasPort(3389) || hasPort(445) || strings.Contains(low, "windows") || strings.Contains(low, "linux"):
		return "server"
	default:
		return "generic"
	}
}

// VendorFromOUI maps common networking MAC prefixes to vendors.
func VendorFromOUI(mac string) string {
	clean := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(mac), "-", ":"))
	if len(clean) < 8 {
		return ""
	}
	oui := clean[:8]
	table := map[string]string{
		"18:fd:74": "MikroTik",
		"d4:ca:6d": "MikroTik",
		"4c:5e:0c": "MikroTik",
		"64:d1:54": "MikroTik",
		"cc:2d:e0": "MikroTik",
		"74:4d:28": "MikroTik",
		"dc:2c:6e": "MikroTik",
		"24:5a:4c": "Ubiquiti",
		"78:8a:20": "Ubiquiti",
		"f0:9f:c2": "Ubiquiti",
		"dc:9f:db": "Ubiquiti",
		"3c:2a:f4": "Brother",
		"50:81:40": "HP",
		"3c:d9:2b": "HP",
		"00:1b:21": "Intel",
		"00:50:56": "VMware",
		"00:0c:29": "VMware",
		"52:54:00": "QEMU / KVM",
		"b8:27:eb": "Raspberry Pi",
		"dc:a6:32": "Raspberry Pi",
		"00:11:32": "Synology",
	}
	return table[oui]
}

func ipToUint32(s string) uint32 {
	ip := net.ParseIP(s).To4()
	if ip == nil {
		return 0
	}
	return binary.BigEndian.Uint32(ip)
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

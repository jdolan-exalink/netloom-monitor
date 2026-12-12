package monitoring

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/model"
)

var validMonitorKinds = map[string]bool{
	"icmp":       true,
	"ping":       true,
	"tcp":        true,
	"udp":        true,
	"http":       true,
	"https":      true,
	"iis":        true,
	"dns":        true,
	"tls":        true,
	"ssl":        true,
	"snmp":       true,
	"ssh":        true,
	"telnet":     true,
	"ftp":        true,
	"mysql":      true,
	"mariadb":    true,
	"postgresql": true,
	"postgres":   true,
	"mssql":      true,
	"mongodb":    true,
	"redis":      true,
	"smtp":       true,
	"imap":       true,
	"pop3":       true,
	"ldap":       true,
	"rdp":        true,
	"smb":        true,
	"ntp":        true,
	"unifi":      true,
	"proxmox":    true,
	"docker":     true,
	"mqtt":       true,
	"vnc":        true,
	"sip":        true,
	"winbox":     true,
	"netbird":    true,
	"wireguard":  true,
}

// IsValidMonitorKind reports whether kind is a supported active probe type.
func IsValidMonitorKind(kind string) bool {
	return validMonitorKinds[strings.ToLower(strings.TrimSpace(kind))]
}

// executeExtendedProbe handles all protocol-specific service checks beyond the
// core ICMP/TCP/HTTP/DNS/TLS/SNMP probes. Returns (result, handled).
func executeExtendedProbe(ctx context.Context, mon model.Monitor, cfg map[string]any, target string, timeout time.Duration) (ProbeResult, bool) {
	port := 0
	if p, ok := cfg["port"].(float64); ok && p > 0 {
		port = int(p)
	}
	kind := strings.ToLower(strings.TrimSpace(mon.Kind))
	switch kind {
	case "mysql", "mariadb":
		return probeMySQL(ctx, target, defaultPort(port, 3306), timeout), true
	case "postgresql", "postgres":
		return probePostgreSQL(ctx, target, defaultPort(port, 5432), timeout), true
	case "ssh":
		return probeBannerTCP(ctx, target, defaultPort(port, 22), timeout, "SSH-", "SSH"), true
	case "ftp":
		return probeBannerTCP(ctx, target, defaultPort(port, 21), timeout, "220", "FTP"), true
	case "telnet":
		return probeTelnet(ctx, target, defaultPort(port, 23), timeout), true
	case "smtp":
		return probeBannerTCP(ctx, target, defaultPort(port, 25), timeout, "220", "SMTP"), true
	case "imap":
		return probeIMAP(ctx, target, defaultPort(port, 143), timeout), true
	case "pop3":
		return probePOP3(ctx, target, defaultPort(port, 110), timeout), true
	case "redis":
		return probeRedis(ctx, target, defaultPort(port, 6379), timeout), true
	case "rdp":
		return probeRDP(ctx, target, defaultPort(port, 3389), timeout), true
	case "ntp":
		return probeNTP(ctx, target, defaultPort(port, 123), timeout), true
	case "iis":
		return probeIIS(ctx, target, port, timeout), true
	case "unifi":
		return probeUniFi(ctx, target, defaultPort(port, 8443), timeout), true
	case "proxmox":
		return probeProxmoxAPI(ctx, target, defaultPort(port, 8006), timeout), true
	case "docker":
		return probeDockerAPI(ctx, target, defaultPort(port, 2375), timeout), true
	case "netbird":
		return probeNetBird(ctx, target, port, timeout), true
	case "wireguard":
		return probeWireGuard(ctx, target, defaultPort(port, 51820), timeout), true
	case "ldap":
		p := defaultPort(port, 389)
		if p == 636 {
			return probeTLS(ctx, withPort(target, 636), timeout), true
		}
		return probeTCP(ctx, target, p, timeout), true
	case "mssql":
		return probeTCP(ctx, target, defaultPort(port, 1433), timeout), true
	case "mongodb":
		return probeTCP(ctx, target, defaultPort(port, 27017), timeout), true
	case "smb":
		return probeTCP(ctx, target, defaultPort(port, 445), timeout), true
	case "mqtt":
		return probeTCP(ctx, target, defaultPort(port, 1883), timeout), true
	case "vnc":
		return probeBannerTCP(ctx, target, defaultPort(port, 5900), timeout, "RFB ", "VNC"), true
	case "sip":
		return probeTCP(ctx, target, defaultPort(port, 5060), timeout), true
	case "winbox":
		return probeTCP(ctx, target, defaultPort(port, 8291), timeout), true
	case "udp":
		return probeUDP(ctx, target, defaultPort(port, 51820), timeout), true
	default:
		return ProbeResult{}, false
	}
}

func defaultPort(p, fallback int) int {
	if p > 0 {
		return p
	}
	return fallback
}

func withPort(target string, fallbackPort int) string {
	if _, _, err := net.SplitHostPort(target); err == nil {
		return target
	}
	return net.JoinHostPort(stripHostPort(target), strconv.Itoa(fallbackPort))
}

// probeMySQL validates a real MySQL/MariaDB server greeting packet (protocol v10)
// and extracts the server version string.
func probeMySQL(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	buf := make([]byte, 256)
	n, err := conn.Read(buf)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil || n < 6 {
		return ProbeResult{OK: false, ErrMsg: "MySQL: no handshake greeting", CheckedAt: now}
	}
	proto := buf[4]
	if proto == 0xff {
		// Error packet (e.g. host not allowed to connect) still proves MySQL is listening!
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "MySQL/MariaDB activo (acceso restringido por host)", CheckedAt: now}
	}
	if proto != 10 && proto != 9 {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("MySQL: protocolo inesperado (%d)", proto), CheckedAt: now}
	}
	verEnd := bytes.IndexByte(buf[5:n], 0)
	ver := ""
	if verEnd > 0 {
		ver = string(buf[5 : 5+verEnd])
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "MySQL " + ver, CheckedAt: now}
}

// probePostgreSQL sends a real PostgreSQL SSLRequest (8 bytes) and validates
// the single-byte 'S' (SSL) or 'N' (no SSL) protocol response.
func probePostgreSQL(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	// Standard PostgreSQL SSLRequest: length=8, code=80877103 (0x04d2162f)
	sslReq := []byte{0x00, 0x00, 0x00, 0x08, 0x04, 0xd2, 0x16, 0x2f}
	if _, err := conn.Write(sslReq); err != nil {
		return ProbeResult{OK: false, ErrMsg: "PostgreSQL write failed: " + err.Error(), CheckedAt: now}
	}
	resp := make([]byte, 1)
	if _, err := io.ReadFull(conn, resp); err != nil {
		return ProbeResult{OK: false, ErrMsg: "PostgreSQL: sin respuesta al handshake", CheckedAt: now}
	}
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if resp[0] == 'S' {
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "PostgreSQL OK (SSL habilitado)", CheckedAt: now}
	}
	if resp[0] == 'N' {
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "PostgreSQL OK (sin SSL)", CheckedAt: now}
	}
	return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("PostgreSQL: respuesta inesperada (0x%02x)", resp[0]), CheckedAt: now}
}

func probeBannerTCP(ctx context.Context, target string, port int, timeout time.Duration, prefix, label string) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	line, err := bufio.NewReader(conn).ReadString('\n')
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	banner := strings.TrimSpace(line)
	if err != nil && banner == "" {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("%s: sin banner (%v)", label, err), CheckedAt: now}
	}
	if prefix != "" && !strings.HasPrefix(banner, prefix) {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("%s: banner inesperado (%s)", label, banner), CheckedAt: now}
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: banner, CheckedAt: now}
}

func probeTelnet(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(minDuration(timeout, 1500*time.Millisecond)))
	buf := make([]byte, 128)
	n, _ := conn.Read(buf)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	detail := "Telnet OK"
	if n > 0 && buf[0] == 0xff {
		detail = "Telnet IAC negociación OK"
	} else if n > 0 {
		detail = "Telnet: " + strings.TrimSpace(string(buf[:n]))
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: detail, CheckedAt: now}
}

func probeIMAP(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	addr := withPort(target, port)
	if strings.HasSuffix(addr, ":993") {
		return probeBannerTLS(ctx, addr, timeout, "* OK", "IMAPS")
	}
	return probeBannerTCP(ctx, target, port, timeout, "* OK", "IMAP")
}

func probePOP3(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	addr := withPort(target, port)
	if strings.HasSuffix(addr, ":995") {
		return probeBannerTLS(ctx, addr, timeout, "+OK", "POP3S")
	}
	return probeBannerTCP(ctx, target, port, timeout, "+OK", "POP3")
}

func probeBannerTLS(ctx context.Context, addr string, timeout time.Duration, prefix, label string) ProbeResult {
	now := time.Now().UTC()
	d := &net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := tls.DialWithDialer(d, "tcp", addr, &tls.Config{InsecureSkipVerify: true}) //nolint:gosec
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	line, err := bufio.NewReader(conn).ReadString('\n')
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	banner := strings.TrimSpace(line)
	if err != nil && banner == "" {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("%s: sin banner", label), CheckedAt: now}
	}
	if prefix != "" && !strings.HasPrefix(banner, prefix) {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("%s: banner inesperado (%s)", label, banner), CheckedAt: now}
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: banner, CheckedAt: now}
}

func probeRedis(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	_, _ = conn.Write([]byte("PING\r\n"))
	line, err := bufio.NewReader(conn).ReadString('\n')
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	resp := strings.TrimSpace(line)
	if err != nil && resp == "" {
		return ProbeResult{OK: false, ErrMsg: "Redis: sin respuesta", CheckedAt: now}
	}
	if strings.HasPrefix(resp, "+PONG") || strings.HasPrefix(resp, "-NOAUTH") {
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "Redis " + resp, CheckedAt: now}
	}
	return ProbeResult{OK: false, ErrMsg: "Redis: respuesta inesperada (" + resp + ")", CheckedAt: now}
}

// probeRDP sends a minimal TPKT + X.224 Connection Request and verifies X.224 CC.
func probeRDP(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	// TPKT v3 (len=19) + X.224 CR + RDP Negotiation Request (TLS/CredSSP)
	req := []byte{
		0x03, 0x00, 0x00, 0x13,
		0x0e, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x01, 0x00, 0x08, 0x00, 0x03, 0x00, 0x00, 0x00,
	}
	_, _ = conn.Write(req)
	buf := make([]byte, 32)
	n, err := conn.Read(buf)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil || n < 6 {
		// Some RDP gateways close on NLA; TCP connect already proved port 3389 is open.
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "RDP TCP activo", CheckedAt: now}
	}
	if buf[0] == 0x03 && buf[5] == 0xd0 {
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "RDP X.224 handshake OK", CheckedAt: now}
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "RDP activo", CheckedAt: now}
}

// probeNTP sends a real 48-byte NTPv4 client request over UDP and verifies server response.
func probeNTP(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "udp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	req := make([]byte, 48)
	req[0] = 0x23 // LI=0, VN=4, Mode=3 (client)
	if _, err := conn.Write(req); err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	resp := make([]byte, 48)
	n, err := conn.Read(resp)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil || n < 48 {
		return ProbeResult{OK: false, ErrMsg: "NTP: sin respuesta UDP", CheckedAt: now}
	}
	stratum := resp[1]
	_ = binary.BigEndian.Uint32(resp[40:44])
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: fmt.Sprintf("NTP OK (stratum %d)", stratum), CheckedAt: now}
}

// probeIIS probes Microsoft IIS HTTP/HTTPS, accepting 2xx/3xx/401/403 and
// reporting the Server header (e.g. Microsoft-IIS/10.0).
func probeIIS(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	u := target
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		if port == 443 {
			u = "https://" + target
		} else if port > 0 && port != 80 {
			u = fmt.Sprintf("http://%s:%d", stripHostPort(target), port)
		} else {
			u = "http://" + target
		}
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	start := time.Now()
	resp, err := client.Do(req)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	_ = resp.Body.Close()
	ok := (resp.StatusCode >= 200 && resp.StatusCode < 400) || resp.StatusCode == 401 || resp.StatusCode == 403
	srv := resp.Header.Get("Server")
	detail := fmt.Sprintf("HTTP %d", resp.StatusCode)
	if srv != "" {
		detail += " · " + srv
	}
	errMsg := ""
	if !ok {
		errMsg = detail
	}
	return ProbeResult{OK: ok, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: detail, ErrMsg: errMsg, CheckedAt: now}
}

// probeUniFi queries the Ubiquiti UniFi Network Controller /status endpoint.
func probeUniFi(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	u := target
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		host := stripHostPort(target)
		if _, pStr, err := net.SplitHostPort(target); err == nil && pStr != "" {
			u = fmt.Sprintf("https://%s:%s/status", host, pStr)
		} else {
			u = fmt.Sprintf("https://%s:%d/status", host, port)
		}
	} else if !strings.Contains(strings.TrimPrefix(strings.TrimPrefix(u, "https://"), "http://"), "/") {
		u += "/status"
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	start := time.Now()
	resp, err := client.Do(req)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	var env struct {
		Meta struct {
			RC            string `json:"rc"`
			ServerVersion string `json:"server_version"`
		} `json:"meta"`
	}
	if json.Unmarshal(raw, &env) == nil && env.Meta.RC == "ok" {
		detail := "UniFi OK"
		if env.Meta.ServerVersion != "" {
			detail = "UniFi " + env.Meta.ServerVersion
		}
		return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: detail, CheckedAt: now}
	}
	ok := resp.StatusCode >= 200 && resp.StatusCode < 400
	errMsg := ""
	if !ok {
		errMsg = fmt.Sprintf("UniFi HTTP %d", resp.StatusCode)
	}
	return ProbeResult{OK: ok, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: fmt.Sprintf("UniFi HTTP %d", resp.StatusCode), ErrMsg: errMsg, CheckedAt: now}
}

func probeProxmoxAPI(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	u := target
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		u = fmt.Sprintf("https://%s:%d/api2/json/version", stripHostPort(target), port)
	}
	// Proxmox returns 401 on /api2/json/version without token — 200 or 401 proves pveproxy is alive!
	res := probeIIS(ctx, u, port, timeout)
	if res.OK {
		res.Detail = "Proxmox VE " + res.Detail
	}
	return res
}

func probeDockerAPI(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	u := target
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		scheme := "http"
		if port == 2376 {
			scheme = "https"
		}
		u = fmt.Sprintf("%s://%s:%d/_ping", scheme, stripHostPort(target), port)
	}
	return probeHTTP(ctx, u, timeout)
}

// probeNetBird supports both NetBird Management/Signal servers (HTTPS/gRPC
// ports 443/33073/10000) and NetBird VPN Exit/Routing peers (ICMP tunnel check).
func probeNetBird(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
		return probeIIS(ctx, target, port, timeout)
	}
	if _, pStr, err := net.SplitHostPort(target); err == nil && pStr != "" {
		return probeTCP(ctx, target, port, timeout)
	}
	if port > 0 {
		return probeTCP(ctx, target, port, timeout)
	}
	// Try common NetBird Management/Signal TCP ports first, then fall back to ICMP reachability (VPN exit peer).
	for _, p := range []int{443, 33073, 10000} {
		res := probeTCP(ctx, target, p, minDuration(timeout/2, 1200*time.Millisecond))
		if res.OK {
			res.Detail = fmt.Sprintf("NetBird activo (TCP:%d)", p)
			return res
		}
	}
	res := probeICMP(ctx, target, timeout)
	if res.OK {
		res.Detail = "NetBird VPN peer alcanzable (ICMP)"
	}
	return res
}

// probeWireGuard checks a WireGuard VPN gateway/exit:
//  1. Sends a UDP probe to the WireGuard listen port (default 51820) — if the
//     remote host actively rejects with ICMP Port Unreachable, marks it DOWN.
//  2. Verifies host/tunnel reachability via ICMP echo so real latency is recorded.
func probeWireGuard(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	host := stripHostPort(target)
	if h, pStr, err := net.SplitHostPort(target); err == nil {
		host = h
		if p, err := strconv.Atoi(pStr); err == nil && p > 0 {
			port = p
		}
	}
	// First check host/tunnel reachability via ICMP.
	pingRes := probeICMP(ctx, host, timeout)
	if !pingRes.OK {
		return ProbeResult{OK: false, ErrMsg: "WireGuard VPN no alcanzable (" + pingRes.ErrMsg + ")", CheckedAt: now}
	}
	// Verify the UDP port is not actively refusing packets (ICMP Port Unreachable).
	udpRes := probeUDP(ctx, host, port, minDuration(timeout/2, 900*time.Millisecond))
	if !udpRes.OK && strings.Contains(strings.ToLower(udpRes.ErrMsg), "refused") {
		return ProbeResult{OK: false, ErrMsg: fmt.Sprintf("WireGuard UDP:%d cerrado (port unreachable)", port), CheckedAt: now}
	}
	pingRes.Detail = fmt.Sprintf("WireGuard VPN activo (UDP:%d · %.1f ms)", port, pingRes.Value)
	return pingRes
}

func probeUDP(ctx context.Context, target string, port int, timeout time.Duration) ProbeResult {
	now := time.Now().UTC()
	addr := withPort(target, port)
	d := net.Dialer{Timeout: timeout}
	start := time.Now()
	conn, err := d.DialContext(ctx, "udp", addr)
	if err != nil {
		return ProbeResult{OK: false, ErrMsg: err.Error(), CheckedAt: now}
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(minDuration(timeout, 900*time.Millisecond)))
	_, _ = conn.Write([]byte{0x00})
	buf := make([]byte, 64)
	_, rErr := conn.Read(buf)
	rtt := float64(time.Since(start).Microseconds()) / 1000.0
	if rErr != nil {
		if ne, ok := rErr.(net.Error); ok && ne.Timeout() {
			// Open|filtered UDP (standard for silent UDP daemons like WireGuard).
			return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "UDP open|filtered", CheckedAt: now}
		}
		return ProbeResult{OK: false, ErrMsg: rErr.Error(), CheckedAt: now}
	}
	return ProbeResult{OK: true, Value: rtt, Metric: "latency_ms", Unit: "ms", Detail: "UDP respuesta OK", CheckedAt: now}
}

func minDuration(a, b time.Duration) time.Duration {
	if a > 0 && a < b {
		return a
	}
	return b
}

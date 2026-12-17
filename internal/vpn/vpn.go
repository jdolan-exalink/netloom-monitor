// Package vpn holds the read-only drivers that talk to the VPN control
// planes MonitorLoom monitors: NetBird, NetLoom 2.0, MikroTik WireGuard and
// OPNsense WireGuard. Every driver only reads; nothing here can change a
// peer, a policy or a tunnel on the remote side (ADR 0008).
package vpn

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// Driver selectors stored in vpn_services.kind.
const (
	KindNetBird  = "netbird"
	KindNetLoom  = "netloom"
	KindMikroTik = "mikrotik_wg"
	KindOPNsense = "opnsense_wg"
)

// Kinds lists every supported driver in the order the UI shows them.
var Kinds = []string{KindNetBird, KindNetLoom, KindMikroTik, KindOPNsense}

// NetBird authentication modes: a personal access token, an OAuth2
// client-credentials pair, or the dashboard's own user and password
// (resource-owner password grant at the identity provider).
const (
	AuthModePAT      = "pat"
	AuthModeOAuth    = "oauth"
	AuthModePassword = "password"
)

// ValidAuthMode reports whether mode is one of the supported ones.
func ValidAuthMode(mode string) bool {
	switch mode {
	case AuthModePAT, AuthModeOAuth, AuthModePassword, "":
		return true
	}
	return false
}

// AuthModes lists the NetBird options in the order the wizard shows them.
func AuthModes() []string {
	return []string{AuthModePAT, AuthModePassword, AuthModeOAuth}
}

// ValidKind reports whether kind selects a known driver.
func ValidKind(kind string) bool {
	for _, k := range Kinds {
		if k == kind {
			return true
		}
	}
	return false
}

// Label returns the human name of a driver kind.
func Label(kind string) string {
	switch kind {
	case KindNetBird:
		return "NetBird"
	case KindNetLoom:
		return "NetLoom 2.0"
	case KindMikroTik:
		return "MikroTik WireGuard"
	case KindOPNsense:
		return "OPNsense WireGuard"
	}
	return kind
}

// Peer is one connected user (or site-to-site peer) as the provider reports
// it. RXBytes/TXBytes are cumulative counters when Snapshot.Cumulative is
// set, otherwise they describe the window covered by the snapshot.
type Peer struct {
	ID             string     `json:"id"`
	Name           string     `json:"name"`
	User           string     `json:"user,omitempty"`
	IP             string     `json:"ip,omitempty"`
	Endpoint       string     `json:"endpoint,omitempty"`
	OS             string     `json:"os,omitempty"`
	Online         bool       `json:"online"`
	Disabled       bool       `json:"disabled"`
	LastHandshake  time.Time  `json:"last_handshake,omitempty"`
	ConnectedSince *time.Time `json:"connected_since,omitempty"`
	RXBytes        int64      `json:"rx_bytes"`
	TXBytes        int64      `json:"tx_bytes"`
	RXBps          float64    `json:"rx_bps,omitempty"`
	TXBps          float64    `json:"tx_bps,omitempty"`
	// HasTraffic is false when the provider does not expose byte counters
	// for this peer at all (NetBird without the traffic events API).
	HasTraffic bool `json:"has_traffic"`
}

// Snapshot is the result of one read against a VPN provider.
type Snapshot struct {
	Peers      []Peer `json:"peers"`
	Online     int    `json:"online"`
	HasTraffic bool   `json:"has_traffic"`
	// Cumulative tells the poller whether byte counters grow monotonically
	// (WireGuard dumps) or describe only the polled window (NetBird events).
	Cumulative bool      `json:"cumulative"`
	FetchedAt  time.Time `json:"fetched_at"`
}

// Config is the decrypted connection data of one VPN service.
type Config struct {
	Kind      string `json:"kind"`
	BaseURL   string `json:"base_url"`
	VerifyTLS bool   `json:"verify_tls"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
	// APIKey/APISecret cover NetBird tokens and the OPNsense key pair.
	APIKey    string `json:"api_key,omitempty"`
	APISecret string `json:"api_secret,omitempty"`
	DeviceID  string `json:"device_id,omitempty"`
	// NetBird authentication: "pat" uses APIKey as a personal access token,
	// "oauth" exchanges ClientID/ClientSecret at TokenURL for a JWT.
	AuthMode     string `json:"auth_mode,omitempty"`
	TokenURL     string `json:"token_url,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
	// Since is the start of the window a windowed provider (NetBird events)
	// should report. The poller sets it from the previous check; it is never
	// part of the sealed JSON.
	Since time.Time `json:"-"`
}

// Driver reads the current state of one VPN service.
type Driver interface {
	Kind() string
	Fetch(ctx context.Context) (Snapshot, error)
}

// New builds the driver for cfg. Unknown kinds are rejected so a typo in the
// database never falls through to a generic HTTP call.
func New(cfg Config) (Driver, error) {
	switch cfg.Kind {
	case KindNetBird:
		return &netBirdDriver{cfg: cfg}, nil
	case KindNetLoom:
		return &netLoomDriver{cfg: cfg}, nil
	case KindMikroTik:
		return newMikroTikDriver(cfg)
	case KindOPNsense:
		return &opnsenseDriver{cfg: cfg}, nil
	}
	return nil, fmt.Errorf("unsupported vpn kind %q", cfg.Kind)
}

// Check performs a cheap read to validate connectivity and credentials. It
// is what the "Probar conexión" button runs.
func Check(ctx context.Context, cfg Config) (Snapshot, error) {
	d, err := New(cfg)
	if err != nil {
		return Snapshot{}, err
	}
	return d.Fetch(ctx)
}

// Capabilities reports what a provider can expose, so the UI can explain a
// missing traffic column instead of showing zeros.
func Capabilities(kind string, hasTraffic bool) map[string]any {
	return map[string]any{
		"driver":           kind,
		"online_users":     true,
		"per_user_traffic": hasTraffic,
		"last_handshake":   kind != KindNetBird,
	}
}

// normalizeBaseURL trims spaces and trailing slashes; an empty URL for
// NetBird means the public cloud API.
func NormalizeBaseURL(kind, raw string) (string, error) {
	url := strings.TrimSpace(strings.TrimRight(raw, "/"))
	if url == "" {
		if kind == KindNetBird {
			return "https://api.netbird.io", nil
		}
		return "", fmt.Errorf("url is required")
	}
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		url = "https://" + url
	}
	return url, nil
}

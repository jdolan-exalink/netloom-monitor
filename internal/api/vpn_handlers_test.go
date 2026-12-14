package api

import (
	"strings"
	"testing"
	"time"

	"github.com/monitorloom/monitorloom/internal/store"
	"github.com/monitorloom/monitorloom/internal/vpn"
)

// TestVPNRequestNormalize covers the settings validation of every driver:
// required secrets, URL normalisation, interval bounds and device pinning.
func TestVPNRequestNormalize(t *testing.T) {
	cases := []struct {
		name        string
		req         vpnServiceRequest
		needName    bool
		needSecrets bool
		wantErr     string
		checkAuth   bool
		wantAuth    string
		wantAPIKey  string
	}{
		{
			name:        "netbird with token",
			req:         vpnServiceRequest{Kind: vpn.KindNetBird, BaseURL: "api.netbird.io/", APIKey: "nbp_x"},
			needSecrets: true,
		},
		{
			name:        "netbird without token",
			req:         vpnServiceRequest{Kind: vpn.KindNetBird},
			needSecrets: true,
			wantErr:     "api_key",
		},
		{
			name:        "netbird keeps an existing secret",
			req:         vpnServiceRequest{Kind: vpn.KindNetBird, BaseURL: "https://api.netbird.io"},
			needSecrets: false,
		},
		{
			name:        "netloom needs user and password",
			req:         vpnServiceRequest{Kind: vpn.KindNetLoom, BaseURL: "https://vpn.example.com", Username: "admin"},
			needSecrets: true,
			wantErr:     "username and password",
		},
		{
			name:        "opnsense needs key pair",
			req:         vpnServiceRequest{Kind: vpn.KindOPNsense, BaseURL: "https://fw.example.com", APIKey: "k"},
			needSecrets: true,
			wantErr:     "user and password (or api key",
		},
		{
			name:        "unknown kind",
			req:         vpnServiceRequest{Kind: "openvpn", Name: "x"},
			needName:    true,
			needSecrets: true,
			wantErr:     "unsupported vpn kind",
		},
		{
			name:        "name required",
			req:         vpnServiceRequest{Kind: vpn.KindNetBird, APIKey: "nbp_x"},
			needName:    true,
			needSecrets: true,
			wantErr:     "name is required",
		},
		{
			name: "interval bounds",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, APIKey: "nbp_x", Name: "x", IntervalSeconds: 5,
			},
			needName:    true,
			needSecrets: true,
			wantErr:     "interval_seconds",
		},
		{
			name: "device must be a uuid",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, APIKey: "nbp_x", Name: "x", DeviceID: "not-a-uuid",
			},
			needName:    true,
			needSecrets: true,
			wantErr:     "device_id",
		},
		{
			name: "netbird defaults to a personal access token",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, APIKey: "nbp_x", Name: "x",
			},
			needName:    true,
			needSecrets: true,
			checkAuth:   true,
			wantAuth:    vpn.AuthModePAT,
		},
		{
			name: "netbird oauth without the idp pair",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, AuthMode: vpn.AuthModeOAuth, Name: "x",
				TokenURL: "https://sso.example.com/token", ClientID: "monitor",
			},
			needName:    true,
			needSecrets: true,
			wantErr:     "token_url, client_id and client_secret",
		},
		{
			name: "netbird oauth with the idp pair",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, AuthMode: vpn.AuthModeOAuth, Name: "x",
				TokenURL: "sso.example.com/token", ClientID: "monitor", ClientSecret: "s3cret",
			},
			needName:    true,
			needSecrets: true,
			checkAuth:   true,
			wantAuth:    vpn.AuthModeOAuth,
		},
		{
			name: "oauth mode is ignored for other providers",
			req: vpnServiceRequest{
				Kind: vpn.KindOPNsense, AuthMode: vpn.AuthModeOAuth, Name: "x",
				BaseURL: "https://fw.local", APIKey: "k", APISecret: "s",
			},
			needName:    true,
			needSecrets: true,
			checkAuth:   true,
			wantAuth:    "",
		},
		{
			name: "netbird password mode works without explicit idp url",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, AuthMode: vpn.AuthModePassword, Name: "x",
				BaseURL: "https://vpn.local", Username: "ana@example.com", Password: "secreta",
			},
			needName:    true,
			needSecrets: true,
			checkAuth:   true,
			wantAuth:    vpn.AuthModePassword,
		},
		{
			name: "netbird password mode requires username and password",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, AuthMode: vpn.AuthModePassword, Name: "x",
				BaseURL: "https://vpn.local", Username: "ana@example.com",
			},
			needName:    true,
			needSecrets: true,
			wantErr:     "username and password",
		},
		{
			name: "netbird password mode with bare idp host normalizes scheme",
			req: vpnServiceRequest{
				Kind: vpn.KindNetBird, AuthMode: vpn.AuthModePassword, Name: "x",
				TokenURL: "sso.example.com/realms/netbird",
				Username: "ana@example.com", Password: "secreta",
			},
			needName:    true,
			needSecrets: true,
			checkAuth:   true,
			wantAuth:    vpn.AuthModePassword,
		},
		{
			name: "opnsense accepts a plain user and password",
			req: vpnServiceRequest{
				Kind: vpn.KindOPNsense, Name: "x", BaseURL: "https://fw.local",
				Username: "admin", Password: "s3cret",
			},
			needName:    true,
			needSecrets: true,
			wantAPIKey:  "admin",
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			req := testCase.req
			err := req.normalize(testCase.needName, testCase.needSecrets)
			if testCase.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				if req.IntervalSeconds != 60 && req.IntervalSeconds != testCase.req.IntervalSeconds {
					t.Fatalf("interval default not applied: %d", req.IntervalSeconds)
				}
				if !strings.HasPrefix(req.BaseURL, "http") {
					t.Fatalf("url must be absolute: %q", req.BaseURL)
				}
				if testCase.checkAuth && req.AuthMode != testCase.wantAuth {
					t.Fatalf("auth mode: got %q want %q", req.AuthMode, testCase.wantAuth)
				}
				if (req.AuthMode == vpn.AuthModeOAuth || req.AuthMode == vpn.AuthModePassword) &&
					req.TokenURL != "" && !strings.HasPrefix(req.TokenURL, "http") {
					t.Fatalf("token url must be absolute: %q", req.TokenURL)
				}
				if testCase.wantAPIKey != "" && req.APIKey != testCase.wantAPIKey {
					t.Fatalf("api key: got %q want %q", req.APIKey, testCase.wantAPIKey)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), testCase.wantErr) {
				t.Fatalf("expected %q error, got %v", testCase.wantErr, err)
			}
		})
	}
}

// TestNormalizeBaseURLChecksDefaults makes sure an empty NetBird URL points
// at the public API while the other drivers refuse to guess.
func TestNormalizeBaseURLChecksDefaults(t *testing.T) {
	if got, err := vpn.NormalizeBaseURL(vpn.KindNetBird, ""); err != nil || got != "https://api.netbird.io" {
		t.Fatalf("netbird default: %q %v", got, err)
	}
	if _, err := vpn.NormalizeBaseURL(vpn.KindNetLoom, ""); err == nil {
		t.Fatal("netloom must require a url")
	}
	if got, err := vpn.NormalizeBaseURL(vpn.KindOPNsense, "fw.local/"); err != nil || got != "https://fw.local" {
		t.Fatalf("scheme and slash normalisation: %q %v", got, err)
	}
}

// TestDownsampleVPNPoints keeps the series short for the charts while the
// newest point (the current total) always survives.
func TestDownsampleVPNPoints(t *testing.T) {
	makePoints := func(n int) []vpnTrafficPoint {
		points := make([]vpnTrafficPoint, 0, n)
		base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		for i := 0; i < n; i++ {
			points = append(points, vpnTrafficPoint{T: base.Add(time.Duration(i) * time.Minute), RX: int64(i)})
		}
		return points
	}

	if got := downsampleVPNPoints(makePoints(10), maxVPNPoints); len(got) != 10 {
		t.Fatalf("short series must stay untouched, got %d", len(got))
	}

	series := makePoints(5000)
	got := downsampleVPNPoints(series, maxVPNPoints)
	if len(got) == 0 || len(got) > maxVPNPoints+1 {
		t.Fatalf("downsampled length must respect the cap, got %d", len(got))
	}
	if !got[len(got)-1].T.Equal(series[len(series)-1].T) {
		t.Fatal("the newest sample must be preserved exactly")
	}
	if got[0].T.After(got[len(got)-1].T) {
		t.Fatal("points must stay in chronological order")
	}
}

// TestBuildVPNTrafficFoldsSamples checks that each peer keeps its last known
// counters, its display names and one point per poll.
func TestBuildVPNTrafficFoldsSamples(t *testing.T) {
	at := func(minute int) time.Time {
		return time.Date(2026, 1, 1, 0, minute, 0, 0, time.UTC)
	}
	rx1, tx1 := int64(100), int64(10)
	rx2, tx2 := int64(300), int64(30)

	samples := []store.VPNSample{
		{PeerID: "a", PeerName: "laptop", UserName: "ana@example.com", Online: true, RXBytes: &rx1, TXBytes: &tx1, RecordedAt: at(0)},
		{PeerID: "b", PeerName: "pc", Online: false, RecordedAt: at(0)},
		{PeerID: "a", PeerName: "laptop", UserName: "ana@example.com", Online: true, RXBytes: &rx2, TXBytes: &tx2, RecordedAt: at(1)},
	}

	response := buildVPNTraffic(24, samples)
	if len(response.Peers) != 2 {
		t.Fatalf("expected two peers, got %d", len(response.Peers))
	}
	peer := response.Peers[0]
	if peer.ID != "a" || peer.RXBytes != 300 || peer.TXBytes != 30 {
		t.Fatalf("last cumulative counters must win: %+v", peer)
	}
	if peer.User != "ana@example.com" || len(peer.Samples) != 2 {
		t.Fatalf("peer=%+v", peer)
	}
	if response.Hours != 24 {
		t.Fatalf("hours=%d", response.Hours)
	}
}

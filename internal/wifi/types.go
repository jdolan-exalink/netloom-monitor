package wifi

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"sort"
	"strings"
	"time"
)

const (
	KindUniFi = "unifi"
	KindOmada = "omada"
)

func ValidKind(kind string) bool {
	return kind == KindUniFi || kind == KindOmada
}

// Config holds connection parameters for a UniFi or Omada controller.
type Config struct {
	Kind      string
	BaseURL   string
	SiteName  string
	VerifyTLS bool
	Username  string
	Password  string
	APIKey    string // Optional UniFi API key
}

// AccessPoint represents one wireless AP managed by the controller.
type AccessPoint struct {
	MAC          string  `json:"mac"`
	Name         string  `json:"name"`
	IP           string  `json:"ip"`
	Model        string  `json:"model,omitempty"`
	Version      string  `json:"version,omitempty"`
	Online       bool    `json:"online"`
	ClientsCount int     `json:"clients_count"`
	RXBytes      int64   `json:"rx_bytes"`
	TXBytes      int64   `json:"tx_bytes"`
	RXBps        float64 `json:"rx_bps"`
	TXBps        float64 `json:"tx_bps"`
	Channel2G    int     `json:"channel_2g,omitempty"`
	Channel5G    int     `json:"channel_5g,omitempty"`
	UptimeSec    int64   `json:"uptime_sec,omitempty"`
	CPUPct       float64 `json:"cpu_pct,omitempty"`
	MemPct       float64 `json:"mem_pct,omitempty"`
}

// Client represents one connected wireless station with full telemetry.
type Client struct {
	MAC            string     `json:"mac"`
	Name           string     `json:"name"`
	Hostname       string     `json:"hostname,omitempty"`
	IP             string     `json:"ip,omitempty"`
	SSID           string     `json:"ssid,omitempty"`
	VLAN           int        `json:"vlan,omitempty"`
	Band           string     `json:"band,omitempty"`        // "2.4 GHz", "5 GHz", "6 GHz"
	Channel        int        `json:"channel,omitempty"`
	RadioProto     string     `json:"radio_proto,omitempty"` // "WiFi 6", "WiFi 5", etc.
	RSSI           int        `json:"rssi,omitempty"`        // negative dBm (e.g. -58)
	SignalPct      int        `json:"signal_pct,omitempty"`  // 0..100
	APMac          string     `json:"ap_mac,omitempty"`
	APName         string     `json:"ap_name,omitempty"`
	APIP           string     `json:"ap_ip,omitempty"`
	RXBytes        int64      `json:"rx_bytes"`
	TXBytes        int64      `json:"tx_bytes"`
	RXBps          float64    `json:"rx_bps"`
	TXBps          float64    `json:"tx_bps"`
	UptimeSec      int64      `json:"uptime_sec,omitempty"`
	ConnectedSince *time.Time `json:"connected_since,omitempty"`
	Vendor         string     `json:"vendor,omitempty"`
	IsGuest        bool       `json:"is_guest,omitempty"`
	Online         bool       `json:"online"`
}

// Snapshot is the normalized result of polling a UniFi or Omada controller.
type Snapshot struct {
	SiteResolved  string        `json:"site_resolved"`
	APsOnline     int           `json:"aps_online"`
	APsTotal      int           `json:"aps_total"`
	ClientsOnline int           `json:"clients_online"`
	RXBytes       int64         `json:"rx_bytes"`
	TXBytes       int64         `json:"tx_bytes"`
	RXBps         float64       `json:"rx_bps"`
	TXBps         float64       `json:"tx_bps"`
	APs           []AccessPoint `json:"aps"`
	Clients       []Client      `json:"clients"`
	CheckedAt     time.Time     `json:"checked_at"`
}

func NormalizeBaseURL(kind, raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("base_url is required")
	}
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" {
		return "", errors.New("base_url must be a valid URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", errors.New("base_url scheme must be http or https")
	}
	if u.Port() == "" && u.Scheme == "https" {
		if kind == KindOmada {
			// Omada software controller listens on 8043 by default when user omits port.
			// Leave explicit host untouched if standard 443 is desired; callers can pass :8043.
		}
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func newHTTPClient(verifyTLS bool, timeout time.Duration) *http.Client {
	jar, _ := cookiejar.New(nil)
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: !verifyTLS}, //nolint:gosec // user-controlled self-signed controller toggle
	}
	return &http.Client{
		Jar:       jar,
		Transport: tr,
		Timeout:   timeout,
	}
}

// Poll dispatches to the UniFi or Omada driver based on cfg.Kind.
func Poll(ctx context.Context, cfg Config) (*Snapshot, error) {
	switch cfg.Kind {
	case KindUniFi:
		return pollUniFi(ctx, cfg)
	case KindOmada:
		return pollOmada(ctx, cfg)
	default:
		return nil, fmt.Errorf("unsupported wifi controller kind: %s", cfg.Kind)
	}
}

// NormalizeMAC returns lowercase colon-separated MAC (aa:bb:cc:dd:ee:ff).
func NormalizeMAC(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.ReplaceAll(s, "-", ":")
	if len(s) == 12 && !strings.Contains(s, ":") {
		return fmt.Sprintf("%s:%s:%s:%s:%s:%s", s[0:2], s[2:4], s[4:6], s[6:8], s[8:10], s[10:12])
	}
	return s
}

// EstimateSignalPct converts negative dBm RSSI (e.g. -55) to 0..100%.
func EstimateSignalPct(rssi int) int {
	if rssi == 0 {
		return 0
	}
	// Some controllers send positive RSSI offset (e.g. 35 = -60 dBm); normalize if > 0.
	dbm := rssi
	if dbm > 0 && dbm <= 100 {
		return dbm
	}
	if dbm >= -50 {
		return 100
	}
	if dbm <= -95 {
		return 5
	}
	return int(math.Round(float64(dbm+95) / 45.0 * 95.0)) + 5
}

// ApplyRateDeltas computes real live RX/TX bps for clients & APs from byte counter
// deltas between consecutive polls whenever the controller doesn't report live bps.
func ApplyRateDeltas(prev *Snapshot, curr *Snapshot, elapsed time.Duration) {
	if curr == nil {
		return
	}
	sec := elapsed.Seconds()
	if prev != nil && sec >= 5 && sec <= 600 {
		prevClients := make(map[string]Client, len(prev.Clients))
		for _, c := range prev.Clients {
			prevClients[c.MAC] = c
		}
		for i := range curr.Clients {
			c := &curr.Clients[i]
			if c.RXBps == 0 && c.TXBps == 0 {
				if p, ok := prevClients[c.MAC]; ok {
					if c.RXBytes > p.RXBytes {
						c.RXBps = float64(c.RXBytes-p.RXBytes) * 8 / sec
					}
					if c.TXBytes > p.TXBytes {
						c.TXBps = float64(c.TXBytes-p.TXBytes) * 8 / sec
					}
				}
			}
		}

		prevAPs := make(map[string]AccessPoint, len(prev.APs))
		for _, ap := range prev.APs {
			prevAPs[ap.MAC] = ap
		}
		for i := range curr.APs {
			ap := &curr.APs[i]
			if ap.RXBps == 0 && ap.TXBps == 0 {
				if p, ok := prevAPs[ap.MAC]; ok {
					if ap.RXBytes > p.RXBytes {
						ap.RXBps = float64(ap.RXBytes-p.RXBytes) * 8 / sec
					}
					if ap.TXBytes > p.TXBytes {
						ap.TXBps = float64(ap.TXBytes-p.TXBytes) * 8 / sec
					}
				}
			}
		}
	}

	// Recompute aggregate AP bps from clients if AP counters didn't change yet, and total controller bps.
	apClientRX := map[string]float64{}
	apClientTX := map[string]float64{}
	var totRXBps, totTXBps float64
	for _, c := range curr.Clients {
		if c.APMac != "" {
			apClientRX[c.APMac] += c.RXBps
			apClientTX[c.APMac] += c.TXBps
		}
		totRXBps += c.RXBps
		totTXBps += c.TXBps
	}
	for i := range curr.APs {
		ap := &curr.APs[i]
		if ap.RXBps == 0 && apClientRX[ap.MAC] > 0 {
			ap.RXBps = apClientRX[ap.MAC]
		}
		if ap.TXBps == 0 && apClientTX[ap.MAC] > 0 {
			ap.TXBps = apClientTX[ap.MAC]
		}
	}
	curr.RXBps = totRXBps
	curr.TXBps = totTXBps
}

func finalizeSnapshot(snap *Snapshot) {
	if snap.APs == nil {
		snap.APs = []AccessPoint{}
	}
	if snap.Clients == nil {
		snap.Clients = []Client{}
	}
	apByMac := make(map[string]*AccessPoint, len(snap.APs))
	for i := range snap.APs {
		ap := &snap.APs[i]
		ap.MAC = NormalizeMAC(ap.MAC)
		apByMac[ap.MAC] = ap
		snap.APsTotal++
		if ap.Online {
			snap.APsOnline++
		}
	}

	apCounts := map[string]int{}
	var totRX, totTX int64
	var totRXBps, totTXBps float64
	for i := range snap.Clients {
		c := &snap.Clients[i]
		c.MAC = NormalizeMAC(c.MAC)
		c.APMac = NormalizeMAC(c.APMac)
		if ap, ok := apByMac[c.APMac]; ok {
			if c.APName == "" {
				c.APName = ap.Name
			}
			if c.APIP == "" {
				c.APIP = ap.IP
			}
		}
		if c.Name == "" {
			if c.Hostname != "" {
				c.Name = c.Hostname
			} else if c.IP != "" {
				c.Name = c.IP
			} else {
				c.Name = c.MAC
			}
		}
		if c.SignalPct == 0 && c.RSSI != 0 {
			c.SignalPct = EstimateSignalPct(c.RSSI)
		}
		if c.UptimeSec > 0 && c.ConnectedSince == nil {
			t := snap.CheckedAt.Add(-time.Duration(c.UptimeSec) * time.Second).UTC()
			c.ConnectedSince = &t
		}
		apCounts[c.APMac]++
		totRX += c.RXBytes
		totTX += c.TXBytes
		totRXBps += c.RXBps
		totTXBps += c.TXBps
	}

	for i := range snap.APs {
		if c, ok := apCounts[snap.APs[i].MAC]; ok && c > snap.APs[i].ClientsCount {
			snap.APs[i].ClientsCount = c
		}
	}

	// Sort clients: highest live traffic first, then total bytes, then name.
	sort.SliceStable(snap.Clients, func(i, j int) bool {
		a, b := snap.Clients[i], snap.Clients[j]
		aRate := a.RXBps + a.TXBps
		bRate := b.RXBps + b.TXBps
		if aRate != bRate {
			return aRate > bRate
		}
		aVol := a.RXBytes + a.TXBytes
		bVol := b.RXBytes + b.TXBytes
		if aVol != bVol {
			return aVol > bVol
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})

	sort.SliceStable(snap.APs, func(i, j int) bool {
		if snap.APs[i].ClientsCount != snap.APs[j].ClientsCount {
			return snap.APs[i].ClientsCount > snap.APs[j].ClientsCount
		}
		return strings.ToLower(snap.APs[i].Name) < strings.ToLower(snap.APs[j].Name)
	})

	snap.ClientsOnline = len(snap.Clients)
	snap.RXBytes = totRX
	snap.TXBytes = totTX
	snap.RXBps = totRXBps
	snap.TXBps = totTXBps
}

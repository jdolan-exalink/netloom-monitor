package vpn

import (
	"context"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/routeros"
)

// staleHandshake is how old a WireGuard handshake may be before the peer is
// considered offline. WireGuard re-handshakes roughly every two minutes, so
// five minutes of silence means the user is gone (same rule OPNsense uses).
const staleHandshake = 5 * time.Minute

// mikroTikDriver reads the WireGuard peers of a RouterOS 7 device through
// the same read-only REST client the device inspector uses.
type mikroTikDriver struct {
	cfg    Config
	client *routeros.Client
}

func newMikroTikDriver(cfg Config) (Driver, error) {
	base, err := NormalizeBaseURL(KindMikroTik, cfg.BaseURL)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.Username) == "" || strings.TrimSpace(cfg.Password) == "" {
		return nil, &APIError{Message: "mikrotik user and password are required"}
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Hostname() == "" {
		return nil, &APIError{Message: "invalid mikrotik url"}
	}
	port := 0
	if raw := parsed.Port(); raw != "" {
		port, _ = strconv.Atoi(raw)
	}
	return &mikroTikDriver{
		cfg:    cfg,
		client: routeros.New(parsed.Hostname(), port, parsed.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS),
	}, nil
}

func (d *mikroTikDriver) Kind() string { return KindMikroTik }

func (d *mikroTikDriver) Fetch(ctx context.Context) (Snapshot, error) {
	rows, err := d.client.Get(ctx, "/interface/wireguard/peers")
	if err != nil {
		return Snapshot{}, err
	}
	now := time.Now().UTC()
	snapshot := Snapshot{
		Peers:      make([]Peer, 0, len(rows)),
		Cumulative: true,
		HasTraffic: true,
		FetchedAt:  now,
	}
	for _, row := range rows {
		publicKey := fieldString(row, "public-key")
		peer := Peer{
			ID:         firstNonEmpty(publicKey, fieldString(row, ".id", "id")),
			Name:       fieldString(row, "comment", "name"),
			User:       fieldString(row, "comment"),
			IP:         firstHost(fieldString(row, "allowed-address")),
			Endpoint:   mikroTikEndpoint(row),
			Disabled:   fieldBool(row, "disabled"),
			RXBytes:    fieldInt64(row, "rx-byte", "rx"),
			TXBytes:    fieldInt64(row, "tx-byte", "tx"),
			HasTraffic: true,
		}
		if peer.ID == "" {
			continue
		}
		if peer.Name == "" {
			peer.Name = peer.IP
		}
		if handshake := parseMikroTikHandshake(fieldRaw(row, "last-handshake"), now); !handshake.IsZero() {
			peer.LastHandshake = handshake
			peer.Online = !peer.Disabled && now.Sub(handshake) <= staleHandshake
		}
		snapshot.Peers = append(snapshot.Peers, peer)
		if peer.Online {
			snapshot.Online++
		}
	}
	return snapshot, nil
}

// parseMikroTikHandshake accepts both RouterOS 7 relative durations ("42s",
// "1m23s", "1d4h2m") and Unix epoch timestamps.
func parseMikroTikHandshake(raw any, now time.Time) time.Time {
	if s, ok := raw.(string); ok {
		if dur, matched := parseRouterOSDuration(s); matched {
			return now.Add(-dur)
		}
	}
	return parseEpoch(raw)
}

// mikroTikEndpoint prefers the live peer endpoint reported by RouterOS 7
// (current-endpoint-address/port) and falls back to the static fields.
func mikroTikEndpoint(row map[string]any) string {
	if host := fieldString(row, "current-endpoint-address"); host != "" {
		if port := fieldString(row, "current-endpoint-port"); port != "" && port != "0" {
			return net.JoinHostPort(host, port)
		}
		return host
	}
	if ep := fieldString(row, "endpoint"); ep != "" {
		return ep
	}
	if host := fieldString(row, "endpoint-address"); host != "" {
		if port := fieldString(row, "endpoint-port"); port != "" && port != "0" {
			return net.JoinHostPort(host, port)
		}
		return host
	}
	return ""
}

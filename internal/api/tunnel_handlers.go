package api

import (
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/store"
)

// Tunnel is one IPsec peer of the monitored MikroTik together with its live
// state. It is read-only inventory: nothing here can change the device.
type Tunnel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Remote is the peer address; Local is this side of the tunnel when the
	// device reports it.
	Remote string `json:"remote"`
	Local  string `json:"local,omitempty"`
	Mode   string `json:"mode,omitempty"`
	// Disabled is the configured state, Active the observed one (an active
	// phase-2 SA matching the peer address).
	Disabled       bool       `json:"disabled"`
	Active         bool       `json:"active"`
	Uptime         string     `json:"uptime,omitempty"`
	ConnectedSince *time.Time `json:"connected_since,omitempty"`
	Source         string     `json:"source"`
}

// tunnelsResponse is what the settings "Túneles" card renders: an empty list
// with configured=false means "no MikroTik stored yet", an error string means
// "stored but unreachable" — both are normal states for the UI.
type tunnelsResponse struct {
	Items      []Tunnel `json:"items"`
	Configured bool     `json:"configured"`
	Device     string   `json:"device,omitempty"`
	Error      string   `json:"error,omitempty"`
}

// listTunnels reports the IPsec tunnels of the tenant's stored MikroTik. Any
// failure is returned inside the payload (HTTP 200) so the card can explain
// itself instead of failing the whole settings page.
func (a *API) listTunnels(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	cfg, err := a.loadMikrotikConfig(r.Context(), p.TenantID)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, tunnelsResponse{Items: []Tunnel{}, Configured: false})
		return
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)

	peers, err := client.Get(r.Context(), "/ip/ipsec/peer")
	if err != nil {
		writeJSON(w, http.StatusOK, tunnelsResponse{
			Items: []Tunnel{}, Configured: true, Device: cfg.Host, Error: err.Error(),
		})
		return
	}
	// The active SA list is optional: some setups expose only the peers.
	actives, activeErr := client.Get(r.Context(), "/ip/ipsec/active")
	if activeErr != nil {
		actives = nil
	}

	now := time.Now().UTC()
	tunnels := make([]Tunnel, 0, len(peers))
	for _, peer := range peers {
		tunnel := Tunnel{
			ID:       stringField(peer, ".id", "id"),
			Name:     tunnelName(peer),
			Remote:   stringField(peer, "address", "current-peer"),
			Local:    stringField(peer, "local-address"),
			Mode:     stringField(peer, "exchange-mode"),
			Disabled: boolField(peer, "disabled"),
			Source:   "mikrotik",
		}
		if tunnel.ID == "" {
			continue
		}
		for _, active := range actives {
			if !matchesActive(tunnel, active) {
				continue
			}
			tunnel.Active = true
			tunnel.Uptime = stringField(active, "uptime")
			if tunnel.Uptime != "" {
				if d, ok := parseRouterOSUptime(tunnel.Uptime); ok {
					since := now.Add(-d)
					tunnel.ConnectedSince = &since
				}
			}
			if tunnel.Local == "" {
				tunnel.Local = stringField(active, "src-address")
			}
			break
		}
		tunnels = append(tunnels, tunnel)
	}
	writeJSON(w, http.StatusOK, tunnelsResponse{
		Items: tunnels, Configured: true, Device: cfg.Host,
	})
}

// tunnelName prefers the operator comment, then the peer name, then the
// remote address: the card always has something to show.
func tunnelName(peer map[string]any) string {
	for _, key := range []string{"comment", "name"} {
		if value := stringField(peer, key); value != "" {
			return value
		}
	}
	return stringField(peer, "address")
}

// matchesActive reports whether an active phase-2 SA belongs to a peer. Both
// directions count: the device may report itself as source or destination,
// and the address may carry a port.
func matchesActive(tunnel Tunnel, active map[string]any) bool {
	target := hostOnly(tunnel.Remote)
	if target == "" {
		return false
	}
	for _, key := range []string{"dst-address", "src-address", "peer-address"} {
		if hostOnly(stringField(active, key)) == target {
			return true
		}
	}
	return false
}

// hostOnly strips an optional ":port" (and brackets) from an address.
func hostOnly(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(value); err == nil {
		return host
	}
	return strings.Trim(value, "[]")
}

// stringField reads a string out of a RouterOS REST row, tolerating values
// that arrive as bool/number.
func stringField(row map[string]any, keys ...string) string {
	for _, key := range keys {
		raw, ok := row[key]
		if !ok || raw == nil {
			continue
		}
		switch value := raw.(type) {
		case string:
			if strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value)
			}
		case float64:
			return strconv.FormatFloat(value, 'f', -1, 64)
		case bool:
			return strconv.FormatBool(value)
		}
	}
	return ""
}

// boolField reads a RouterOS flag ("true"/"false"/"yes"/"no"/bool).
func boolField(row map[string]any, keys ...string) bool {
	for _, key := range keys {
		raw, ok := row[key]
		if !ok || raw == nil {
			continue
		}
		switch value := raw.(type) {
		case bool:
			return value
		case string:
			switch strings.ToLower(strings.TrimSpace(value)) {
			case "true", "yes", "on", "1":
				return true
			case "false", "no", "off", "0", "":
				return false
			}
		}
	}
	return false
}

// parseRouterOSUptime understands the RouterOS duration shapes used by
// uptime fields: "00:05:10", "1d02:03:04" and "1w2d03:04:05". The last
// group is seconds, the middle one minutes and the first one carries any
// week/day/hour units followed by the hour field.
func parseRouterOSUptime(raw string) (time.Duration, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, false
	}
	parts := strings.Split(raw, ":")
	if len(parts) != 3 {
		return 0, false
	}
	var total time.Duration

	head := parts[0]
	for {
		unit := strings.IndexAny(head, "wdhms")
		if unit <= 0 {
			break
		}
		number, err := strconv.Atoi(head[:unit])
		if err != nil || number < 0 {
			return 0, false
		}
		switch head[unit] {
		case 'w':
			total += time.Duration(number) * 7 * 24 * time.Hour
		case 'd':
			total += time.Duration(number) * 24 * time.Hour
		case 'h':
			total += time.Duration(number) * time.Hour
		case 'm':
			total += time.Duration(number) * time.Minute
		case 's':
			total += time.Duration(number) * time.Second
		}
		head = head[unit+1:]
	}
	if head != "" {
		hours, err := strconv.Atoi(head)
		if err != nil || hours < 0 {
			return 0, false
		}
		total += time.Duration(hours) * time.Hour
	}

	minutes, err := strconv.Atoi(parts[1])
	if err != nil || minutes < 0 {
		return 0, false
	}
	seconds, err := strconv.Atoi(parts[2])
	if err != nil || seconds < 0 {
		return 0, false
	}
	total += time.Duration(minutes)*time.Minute + time.Duration(seconds)*time.Second
	return total, total > 0
}

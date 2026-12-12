// Package opnsense talks to an OPNsense firewall through its REST API using
// API-key/secret basic authentication. Every call in this package is
// read-only: the configuration flow verifies connectivity and credentials and
// never writes to the device (ADR 0008 keeps OPNsense handling observational).
package opnsense

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Config is the connection data of one OPNsense firewall. The API key and
// secret authenticate as HTTP basic auth, exactly like the OPNsense UI docs
// describe for machine users.
type Config struct {
	Host      string
	Port      int
	Scheme    string
	VerifyTLS bool
	APIKey    string
	APISecret string
}

// Report is the machine-readable result of a connectivity probe. It is what
// the settings UI renders after "Probar conexión".
type Report struct {
	Reachable  bool   `json:"reachable"`
	Authorized bool   `json:"authorized"`
	Version    string `json:"version,omitempty"`
	Message    string `json:"message,omitempty"`
	Error      string `json:"error,omitempty"`
}

// statusPath is probed first. Firmware status is cheap, read-only and exists
// on every OPNsense release; when the API key lacks the privilege the answer
// still proves reachability, which is what the operator needs to know.
const statusPath = "/api/core/firmware/status"

// maxBody bounds the probe response so a hostile host cannot stream
// indefinitely into memory.
const maxBody = 64 << 10

// NewClient builds an HTTP client for the probe. verifyTLS=false accepts the
// firewall's own certificate (lab default, same opt-in as the RouterOS
// client).
func NewClient(cfg Config) *http.Client {
	transport := &http.Transport{}
	if !cfg.VerifyTLS {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // explicit lab opt-in
	}
	return &http.Client{Timeout: 15 * time.Second, Transport: transport}
}

// Check probes the firewall and reports whether it answers and whether the
// credentials were accepted. It never returns a non-nil error: every failure
// is part of the report so the UI can show a precise reason.
func Check(ctx context.Context, cfg Config) *Report {
	report := &Report{}
	if cfg.Host == "" {
		report.Error = "host is required"
		return report
	}
	scheme := cfg.Scheme
	if scheme == "" {
		scheme = "https"
	}
	port := cfg.Port
	if port == 0 {
		if scheme == "https" {
			port = 443
		} else {
			port = 80
		}
	}
	url := fmt.Sprintf("%s://%s:%d%s", scheme, cfg.Host, port, statusPath)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		report.Error = err.Error()
		return report
	}
	req.SetBasicAuth(cfg.APIKey, cfg.APISecret)
	req.Header.Set("User-Agent", "monitorloom-core/1")

	res, err := NewClient(cfg).Do(req)
	if err != nil {
		report.Error = unreachableHint(err)
		return report
	}
	defer res.Body.Close()
	report.Reachable = true

	body, _ := io.ReadAll(io.LimitReader(res.Body, maxBody))
	switch {
	case res.StatusCode == http.StatusOK:
		report.Authorized = true
		report.Version, report.Message = parsePayload(body)
		return report
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		report.Error = "the API key or secret was rejected by OPNsense"
		return report
	default:
		report.Error = fmt.Sprintf("OPNsense answered HTTP %d", res.StatusCode)
		return report
	}
}

// parsePayload pulls the version (preferred) or the human message out of the
// JSON answer. OPNsense returns {"product_version": ..., "message": ...}.
func parsePayload(body []byte) (version, message string) {
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return "", ""
	}
	for _, key := range []string{"product_version", "version"} {
		if v, ok := payload[key].(string); ok && strings.TrimSpace(v) != "" {
			version = strings.TrimSpace(v)
			break
		}
	}
	for _, key := range []string{"message", "status"} {
		if v, ok := payload[key].(string); ok && strings.TrimSpace(v) != "" {
			message = strings.TrimSpace(v)
			break
		}
	}
	return version, message
}

// unreachableHint turns transport failures into an actionable sentence. The
// raw error is kept: operators need the TLS/dial detail to fix the firewall
// address or the certificate setting.
func unreachableHint(err error) string {
	msg := err.Error()
	switch {
	case strings.Contains(msg, "x509") || strings.Contains(msg, "certificate"):
		return "TLS handshake failed (enable " + "\"Accept self-signed certificates\"" + " or use http): " + msg
	case strings.Contains(msg, "connection refused"):
		return "connection refused: check the host, port and that the OPNsense API is enabled: " + msg
	case strings.Contains(msg, "no such host"):
		return "host could not be resolved: " + msg
	default:
		return "could not reach the firewall: " + msg
	}
}

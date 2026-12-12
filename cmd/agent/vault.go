package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/monitorloom/monitorloom/agent/driver"
	"github.com/monitorloom/monitorloom/internal/protocol"
)

// vaultRouterOS resolves the MikroTik configuration stored by the setup
// wizard (credentials vault in the core) instead of the environment. The
// agent's own secret only exists after enrollment, so resolution is lazy: the
// first sample tick reads the state file and fetches GET /agent/config.
// Credentials never appear in logs or arguments.
type vaultRouterOS struct {
	coreURL   string
	statePath string
	log       *slog.Logger
	inner     driver.Sampler
	warned    bool
}

type vaultState struct {
	Secret string `json:"secret"`
}

type agentConfigResponse struct {
	MikroTik *struct {
		Host      string `json:"host"`
		Port      int    `json:"port"`
		Scheme    string `json:"scheme"`
		VerifyTLS bool   `json:"verify_tls"`
		Username  string `json:"username"`
		Password  string `json:"password"`
		DeviceID  string `json:"device_id"`
	} `json:"mikrotik"`
}

func (v *vaultRouterOS) Next(assignments []protocol.Assignment) (protocol.SampleBatch, bool) {
	if v.inner == nil && !v.tryResolve() {
		if !v.warned {
			v.warned = true
			v.log.Warn("no stored MikroTik configuration yet; waiting for the setup wizard (agent idle)")
		}
		return protocol.SampleBatch{}, false
	}
	return v.inner.Next(assignments)
}

// tryResolve loads the agent secret from the state file and fetches the
// tenant's stored configuration. Any failure leaves the driver idle; the
// next tick retries.
func (v *vaultRouterOS) tryResolve() bool {
	raw, err := os.ReadFile(v.statePath)
	if err != nil {
		return false
	}
	var state vaultState
	if err := json.Unmarshal(raw, &state); err != nil || state.Secret == "" {
		return false
	}
	client := &http.Client{Timeout: 5 * time.Second}
	req, err := http.NewRequest(http.MethodGet, v.coreURL+"/api/v1/agent/config", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+state.Secret)
	resp, err := client.Do(req)
	if err != nil {
		v.log.Warn("cannot read stored mikrotik config", "error", err)
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		v.log.Warn("stored mikrotik config unavailable", "status", resp.StatusCode, "detail", string(body))
		return false
	}
	var cfg agentConfigResponse
	if err := json.NewDecoder(resp.Body).Decode(&cfg); err != nil || cfg.MikroTik == nil || cfg.MikroTik.Host == "" {
		return false
	}
	port := cfg.MikroTik.Port
	if port == 0 {
		port = 443
	}
	v.inner = driver.NewRouterOS(driver.RouterOSConfig{
		Scheme:    cfg.MikroTik.Scheme,
		Host:      cfg.MikroTik.Host,
		Port:      strconv.Itoa(port),
		Username:  cfg.MikroTik.Username,
		Password:  cfg.MikroTik.Password,
		VerifyTLS: cfg.MikroTik.VerifyTLS,
		DeviceID:  cfg.MikroTik.DeviceID,
	}, v.log)
	v.log.Info("routeros driver configured from vault", "host", cfg.MikroTik.Host)
	return true
}

var _ driver.Sampler = (*vaultRouterOS)(nil)

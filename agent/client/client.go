package client

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/monitorloom/monitorloom/agent/driver"
	"github.com/monitorloom/monitorloom/agent/spool"
	"github.com/monitorloom/monitorloom/internal/protocol"
)

var errUnauthorized = errors.New("agent secret rejected")

type Config struct {
	CoreURL     string
	WSURL       string
	EnrollToken string
	Name        string
	Version     string
	StatePath   string
	SpoolDir    string
	CAFile      string
	InsecureTLS bool
	Interval    time.Duration
	Heartbeat   time.Duration

	// Driver is the real hardware sample source (routeros or snmp). A nil
	// value defaults to the multi-vendor SNMP/ICMP driver.
	Driver driver.Sampler
}

type State struct {
	AgentID string `json:"agent_id"`
	Secret  string `json:"secret"`
	WSURL   string `json:"ws_url"`
}

type Client struct {
	cfg    Config
	log    *slog.Logger
	http   *http.Client
	spool  *spool.Spool
	driver driver.Sampler
}

func New(cfg Config, log *slog.Logger) (*Client, error) {
	sp, err := spool.New(cfg.SpoolDir)
	if err != nil {
		return nil, err
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if cfg.CAFile != "" {
		pem, err := os.ReadFile(cfg.CAFile)
		if err != nil {
			return nil, fmt.Errorf("read CA file: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("CA file contains no certificates")
		}
		tlsConfig.RootCAs = pool
	}
	if cfg.InsecureTLS {
		log.Warn("AGENT_INSECURE_TLS enabled: certificate verification is disabled")
		tlsConfig.InsecureSkipVerify = true
	}
	transport := &http.Transport{TLSClientConfig: tlsConfig, Proxy: http.ProxyFromEnvironment}
	source := cfg.Driver
	if source == nil {
		source = driver.NewSNMP(os.Getenv("DEFAULT_SNMP_COMMUNITY"), log)
	}
	return &Client{
		cfg: cfg, log: log,
		http:   &http.Client{Timeout: 20 * time.Second, Transport: transport},
		spool:  sp,
		driver: source,
	}, nil
}

func (c *Client) Run(ctx context.Context) error {
	var state *State
	backoff := time.Second
	for {
		if err := ctx.Err(); err != nil {
			return nil
		}
		if state == nil {
			loaded, err := loadState(c.cfg.StatePath)
			if err == nil && loaded.Secret != "" {
				state = loaded
			} else {
				enrolled, err := c.enroll(ctx)
				if err != nil {
					c.log.Warn("enrollment failed", "error", err, "retry_in", backoff)
					if !sleep(ctx, backoff) {
						return nil
					}
					backoff = nextBackoff(backoff)
					continue
				}
				state = enrolled
				c.log.Info("agent enrolled", "agent_id", state.AgentID)
			}
		}
		err := c.session(ctx, state)
		if ctx.Err() != nil {
			return nil
		}
		if errors.Is(err, errUnauthorized) {
			c.log.Warn("agent secret rejected, re-enrolling")
			_ = os.Remove(c.cfg.StatePath)
			state = nil
			continue
		}
		c.log.Warn("agent session ended", "error", err, "retry_in", backoff)
		if !sleep(ctx, backoff) {
			return nil
		}
		backoff = nextBackoff(backoff)
	}
}

func (c *Client) enroll(ctx context.Context) (*State, error) {
	body, _ := json.Marshal(map[string]string{
		"token": c.cfg.EnrollToken, "name": c.cfg.Name, "version": c.cfg.Version,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.cfg.CoreURL, "/")+"/api/v1/agents/enroll", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("enrollment returned %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var out struct {
		AgentID string `json:"agent_id"`
		Secret  string `json:"secret"`
		WSURL   string `json:"ws_url"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	if out.AgentID == "" || out.Secret == "" {
		return nil, errors.New("enrollment response is missing credentials")
	}
	state := &State{AgentID: out.AgentID, Secret: out.Secret, WSURL: out.WSURL}
	if err := saveState(c.cfg.StatePath, state); err != nil {
		return nil, err
	}
	return state, nil
}

func (c *Client) session(ctx context.Context, state *State) error {
	wsURL := c.cfg.WSURL
	if wsURL == "" {
		wsURL = state.WSURL
	}
	if wsURL == "" {
		derived, err := deriveWSURL(c.cfg.CoreURL)
		if err != nil {
			return err
		}
		wsURL = derived
	}
	dialer := websocket.Dialer{
		HandshakeTimeout: 15 * time.Second,
		TLSClientConfig:  c.http.Transport.(*http.Transport).TLSClientConfig,
	}
	header := http.Header{"Authorization": []string{"Bearer " + state.Secret}}
	conn, resp, err := dialer.DialContext(ctx, wsURL, header)
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			return errUnauthorized
		}
		return err
	}
	defer conn.Close()

	if err := conn.WriteJSON(protocol.Hello{Type: "hello", Protocol: protocol.Version, AgentID: state.AgentID, Version: c.cfg.Version}); err != nil {
		return err
	}
	_ = conn.SetReadDeadline(time.Now().Add(20 * time.Second))
	var helloAck protocol.HelloAck
	if err := conn.ReadJSON(&helloAck); err != nil {
		return err
	}
	if helloAck.Type != "hello.ack" {
		return fmt.Errorf("expected hello.ack, got %q", helloAck.Type)
	}
	c.log.Info("agent connected", "assignments", len(helloAck.Assignments), "ws", wsURL)

	sessionCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	errCh := make(chan error, 1)
	go func() {
		for {
			_ = conn.SetReadDeadline(time.Now().Add(75 * time.Second))
			_, raw, err := conn.ReadMessage()
			if err != nil {
				errCh <- err
				return
			}
			var envelope struct {
				Type  string `json:"type"`
				MsgID string `json:"msg_id"`
			}
			if err := json.Unmarshal(raw, &envelope); err != nil {
				continue
			}
			switch envelope.Type {
			case "ack":
				if err := c.spool.Remove(envelope.MsgID); err != nil {
					c.log.Warn("cannot remove acknowledged batch", "msg_id", envelope.MsgID, "error", err)
				}
			case "error":
				c.log.Warn("core rejected a message", "payload", string(raw))
			}
		}
	}()

	pending, err := c.spool.List()
	if err != nil {
		return err
	}
	if len(pending) > 0 {
		c.log.Info("replaying spool", "batches", len(pending))
	}
	for _, entry := range pending {
		if err := conn.WriteMessage(websocket.TextMessage, entry.Payload); err != nil {
			return err
		}
	}

	sampleTicker := time.NewTicker(c.cfg.Interval)
	defer sampleTicker.Stop()
	heartbeatTicker := time.NewTicker(c.cfg.Heartbeat)
	defer heartbeatTicker.Stop()

	for {
		select {
		case <-sessionCtx.Done():
			return nil
		case err := <-errCh:
			return err
		case <-heartbeatTicker.C:
			_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := conn.WriteJSON(protocol.Heartbeat{Type: "heartbeat", TS: time.Now().UTC()}); err != nil {
				return err
			}
		case <-sampleTicker.C:
			batch, ok := c.driver.Next(helloAck.Assignments)
			if !ok {
				continue
			}
			payload, err := json.Marshal(batch)
			if err != nil {
				return err
			}
			if err := c.spool.Add(batch.MsgID, payload); err != nil {
				return err
			}
			_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := conn.WriteMessage(websocket.TextMessage, payload); err != nil {
				return err
			}
		}
	}
}

func deriveWSURL(coreURL string) (string, error) {
	u, err := url.Parse(coreURL)
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	default:
		return "", fmt.Errorf("unsupported core scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/api/v1/agent/ws"
	u.RawQuery = ""
	return u.String(), nil
}

func loadState(path string) (*State, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var state State
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	return &state, nil
}

func saveState(path string, state *State) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".state-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer func() { _ = os.Remove(name) }()
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}

func sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func nextBackoff(d time.Duration) time.Duration {
	d *= 2
	if d > 30*time.Second {
		return 30 * time.Second
	}
	return d
}

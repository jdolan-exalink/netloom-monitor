// Package proxmox implements a zero-dependency REST client for Proxmox VE
// (/api2/json) supporting both API Tokens (PVEAPIToken=...) and username+password
// tickets (/access/ticket).
package proxmox

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Config struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	VerifyTLS   bool   `json:"verify_tls"`
	AuthType    string `json:"auth_type"` // "token" or "password"
	TokenID     string `json:"token_id,omitempty"`
	TokenSecret string `json:"token_secret,omitempty"`
	Username    string `json:"username,omitempty"` // e.g. root@pam
	Password    string `json:"password,omitempty"`
	Node        string `json:"node,omitempty"` // optional preferred PVE node
}

type Client struct {
	base      string
	cfg       Config
	http      *http.Client
	ticket    string
	csrfToken string
}

func New(cfg Config) *Client {
	port := cfg.Port
	if port <= 0 {
		port = 8006
	}
	transport := &http.Transport{}
	if !cfg.VerifyTLS {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // explicit opt-in for self-signed PVE certs
	}
	return &Client{
		base: fmt.Sprintf("https://%s:%d/api2/json", strings.TrimSpace(cfg.Host), port),
		cfg:  cfg,
		http: &http.Client{Timeout: 14 * time.Second, Transport: transport},
	}
}

type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("proxmox: HTTP %d: %s", e.Status, e.Message)
}

func (c *Client) ensureAuth(ctx context.Context) error {
	if c.cfg.AuthType == "token" || (c.cfg.TokenID != "" && c.cfg.TokenSecret != "") {
		return nil
	}
	if c.ticket != "" {
		return nil
	}
	form := url.Values{}
	form.Set("username", c.cfg.Username)
	form.Set("password", c.cfg.Password)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/access/ticket", strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &APIError{Status: resp.StatusCode, Message: strings.TrimSpace(string(raw))}
	}
	var env struct {
		Data struct {
			Ticket              string `json:"ticket"`
			CSRFPreventionToken string `json:"CSRFPreventionToken"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("proxmox: decode ticket: %w", err)
	}
	if env.Data.Ticket == "" {
		return fmt.Errorf("proxmox: empty auth ticket")
	}
	c.ticket = env.Data.Ticket
	c.csrfToken = env.Data.CSRFPreventionToken
	return nil
}

func (c *Client) GetRaw(ctx context.Context, path string) (json.RawMessage, error) {
	if err := c.ensureAuth(ctx); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+path, nil)
	if err != nil {
		return nil, err
	}
	if c.cfg.AuthType == "token" || (c.cfg.TokenID != "" && c.cfg.TokenSecret != "") {
		req.Header.Set("Authorization", fmt.Sprintf("PVEAPIToken=%s=%s", strings.TrimSpace(c.cfg.TokenID), strings.TrimSpace(c.cfg.TokenSecret)))
	} else if c.ticket != "" {
		req.Header.Set("Cookie", "PVEAuthCookie="+c.ticket)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, &APIError{Status: resp.StatusCode, Message: strings.TrimSpace(string(raw))}
	}
	var env struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("proxmox: decode %s: %w", path, err)
	}
	return env.Data, nil
}

func (c *Client) GetList(ctx context.Context, path string) ([]map[string]any, error) {
	raw, err := c.GetRaw(ctx, path)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || string(raw) == "null" {
		return []map[string]any{}, nil
	}
	var items []map[string]any
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, fmt.Errorf("proxmox: list %s: %w", path, err)
	}
	return items, nil
}

func (c *Client) GetObject(ctx context.Context, path string) (map[string]any, error) {
	raw, err := c.GetRaw(ctx, path)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || string(raw) == "null" {
		return map[string]any{}, nil
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, fmt.Errorf("proxmox: object %s: %w", path, err)
	}
	return obj, nil
}

func (c *Client) Version(ctx context.Context) (map[string]any, error) {
	return c.GetObject(ctx, "/version")
}

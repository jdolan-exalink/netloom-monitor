// Package routeros is a minimal, read/write REST client for MikroTik
// RouterOS7 (https://<host>/rest). It is used by the setup wizard to audit
// and prepare a device for monitoring. Writes are strictly limited to the
// monitoring prerequisites (logging and scan detection); this package never
// issues commands that block traffic or change forwarding behaviour beyond
// adding entries to an address-list used for detection.
package routeros

import (
	"bytes"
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

// Client talks to one RouterOS device with HTTP Basic auth.
type Client struct {
	base string
	user string
	pass string
	http *http.Client
}

// New builds a client. verifyTLS=false accepts the device's own certificate
// (lab default; production should pin a trusted CA).
func New(host string, port int, scheme, user, pass string, verifyTLS bool) *Client {
	if scheme == "" {
		scheme = "https"
	}
	if port == 0 {
		if scheme == "https" {
			port = 443
		} else {
			port = 80
		}
	}
	transport := &http.Transport{}
	if !verifyTLS {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // explicit lab opt-in
	}
	return &Client{
		base: fmt.Sprintf("%s://%s:%d/rest", scheme, host, port),
		user: user,
		pass: pass,
		http: &http.Client{Timeout: 15 * time.Second, Transport: transport},
	}
}

// APIError carries the RouterOS error message for a non-2xx response.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("routeros: HTTP %d: %s", e.Status, e.Message)
}

func (c *Client) do(ctx context.Context, method, path string, body map[string]any) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(c.user, c.pass)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var detail struct {
			Message string `json:"message"`
			Detail  string `json:"detail"`
			Error   any    `json:"error"`
		}
		_ = json.Unmarshal(raw, &detail)
		parts := make([]string, 0, 2)
		if strings.TrimSpace(detail.Message) != "" {
			parts = append(parts, strings.TrimSpace(detail.Message))
		}
		if strings.TrimSpace(detail.Detail) != "" && detail.Detail != detail.Message {
			parts = append(parts, strings.TrimSpace(detail.Detail))
		}
		msg := strings.Join(parts, ": ")
		if msg == "" {
			if errStr, ok := detail.Error.(string); ok && strings.TrimSpace(errStr) != "" {
				msg = strings.TrimSpace(errStr)
			} else {
				msg = strings.TrimSpace(string(raw))
			}
		}
		return nil, &APIError{Status: resp.StatusCode, Message: msg}
	}
	return raw, nil
}

// Get reads a REST collection (RouterOS usually returns a JSON array, though
// singleton endpoints like /system/resource or /system/identity return a JSON
// object on RouterOS 7; both forms are normalized to a slice).
func (c *Client) Get(ctx context.Context, path string) ([]map[string]any, error) {
	raw, err := c.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return []map[string]any{}, nil
	}
	if trimmed[0] == '{' {
		var single map[string]any
		if err := json.Unmarshal(trimmed, &single); err != nil {
			return nil, fmt.Errorf("routeros: unexpected object body for %s: %w", path, err)
		}
		return []map[string]any{single}, nil
	}
	var items []map[string]any
	if err := json.Unmarshal(trimmed, &items); err != nil {
		return nil, fmt.Errorf("routeros: unexpected body for %s: %w", path, err)
	}
	return items, nil
}

// GetOne reads a singleton REST endpoint (such as /system/identity or
// /system/routerboard) returning the first object or nil if empty.
func (c *Client) GetOne(ctx context.Context, path string) (map[string]any, error) {
	items, err := c.Get(ctx, path)
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, nil
	}
	return items[0], nil
}

// Put creates an object via RouterOS 7 REST API (PUT /rest/<collection>)
// and returns the created row (includes .id).
func (c *Client) Put(ctx context.Context, path string, body map[string]any) (map[string]any, error) {
	raw, err := c.do(ctx, http.MethodPut, path, body)
	if err != nil {
		return nil, err
	}
	var item map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &item)
	}
	return item, nil
}

// Post runs a RouterOS 7 REST command endpoint (POST /rest/<path>) and returns
// the JSON object response if present.
func (c *Client) Post(ctx context.Context, path string, body map[string]any) (map[string]any, error) {
	raw, err := c.do(ctx, http.MethodPost, path, body)
	if err != nil {
		return nil, err
	}
	var item map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &item)
	}
	return item, nil
}

// Patch updates an existing RouterOS 7 object. If body contains ".id", it is
// appended to the URL path (PATCH /rest/<collection>/<id>) and removed from
// the JSON payload as required by RouterOS 7 REST API.
func (c *Client) Patch(ctx context.Context, path string, body map[string]any) error {
	targetPath := path
	payload := body
	if id, ok := body[".id"].(string); ok && strings.TrimSpace(id) != "" {
		targetPath = strings.TrimRight(path, "/") + "/" + url.PathEscape(id)
		payload = make(map[string]any, len(body))
		for k, v := range body {
			if k != ".id" {
				payload[k] = v
			}
		}
	}
	_, err := c.do(ctx, http.MethodPatch, targetPath, payload)
	return err
}

// Reachability probes the device; a failure means the wizard cannot operate
// on it and must show the manual enablement steps instead.
func (c *Client) Resource(ctx context.Context) (map[string]any, error) {
	items, err := c.Get(ctx, "/system/resource")
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("routeros: empty /system/resource response")
	}
	return items[0], nil
}

// ManualEnablement is shown when REST is unreachable: the operator must
// enable www-ssl on the device by hand (the wizard cannot reach it yet).
const ManualEnablement = "REST no responde. Habilitá el servicio en el router: " +
	"/certificate add name=local-ca common-name=local-ca key-usage=key-cert-sign,crl-sign; " +
	"/certificate sign local-ca; /certificate add name=www common-name=router.local; " +
	"/certificate sign www ca=local-ca; " +
	"/ip service set www-ssl certificate=www disabled=no address=<ip-del-servidor>/32. " +
	"También necesitás un usuario con policy read,api,rest-api."

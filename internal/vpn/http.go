package vpn

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/routeros"
)

// Machine-readable error codes returned alongside connection check failures so
// the UI can offer targeted recovery (such as a one-click self-signed TLS retry).
const (
	ErrCodeTLS         = "tls_error"
	ErrCodeAuth        = "auth_error"
	ErrCodeUnreachable = "unreachable"
	ErrCodeNotFound    = "not_found"
)

// APIError carries the HTTP status of a provider answer so the poller can
// distinguish "bad credentials" from "host unreachable".
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string {
	if e.Status == 0 {
		return e.Message
	}
	return fmt.Sprintf("http %d: %s", e.Status, e.Message)
}

// ClassifyError turns transport and HTTP failures into a stable code and a
// concise, actionable hint for the selected provider.
func ClassifyError(kind string, err error) (code, hint string) {
	if err == nil {
		return "", ""
	}
	status := httpStatusOf(err)
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		switch kind {
		case KindMikroTik:
			return ErrCodeAuth, "Usuario o contraseña rechazados. Verificá las credenciales admin y que el usuario tenga permiso rest-api."
		case KindOPNsense:
			return ErrCodeAuth, "OPNsense rechazó el acceso. Verificá usuario/contraseña admin (si usás 2FA/TOTP, creá una API Key en System → Access → Users)."
		case KindNetLoom:
			return ErrCodeAuth, "NetLoom 2.0 rechazó el usuario o la contraseña."
		case KindNetBird:
			return ErrCodeAuth, "NetBird rechazó el token o las credenciales. Verificá que el token (nbp_…) siga vigente y tenga acceso de lectura."
		default:
			return ErrCodeAuth, "Credenciales rechazadas por el servidor VPN."
		}
	}
	if status == http.StatusNotFound {
		switch kind {
		case KindOPNsense:
			return ErrCodeNotFound, "No se encontró el endpoint de WireGuard en OPNsense. Verificá la URL base y que el plugin WireGuard esté habilitado."
		case KindMikroTik:
			return ErrCodeNotFound, "No se encontró la API REST de WireGuard. Requiere RouterOS 7 con el servicio www-ssl o www activo."
		default:
			return ErrCodeNotFound, "Endpoint no encontrado (HTTP 404). Verificá la URL base del servicio."
		}
	}

	lower := strings.ToLower(err.Error())
	if kind == KindNetBird && (strings.Contains(lower, "netbird_password_grant_unavailable") ||
		strings.Contains(lower, "unsupported_grant_type") ||
		strings.Contains(lower, "unauthorized_client") ||
		strings.Contains(lower, "invalid_client")) {
		return ErrCodeAuth, "Tu NetBird self-hosted usa login web (Zitadel/Dex) y no permite entrar por contraseña directa en la API. Cambiá a la pestaña «Token de acceso»: se crea en 15 s en tu panel (Team → Users → tu usuario → Access Tokens)."
	}
	switch {
	case strings.Contains(lower, "x509") ||
		strings.Contains(lower, "certificate") ||
		strings.Contains(lower, "tls:"):
		return ErrCodeTLS, "El certificado HTTPS no es confiable o es autofirmado. Activá «Aceptar certificado autofirmado» para conectar."
	case strings.Contains(lower, "connection refused"):
		if kind == KindMikroTik {
			return ErrCodeUnreachable, "Conexión rechazada. Verificá IP/puerto y habilitá www-ssl (443) o www (80) en IP → Services."
		}
		return ErrCodeUnreachable, "Conexión rechazada. Verificá la URL, el puerto y que el servicio esté escuchando."
	case strings.Contains(lower, "no such host"):
		return ErrCodeUnreachable, "No se pudo resolver el nombre del servidor. Verificá la dirección o usá la IP directamente."
	case strings.Contains(lower, "deadline exceeded") || strings.Contains(lower, "i/o timeout"):
		return ErrCodeUnreachable, "Tiempo de espera agotado. Verificá la red, el firewall y el puerto del equipo."
	default:
		return "", ""
	}
}

func httpStatusOf(err error) int {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.Status
	}
	var rosErr *routeros.APIError
	if errors.As(err, &rosErr) {
		return rosErr.Status
	}
	return 0
}

// sessionCache keeps short-lived auth tokens (cookies, JWTs, PHP sessions)
// keyed by a SHA-256 fingerprint of the endpoint + credentials so a changed or
// wrong password never reuses an earlier valid session.
type sessionCache struct {
	entries sync.Map
}

type cachedSession struct {
	token   string
	expires time.Time
}

func (c *sessionCache) get(key string) (string, bool) {
	raw, ok := c.entries.Load(key)
	if !ok {
		return "", false
	}
	entry := raw.(cachedSession)
	if time.Now().After(entry.expires) {
		c.entries.Delete(key)
		return "", false
	}
	return entry.token, true
}

func (c *sessionCache) set(key, token string, ttl time.Duration) {
	if token == "" || ttl <= 0 {
		return
	}
	c.entries.Store(key, cachedSession{token: token, expires: time.Now().Add(ttl)})
}

func (c *sessionCache) delete(key string) {
	c.entries.Delete(key)
}

// secretFingerprint hashes the identity + secret parts into a stable cache key
// without keeping plaintext passwords in memory maps.
func secretFingerprint(parts ...string) string {
	h := sha256.New()
	for _, part := range parts {
		_, _ = h.Write([]byte(part))
		_, _ = h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func truncate(value string, max int) string {
	if len(value) <= max {
		return value
	}
	return value[:max]
}

// httpClient builds a client honouring the verify_tls flag. The timeout is
// short on purpose: the poller runs many services concurrently.
func httpClient(verifyTLS bool, timeout time.Duration) *http.Client {
	transport := &http.Transport{}
	if !verifyTLS {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // explicit operator opt-in
	}
	return &http.Client{Timeout: timeout, Transport: transport}
}

// doJSON performs one JSON request against a provider. Non-2xx answers are
// returned as *APIError with a truncated body so secrets never leak into
// logs or API responses.
func doJSON(ctx context.Context, client *http.Client, method, url string, headers map[string]string, body, out any) error {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &APIError{Status: resp.StatusCode, Message: truncate(string(payload), 300)}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(payload, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

package config

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

// Default administrator of a fresh installation. The environment overrides
// both (BOOTSTRAP_ADMIN_*), but an installation that says nothing still knows
// how to get in: log in as DefaultAdminUser / DefaultAdminPassword and change
// it from Configuración → Mi cuenta. Production refuses to boot with them.
const (
	DefaultAdminUser     = "admin"
	DefaultAdminPassword = "admin123"
)

// Config is the complete runtime configuration. Secrets are only read from the
// environment and are never logged.
type Config struct {
	Env                  string
	Addr                 string
	DatabaseURL          string
	JWTSecret            string
	EncryptionKey        []byte
	AgentEnrollToken     string
	WorkerToken          string
	CORSOrigins          []string
	DefaultSNMPCommunity string
	LinkPollIntervalSec  int
	MetricRetentionDays  int

	// First-run bootstrap (see internal/bootstrap). The admin email and
	// password are credentials: they are read from the environment, never
	// logged, and never echoed back by any API.
	BootstrapTenantName    string
	BootstrapSiteName      string
	BootstrapAdminEmail    string
	BootstrapAdminPassword string
}

func Load() (Config, error) {
	cfg := Config{
		Env:                  env("APP_ENV", "development"),
		Addr:                 env("CORE_ADDR", ":8080"),
		DatabaseURL:          env("DATABASE_URL", "postgres://monitorloom:monitorloom-dev-db@localhost:5432/monitorloom?sslmode=disable"),
		JWTSecret:            env("JWT_SECRET", ""),
		AgentEnrollToken:     env("AGENT_ENROLL_TOKEN", "dev-agent-enroll-token-change-me"),
		WorkerToken:          env("ATTACKMAP_WORKER_TOKEN", "dev-attackmap-worker-token-change-me"),
		DefaultSNMPCommunity: env("DEFAULT_SNMP_COMMUNITY", "public"),

		BootstrapTenantName:    env("BOOTSTRAP_TENANT_NAME", "MSP"),
		BootstrapSiteName:      env("BOOTSTRAP_SITE_NAME", "Principal"),
		BootstrapAdminEmail:    bootstrapCredential("BOOTSTRAP_ADMIN_EMAIL", DefaultAdminUser),
		BootstrapAdminPassword: bootstrapCredential("BOOTSTRAP_ADMIN_PASSWORD", DefaultAdminPassword),
	}
	cfg.LinkPollIntervalSec, _ = strconv.Atoi(env("LINK_POLL_INTERVAL_SECONDS", "15"))
	if cfg.LinkPollIntervalSec < 5 {
		cfg.LinkPollIntervalSec = 15
	}
	cfg.MetricRetentionDays, _ = strconv.Atoi(env("METRIC_RETENTION_DAYS", "30"))
	if cfg.MetricRetentionDays < 1 {
		cfg.MetricRetentionDays = 30
	}

	if raw := strings.TrimSpace(os.Getenv("CORS_ORIGINS")); raw != "" {
		for _, origin := range strings.Split(raw, ",") {
			if origin = strings.TrimSpace(origin); origin != "" {
				cfg.CORSOrigins = append(cfg.CORSOrigins, origin)
			}
		}
	}

	if cfg.JWTSecret == "" {
		if cfg.Env == "production" {
			return Config{}, errors.New("JWT_SECRET is required in production")
		}
		cfg.JWTSecret = "dev-only-change-me-0123456789abcdef0123456789abcdef"
	}
	if len(cfg.JWTSecret) < 32 {
		return Config{}, errors.New("JWT_SECRET must be at least 32 characters")
	}

	if raw := strings.TrimSpace(os.Getenv("CREDENTIAL_ENCRYPTION_KEY")); raw != "" {
		key, err := base64.StdEncoding.DecodeString(raw)
		if err != nil {
			return Config{}, fmt.Errorf("CREDENTIAL_ENCRYPTION_KEY must be base64: %w", err)
		}
		if len(key) != 32 {
			return Config{}, errors.New("CREDENTIAL_ENCRYPTION_KEY must decode to 32 bytes")
		}
		cfg.EncryptionKey = key
	} else if cfg.Env == "production" {
		return Config{}, errors.New("CREDENTIAL_ENCRYPTION_KEY is required in production")
	} else {
		// Development fallback so `docker compose up` works out of the box and
		// locally stored credentials survive restarts. Production refuses this
		// path above; never deploy with APP_ENV != production.
		devKey := sha256.Sum256([]byte("monitorloom development credential key"))
		cfg.EncryptionKey = devKey[:]
	}

	if cfg.Env == "production" {
		// Empty BOOTSTRAP_ADMIN_EMAIL + BOOTSTRAP_ADMIN_PASSWORD is valid in
		// production: it defers first-admin creation to the /setup web wizard
		// (ADR 0009). Only the insecure shipped defaults or half-set credentials
		// are rejected.
		if cfg.BootstrapAdminEmail == DefaultAdminUser {
			return Config{}, errors.New("BOOTSTRAP_ADMIN_EMAIL must be changed from the default in production")
		}
		if cfg.BootstrapAdminPassword == DefaultAdminPassword {
			return Config{}, errors.New("BOOTSTRAP_ADMIN_PASSWORD must be changed from the default in production")
		}
		if (cfg.BootstrapAdminEmail == "") != (cfg.BootstrapAdminPassword == "") {
			return Config{}, errors.New("BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must both be set or both be empty")
		}
		if cfg.AgentEnrollToken == "dev-agent-enroll-token-change-me" {
			return Config{}, errors.New("AGENT_ENROLL_TOKEN must be changed in production")
		}
		if cfg.WorkerToken == "dev-attackmap-worker-token-change-me" {
			return Config{}, errors.New("ATTACKMAP_WORKER_TOKEN must be changed in production")
		}
	}
	return cfg, nil
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

// bootstrapCredential reads a BOOTSTRAP_* variable. An explicitly empty value
// is honoured: it tells the core to leave the first administrator to the web
// setup wizard (ADR 0009). An unset variable falls back to the shipped
// default, so an installation that says nothing still boots with a known
// administrator (Configuración → Mi cuenta changes it afterwards).
func bootstrapCredential(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return strings.TrimSpace(v)
	}
	return fallback
}

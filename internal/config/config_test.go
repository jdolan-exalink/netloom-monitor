package config

import (
	"encoding/base64"
	"testing"
)

func TestLoadProductionWizardMode(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", "0123456789abcdef0123456789abcdef0123456789abcdef")
	t.Setenv("CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	t.Setenv("AGENT_ENROLL_TOKEN", "prod-agent-token-xyz")
	t.Setenv("ATTACKMAP_WORKER_TOKEN", "prod-worker-token-xyz")
	t.Setenv("BOOTSTRAP_ADMIN_EMAIL", "")
	t.Setenv("BOOTSTRAP_ADMIN_PASSWORD", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("expected production wizard mode (empty bootstrap creds) to succeed, got error: %v", err)
	}
	if cfg.BootstrapAdminEmail != "" || cfg.BootstrapAdminPassword != "" {
		t.Fatalf("expected empty bootstrap credentials, got %q / %q", cfg.BootstrapAdminEmail, cfg.BootstrapAdminPassword)
	}
}

func TestLoadProductionRejectsDefaultAdmin(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", "0123456789abcdef0123456789abcdef0123456789abcdef")
	t.Setenv("CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	t.Setenv("AGENT_ENROLL_TOKEN", "prod-agent-token-xyz")
	t.Setenv("ATTACKMAP_WORKER_TOKEN", "prod-worker-token-xyz")
	t.Setenv("BOOTSTRAP_ADMIN_EMAIL", DefaultAdminUser)
	t.Setenv("BOOTSTRAP_ADMIN_PASSWORD", "supersecret123!")

	if _, err := Load(); err == nil {
		t.Fatal("expected production to reject default admin username")
	}
}

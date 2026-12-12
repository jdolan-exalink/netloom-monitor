package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/monitorloom/monitorloom/agent/client"
	"github.com/monitorloom/monitorloom/agent/driver"
)

const version = "0.1.0-spike"

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfg := client.Config{
		CoreURL:     env("AGENT_CORE_URL", "http://localhost:8080"),
		WSURL:       env("AGENT_WS_URL", ""),
		EnrollToken: env("AGENT_ENROLL_TOKEN", "dev-agent-enroll-token-change-me"),
		Name:        env("AGENT_NAME", "agent-datacenter"),
		Version:     version,
		StatePath:   env("AGENT_STATE_PATH", "./agent-state.json"),
		SpoolDir:    env("AGENT_SPOOL_DIR", "./agent-spool"),
		CAFile:      env("AGENT_CA_FILE", ""),
		Interval:    durationEnv("AGENT_INTERVAL", 10*time.Second),
		Heartbeat:   durationEnv("AGENT_HEARTBEAT", 15*time.Second),
	}
	cfg.InsecureTLS, _ = strconv.ParseBool(env("AGENT_INSECURE_TLS", "false"))

	source, name, err := selectDriver(logger)
	if err != nil {
		logger.Error("driver selection failed", "error", err)
		os.Exit(1)
	}
	logger.Info("agent driver selected", "driver", name)
	cfg.Driver = source

	agent, err := client.New(cfg, logger)
	if err != nil {
		logger.Error("agent initialization failed", "error", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := agent.Run(ctx); err != nil {
		logger.Error("agent stopped with error", "error", err)
		os.Exit(1)
	}
	logger.Info("agent stopped")
}

// selectDriver resolves AGENT_DRIVER ("routeros" | "snmp"). Only real hardware
// drivers exist; no mock/simulated driver is included.
func selectDriver(log *slog.Logger) (driver.Sampler, string, error) {
	name := strings.TrimSpace(os.Getenv("AGENT_DRIVER"))
	if name == "" {
		if strings.TrimSpace(os.Getenv("MIKROTIK_HOST")) != "" {
			name = "routeros"
		} else {
			name = "snmp"
		}
	}
	switch name {
	case "snmp":
		return driver.NewSNMP(env("DEFAULT_SNMP_COMMUNITY", "public"), log), name, nil
	case "routeros":
		if strings.TrimSpace(os.Getenv("MIKROTIK_HOST")) != "" {
			source, ok := driver.NewRouterOSFromEnv(log)
			if !ok {
				log.Warn("routeros driver selected but MIKROTIK_HOST is not set; no samples will be produced")
			}
			return source, name, nil
		}
		// No environment secrets: resolve the configuration the setup
		// wizard stored in the core's vault, lazily after enrollment.
		return &vaultRouterOS{
			coreURL:   env("AGENT_CORE_URL", "http://localhost:8080"),
			statePath: env("AGENT_STATE_PATH", "./agent-state.json"),
			log:       log,
		}, name, nil
	default:
		return nil, name, fmt.Errorf("unsupported AGENT_DRIVER %q (use routeros or snmp)", name)
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func durationEnv(key string, fallback time.Duration) time.Duration {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < time.Second {
		return fallback
	}
	return d
}

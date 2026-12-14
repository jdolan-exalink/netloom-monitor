package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/monitorloom/monitorloom/internal/alerts"
	"github.com/monitorloom/monitorloom/internal/api"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/bootstrap"
	"github.com/monitorloom/monitorloom/internal/config"
	"github.com/monitorloom/monitorloom/internal/db"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/realtime"
	"github.com/monitorloom/monitorloom/internal/store"
	"github.com/monitorloom/monitorloom/internal/syslog"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfg, err := config.Load()
	if err != nil {
		logger.Error("configuration error", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		logger.Error("database connection failed", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		logger.Error("database migration failed", "error", err)
		os.Exit(1)
	}
	logger.Info("database ready")

	// First administrator bootstrap on an empty database (idempotent).
	created, err := bootstrap.Run(ctx, pool, cfg)
	if err != nil {
		logger.Error("bootstrap failed", "error", err)
		os.Exit(1)
	}
	if created {
		logger.Info("bootstrap ready")
	} else {
		logger.Info("bootstrap skipped")
	}

	st := store.New(pool)
	issuer := auth.NewIssuer(cfg.JWTSecret, 12*time.Hour)
	hub := realtime.NewHub(logger)
	monitor := monitoring.NewService(pool, hub, logger)
	alertEngine := alerts.NewEngine(st, logger)
	apiSrv := api.New(cfg, st, issuer, hub, monitor, logger)
	apiSrv.SetAlertEngine(alertEngine)
	handler := apiSrv.Router()

	// Real multi-vendor active monitor scheduler (ICMP, TCP, HTTP, DNS, TLS, SNMP).
	if os.Getenv("MONITOR_SCHEDULER") != "false" {
		sched := monitoring.NewScheduler(st, monitor, hub, logger, alertEngine.Evaluate)
		go sched.Start(ctx)
	}
	// Real SNMP interface traffic & resource poller for bound map links.
	if os.Getenv("SNMP_LINK_POLLER") != "false" {
		poller := monitoring.NewLinkPoller(st, monitor, logger, cfg.DefaultSNMPCommunity, time.Duration(cfg.LinkPollIntervalSec)*time.Second)
		poller.SetAlertEvaluator(alertEngine)
		go poller.Start(ctx)
	}
	// Real Proxmox VE background poller (host CPU/RAM, bridge link-down rollup, VM/LXC CPU/RAM/RX/TX).
	if os.Getenv("PROXMOX_POLLER") != "false" {
		go apiSrv.StartProxmoxPoller(ctx)
	}
	// Multi-VPN service poller: online users + per-user traffic history.
	if os.Getenv("VPN_POLLER") != "false" {
		go apiSrv.StartVPNPoller(ctx)
	}
	// WiFi controllers poller (UniFi & Omada): per-AP connected clients + traffic.
	if os.Getenv("WIFI_POLLER") != "false" {
		go apiSrv.StartWiFiPoller(ctx)
	}
	// Background PostgreSQL metric_samples retention pruner.
	go st.StartMetricRetention(ctx, cfg.MetricRetentionDays, logger)
	// Centralized Syslog (UDP 5514) & SNMP Trap (UDP 5162) receivers.
	if os.Getenv("SYSLOG_RECEIVER") != "false" {
		rx := syslog.NewReceiver(st, hub, alertEngine, logger)
		go rx.StartSyslogUDP(ctx, os.Getenv("SYSLOG_LISTEN_ADDR"))
		go rx.StartSNMPTrapUDP(ctx, os.Getenv("SNMP_TRAP_LISTEN_ADDR"))
	}
	// Automated network device config backups (RouterOS REST snapshots + SHA-256 diff).
	if os.Getenv("CONFIG_BACKUP_SCHEDULER") != "false" {
		go apiSrv.StartConfigBackupScheduler(ctx)
	}
	// Scheduled SLA reports dispatcher (Telegram / Email / Webhook).
	if os.Getenv("REPORT_SCHEDULER") != "false" {
		go apiSrv.StartReportScheduler(ctx)
	}

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	go func() {
		logger.Info("core listening", "addr", cfg.Addr, "env", cfg.Env)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server failed", "error", err)
			stop()
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Warn("graceful shutdown failed", "error", err)
	}
	logger.Info("core stopped")
}

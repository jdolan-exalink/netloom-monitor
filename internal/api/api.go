package api

import (
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/config"
	credcrypto "github.com/monitorloom/monitorloom/internal/crypto"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/realtime"
	"github.com/monitorloom/monitorloom/internal/store"
)

type API struct {
	cfg     config.Config
	store   *store.Store
	issuer  *auth.Issuer
	hub     *realtime.Hub
	monitor *monitoring.Service
	sealer  *credcrypto.Sealer
	log     *slog.Logger

	loginLimiter *limiter
	ticketsMu    sync.Mutex
	tickets      map[string]wsTicket
}

type wsTicket struct {
	TenantID string
	UserID   string
	Expires  time.Time
}

func New(cfg config.Config, st *store.Store, issuer *auth.Issuer, hub *realtime.Hub, monitor *monitoring.Service, log *slog.Logger) *API {
	// The sealer is nil when no key is configured; credential creation then
	// fails closed with encryption_unavailable instead of storing plaintext.
	var sealer *credcrypto.Sealer
	if len(cfg.EncryptionKey) == 32 {
		s, err := credcrypto.NewSealer(cfg.EncryptionKey)
		if err != nil {
			log.Error("credential sealer unavailable", "error", err)
		} else {
			sealer = s
		}
	}
	return &API{
		cfg: cfg, store: st, issuer: issuer, hub: hub, monitor: monitor, sealer: sealer, log: log,
		loginLimiter: newLimiter(10, time.Minute),
		tickets:      map[string]wsTicket{},
	}
}

func (a *API) Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Recoverer)
	r.Use(a.securityHeaders)
	r.Use(a.cors)
	r.Use(a.requestLogger)
	r.Use(a.bodyLimit)

	r.Get("/healthz", a.health)
	r.Route("/api/v1", func(r chi.Router) {
		r.Post("/auth/login", a.login)
		r.Post("/agents/enroll", a.enrollAgent)
		r.Post("/security/ingest", a.ingestSecurity)
		r.Get("/ws", a.browserWS)
		r.Get("/agent/ws", a.agentWS)

		// First-run wizard: public status and admin creation. The
		// remaining setup steps live behind the manage role below.
		r.Get("/setup/status", a.setupStatus)
		r.Post("/setup/admin", a.setupAdmin)

		// Internal machine-to-machine configuration disclosure. Both are
		// token-authenticated and never reachable with a user JWT.
		r.Get("/internal/mikrotik-config", a.internalMikrotikConfig)
		r.Get("/internal/opnsense-config", a.internalOpnsenseConfig)
		r.Get("/agent/config", a.agentConfig)

		r.Group(func(r chi.Router) {
			r.Use(a.issuer.Middleware)
			// Every authenticated route requires read; unknown or tampered
			// roles therefore fail closed even on GET.
			r.Use(a.requirePermission(auth.PermissionRead))

			// Read: every authenticated role (viewer and kiosk included).
			r.Get("/me", a.me)
			// Self-service: the signed-in user changes their own login and
			// password; nobody else's row is reachable through this route.
			r.Patch("/me", a.updateMe)
			r.Get("/sites", a.sites)
			r.Get("/dashboard", a.dashboard)
			r.Post("/ws/ticket", a.wsTicket)

			r.Get("/devices", a.listDevices)
			r.Get("/devices/{deviceID}", a.getDevice)
			r.Get("/devices/{deviceID}/interfaces", a.deviceInterfaces)
			r.Get("/devices/{deviceID}/metrics", a.deviceMetrics)
			r.Get("/devices/{deviceID}/security-events", a.deviceSecurityEvents)
			r.Get("/devices/{deviceID}/events", a.deviceEvents)
			r.Get("/devices/{deviceID}/mikrotik/config", a.getDeviceMikrotikConfig)
			r.Get("/devices/{deviceID}/mikrotik/live", a.deviceMikrotikLive)
			r.Get("/devices/{deviceID}/proxmox/config", a.getDeviceProxmoxConfig)
			r.Get("/devices/{deviceID}/proxmox/live", a.deviceProxmoxLive)

			r.Get("/maps", a.listMaps)
			r.Get("/maps/{mapID}", a.getMap)
			r.Get("/maps/{mapID}/snapshot", a.mapSnapshot)
			r.Get("/maps/{mapID}/suggest-links", a.suggestMapLinks)

			r.Get("/security/events", a.listSecurityEvents)
			r.Get("/security/summary", a.securitySummary)
			r.Get("/security/ip", a.securityIP)
			r.Get("/security/blocks", a.securityBlocks)

			r.Get("/events", a.listEvents)
			r.Get("/monitors", a.listMonitors)
			r.Get("/notifications", a.listNotifications)
			r.Get("/notifications/channels", a.listNotificationChannels)
			r.Get("/alerts/rules", a.listAlertRules)
			r.Get("/templates", a.listTemplates)
			r.Get("/agents", a.listAgents)
			r.Get("/tunnels", a.listTunnels)

			// Write: technician and above create or change inventory and maps.
			r.Group(func(r chi.Router) {
				r.Use(a.requirePermission(auth.PermissionWrite))

				r.Post("/devices", a.createDevice)
				r.Patch("/devices/{deviceID}", a.patchDevice)
				r.Post("/devices/{deviceID}/approve", a.approveDevice)
				r.Post("/devices/{deviceID}/maintenance", a.deviceMaintenance)
				r.Post("/devices/{deviceID}/template", a.applyDeviceTemplate)
				r.Post("/devices/{deviceID}/tools/ping", a.deviceToolPing)
				r.Post("/devices/{deviceID}/tools/traceroute", a.deviceToolTraceroute)
				r.Post("/devices/{deviceID}/tools/snmp-walk", a.deviceToolSNMP)
				r.Post("/devices/{deviceID}/rescan", a.deviceRescan)
				r.Post("/devices/{deviceID}/discover-switch-ports", a.discoverProxmoxSwitchPorts)
				r.Put("/devices/{deviceID}/mikrotik/config", a.saveDeviceMikrotikConfig)
				r.Delete("/devices/{deviceID}/mikrotik/config", a.deleteDeviceMikrotikConfig)
				r.Post("/devices/{deviceID}/mikrotik/test", a.testDeviceMikrotik)
				r.Post("/devices/{deviceID}/mikrotik/sync", a.syncDeviceMikrotik)
				r.Put("/devices/{deviceID}/proxmox/config", a.saveDeviceProxmoxConfig)
				r.Delete("/devices/{deviceID}/proxmox/config", a.deleteDeviceProxmoxConfig)
				r.Post("/devices/{deviceID}/proxmox/test", a.testDeviceProxmox)
				r.Post("/devices/{deviceID}/proxmox/sync", a.syncDeviceProxmox)
				r.Put("/devices/{deviceID}/proxmox/network-settings", a.saveProxmoxNetworkSettings)
				r.Post("/devices/{deviceID}/proxmox/discover-switch-ports", a.discoverProxmoxSwitchPorts)
				r.Post("/devices/{deviceID}/proxmox/bind-uplink", a.bindProxmoxUplink)

				r.Post("/maps", a.createMap)
				r.Patch("/maps/{mapID}", a.patchMap)
				r.Delete("/maps/{mapID}", a.deleteMap)
				r.Post("/maps/{mapID}/clone", a.cloneMap)
				r.Post("/maps/{mapID}/extract-submap", a.extractSubmap)
				r.Put("/maps/{mapID}/layout", a.saveLayout)
				r.Post("/maps/{mapID}/elements", a.addElement)
				r.Patch("/maps/{mapID}/elements/{elementID}", a.patchElement)
				r.Delete("/maps/{mapID}/elements/{elementID}", a.deleteElement)
				r.Post("/maps/{mapID}/links", a.createLink)
				r.Patch("/maps/{mapID}/links/{linkID}", a.patchLink)
				r.Delete("/maps/{mapID}/links/{linkID}", a.deleteLink)

				r.Post("/monitors", a.createMonitor)
				r.Patch("/monitors/{monitorID}", a.patchMonitor)
				r.Delete("/monitors/{monitorID}", a.deleteMonitor)
				r.Post("/monitors/{monitorID}/run", a.runMonitorNow)

				r.Post("/discovery/scan", a.discoveryScan)
				r.Post("/discovery/apply", a.discoveryApply)
			})

			// Manage: tenant_admin and above handle users, credentials and
			// the audit trail (PRD §13/§14).
			r.Group(func(r chi.Router) {
				r.Use(a.requirePermission(auth.PermissionManage))

				r.Get("/users", a.listUsers)
				r.Post("/users", a.createUser)
				r.Patch("/users/{userID}", a.patchUser)

				r.Get("/credentials", a.listCredentials)
				r.Post("/credentials", a.createCredential)
				r.Delete("/credentials/{credentialID}", a.deleteCredential)

				r.Post("/notifications/channels", a.createNotificationChannel)
				r.Delete("/notifications/channels/{channelID}", a.deleteNotificationChannel)
				r.Post("/notifications/channels/{channelID}/test", a.testNotificationChannel)

				r.Post("/alerts/rules", a.createAlertRule)
				r.Patch("/alerts/rules/{ruleID}", a.patchAlertRule)
				r.Delete("/alerts/rules/{ruleID}", a.deleteAlertRule)

				r.Get("/audit-log", a.auditLog)

				// Setup wizard steps that write to the MikroTik or store
				// its monitoring credential.
				r.Post("/setup/mikrotik/check", a.mikrotikCheck)
				r.Post("/setup/mikrotik/apply", a.mikrotikApply)
				r.Post("/setup/mikrotik/credential", a.mikrotikCredential)
				r.Post("/setup/opnsense/check", a.opnsenseCheck)
				r.Post("/setup/opnsense/credential", a.opnsenseCredential)
				r.Post("/setup/dude", a.setupDude)
				r.Post("/setup/dude/upload", a.setupDudeUpload)
			})
		})
	})
	return r
}

func (a *API) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := contextWithTimeout(r, 2*time.Second)
	defer cancel()
	if err := a.store.Pool.Ping(ctx); err != nil {
		writeError(w, http.StatusServiceUnavailable, "database_unavailable", "database is not reachable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "time": time.Now().UTC()})
}

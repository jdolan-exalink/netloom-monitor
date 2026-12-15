# Changelog

All notable changes to **NetLoom Monitor** will be documented in this file.

## [0.2.3] - 2026-12-15

### Fixed
- **Integration test double modelled RouterOS 6 REST (`tests/setup_test.go`)**: the fake expected `PATCH /rest/<collection>` with `.id` in the body, while the client has sent RouterOS 7's `PATCH /rest/<collection>/<id>` (`.id` only in the path) since v0.1.0. `memory-lines` therefore never reached the fake and `TestSetupWizardFlow` — the `integration` CI job — failed on every run. The fake now mirrors `internal/routeros`' test double: id-suffixed path matching, `.id` rejected in the body with 400, `400 missing id in path` when the id is absent, and `PUT /ip/firewall/filter` creations counted as `posts` so the "no PSD rule was created" assertion covers the client's real creation path. Test-only change; no production code affected.

### Changed
- **`VERSION` synced to `0.2.3`**: the root file still read `0.0.1` from the initial release while `web/package.json`, git tags and GitHub releases had moved on. Nothing reads it yet, but it was misleading.
- **GitHub Actions bumped to `v7`**: `actions/checkout` v4→v7, `actions/setup-go` v5→v7, `actions/setup-node` v4→v7 and `actions/setup-python` v5→v7 all run on `node24` natively, removing the "Node.js 20 is deprecated" warning that was emitted on every job. Inputs used by the workflow are unchanged.

## [0.2.2] - 2026-12-14

### Fixed
- **RouterOS 7.20+ / 7.24+ REST boolean parsing (`internal/routeros/rules.go`)**:
  - RouterOS 7 REST API returns `"true"`/`"false"` strings instead of `"yes"`/`"no"` for `log` and `disabled` fields. `ruleLogged()`, `psdRuleExists()`, and `/ip/service` now accept `"true"`, `"yes"`, `"1"`, and JSON booleans — fixing false `"0 con log PORTSCAN"` warnings on RouterOS 7.24.4+ even when logging is already enabled.
  - Service audit now prioritizes `www-ssl` → `www` → `api-ssl` → `api` and ignores disabled services (`disabled="true"`), instead of reporting `"api habilitado"` first.
  - When a PSD detection rule with `log=true log-prefix=PORTSCAN` is active and there are no custom `^SCAN:` rules, the scan-rules check now cleanly reports `OK`.

## [0.2.1] - 2026-12-14

### Added
- **Saved integration visibility & live status for MikroTik & OPNsense**:
  - New `GET /api/v1/setup/mikrotik/config` and `GET /api/v1/setup/opnsense/config` endpoints return saved non-secret metadata (`host`, `port`, `scheme`, `verify_tls`, `username`/`api_key`, linked `device_id`/`device_name`, `source`, `updated_at`) without ever exposing secrets.
  - New `DELETE /api/v1/setup/mikrotik/config` and `DELETE /api/v1/setup/opnsense/config` endpoints allow cleanly disconnecting an integration from Settings.
  - Settings → Integraciones now pre-populates the saved IP/host/port/scheme/user, displays an active integration status banner (`Integrado · RouterOS X.Y` / `Sin respuesta`) with automatic live reachability probe, shows the saved IP right inside the tab pill, and lets you test or update without retyping the saved password.
  - Added optional inventory device binding selector directly in the MikroTik integration card.

### Fixed
- **Stale MikroTik IP replacement**: `storeMikrotikCredential` now replaces any previous global `mikrotik_api` credential when changing host/IP instead of leaving duplicate rows.
- **Per-device MikroTik status detection**: `SetupStatus.mikrotik_configured` now recognizes both global (`mikrotik_api`) and per-device (`mikrotik_device`) credentials.

## [0.2.0] - 2026-12-14

### Added
- **The Dude multi-map & submap portals (`internal/dudeimport`)**:
  - Automatic extraction of Dude submap portal elements (`kind="portal"` with `config.target_map_id`) across multi-map databases and automatic parent/child hierarchy inference (`maps.parent_map_id`) via cycle-free BFS from the root overview map.
  - Root overview maps are sorted first so post-import navigation ("Abrir mapa importado") lands directly on the top-level map instead of an arbitrary alphabetical submap.
  - Links to/from submap portals (`device ↔ portal`, `network ↔ portal`) are now preserved 100% during import and enabled in `store.CreateLink`.
  - Smart duplicate device name handling: identical-IP duplicates merge canvas placements across maps, while distinct-IP devices sharing a name are cleanly disambiguated as `"name (ip)"` instead of being silently dropped.
- **Multi-map UI scalability (`MapsPage.tsx`, `styles.css`, `SetupPage.tsx`)**:
  - Search bar and `Todos / Raíz / Submapas` filters on the Maps index page with root-first ordering for installations with dozens of submaps.
  - Horizontally scrollable single-row `.submap-strip` so maps with 30+ submaps never wrap over the canvas.
  - Dude upload preview/result now displays imported portal counts and compact multi-map summaries.
- **Database performance (`migrations/0013_metric_samples_device_fk_idx.sql`)**:
  - Added `metric_samples_device_id_idx` on `metric_samples(device_id)` so cascading deletes on devices never full-scan `metric_samples`.

### Fixed
- **Dude Nova link-box endpoint resolution**: links now read the exact visual canvas endpoints (`0x5DDB` / `0x5DDC`) from the link-info box instead of assuming the SNMP mastering device (`0x55F1`) is always endpoint A — fixing links where the mastering device differs from the drawn endpoints or was removed.
- **Dude signed int32 interval crash**: clamped negative/sentinel `int32` service polling intervals (e.g. `0xffffffea` / `4294967274`) cleanly to `[10..86400]` seconds, preventing PostgreSQL `int4` overflow crashes during large imports.
- **Dude Dry-Run preview counts**: `importMonitors` and `importInterfaces` now report accurate preview counts during dry-run instead of `0`.
- **Large import timeouts**: increased Dude upload/SSH import timeout to `180s` (`setup_handlers.go` & `web/nginx.conf`) and hoisted interface lookups once across all maps.

## [0.1.2] - 2026-12-14

### Fixed
- **The Dude importer (`internal/dudeimport`)**: automatically extract `dude.db` from MikroTik `/dude export-db` `.tgz` / `.tar.gz`, `.tar`, `.zip`, and gzipped SQLite SQL dump backups (in addition to raw `dude.db` and `dude.db.gz`), detect XML exports (`<dude>`) with an actionable Spanish hint, and raise upload limit to 128 MiB.

## [0.1.1] - 2026-12-14

### Fixed
- **Fresh production install (`/setup` wizard mode)**: allow empty `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` when `APP_ENV=production` so first-run servers installed via `install.sh` boot cleanly into the interactive `/setup` admin wizard while still rejecting the insecure defaults (`admin` / `admin123`).
- **`install.sh`**: print the last 30 lines of `core` logs automatically if `docker compose up` ever fails.

## [0.1.0] - 2026-12-14

First minor milestone of **Netloom Monitor** (`https://github.com/jdolan-exalink/netloom-monitor`) with one-line `curl | sudo bash` installer, WiFi controllers (UniFi & Omada), enterprise NOC operations, multi-provider VPN & WAN live telemetry, and NetLoom 2.0 themes.

### Added
- **One-line `curl` installer & `monitorloom` CLI** (`install.sh`): installs Docker/Compose on fresh Linux hosts, generates hardened `.env` secrets (`0600`), configures optional HTTPS via Caddy (`docker-compose.prod.yml`), schedules daily PostgreSQL backups (`scripts/backup-postgres.sh`), and installs `/usr/local/bin/monitorloom`.
- **WiFi Controllers (Ubiquiti UniFi & TP-Link Omada)** (`internal/wifi`, `/api/v1/wifi/*`, `Configuración → WiFi`):
  - Native support for self-hosted UniFi Network Server (`:8443`), UniFi OS/UDM (`:443`), and TP-Link Omada Software/OC200/OC300 (`:8043`).
  - Automatic AP matching on topology maps with per-AP connected client badges, rich hover detail, and wide live clients modal (SSID, VLAN, band, channel, signal dBm/%, uptime, live `↓/↑` bps & transferred bytes).
- **Live WAN & VPN Widgets + Multi-Provider VPN Monitoring** (`/api/v1/vpn/services`, `/api/v1/maps/{id}/wan/live`):
  - **NetBird** (PAT / OAuth / password), **NetLoom 2.0**, **MikroTik WireGuard**, and **OPNsense WireGuard** with online peers, session duration, per-client traffic, and direct web admin links.
  - Real-time 1 s WAN bandwidth widgets with multi-ISP switching, 5m/1h/24h histograms, and transferred GB stats on both Map and Dashboard.
- **Enterprise NOC Operations**:
  - **Smart Alerts & Maintenance Windows** (`maintenance_windows` + 1-click 2 h silencing from `DeviceInspector`).
  - **Centralized Syslog (UDP 5514) & SNMP v1/v2c Traps (UDP 5162)** zero-dependency Go receiver with live WebSocket stream (`Eventos → Syslog y SNMP Traps`).
  - **Automated Network Config Backups (Oxidized-style)** via RouterOS 7 REST with SHA-256 change detection, visual line-by-line Diff viewer, and `.rsc` download (`Configuración → Sistema`).
  - **Rotating NOC TV / Kiosk Mode (`/kiosk`)** cycling Dashboard, Main Topology Map, and Security/AttackMap.
  - **Scheduled SLA Reports** (daily/weekly/monthly dispatch to Telegram/Email/Webhook + CSV & printable PDF export).
- **NetLoom 2.0 UI/UX & Performance**:
  - 6 themes (`NetLoom Dark`, `OLED Midnight`, `Emerald NOC`, `Nordic Slate`, `Amber Ops`, `NetLoom Light`), refreshed SVG iconography, unified `<PopupCloseButton />`, circular device compaction counter badges, always-horizontal readable link traffic pills with leaf-side anti-collision placement, and 100× faster indexed parallel Dashboard SQL queries (`~4,090 ms → ~36 ms`).

### Fixed
- RouterOS 7 REST API `PATCH`/`PUT` firewall & PSD rule application (`internal/routeros`), plus automatic MikroTik `device_id` resolution for the AttackMap worker.
- Widened `DeviceInspector` modal with non-clipping wrapped tabs and inline status badges.

## [0.0.1] - 2026-12-12

Initial public release of **NetLoom Monitor** — interactive NOC topology mapping, real-time multi-vendor telemetry, Proxmox VE cluster integration, MikroTik RouterOS 7 live inspection, and The Dude import.

### Added
- **Interactive Topology & GIS Maps**:
  - React Flow 12 topology canvas with 3D metallic hardware illustrations (MikroTik, Router, Switch, Firewall, AP, Radio, Proxmox VE, VM, LXC, Server, NAS, DB, PC Windows, PC Linux, Mac/macOS, Printer, IP Camera, VoIP, UPS, Cloud).
  - Compact aligned bandwidth gauges with anti-overlap positioning and viewport-level hover cards for devices and links.
  - UniFi-style per-device branch compacting (`+N` clusters) with **double-click to compact/expand** (without accidental zoom), semantic 4-tier LOD zoom HUD, nested submaps (`extract-submap` + live SVG portal previews), Topology Spotlight, Blast Radius failure simulation, X-Ray Subnet/Heatmap overlays, Time Machine snapshots, and MNDP/LLDP link suggestions.
  - One-click hierarchical zero-overlap auto-organizer (`Arriba → Abajo`, `Izq → Der`, `Solo separar íconos pisados`, `Radial`, `Fuerza`, `Grilla`).
  - Intuitive link creation: `Ctrl+Click` / `Shift+Click` two devices → **Enlazar (2)**, guided 2-step **+ Enlace** mode, or drag from handles, with **automatic MAC-based switch port detection** (`MikroTik FDB` + `SNMP Q-BRIDGE/BRIDGE MIB`).
- **Proxmox VE Cluster Integration**:
  - AES-256-GCM encrypted API Token & Ticket auth per host (`/api2/json`).
  - Automatic cluster & quorum detection (`/cluster/status`), per-node VM/LXC ownership (automatic duplicate/live-migration link cleanup), live CPU/RAM/Uptime & per-VM/LXC RX/TX network traffic (delta + RRD fallback) polled continuously in the background.
  - Bridge slave monitoring suppression with underlying physical link-down rollup directly onto the parent bridge (`vmbr0`).
  - Automatic & manual switch port uplink binding reflected on device cards, hover popups, and inspector.
- **MikroTik RouterOS 7 & Multi-Vendor Monitoring**:
  - Real-time active monitor scheduler (`ICMP` with `CAP_NET_RAW`, `MySQL/MariaDB`, `PostgreSQL`, `MSSQL`, `Redis`, `MongoDB`, `IIS`, `HTTP/HTTPS`, `SSH`, `Telnet`, `FTP`, `UniFi`, `Proxmox`, `NetBird VPN`, `WireGuard VPN`, `SMTP`, `IMAP`, `POP3`, `LDAP`, `RDP`, `SMB`, `NTP`, `Docker`, `MQTT`, `VNC`, `SIP`, `WinBox`, `DNS`, `TLS`, `SNMP`, `TCP`, `UDP`) + SNMP 64-bit `ifXTable` link traffic poller + inline monitor management and live device rescan.
  - First-class **NetBird** and **WireGuard** VPN exit gateway icons (`devVpnNetbird`, `devVpnWireguard`) and one-click templates.
  - Per-device MikroTik RouterOS 7 REST live inspector (system, health, interfaces, IPs, routes, neighbors, ARP, DHCP, IPsec, WireGuard, PPP, firewall, logs).
  - Full **The Dude (`dude.db`)** importer (devices, networks, links, monitors, coordinates) and CIDR auto-discovery.
- **Security, RBAC & Operations**:
  - Multi-tenant RBAC (`super_admin`, `tenant_admin`, `noc_operator`, `technician`, `viewer`, `kiosk`), encrypted credential vault, audit log, OPNsense/AttackMap security event feed, alert rules, and notification channels.

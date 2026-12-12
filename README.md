# NetLoom Monitor

**Version:** `0.0.1`

**NetLoom Monitor** is an interactive, real-time NOC network monitoring, topology mapping, virtualization, and security operations platform built with Go, PostgreSQL, and React Flow. Designed to rival enterprise NOC suites while remaining lightweight, fast to deploy via Docker Compose, and 100% live (zero mock data).

## Key Features

- **Interactive Topology & GIS Maps**
  - High-contrast NOC canvas with 3D metallic hardware illustrations (MikroTik, Routers, Switches, Firewalls, Access Points, Radios, Proxmox VE, VMs, LXC, Servers, NAS, Databases, Windows/Linux/Mac workstations, Printers, IP Cameras, VoIP, UPS, Cloud/ISP).
  - Compact aligned bandwidth gauges along links with anti-overlap staggering and rich viewport-level hover cards for devices and links.
  - **One-Click Hierarchical Auto-Organizer** with guaranteed zero-overlap bounding-box separation (`Top-Down`, `Left-Right`, `Separate Overlapping Only`, `Radial`, `Force`, `Role Grid`).
  - **Per-Device Branch Compacting** (`+N` UniFi-style clusters): double-click any Proxmox host, switch, or AP to compact/expand its branch cleanly without accidental zoom.
  - **Intuitive Linking + MAC Switch-Port Discovery**: `Ctrl+Click` / `Shift+Click` two devices → **Enlazar (2)**, guided 2-step **+ Enlace** mode, or handle drag, with automatic MAC-based switch port discovery (`MikroTik FDB` + `SNMP Q-BRIDGE/BRIDGE MIB`) displayed on device cards, tooltips, and the inspector.
  - Nested submaps with live SVG portal previews, 4-tier semantic zoom LOD, Topology Spotlight, Blast Radius failure simulator, X-Ray Subnet/Heatmap overlays, Time Machine snapshots, and MNDP/LLDP link suggestions.
- **Proxmox VE Cluster Support**
  - Per-host API Token (`PVEAPIToken`) or username/password auth stored encrypted (AES-256-GCM).
  - Cluster & quorum detection (`/cluster/status`), strict per-node VM/LXC ownership (automatic stale/migrated link cleanup), live CPU/RAM/Uptime and per-VM/LXC RX/TX network traffic continuously polled in the background and shown on map links.
  - Bridge slave monitoring suppression with underlying physical link-down propagation directly onto the parent bridge (`vmbr0`).
- **Multi-Vendor Telemetry & Integrations**
  - Real active monitor scheduler (`ICMP`, `TCP`, `HTTP/HTTPS`, `DNS`, `TLS`, `SNMP`) + 64-bit `ifXTable` SNMP link traffic poller + inline monitor editing and live device rescan.
  - Per-device **MikroTik RouterOS 7** REST live inspector (system, health, interfaces, IPs, routes, neighbors, ARP, DHCP, IPsec, WireGuard, PPP, firewall, logs).
  - **The Dude (`dude.db`)** full importer (devices, networks, links, monitors, coordinates) and CIDR auto-discovery.
  - **Security & RBAC**: OPNsense/AttackMap event feed, multi-tenant role matrix (`super_admin`, `tenant_admin`, `noc_operator`, `technician`, `viewer`, `kiosk`), encrypted credential vault, and audit trail.

## Stack

| Layer | Technology |
| --- | --- |
| Core API & Pollers | Go 1.25, chi, pgx |
| Database | PostgreSQL 16 (embedded SQL migrations) |
| Frontend | React 19, TypeScript, Vite, React Flow 12 (`@xyflow/react`) |
| Realtime | WebSocket with one-time tickets |
| Agent | Go, versioned JSON protocol, ACK, durable spool |
| Security Worker | Python 3.12 (MikroTik / OPNsense AttackMap adapter) |
| Deployment | Docker Compose + nginx |

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up -d --build
```

- **Web UI**: <http://localhost:3000>
- **Core API**: <http://localhost:8080/healthz>
- **Default dev login**: `admin` / `admin123` (change immediately in **Configuración → Mi cuenta**, or clear `BOOTSTRAP_ADMIN_*` in `.env` to use the interactive `/setup` wizard).

> **ICMP Ping**: `docker-compose.yml` grants `CAP_NET_RAW` to `core` and `agent` so real ICMP ping & traceroute probes run cleanly under the non-root `monitorloom` container user.

## Development & Tests

```bash
# Backend (Go)
go vet ./...
go test -count=1 ./internal/... ./agent/... ./cmd/...
go build ./...

# Frontend (React + Vitest)
cd web
npm ci
npm run typecheck
npm test -- --run
npm run build
```

See [CHANGELOG.md](CHANGELOG.md) for the full `v0.0.1` release notes and [PRD.md](PRD.md) for architecture details.

# Changelog

All notable changes to **NetLoom Monitor** will be documented in this file.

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

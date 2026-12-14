# Netloom Monitor

**Versión actual:** `v0.2.1` · **Repositorio:** <https://github.com/jdolan-exalink/netloom-monitor>

**Netloom Monitor** es una plataforma NOC self-hosted en tiempo real para monitoreo de infraestructura, mapas de topología interactivos, virtualización Proxmox VE, redes WiFi (UniFi / Omada), VPNs multi-proveedor y seguridad perimetral — liviana, sin datos simulados y lista para desplegar en minutos con Docker Compose.

---

## Instalación rápida en Linux (1 línea vía `curl`)

Compatible con **Ubuntu, Debian, Rocky Linux y AlmaLinux** (instala Docker Engine + Compose automáticamente si faltan, clona en `/opt/netloom-monitor`, genera claves criptográficas aleatorias en `.env` con permisos `0600`, configura backups diarios de PostgreSQL e instala el comando `netloom-monitor`):

### Instalación estándar (HTTP en puerto `3000`)

```bash
curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/main/install.sh | sudo bash
```

### Instalación con HTTPS automático (Caddy + Let's Encrypt en puertos `80` / `443`)

```bash
curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/main/install.sh | sudo bash -s -- \
  --domain noc.tu-dominio.com
```

### Instalación en LAN privada con HTTPS autofirmado

```bash
curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/main/install.sh | sudo bash -s -- \
  --domain monitor.local --tls-internal
```

### Opciones del instalador

```bash
# Instalar una versión exacta (tag) y puerto personalizado
curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/v0.1.0/install.sh | sudo bash -s -- \
  --branch v0.1.0 \
  --port 8081 \
  --dir /opt/netloom-monitor
```

| Opción | Descripción | Default |
| --- | --- | --- |
| `--branch` / `--tag` | Rama o tag a instalar (ej. `main`, `v0.1.0`) | `main` |
| `--dir` | Directorio de instalación | `/opt/netloom-monitor` |
| `--port` | Puerto HTTP web (modo sin HTTPS) | `3000` |
| `--domain` | Activa reverse proxy HTTPS con Caddy (`80`/`443`) | *(desactivado)* |
| `--tls-internal` | Certificado interno autofirmado para redes LAN | *(Let's Encrypt)* |
| `--no-backup-cron` | Omite el cron diario de backup PostgreSQL | *(activado 03:30)* |
| `--update` | Actualiza preservando `.env` y base de datos | — |
| `--uninstall` | Detiene contenedores y quita el CLI (conserva datos) | — |

---

## Primer acceso y administración (`netloom-monitor` CLI)

1. Abrí **`http://<IP-DEL-SERVIDOR>:3000/setup`** (o `https://<TU-DOMINIO>/setup`) para crear la primera cuenta administradora.
2. Usá el comando global `netloom-monitor` instalado en `/usr/local/bin/netloom-monitor`:

```bash
netloom-monitor status      # Estado de todos los contenedores
netloom-monitor logs        # Logs en vivo del Core API (o: netloom-monitor logs attackmap)
netloom-monitor update      # Actualiza a la última versión preservando .env y PostgreSQL
netloom-monitor backup      # Ejecuta un backup comprimido de PostgreSQL en /var/backups/monitorloom
netloom-monitor restart     # Reinicia los servicios
netloom-monitor stop        # Detiene el stack
netloom-monitor start       # Inicia el stack
```

---

## Puertos de red utilizados

| Puerto | Protocolo | Uso |
| --- | --- | --- |
| `3000` (o `80`/`443` con `--domain`) | TCP | Interfaz Web y Proxy API/WebSocket |
| `8080` | TCP | Core API directa (`/healthz`, `/api/v1/*`) *(cerrado al exterior en modo `--domain`)* |
| `5514` | UDP | Receptor centralizado **Syslog** (RFC3164 / RFC5424) |
| `5162` | UDP | Receptor centralizado **SNMP Traps** (v1 / v2c) |
| `127.0.0.1:5432` | TCP | PostgreSQL 16 (solo loopback local) |

---

## Instalación manual (Docker Compose)

```bash
git clone https://github.com/jdolan-exalink/netloom-monitor.git
cd netloom-monitor
cp .env.example .env
# Generá claves seguras en .env:
#   openssl rand -hex 32     -> JWT_SECRET
#   openssl rand -base64 32  -> CREDENTIAL_ENCRYPTION_KEY
docker compose up -d --build
```

> **ICMP Ping real**: `docker-compose.yml` otorga `CAP_NET_RAW` a `core` y `agent` para ejecutar probes ICMP y traceroute reales bajo usuario no-root.

---

## Funcionalidades principales (`v0.1.0`)

- **Mapas de topología interactivos y GIS**:
  - Lienzo React Flow 12 con ilustraciones 3D de hardware, carteles de tráfico siempre horizontales con anti-colisión inteligente, compactación circular por rama (`N`), submapas anidados, Spotlight, Blast Radius, X-Ray por subred/heatmap, Time Machine, figuras/imágenes de fondo y organizador automático.
  - Widgets en tiempo real (1 s) de **WAN multi-ISP** (histogramas 5 m / 1 h / 24 h, GB transferidos) y **VPN** integrados en Mapa y Dashboard.
- **Controladores WiFi (Ubiquiti UniFi y TP-Link Omada)**:
  - Soporta UniFi Network Server (`:8443`), UniFi OS / UDM (`:443`) y Omada Software / OC200 / OC300 (`:8043`).
  - Emparejamiento automático de APs en el mapa con insignia de clientes conectados, detalle al pasar el cursor y modal completo con SSID, VLAN, banda (`2.4 / 5 / 6 GHz`), canal, señal dBm/%, tiempo conectado y tráfico vivo + acumulado por cliente.
- **VPN Multi-Proveedor**:
  - **NetBird**, **NetLoom 2.0**, **MikroTik WireGuard** y **OPNsense WireGuard** con usuarios en línea, duración de sesión, tráfico por cliente e historial de 30 días.
- **Proxmox VE, MikroTik RouterOS 7 y The Dude**:
  - Polling real de clusters Proxmox VE (CPU/RAM/VMs/LXCs/puertos de switch), inspector en vivo de MikroTik RouterOS 7 REST (interfaces, ARP, DHCP, queues, conntrack, firewall, logs, IPsec, WireGuard), importador completo de `dude.db` y AttackMap de seguridad.
- **Operación NOC Enterprise**:
  - **Ventanas de mantenimiento** (silenciamiento de alertas global o por equipo en 1 clic).
  - **Syslog (UDP 5514) y SNMP Traps (UDP 5162)** en tiempo real por WebSocket.
  - **Backups automáticos de configuración de red (estilo Oxidized)** con detección SHA-256, diff visual línea por línea y descarga `.rsc`.
  - **Modo TV / Kiosco NOC (`/kiosk`)** rotativo a pantalla completa (Dashboard → Mapa → Seguridad).
  - **Reportes SLA programados** (diario/semanal/mensual por Telegram, Email SMTP o Webhook + exportación CSV/PDF).
  - **6 temas estilo NetLoom 2.0** (*NetLoom Dark*, *OLED Midnight*, *Emerald NOC*, *Nordic Slate*, *Amber Ops*, *NetLoom Light*).

---

## Esquema de versiones

- `0.1.x` — Correcciones, mejoras visuales y ajustes menores.
- `0.x.0` — Nuevas integraciones y funcionalidades mayores.
- `1.0.0` — Primera versión estable de producto completo.

---

## Desarrollo y pruebas

```bash
# Backend (Go 1.25)
go vet ./...
go test -count=1 ./internal/... ./cmd/...
go build ./...

# Frontend (React 19 + TypeScript + Vitest)
cd web
npm ci
npm run typecheck
npm test -- --run
npm run build
```

Ver [CHANGELOG.md](file:///root/MonitorLoom/CHANGELOG.md) para el detalle completo de cambios.

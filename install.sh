#!/usr/bin/env bash
# =============================================================================
# Netloom Monitor — One-Line Curl Installer & Updater
# =============================================================================
# Usage (install on a fresh Debian/Ubuntu/Rocky/AlmaLinux server):
#   curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/main/install.sh | sudo bash
#
# With options:
#   curl -fsSL https://raw.githubusercontent.com/jdolan-exalink/netloom-monitor/main/install.sh | sudo bash -s -- \
#     --branch v0.1.0 \
#     --port 3000 \
#     --domain noc.empresa.com
#
# Management CLI installed at /usr/local/bin/netloom-monitor:
#   netloom-monitor status | logs | update | backup | restart | uninstall
# =============================================================================

set -Eeuo pipefail

# Defaults (override via env vars or CLI flags)
REPO_URL="${NETLOOM_REPO:-${MONITORLOOM_REPO:-https://github.com/jdolan-exalink/netloom-monitor.git}}"
BRANCH="${NETLOOM_BRANCH:-${MONITORLOOM_BRANCH:-main}}"
INSTALL_DIR="${NETLOOM_DIR:-${MONITORLOOM_DIR:-/opt/netloom-monitor}}"
WEB_PORT="${NETLOOM_PORT:-${MONITORLOOM_PORT:-3000}}"
DOMAIN="${NETLOOM_DOMAIN:-${MONITORLOOM_DOMAIN:-}}"
TLS_MODE="${NETLOOM_TLS:-${MONITORLOOM_TLS:-auto}}" # auto (Let's Encrypt) | internal (self-signed LAN)
ENABLE_CRON_BACKUP="${NETLOOM_BACKUP_CRON:-${MONITORLOOM_BACKUP_CRON:-true}}"
ACTION="install"

# Pretty output
if [[ -t 1 ]]; then
  C_RESET="\033[0m"
  C_CYAN="\033[1;36m"
  C_GREEN="\033[1;32m"
  C_YELLOW="\033[1;33m"
  C_RED="\033[1;31m"
  C_DIM="\033[2m"
else
  C_RESET="" C_CYAN="" C_GREEN="" C_YELLOW="" C_RED="" C_DIM=""
fi

info() { printf "${C_CYAN}▸${C_RESET} %s\n" "$*"; }
ok()   { printf "${C_GREEN}✓${C_RESET} %s\n" "$*"; }
warn() { printf "${C_YELLOW}!${C_RESET} %s\n" "$*"; }
die()  { printf "${C_RED}✗ %s${C_RESET}\n" "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Netloom Monitor — Instalador y actualizador (Docker Compose)

Uso:
  install.sh [opciones]

Opciones:
  --repo <URL>        URL Git del repositorio (default: https://github.com/jdolan-exalink/netloom-monitor.git)
  --branch <REF>      Rama o tag a instalar (default: main, ej. v0.1.0)
  --dir <RUTA>        Directorio de instalación (default: /opt/netloom-monitor)
  --port <PUERTO>     Puerto HTTP web sin HTTPS (default: 3000)
  --domain <DOMINIO>  Activa HTTPS automático con Caddy (puertos 80/443)
  --tls-internal      Con --domain, usa certificado interno autofirmado (LAN)
  --no-backup-cron    No instalar cron diario de backup PostgreSQL
  --update            Actualiza una instalación existente preservando .env y datos
  --uninstall         Detiene contenedores y elimina CLI (conserva volúmenes salvo confirmación)
  -h, --help          Muestra esta ayuda
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo)           REPO_URL="${2:-}"; shift 2 ;;
    --branch|--tag)   BRANCH="${2:-}"; shift 2 ;;
    --dir)            INSTALL_DIR="${2:-}"; shift 2 ;;
    --port)           WEB_PORT="${2:-}"; shift 2 ;;
    --domain)         DOMAIN="${2:-}"; shift 2 ;;
    --tls-internal)   TLS_MODE="internal"; shift ;;
    --no-backup-cron) ENABLE_CRON_BACKUP="false"; shift ;;
    --update)         ACTION="update"; shift ;;
    --uninstall)      ACTION="uninstall"; shift ;;
    -h|--help)        usage; exit 0 ;;
    *)                die "Opción desconocida: $1 (usá --help)" ;;
  esac
done

require_root() {
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    die "Ejecutá este instalador como root o con sudo (ej: curl -fsSL ... | sudo bash)."
  fi
}

detect_ip() {
  local ip=""
  if command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  if [[ -z "$ip" ]] && command -v ip >/dev/null 2>&1; then
    ip="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')"
  fi
  echo "${ip:-127.0.0.1}"
}

install_base_packages() {
  local missing=()
  for bin in curl git openssl; do
    command -v "$bin" >/dev/null 2>&1 || missing+=("$bin")
  done
  if [[ ${#missing[@]} -eq 0 ]]; then
    return
  fi
  info "Instalando dependencias base: ${missing[*]}…"
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates gnupg "${missing[@]}"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q ca-certificates "${missing[@]}"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q ca-certificates "${missing[@]}"
  else
    die "No se encontró apt-get/dnf/yum. Instalá manualmente: ${missing[*]}"
  fi
}

install_docker() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    ok "Docker y Docker Compose ya están disponibles ($(docker --version | awk '{print $3}' | tr -d ','))."
    return
  fi

  info "Instalando Docker Engine + Docker Compose plugin…"
  if ! command -v docker >/dev/null 2>&1; then
    curl -fsSL https://get.docker.com | sh
  fi

  if ! docker compose version >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y -q docker-compose-plugin
    fi
  fi

  systemctl enable --now docker >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || true
  docker compose version >/dev/null 2>&1 || die "No se pudo verificar 'docker compose'. Revisá la instalación de Docker."
  ok "Docker Engine y Compose instalados correctamente."
}

sync_repo() {
  if [[ -d "${INSTALL_DIR}/.git" ]]; then
    info "Actualizando código en ${INSTALL_DIR} (${BRANCH})…"
    git -C "$INSTALL_DIR" fetch --all --tags --prune
    if git -C "$INSTALL_DIR" rev-parse --verify "origin/${BRANCH}" >/dev/null 2>&1; then
      git -C "$INSTALL_DIR" checkout -q "$BRANCH" 2>/dev/null || git -C "$INSTALL_DIR" checkout -q -b "$BRANCH" "origin/${BRANCH}"
      git -C "$INSTALL_DIR" reset --hard "origin/${BRANCH}"
    else
      git -C "$INSTALL_DIR" checkout -q "$BRANCH"
    fi
    ok "Repositorio actualizado a $(git -C "$INSTALL_DIR" rev-parse --short HEAD)."
  else
    if [[ -d "$INSTALL_DIR" && -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
      die "El directorio ${INSTALL_DIR} ya existe y no es un repositorio Git."
    fi
    info "Clonando ${REPO_URL} (${BRANCH}) en ${INSTALL_DIR}…"
    mkdir -p "$(dirname "$INSTALL_DIR")"
    git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$INSTALL_DIR" \
      || git clone "$REPO_URL" "$INSTALL_DIR"
    if [[ -n "$BRANCH" ]]; then
      git -C "$INSTALL_DIR" checkout -q "$BRANCH" 2>/dev/null || true
    fi
    ok "Código clonado en ${INSTALL_DIR}."
  fi
}

generate_env() {
  local env_file="${INSTALL_DIR}/.env"
  if [[ -f "$env_file" ]]; then
    ok "Archivo .env existente preservado (${env_file})."
    return
  fi

  info "Generando archivo .env seguro con claves criptográficas aleatorias…"
  local pg_pass jwt_secret enc_key agent_tok attack_tok server_ip cors_origins
  pg_pass="$(openssl rand -hex 24)"
  jwt_secret="$(openssl rand -hex 32)"
  enc_key="$(openssl rand -base64 32)"
  agent_tok="$(openssl rand -hex 24)"
  attack_tok="$(openssl rand -hex 24)"
  server_ip="$(detect_ip)"

  if [[ -n "$DOMAIN" ]]; then
    cors_origins="https://${DOMAIN},http://localhost:${WEB_PORT}"
  else
    cors_origins="http://${server_ip}:${WEB_PORT},http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}"
  fi

  local caddy_tls=""
  if [[ "$TLS_MODE" == "internal" ]]; then
    caddy_tls="tls internal"
  fi

  umask 077
  cat > "$env_file" <<EOF
# =============================================================================
# NetLoom Monitor — Configuración generada automáticamente ($(date -u +%Y-%m-%dT%H:%M:%SZ))
# Permisos 0600: contiene secretos de base de datos, JWT y bóveda AES-256-GCM.
# =============================================================================

APP_ENV=production
CORE_ADDR=:8080
WEB_PORT=${WEB_PORT}

# PostgreSQL (solo accesible en 127.0.0.1:5432 y red interna Docker)
POSTGRES_DB=monitorloom
POSTGRES_USER=monitorloom
POSTGRES_PASSWORD=${pg_pass}

# Seguridad y cifrado de credenciales (generados con openssl rand)
JWT_SECRET=${jwt_secret}
CREDENTIAL_ENCRYPTION_KEY=${enc_key}
AGENT_ENROLL_TOKEN=${agent_tok}
ATTACKMAP_WORKER_TOKEN=${attack_tok}

# Primer inicio: dejar vacíos para crear el admin desde el asistente web /setup
BOOTSTRAP_TENANT_NAME=
BOOTSTRAP_SITE_NAME=
BOOTSTRAP_ADMIN_EMAIL=
BOOTSTRAP_ADMIN_PASSWORD=

# Monitoreo SNMP y retención de métricas
DEFAULT_SNMP_COMMUNITY=public
LINK_POLL_INTERVAL_SECONDS=15
METRIC_RETENTION_DAYS=30

# Orígenes CORS permitidos
CORS_ORIGINS=${cors_origins}

# HTTPS con Caddy (usado si se activa docker-compose.prod.yml)
MONITORLOOM_DOMAIN=${DOMAIN}
CADDY_TLS_DIRECTIVE=${caddy_tls}
EOF
  chmod 600 "$env_file"
  ok "Secretos generados en ${env_file} (permisos 0600)."
}

compose_cmd() {
  local args=(-f "${INSTALL_DIR}/docker-compose.yml")
  if [[ -n "$DOMAIN" ]] || grep -qE '^MONITORLOOM_DOMAIN=.+' "${INSTALL_DIR}/.env" 2>/dev/null; then
    args+=(-f "${INSTALL_DIR}/docker-compose.prod.yml")
  fi
  docker compose --project-directory "$INSTALL_DIR" "${args[@]}" "$@"
}

install_cli() {
  local cli="/usr/local/bin/netloom-monitor"
  cat > "$cli" <<EOF
#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="${INSTALL_DIR}"
compose() {
  local args=(-f "\${INSTALL_DIR}/docker-compose.yml")
  if grep -qE '^MONITORLOOM_DOMAIN=.+' "\${INSTALL_DIR}/.env" 2>/dev/null; then
    args+=(-f "\${INSTALL_DIR}/docker-compose.prod.yml")
  fi
  docker compose --project-directory "\${INSTALL_DIR}" "\${args[@]}" "\$@"
}
case "\${1:-status}" in
  status)    compose ps ;;
  logs)      compose logs -f --tail=100 "\${2:-core}" ;;
  restart)   compose restart "\${2:-}" ;;
  stop)      compose down ;;
  start)     compose up -d ;;
  backup)    bash "\${INSTALL_DIR}/scripts/backup-postgres.sh" ;;
  update)    bash "\${INSTALL_DIR}/install.sh" --update --dir "\${INSTALL_DIR}" ;;
  uninstall) bash "\${INSTALL_DIR}/install.sh" --uninstall --dir "\${INSTALL_DIR}" ;;
  *)
    echo "Uso: netloom-monitor {status|logs [svc]|start|stop|restart|backup|update|uninstall}"
    exit 1
    ;;
esac
EOF
  chmod +x "$cli"
  ln -sf "$cli" /usr/local/bin/monitorloom
  ok "Comando de administración instalado: netloom-monitor (status|logs|backup|update|restart)"
}

setup_backup_cron() {
  if [[ "$ENABLE_CRON_BACKUP" != "true" ]]; then
    return
  fi
  if [[ -x "${INSTALL_DIR}/scripts/backup-postgres.sh" && -d /etc/cron.d ]]; then
    cat > /etc/cron.d/monitorloom-backup <<EOF
# Backup diario automático de PostgreSQL (NetLoom Monitor) a las 03:30
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
30 3 * * * root cd ${INSTALL_DIR} && bash ${INSTALL_DIR}/scripts/backup-postgres.sh >/var/log/monitorloom-backup.log 2>&1
EOF
    chmod 644 /etc/cron.d/monitorloom-backup
    ok "Backup diario automático configurado en /etc/cron.d/monitorloom-backup (03:30 hs)."
  fi
}

wait_healthy() {
  info "Esperando que PostgreSQL, Core API y Web inicien saludables…"
  local i=0
  while [[ $i -lt 45 ]]; do
    if compose_cmd ps --format json 2>/dev/null | grep -q '"Health":"healthy"'; then
      if curl -fsS "http://127.0.0.1:8080/healthz" >/dev/null 2>&1 || compose_cmd exec -T core wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1; then
        ok "Core API respondió /healthz OK."
        return 0
      fi
    fi
    sleep 2
    i=$((i + 1))
  done
  warn "Los servicios siguen iniciando. Verificá con: monitorloom status"
}

do_uninstall() {
  require_root
  info "Deteniendo NetLoom Monitor en ${INSTALL_DIR}…"
  if [[ -f "${INSTALL_DIR}/docker-compose.yml" ]]; then
    compose_cmd down || true
  fi
  rm -f /usr/local/bin/netloom-monitor /usr/local/bin/monitorloom /etc/cron.d/monitorloom-backup
  ok "Contenedores detenidos y CLI eliminada."
  warn "Los datos de PostgreSQL y ${INSTALL_DIR} se conservaron por seguridad."
  printf "  Para borrar también los datos: docker volume rm monitorloom_pgdata && rm -rf %s\n" "$INSTALL_DIR"
}

main() {
  if [[ "$ACTION" == "uninstall" ]]; then
    do_uninstall
    exit 0
  fi

  require_root
  printf "\n${C_CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"
  printf "  ${C_CYAN}Netloom Monitor${C_RESET} — Instalador automático (Docker Compose)\n"
  printf "${C_CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n\n"

  install_base_packages
  install_docker
  sync_repo
  generate_env

  info "Compilando e iniciando contenedores (esto toma ~1-2 min la primera vez)…"
  if ! compose_cmd up -d --build; then
    warn "Falló el inicio de contenedores. Últimos logs de core:"
    compose_cmd logs --tail=30 core || true
    die "No se pudo iniciar Netloom Monitor. Revisá los logs arriba."
  fi

  install_cli
  setup_backup_cron
  wait_healthy

  local ip url
  ip="$(detect_ip)"
  if [[ -n "$DOMAIN" ]]; then
    url="https://${DOMAIN}"
  else
    url="http://${ip}:${WEB_PORT}"
  fi

  printf "\n${C_GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"
  printf "  ${C_GREEN}✓ NetLoom Monitor instalado y en funcionamiento${C_RESET}\n"
  printf "${C_GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"
  printf "  Panel Web:       %s\n" "$url"
  printf "  Asistente:       %s/setup (creación del primer admin)\n" "$url"
  printf "  Syslog UDP:      %s:5514\n" "$ip"
  printf "  SNMP Traps UDP:  %s:5162\n" "$ip"
  printf "  Directorio:      %s\n" "$INSTALL_DIR"
  printf "  Secretos (.env): %s/.env\n" "$INSTALL_DIR"
  printf "\n  Comandos útiles:\n"
  printf "    ${C_DIM}netloom-monitor status${C_RESET}   · Ver estado de contenedores\n"
  printf "    ${C_DIM}netloom-monitor logs${C_RESET}     · Ver logs en vivo de Core API\n"
  printf "    ${C_DIM}netloom-monitor backup${C_RESET}   · Ejecutar backup de PostgreSQL ahora\n"
  printf "    ${C_DIM}netloom-monitor update${C_RESET}   · Actualizar a la última versión\n\n"
}

main

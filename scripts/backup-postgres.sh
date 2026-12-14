#!/usr/bin/env bash
# Automated compressed PostgreSQL backup for MonitorLoom.
# Keeps the last BACKUP_RETENTION_DAYS dumps (default: 14) with 0600 permissions.
#
# Example cron (daily at 03:15):
#   15 3 * * * /root/MonitorLoom/scripts/backup-postgres.sh >> /var/log/monitorloom-backup.log 2>&1

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/monitorloom}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/monitorloom-${STAMP}.dump"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

docker compose -f "${REPO_DIR}/docker-compose.yml" exec -T postgres \
  pg_dump -U "${POSTGRES_USER:-monitorloom}" -d "${POSTGRES_DB:-monitorloom}" \
  --format=custom --compress=6 --no-owner --no-acl \
  > "${OUT_FILE}.tmp"

mv "${OUT_FILE}.tmp" "${OUT_FILE}"
chmod 600 "${OUT_FILE}"

find "${BACKUP_DIR}" -type f -name 'monitorloom-*.dump' -mtime +"${RETENTION_DAYS}" -delete

SIZE="$(du -h "${OUT_FILE}" | cut -f1)"
echo "[$(date -u +%FT%TZ)] Backup OK: ${OUT_FILE} (${SIZE})"

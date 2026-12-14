import { tr } from '../i18n/registry'

const BPS_UNITS = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps']
const BPS_SHORT_UNITS = ['b', 'K', 'M', 'G', 'T']

export function formatBps(bps: number | undefined | null): string {
  if (bps === undefined || bps === null || !Number.isFinite(bps) || bps <= 0) return '0 bps'
  let value = bps
  let unit = 0
  while (value >= 1000 && unit < BPS_UNITS.length - 1) {
    value /= 1000
    unit++
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${BPS_UNITS[unit]}`
}

/** Ultra-compact bandwidth string for inline map link pills (e.g. "12M", "850K", "1.4G"). */
export function formatBpsCompact(bps: number | undefined | null): string {
  if (bps === undefined || bps === null || !Number.isFinite(bps) || bps <= 0) return '0'
  let value = bps
  let unit = 0
  while (value >= 1000 && unit < BPS_SHORT_UNITS.length - 1) {
    value /= 1000
    unit++
  }
  const digits = value >= 10 || unit === 0 ? 0 : 1
  return `${value.toFixed(digits)}${BPS_SHORT_UNITS[unit]}`
}

export function formatPercent(value: number | undefined | null, digits = 0): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return `${value.toFixed(digits)}%`
}

export function formatNumber(value: number | undefined | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('es-AR').format(value)
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** Human readable byte count: 1536 → "1.5 KB". */
export function formatBytes(bytes: number | undefined | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '—'
  const sign = bytes < 0 ? '-' : ''
  let value = Math.abs(bytes)
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${sign}${value.toFixed(digits)} ${BYTE_UNITS[unit]}`
}

/** Byte delta over an elapsed window, e.g. 4096 in 60s → "68.3 B/s". */
export function formatBytesRate(bytes: number | undefined | null, seconds: number): string {
  if (!bytes || !Number.isFinite(bytes) || seconds <= 0) return '0 B/s'
  return `${formatBytes(bytes / seconds)}/s`
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return tr('sin datos')
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return tr('sin datos')
  const diff = Math.max(0, Math.round((now - then) / 1000))
  if (diff < 10) return tr('ahora')
  if (diff < 60) return tr('hace {n} s', { n: diff })
  if (diff < 3600) return tr('hace {n} min', { n: Math.floor(diff / 60) })
  if (diff < 86400) return tr('hace {n} h', { n: Math.floor(diff / 3600) })
  return tr('hace {n} d', { n: Math.floor(diff / 86400) })
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'short',
    timeStyle: 'medium',
    timeZone: 'UTC',
  }).format(date)
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'up':
      return tr('Operativo')
    case 'down':
      return tr('Caído')
    case 'degraded':
      return tr('Degradado')
    case 'maintenance':
      return tr('Mantenimiento')
    case 'unreachable':
      return tr('Inalcanzable')
    default:
      return tr('Desconocido')
  }
}

export function securityKindLabel(kind: string): string {
  switch (kind) {
    case 'scan':
      return tr('Escaneo')
    case 'drop':
      return tr('Drop')
    case 'block':
      return tr('Bloqueo')
    case 'incident':
      return tr('Incidente')
    default:
      return kind
  }
}

export function severityLabel(severity: string): string {
  switch (severity) {
    case 'critical':
      return tr('Crítica')
    case 'high':
      return tr('Alta')
    case 'medium':
      return tr('Media')
    case 'low':
      return tr('Baja')
    default:
      return tr('Info')
  }
}

export function utilizationColor(utilization: number | undefined | null): string {
  if (utilization === undefined || utilization === null) return 'var(--text-muted)'
  if (utilization >= 85) return 'var(--danger)'
  if (utilization >= 65) return 'var(--warning)'
  return 'var(--success)'
}

export function isSimulated(source: string | undefined | null): boolean {
  if (!source) return false
  const lower = source.toLowerCase()
  return lower.includes('simulat') || lower.startsWith('sim-')
}

export function sourceLabel(source: string | undefined | null): string {
  if (!source) return tr('DESCONOCIDO')
  if (isSimulated(source)) return tr('SIMULADO')
  if (source === 'snmp_live') return 'SNMP 1s'
  if (source.startsWith('agent')) return tr('AGENTE')
  return source.toUpperCase()
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function shortId(id: string): string {
  return id.slice(0, 8)
}

import { useEffect, useId, useState } from 'react'
import { api } from '../api/client'
import type { MetricPoint, MetricSeries } from '../api/types'
import { useT } from '../i18n'
import { formatBps, formatPercent } from '../utils/format'

export interface MiniChartSeries {
  label: string
  color: string
  points: MetricPoint[]
}

interface CacheEntry {
  at: number
  series: MetricSeries[]
}

const CACHE_TTL_MS = 10_000
const metricsCache = new Map<string, CacheEntry>()

/** Fetches the last 3 minutes of device/interface metrics with a 10s cache. */
export async function fetchDeviceHistory3m(
  deviceId: string,
  interfaceId?: string | null,
): Promise<MetricSeries[]> {
  const key = `${deviceId}|${interfaceId ?? ''}`
  const hit = metricsCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.series
  }
  const { series } = await api.metrics(deviceId, {
    interface_id: interfaceId || undefined,
    minutes: 3,
  })
  const list = series ?? []
  metricsCache.set(key, { at: Date.now(), series: list })
  return list
}

/**
 * Merges multiple point series of the same metric (e.g. across several
 * interfaces or VPN gateway containers) into 10-second aligned buckets so
 * aggregate bandwidth sums cleanly over the 3-minute window.
 */
export function sumMetricSeries(seriesList: MetricSeries[], metricName: string): MetricPoint[] {
  const matching = seriesList.filter((s) => s.metric === metricName && s.points.length > 0)
  if (matching.length === 0) return []
  if (matching.length === 1) return matching[0].points

  const buckets = new Map<number, number>()
  const BUCKET_MS = 10_000
  for (const s of matching) {
    // Keep only the latest point per bucket within one individual series so
    // duplicate samples don't double-count before summing across series.
    const perSeries = new Map<number, number>()
    for (const pt of s.points) {
      const ms = Date.parse(pt.t)
      if (!Number.isFinite(ms)) continue
      const bucket = Math.floor(ms / BUCKET_MS) * BUCKET_MS
      perSeries.set(bucket, pt.v)
    }
    for (const [bucket, val] of perSeries) {
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + val)
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ms, v]) => ({ t: new Date(ms).toISOString(), v }))
}

/** Picks the best single-line or dual-line 3-minute chart for a device popup. */
export function selectDeviceChart(
  series: MetricSeries[],
  t: (s: string) => string,
): {
  title: string
  lines: MiniChartSeries[]
  formatValue: (v: number) => string
  fixedMax?: number
} | null {
  const rx = sumMetricSeries(series, 'rx_bps')
  const tx = sumMetricSeries(series, 'tx_bps')
  if (rx.length >= 2 || tx.length >= 2) {
    return {
      title: t('Tráfico · 3m'),
      lines: [
        ...(rx.length >= 2 ? [{ label: '↓ RX', color: '#46cfa4', points: rx }] : []),
        ...(tx.length >= 2 ? [{ label: '↑ TX', color: '#63aff7', points: tx }] : []),
      ],
      formatValue: formatBps,
    }
  }
  const cpu = sumMetricSeries(series, 'cpu_percent')
  const mem = sumMetricSeries(series, 'mem_percent')
  if (cpu.length >= 2 || mem.length >= 2) {
    return {
      title: t('CPU / RAM · 3m'),
      lines: [
        ...(cpu.length >= 2 ? [{ label: 'CPU', color: '#49d4c3', points: cpu }] : []),
        ...(mem.length >= 2 ? [{ label: 'RAM', color: '#63aff7', points: mem }] : []),
      ],
      formatValue: (v) => formatPercent(v, 0),
      fixedMax: 100,
    }
  }
  const rtt = sumMetricSeries(series, 'latency_ms')
  if (rtt.length >= 2) {
    return {
      title: t('Latencia · 3m'),
      lines: [{ label: 'RTT', color: '#f59e0b', points: rtt }],
      formatValue: (v) => `${v < 10 ? v.toFixed(1) : v.toFixed(0)} ms`,
    }
  }
  return null
}

interface MiniHistoryChartProps {
  title: string
  lines: MiniChartSeries[]
  formatValue: (v: number) => string
  loading?: boolean
  fixedMax?: number
  height?: number
}

/**
 * Compact 3-minute time-series chart built for floating map hover popups
 * (devices, links and VPN exits). Plots 1–2 overlaid series on a shared
 * 3-minute timeline with peak indicator and smooth area fill.
 */
export function MiniHistoryChart({
  title,
  lines,
  formatValue,
  loading = false,
  fixedMax,
  height = 50,
}: MiniHistoryChartProps) {
  const t = useT()
  const gradPrefix = useId().replace(/:/g, '')

  const validLines = lines.filter((l) => l.points.length >= 2)
  const allPoints = validLines.flatMap((l) => l.points)

  if (loading && allPoints.length === 0) {
    return (
      <div className="mhc-wrap">
        <div className="mhc-head">
          <span>{title}</span>
          <span className="muted">{t('Cargando…')}</span>
        </div>
        <div className="mhc-empty" style={{ height }}>
          {t('Cargando histórico…')}
        </div>
      </div>
    )
  }

  if (validLines.length === 0) {
    return (
      <div className="mhc-wrap">
        <div className="mhc-head">
          <span>{title}</span>
          <span className="muted">3m</span>
        </div>
        <div className="mhc-empty" style={{ height }}>
          {t('Sin muestras en los últimos 3 min')}
        </div>
      </div>
    )
  }

  const times = allPoints.map((p) => Date.parse(p.t)).filter((ms) => Number.isFinite(ms))
  const maxT = times.length > 0 ? Math.max(...times) : Date.now()
  const minT = Math.min(maxT - 3 * 60 * 1000, ...times)
  const timeSpan = Math.max(1, maxT - minT)

  const rawMax = Math.max(...allPoints.map((p) => p.v), 0)
  const yMax = fixedMax !== undefined ? Math.max(fixedMax, rawMax) : rawMax > 0 ? rawMax * 1.12 : 1
  const width = 240
  const padY = 4
  const usableH = height - padY * 2

  const mapPoint = (pt: MetricPoint, index: number, total: number) => {
    const ms = Date.parse(pt.t)
    const x = Number.isFinite(ms)
      ? ((ms - minT) / timeSpan) * width
      : total > 1
        ? (index / (total - 1)) * width
        : width
    const clamped = Math.max(0, pt.v)
    const y = padY + usableH - (clamped / yMax) * usableH
    return { x: Math.max(0, Math.min(width, x)), y: Math.max(padY, Math.min(height - padY, y)) }
  }

  return (
    <div className="mhc-wrap">
      <div className="mhc-head">
        <span>{title}</span>
        <span className="mhc-legend mono">
          {validLines.map((line) => {
            const last = line.points[line.points.length - 1]?.v ?? 0
            return (
              <span key={line.label} style={{ color: line.color }}>
                {line.label} {formatValue(last)}
              </span>
            )
          })}
        </span>
      </div>

      <svg
        className="mhc-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        style={{ height }}
        role="img"
        aria-label={title}
      >
        <defs>
          {validLines.map((line, i) => (
            <linearGradient key={line.label} id={`${gradPrefix}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={line.color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={line.color} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>

        {/* Subtle grid lines */}
        <line x1={0} y1={padY} x2={width} y2={padY} className="mhc-grid" />
        <line x1={0} y1={height / 2} x2={width} y2={height / 2} className="mhc-grid" />
        <line x1={0} y1={height - padY} x2={width} y2={height - padY} className="mhc-grid" />

        {validLines.map((line, idx) => {
          const coords = line.points.map((pt, i) => mapPoint(pt, i, line.points.length))
          const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
          const first = coords[0]
          const last = coords[coords.length - 1]
          const area = `${d} L${last.x.toFixed(1)},${height} L${first.x.toFixed(1)},${height} Z`
          return (
            <g key={line.label}>
              <path d={area} fill={`url(#${gradPrefix}-${idx})`} />
              <path
                d={d}
                fill="none"
                stroke={line.color}
                strokeWidth={1.65}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              <circle cx={last.x} cy={last.y} r={2.4} fill={line.color} />
            </g>
          )
        })}
      </svg>

      <div className="mhc-axis mono">
        <span>-3m</span>
        <span>
          {t('máx')} {formatValue(rawMax)}
        </span>
        <span>{t('ahora')}</span>
      </div>
    </div>
  )
}

/**
 * Convenience hook fetching the last 3 minutes of metrics for one or more
 * devices (and optional interface filter) whenever a hover popup mounts.
 */
export function useMetricsHistory3m(
  targets: Array<{ deviceId: string; interfaceId?: string | null }>,
): { series: MetricSeries[]; loading: boolean } {
  const key = targets.map((t) => `${t.deviceId}:${t.interfaceId ?? ''}`).join(',')
  const [state, setState] = useState<{ key: string; series: MetricSeries[]; loading: boolean }>({
    key: '',
    series: [],
    loading: targets.length > 0,
  })

  useEffect(() => {
    if (!key) {
      setState({ key: '', series: [], loading: false })
      return
    }
    let active = true
    setState((cur) => (cur.key === key ? cur : { key, series: [], loading: true }))
    Promise.all(targets.map((t) => fetchDeviceHistory3m(t.deviceId, t.interfaceId).catch(() => [])))
      .then((results) => {
        if (!active) return
        setState({ key, series: results.flat(), loading: false })
      })
      .catch(() => {
        if (active) setState({ key, series: [], loading: false })
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return { series: state.key === key ? state.series : [], loading: state.key !== key ? targets.length > 0 : state.loading }
}

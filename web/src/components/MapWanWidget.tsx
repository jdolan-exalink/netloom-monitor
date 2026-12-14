import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import '../styles/map-nodes.css'
import { api } from '../api/client'
import type { Device, InternetProbeSample, MapElement, MetricPoint, MetricSeries, NetworkInterface, WanLiveSample } from '../api/types'
import type { NetworkNodeWanData } from '../flow/mapUtils'
import { useT } from '../i18n'
import {
  clamp,
  formatBps,
  formatBpsCompact,
  formatBytes,
  formatPercent,
  relativeTime,
  statusLabel,
  utilizationColor,
} from '../utils/format'
import {
  buildWanCsv,
  computeWanWindowStats,
  formatBucketTime,
  rangeShortLabel,
  type WanHistogramBucket,
  type WanRangeMinutes,
} from '../utils/wanAnalytics'
import { HardwareSvg } from './HardwareSvg'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'
import {
  MiniHistoryChart,
  fetchDeviceHistory3m,
  sumMetricSeries,
  useMetricsHistory3m,
} from './MiniHistoryChart'

const ISP_COLORS = ['#38bdf8', '#f59e0b', '#a855f7', '#ec4899']

function roleLabel(role: NetworkNodeWanData['role'], t: (s: string) => string): string {
  switch (role) {
    case 'backup':
      return t('Backup')
    case 'secondary':
      return t('Secundaria')
    default:
      return t('Principal')
  }
}

interface WanLiveSeries {
  rx: MetricPoint[]
  tx: MetricPoint[]
}

const LIVE_WINDOW_MS = 60 * 1000

function formatLiveClock(iso?: string): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  return new Date(ms).toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function formatIfaceOptionLabel(iface: NetworkInterface, all: NetworkInterface[]): string {
  const dup = all.filter((i) => i.name === iface.name).length > 1
  const suffix = dup && iface.if_index > 0 ? ` · #${iface.if_index}` : ''
  return `${iface.name}${suffix} (${iface.status.toUpperCase()})`
}

/**
 * Keeps a rolling 60-second 1s-resolution real-time buffer for both the
 * compact top-left sparkline and the live oscilloscope inside the WAN modal.
 */
function useWanLiveStream(wan: NetworkNodeWanData | null, liveTick: number): WanLiveSeries {
  const [state, setState] = useState<{ key: string; rx: MetricPoint[]; tx: MetricPoint[] }>({
    key: '',
    rx: [],
    tx: [],
  })
  const lastSigRef = useRef('')
  const targetKey = wan ? `${wan.routerDeviceId}|${wan.interfaceId ?? ''}` : ''

  useEffect(() => {
    if (!wan || !targetKey) {
      setState({ key: '', rx: [], tx: [] })
      return
    }
    let active = true
    fetchDeviceHistory3m(wan.routerDeviceId, wan.interfaceId)
      .then((series) => {
        if (!active) return
        const cutoff = Date.now() - LIVE_WINDOW_MS
        const recent = (pts: MetricPoint[]) =>
          pts.filter((p) => {
            const ms = Date.parse(p.t)
            return Number.isFinite(ms) && ms >= cutoff
          })
        const seedRx = recent(sumMetricSeries(series, 'rx_bps'))
        const seedTx = recent(sumMetricSeries(series, 'tx_bps'))
        setState((cur) => {
          // Merge seed points before any 1s live samples already collected.
          if (cur.key === targetKey && (cur.rx.length > 0 || cur.tx.length > 0)) {
            const firstLiveRx = cur.rx.length > 0 ? Date.parse(cur.rx[0].t) : Infinity
            const firstLiveTx = cur.tx.length > 0 ? Date.parse(cur.tx[0].t) : Infinity
            return {
              key: targetKey,
              rx: [...seedRx.filter((p) => Date.parse(p.t) < firstLiveRx), ...cur.rx],
              tx: [...seedTx.filter((p) => Date.parse(p.t) < firstLiveTx), ...cur.tx],
            }
          }
          return { key: targetKey, rx: seedRx, tx: seedTx }
        })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [targetKey, wan?.routerDeviceId, wan?.interfaceId])

  useEffect(() => {
    if (!wan || !targetKey) return
    const stamp = wan.recordedAt || String(liveTick)
    const sig = `${targetKey}|${stamp}|${Math.round(wan.rxBps)}|${Math.round(wan.txBps)}`
    if (sig === lastSigRef.current) return
    lastSigRef.current = sig
    if (!wan.recordedAt && wan.rxBps === 0 && wan.txBps === 0) return

    const nowMs = wan.recordedAt && Number.isFinite(Date.parse(wan.recordedAt)) ? Date.parse(wan.recordedAt) : Date.now()
    const cutoff = nowMs - LIVE_WINDOW_MS
    const iso = new Date(nowMs).toISOString()

    setState((cur) => {
      const baseRx = cur.key === targetKey ? cur.rx : []
      const baseTx = cur.key === targetKey ? cur.tx : []
      const push = (pts: MetricPoint[], val: number) => {
        const recent = pts.filter((p) => {
          const ms = Date.parse(p.t)
          return Number.isFinite(ms) && ms >= cutoff
        })
        return [...recent, { t: iso, v: val }]
      }
      return { key: targetKey, rx: push(baseRx, wan.rxBps), tx: push(baseTx, wan.txBps) }
    })
  }, [liveTick, targetKey, wan])

  return state.key === targetKey ? { rx: state.rx, tx: state.tx } : { rx: [], tx: [] }
}

/** Ultra-slim 26px translucent 60s sparkline rendered inside the compact widget. */
function CompactSparkline({ rx, tx }: { rx: MetricPoint[]; tx: MetricPoint[] }) {
  const gradId = useId().replace(/:/g, '')
  const all = [...rx, ...tx]
  if (all.length < 2) return null

  const times = all.map((p) => Date.parse(p.t)).filter(Number.isFinite)
  const maxT = times.length > 0 ? Math.max(...times) : Date.now()
  const minT = maxT - LIVE_WINDOW_MS
  const spanT = Math.max(1, maxT - minT)
  const maxV = Math.max(...all.map((p) => p.v), 1) * 1.12
  const W = 200
  const H = 26

  const toCoords = (pts: MetricPoint[]) =>
    pts
      .map((p) => {
        const ms = Date.parse(p.t)
        if (!Number.isFinite(ms)) return null
        const x = clamp(((ms - minT) / spanT) * W, 0, W)
        const y = H - 2 - (Math.max(0, p.v) / maxV) * (H - 4)
        return { x, y }
      })
      .filter((c): c is { x: number; y: number } => c !== null)

  const rxPts = toCoords(rx)
  const txPts = toCoords(tx)
  const toPath = (coords: Array<{ x: number; y: number }>) =>
    coords.length >= 2
      ? coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
      : ''

  const rxD = toPath(rxPts)
  const txD = toPath(txPts)
  const firstRx = rxPts[0]
  const lastRx = rxPts[rxPts.length - 1]
  const lastTx = txPts[txPts.length - 1]

  return (
    <svg className="mww-mini-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#46cfa4" stopOpacity={0.3} />
          <stop offset="100%" stopColor="#46cfa4" stopOpacity={0.02} />
        </linearGradient>
      </defs>
      {rxD && firstRx && lastRx ? (
        <path d={`${rxD} L${lastRx.x.toFixed(1)},${H} L${firstRx.x.toFixed(1)},${H} Z`} fill={`url(#${gradId})`} />
      ) : null}
      {rxD ? <path d={rxD} fill="none" stroke="#46cfa4" strokeWidth={1.5} vectorEffect="non-scaling-stroke" /> : null}
      {txD ? <path d={txD} fill="none" stroke="#63aff7" strokeWidth={1.25} vectorEffect="non-scaling-stroke" /> : null}
      {lastTx ? <circle cx={lastTx.x} cy={lastTx.y} r={1.8} fill="#63aff7" /> : null}
      {lastRx ? <circle cx={lastRx.x} cy={lastRx.y} r={2.2} fill="#46cfa4" /> : null}
    </svg>
  )
}

/** Full-width 1-second real-time oscilloscope shown inside the large WAN Detail Modal. */
function WanLiveOscilloscope({
  rx,
  tx,
  recordedAt,
  isLive1s,
}: {
  rx: MetricPoint[]
  tx: MetricPoint[]
  recordedAt?: string
  isLive1s: boolean
}) {
  const t = useT()
  const gradId = useId().replace(/:/g, '')
  const all = [...rx, ...tx]
  const times = all.map((p) => Date.parse(p.t)).filter(Number.isFinite)
  const maxT = times.length > 0 ? Math.max(...times) : Date.now()
  const minT = maxT - LIVE_WINDOW_MS
  const spanT = Math.max(1, maxT - minT)
  const maxV = Math.max(...all.map((p) => p.v), 1) * 1.15
  const W = 560
  const H = 56
  const padT = 5
  const padB = 4
  const usableH = H - padT - padB

  const toCoords = (pts: MetricPoint[]) =>
    pts
      .map((p) => {
        const ms = Date.parse(p.t)
        if (!Number.isFinite(ms)) return null
        const x = clamp(((ms - minT) / spanT) * W, 0, W)
        const y = H - padB - (Math.max(0, p.v) / maxV) * usableH
        return { x, y }
      })
      .filter((c): c is { x: number; y: number } => c !== null)

  const rxPts = toCoords(rx)
  const txPts = toCoords(tx)
  const toPath = (coords: Array<{ x: number; y: number }>) =>
    coords.length >= 2
      ? coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
      : ''

  const rxD = toPath(rxPts)
  const txD = toPath(txPts)
  const firstRx = rxPts[0]
  const lastRx = rxPts[rxPts.length - 1]
  const lastTx = txPts[txPts.length - 1]

  return (
    <div className="wdm-live-wave">
      <div className="wdm-live-wave-head">
        <span className="wdm-live-wave-title">
          <i className={`dot ${isLive1s ? 'status-up mwc-live-dot' : 'status-unknown'}`} />
          <strong>{t('Tiempo real · últimos 60s')}</strong>
          <span className="mwc-live-tag mono">{isLive1s ? 'SNMP 1s' : '1s'}</span>
        </span>
        <span className="wdm-live-wave-meta mono muted">
          <span>max {formatBpsCompact(maxV)}</span>
          <span>·</span>
          <span>{formatLiveClock(recordedAt)}</span>
        </span>
      </div>
      {rxPts.length >= 2 || txPts.length >= 2 ? (
        <svg className="wdm-live-wave-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#46cfa4" stopOpacity={0.32} />
              <stop offset="100%" stopColor="#46cfa4" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <line x1={0} y1={padT + usableH / 2} x2={W} y2={padT + usableH / 2} className="mhc-grid" />
          <line x1={0} y1={H - padB} x2={W} y2={H - padB} className="mhc-grid" />
          {rxD && firstRx && lastRx ? (
            <path d={`${rxD} L${lastRx.x.toFixed(1)},${H - padB} L${firstRx.x.toFixed(1)},${H - padB} Z`} fill={`url(#${gradId})`} />
          ) : null}
          {rxD ? <path d={rxD} fill="none" stroke="#46cfa4" strokeWidth={1.8} vectorEffect="non-scaling-stroke" /> : null}
          {txD ? <path d={txD} fill="none" stroke="#63aff7" strokeWidth={1.5} vectorEffect="non-scaling-stroke" /> : null}
          {lastTx ? <circle cx={lastTx.x} cy={lastTx.y} r={2.5} fill="#63aff7" /> : null}
          {lastRx ? <circle cx={lastRx.x} cy={lastRx.y} r={3} fill="#46cfa4" /> : null}
        </svg>
      ) : (
        <div className="wdm-live-wave-wait muted">{t('Recibiendo muestras en tiempo real…')}</div>
      )}
    </div>
  )
}

/** Interactive dual-series histogram (RX bars + TX bars + hover inspect). */
function WanHistogramChart({
  buckets,
  minutes,
  loading,
}: {
  buckets: WanHistogramBucket[]
  minutes: WanRangeMinutes
  loading: boolean
}) {
  const t = useT()
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)

  const hasAnyData = buckets.some((b) => b.hasData)
  const maxBps = Math.max(1, ...buckets.map((b) => Math.max(b.rxBps, b.txBps)))
  const yMax = maxBps * 1.12
  const hovered = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : null

  if (loading && !hasAnyData) {
    return <div className="wan-hist-empty">{t('Cargando histograma…')}</div>
  }
  if (!hasAnyData) {
    return <div className="wan-hist-empty">{t('Sin muestras registradas en este período')}</div>
  }

  const W = 560
  const H = 164
  const padT = 10
  const padB = 6
  const usableH = H - padT - padB
  const slotW = W / Math.max(1, buckets.length)
  const barW = Math.max(2, slotW * 0.38)

  const rangeLabel = `-${rangeShortLabel(minutes)}`
  const midLabel =
    minutes === 5 ? '-2.5m' : minutes === 60 ? '-30m' : minutes === 1440 ? '-12h' : minutes === 10080 ? '-3.5d' : '-15d'

  return (
    <div className="wan-hist-wrap">
      <div className="wan-hist-topbar">
        <div className="wan-hist-legend">
          <span>
            <i style={{ background: '#46cfa4' }} /> ↓ {t('Bajada (RX)')}
          </span>
          <span>
            <i style={{ background: '#63aff7' }} /> ↑ {t('Subida (TX)')}
          </span>
        </div>
        <div className="wan-hist-hover-readout mono">
          {hovered ? (
            <>
              <span>{formatBucketTime(hovered.startMs, minutes)}</span>
              <b style={{ color: '#46cfa4' }}>↓ {formatBps(hovered.rxBps)}</b>
              <b style={{ color: '#63aff7' }}>↑ {formatBps(hovered.txBps)}</b>
              <span className="muted">({formatBytes(hovered.rxBytes + hovered.txBytes)})</span>
            </>
          ) : (
            <span className="muted">{t('Pasá el mouse por las barras para ver detalle')}</span>
          )}
        </div>
      </div>

      <div className="wan-hist-stage">
        <div className="wan-hist-yaxis mono" aria-hidden="true">
          <span>{formatBpsCompact(yMax)}</span>
          <span>{formatBpsCompact(yMax / 2)}</span>
          <span>0</span>
        </div>

        <svg
          className="wan-hist-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={t('Histograma de ancho de banda WAN')}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <line x1={0} y1={padT} x2={W} y2={padT} className="mhc-grid" />
          <line x1={0} y1={padT + usableH / 2} x2={W} y2={padT + usableH / 2} className="mhc-grid" />
          <line x1={0} y1={H - padB} x2={W} y2={H - padB} className="mhc-grid" />

          {buckets.map((b, i) => {
            const x0 = i * slotW
            const rxH = b.hasData ? Math.max(1.5, (b.rxBps / yMax) * usableH) : 0
            const txH = b.hasData ? Math.max(1.5, (b.txBps / yMax) * usableH) : 0
            const isActive = hoveredIdx === i
            return (
              <g key={b.startMs} onMouseEnter={() => setHoveredIdx(i)}>
                <rect
                  x={x0}
                  y={0}
                  width={slotW}
                  height={H}
                  fill={isActive ? 'rgba(56, 189, 248, 0.10)' : 'transparent'}
                />
                {b.hasData ? (
                  <>
                    <rect
                      x={x0 + slotW * 0.1}
                      y={H - padB - rxH}
                      width={barW}
                      height={rxH}
                      rx={1.5}
                      fill="#46cfa4"
                      opacity={isActive ? 1 : 0.82}
                    />
                    <rect
                      x={x0 + slotW * 0.1 + barW + 1}
                      y={H - padB - txH}
                      width={barW}
                      height={txH}
                      rx={1.5}
                      fill="#63aff7"
                      opacity={isActive ? 1 : 0.82}
                    />
                  </>
                ) : null}
              </g>
            )
          })}
        </svg>
      </div>

      <div className="wan-hist-xaxis mono">
        <span>{rangeLabel}</span>
        <span>{midLabel}</span>
        <span>{t('ahora')}</span>
      </div>
    </div>
  )
}

export interface WanKpiCardProps {
  wans: NetworkNodeWanData[]
  selectedWanId: string | null
  onSelectWan: (linkId: string) => void
  onOpenModal: (linkId?: string) => void
  onAddWan?: () => void
  canWrite?: boolean
  liveTick: number
  internetProbe?: InternetProbeSample | null
  className?: string
}

/**
 * Sleek live WAN KPI card designed to sit inside the Map KPI strip and the
 * Dashboard metric grid. Supports ‹ › arrow cycling when multiple ISPs exist,
 * 1-second live throughput readout + sparkline, ping probe badge, and opens
 * the full WAN Detail Modal on click.
 */
export function WanKpiCard({
  wans,
  selectedWanId,
  onSelectWan,
  onOpenModal,
  onAddWan,
  canWrite = false,
  liveTick,
  internetProbe,
  className = '',
}: WanKpiCardProps) {
  const t = useT()
  const activeIdx = useMemo(() => {
    if (wans.length === 0) return -1
    const idx = wans.findIndex((w) => w.linkId === selectedWanId)
    return idx >= 0 ? idx : 0
  }, [wans, selectedWanId])
  const activeWan = activeIdx >= 0 ? wans[activeIdx] : null
  const spark = useWanLiveStream(activeWan, liveTick)

  const cycle = (delta: number) => {
    if (wans.length < 2) return
    const nextIdx = (activeIdx + delta + wans.length) % wans.length
    onSelectWan(wans[nextIdx].linkId)
  }

  const isDown = activeWan?.status === 'down'
  const anyDown = wans.some((w) => w.status === 'down')
  const accentColor = activeWan ? ISP_COLORS[(activeWan.index - 1) % ISP_COLORS.length] : '#38bdf8'

  return (
    <div
      className={`map-kpi-card kpi-live kpi-wan${isDown || anyDown ? ' is-error' : ''}${className ? ` ${className}` : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpenModal(activeWan?.linkId)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenModal(activeWan?.linkId)
        }
      }}
      title={
        activeWan
          ? `${activeWan.provider} (${activeWan.routerName}${activeWan.interfaceName ? ` · ${activeWan.interfaceName}` : ''}) — ${t('Clic para abrir detalle WAN, histograma y GB transferidos')}`
          : t('Conectar enlace WAN del router')
      }
      aria-label={t('Monitor WAN en tiempo real')}
    >
      <div className="kpi-live-head">
        <span className="kpi-live-title">
          <i className={`dot ${isDown ? 'status-down' : wans.length > 0 ? 'status-up mwc-live-dot' : 'status-unknown'}`} />
          <span className="kpi-live-kicker">WAN</span>
          {activeWan ? (
            <span className="kpi-live-name truncate" style={{ color: accentColor }}>
              {activeWan.provider}
            </span>
          ) : null}
        </span>

        <span className="kpi-live-controls">
          {internetProbe ? (
            <span
              className="kpi-live-ping mono"
              style={{
                color: !internetProbe.ok
                  ? 'var(--danger)'
                  : internetProbe.packet_loss_pct > 0 || internetProbe.latency_ms > 120
                    ? 'var(--warning)'
                    : '#46cfa4',
              }}
              title={`Ping ${internetProbe.target}: ${internetProbe.ok ? `${internetProbe.latency_ms.toFixed(0)} ms` : 'Sin respuesta'}`}
            >
              {internetProbe.ok ? `${Math.round(internetProbe.latency_ms)}ms` : 'OFF'}
            </span>
          ) : null}
          {wans.length > 1 ? (
            <span className="kpi-cycle-group" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="kpi-cycle-btn"
                aria-label={t('WAN anterior')}
                title={t('ISP anterior')}
                onClick={() => cycle(-1)}
              >
                ‹
              </button>
              <span className="kpi-cycle-pos mono">
                {activeIdx + 1}/{wans.length}
              </span>
              <button
                type="button"
                className="kpi-cycle-btn"
                aria-label={t('Siguiente WAN')}
                title={t('Siguiente ISP')}
                onClick={() => cycle(1)}
              >
                ›
              </button>
            </span>
          ) : canWrite && onAddWan ? (
            <button
              type="button"
              className="kpi-cycle-btn"
              title={t('Agregar proveedor ISP')}
              aria-label={t('Agregar proveedor ISP')}
              onClick={(e) => {
                e.stopPropagation()
                onAddWan()
              }}
            >
              +
            </button>
          ) : null}
        </span>
      </div>

      {activeWan ? (
        <>
          <div className="kpi-live-value mono">
            {isDown ? (
              <span className="status-down">DOWN</span>
            ) : (
              <>
                <span className="rx">↓ {formatBpsCompact(activeWan.rxBps)}</span>
                <span className="sep">·</span>
                <span className="tx">↑ {formatBpsCompact(activeWan.txBps)}</span>
              </>
            )}
          </div>
          <div className="kpi-live-foot">
            <span className="kpi-live-meta truncate mono">
              {activeWan.routerName}
              {activeWan.interfaceName ? ` · ${activeWan.interfaceName}` : ''}
            </span>
            <div className="kpi-live-spark">
              <CompactSparkline rx={spark.rx} tx={spark.tx} />
            </div>
          </div>
        </>
      ) : (
        <div className="kpi-live-empty">
          <strong>{t('Sin WAN')}</strong>
          <small>{canWrite ? `+ ${t('Conectar WAN del router')}` : t('Sin enlaces ISP')}</small>
        </div>
      )}
    </div>
  )
}

interface MapWanWidgetProps {
  mapId: string
  wans: NetworkNodeWanData[]
  selectedWanId: string | null
  modalOpen: boolean
  modalOnly?: boolean
  initialAdd?: boolean
  onOpenModal: (linkId?: string) => void
  onCloseModal: () => void
  onSelectWan: (linkId: string) => void
  onFocusNode?: (elementId: string) => void
  routerElements: Array<{ element: MapElement; device: Device }>
  canWrite: boolean
  liveTick: number
  liveByIface?: Record<string, WanLiveSample>
  internetProbe?: InternetProbeSample | null
  onMapChanged: () => Promise<void>
}

/**
 * WAN / ISP KPI widget + full WAN Detail Modal (live 1s oscilloscope,
 * 5m / 1h / 24h / 7d / 30d histogram, GB transferred, P95, SLA, CSV and
 * Multi-WAN ISP management). Pass `modalOnly` when rendering `WanKpiCard`
 * separately inside a KPI bar.
 */
export function MapWanWidget({
  mapId,
  wans,
  selectedWanId,
  modalOpen,
  modalOnly = false,
  initialAdd = false,
  onOpenModal,
  onCloseModal,
  onSelectWan,
  onFocusNode,
  routerElements,
  canWrite,
  liveTick,
  liveByIface,
  internetProbe,
  onMapChanged,
}: MapWanWidgetProps) {
  const t = useT()
  const [range, setRange] = useState<WanRangeMinutes>(5)
  const [rangeSeries, setRangeSeries] = useState<MetricSeries[]>([])
  const [rangeLoading, setRangeLoading] = useState(false)

  const [adding, setAdding] = useState(false)
  const [editingWan, setEditingWan] = useState<NetworkNodeWanData | null>(null)
  const [editProvider, setEditProvider] = useState('')
  const [editRole, setEditRole] = useState<NetworkNodeWanData['role']>('primary')
  const [editCapMbps, setEditCapMbps] = useState('1000')
  const [editIfaceId, setEditIfaceId] = useState('')
  const [editIfaces, setEditIfaces] = useState<NetworkInterface[]>([])
  const [loadingEditIfaces, setLoadingEditIfaces] = useState(false)

  const defaultRouter = useMemo(() => {
    const mk = routerElements.find((r) =>
      /\b(mikrotik|router|mk|gateway|opnsense|pfsense|firewall)\b/i.test(
        `${r.device.name} ${r.device.vendor}`,
      ),
    )
    return mk ?? routerElements[0] ?? null
  }, [routerElements])

  const [newProvider, setNewProvider] = useState('')
  const [newRole, setNewRole] = useState<NetworkNodeWanData['role']>('backup')
  const [newRouterElId, setNewRouterElId] = useState('')
  const [newIfaceId, setNewIfaceId] = useState('')
  const [newCapMbps, setNewCapMbps] = useState('300')
  const [routerIfaces, setRouterIfaces] = useState<NetworkInterface[]>([])
  const [loadingIfaces, setLoadingIfaces] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const activeWan = useMemo(
    () => wans.find((w) => w.linkId === selectedWanId) ?? wans[0] ?? null,
    [wans, selectedWanId],
  )
  const compactSpark = useWanLiveStream(activeWan, liveTick)
  const activeLiveSample = activeWan?.interfaceId ? liveByIface?.[activeWan.interfaceId] : undefined

  const totalRx = wans.reduce((sum, w) => sum + (w.status === 'down' ? 0 : w.rxBps), 0)
  const totalTx = wans.reduce((sum, w) => sum + (w.status === 'down' ? 0 : w.txBps), 0)

  // Close modal on Escape & respect initialAdd when opening
  useEffect(() => {
    if (!modalOpen) return
    if (initialAdd) {
      setEditingWan(null)
      setAdding(true)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAdding(false)
        setEditingWan(null)
        onCloseModal()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [modalOpen, initialAdd, onCloseModal])

  const dbSyncBucket = range === 5 ? Math.floor(liveTick / 15) : 0
  const lastLiveAppendRef = useRef('')

  // Fetch historical metrics for the selected timeframe (5m / 1h / 24h) while modal is open
  useEffect(() => {
    if (!modalOpen || !activeWan?.routerDeviceId) return
    let active = true
    setRangeLoading((prev) => (rangeSeries.length === 0 ? true : prev))
    api
      .metrics(activeWan.routerDeviceId, {
        interface_id: activeWan.interfaceId || undefined,
        minutes: range,
      })
      .then(({ series }) => {
        if (active) setRangeSeries(series ?? [])
      })
      .catch(() => {
        if (active && rangeSeries.length === 0) setRangeSeries([])
      })
      .finally(() => {
        if (active) setRangeLoading(false)
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen, activeWan?.routerDeviceId, activeWan?.interfaceId, range, dbSyncBucket])

  // Stream 1-second live SNMP readings directly into the 5m modal series so
  // the histogram, GB counters, and peaks update smoothly every second.
  useEffect(() => {
    if (!modalOpen || range !== 5 || !activeWan?.interfaceId) return
    const live = liveByIface?.[activeWan.interfaceId]
    if (!live || !live.has_rate) return
    const sig = `${live.interface_id}|${live.sampled_at}`
    if (sig === lastLiveAppendRef.current) return
    lastLiveAppendRef.current = sig

    const nowMs = Date.parse(live.sampled_at) || Date.now()
    const cutoff = nowMs - 5 * 60 * 1000
    const tIso = new Date(nowMs).toISOString()

    setRangeSeries((prev) => {
      const upsert = (list: MetricSeries[], metric: string, unit: string, val: number): MetricSeries[] => {
        const idx = list.findIndex((s) => s.metric === metric)
        if (idx < 0) {
          return [
            ...list,
            {
              device_id: activeWan.routerDeviceId,
              interface_id: activeWan.interfaceId ?? null,
              metric,
              unit,
              source: live.source || 'snmp_live',
              points: [{ t: tIso, v: val }],
            },
          ]
        }
        const cur = list[idx]
        const pruned = cur.points.filter((p) => {
          const ms = Date.parse(p.t)
          return Number.isFinite(ms) && ms >= cutoff
        })
        const nextList = list.slice()
        nextList[idx] = { ...cur, points: [...pruned, { t: tIso, v: val }] }
        return nextList
      }
      let next = upsert(prev, 'rx_bps', 'bps', live.rx_bps)
      next = upsert(next, 'tx_bps', 'bps', live.tx_bps)
      if (live.in_octets && live.in_octets > 0) {
        next = upsert(next, 'if_in_octets', 'octets', live.in_octets)
      }
      if (live.out_octets && live.out_octets > 0) {
        next = upsert(next, 'if_out_octets', 'octets', live.out_octets)
      }
      return next
    })
  }, [modalOpen, range, activeWan?.routerDeviceId, activeWan?.interfaceId, liveByIface])

  const windowStats = useMemo(
    () => computeWanWindowStats(rangeSeries, range),
    [rangeSeries, range],
  )

  useEffect(() => {
    if (!adding) return
    const targetElId = newRouterElId || defaultRouter?.element.id || ''
    if (targetElId && targetElId !== newRouterElId) setNewRouterElId(targetElId)
  }, [adding, defaultRouter, newRouterElId])

  useEffect(() => {
    if (!adding || !newRouterElId) return
    const match = routerElements.find((r) => r.element.id === newRouterElId)
    if (!match) return
    let active = true
    setLoadingIfaces(true)
    api
      .interfaces(match.device.id)
      .then(({ items }) => {
        if (!active) return
        const usedIds = new Set(wans.map((w) => w.interfaceId).filter(Boolean))
        const sorted = [...items].sort((a, b) => {
          const aUsed = usedIds.has(a.id) ? 1 : 0
          const bUsed = usedIds.has(b.id) ? 1 : 0
          if (aUsed !== bUsed) return aUsed - bUsed
          if (a.status === 'up' && b.status !== 'up') return -1
          if (b.status === 'up' && a.status !== 'up') return 1
          return a.name.localeCompare(b.name)
        })
        setRouterIfaces(sorted)
        const firstFree = sorted.find((i) => !usedIds.has(i.id)) ?? sorted[0]
        setNewIfaceId(firstFree?.id ?? '')
      })
      .catch(() => {
        if (active) setRouterIfaces([])
      })
      .finally(() => {
        if (active) setLoadingIfaces(false)
      })
    return () => {
      active = false
    }
  }, [adding, newRouterElId, routerElements, wans])

  // Load router interfaces when editing an existing ISP so the user can pick/change the WAN interface.
  useEffect(() => {
    if (!editingWan?.routerDeviceId) return
    let active = true
    setLoadingEditIfaces(true)
    api
      .interfaces(editingWan.routerDeviceId)
      .then(({ items }) => {
        if (!active) return
        const sorted = [...items].sort((a, b) => {
          if (a.id === editingWan.interfaceId) return -1
          if (b.id === editingWan.interfaceId) return 1
          if (a.status === 'up' && b.status !== 'up') return -1
          if (b.status === 'up' && a.status !== 'up') return 1
          return a.name.localeCompare(b.name)
        })
        setEditIfaces(sorted)
        setEditIfaceId((cur) => cur || editingWan.interfaceId || sorted[0]?.id || '')
      })
      .catch(() => {
        if (active) setEditIfaces([])
      })
      .finally(() => {
        if (active) setLoadingEditIfaces(false)
      })
    return () => {
      active = false
    }
  }, [editingWan])

  function startEditWan(wan: NetworkNodeWanData) {
    setAdding(false)
    setEditingWan(wan)
    setEditProvider(wan.provider)
    setEditRole(wan.role)
    setEditCapMbps(String(Math.round((wan.capacityBps || 1_000_000_000) / 1_000_000)))
    setEditIfaceId(wan.interfaceId ?? '')
    setFormError('')
  }

  async function saveEditWan(e: FormEvent) {
    e.preventDefault()
    if (!editingWan || !editProvider.trim()) return
    setSaving(true)
    setFormError('')
    try {
      const capMbps = Math.max(1, Number(editCapMbps) || 1000)
      await api.patchElement(mapId, editingWan.elementId, {
        label: editProvider.trim(),
        config: {
          subnet: '0.0.0.0/0',
          isp_provider: editProvider.trim(),
          wan_role: editRole,
          wan_capacity_mbps: capMbps,
        },
      })
      const linkPatch: Record<string, unknown> = {
        label: editProvider.trim(),
        config: {
          media_type: 'ethernet',
          capacity_bps: capMbps * 1_000_000,
          isp_provider: editProvider.trim(),
          wan_role: editRole,
        },
      }
      if (editIfaceId) {
        if (editingWan.routerIsSource === false) {
          linkPatch.target_interface_id = editIfaceId
        } else {
          linkPatch.source_interface_id = editIfaceId
        }
      }
      await api.patchLink(mapId, editingWan.linkId, linkPatch)
      if (editIfaceId && editIfaceId !== editingWan.interfaceId) {
        setRangeSeries([])
      }
      setEditingWan(null)
      await onMapChanged()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('No se pudo guardar el proveedor WAN'))
    } finally {
      setSaving(false)
    }
  }

  async function createWan(e: FormEvent) {
    e.preventDefault()
    const provider = newProvider.trim()
    if (!provider || !newRouterElId || !newIfaceId) return
    const router = routerElements.find((r) => r.element.id === newRouterElId)
    if (!router) return
    setSaving(true)
    setFormError('')
    try {
      const capMbps = Math.max(1, Number(newCapMbps) || 300)
      const offsetX = router.element.x - 220 * (wans.length + 1)
      const posY = Math.max(40, router.element.y - 160)
      const createdEl = await api.addElement(mapId, {
        kind: 'network',
        label: provider,
        x: Math.round(offsetX),
        y: Math.round(posY),
        width: 176,
        height: 102,
        config: {
          subnet: '0.0.0.0/0',
          isp_provider: provider,
          wan_role: newRole,
          wan_capacity_mbps: capMbps,
        },
      })
      const createdLink = await api.createLink(mapId, {
        source_element_id: router.element.id,
        target_element_id: createdEl.id,
        source_interface_id: newIfaceId,
        label: provider,
        config: {
          line: 'solid',
          media_type: 'ethernet',
          capacity_bps: capMbps * 1_000_000,
          isp_provider: provider,
          wan_role: newRole,
        },
      })
      setAdding(false)
      setNewProvider('')
      await onMapChanged()
      onSelectWan(createdLink.id)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('No se pudo agregar la WAN'))
    } finally {
      setSaving(false)
    }
  }

  if (wans.length === 0 && !canWrite && !modalOpen) return null

  const activeColor = activeWan ? ISP_COLORS[(activeWan.index - 1) % ISP_COLORS.length] : ISP_COLORS[0]
  const utilColor = activeWan
    ? activeWan.status === 'down'
      ? 'var(--danger)'
      : utilizationColor(activeWan.utilization)
    : 'var(--info)'

  return (
    <>
      {!modalOnly ? (
        <WanKpiCard
          wans={wans}
          selectedWanId={selectedWanId}
          onSelectWan={onSelectWan}
          onOpenModal={(linkId) => {
            setAdding(false)
            setEditingWan(null)
            onOpenModal(linkId)
          }}
          onAddWan={
            canWrite && routerElements.length > 0
              ? () => {
                  setEditingWan(null)
                  setAdding(true)
                  onOpenModal(activeWan?.linkId)
                }
              : undefined
          }
          canWrite={canWrite}
          liveTick={liveTick}
          internetProbe={internetProbe}
        />
      ) : null}

      {/* Full WAN Detail Modal Popup (5m / 1h / 24h histogram, GBs, peaks, P95, Multi-WAN) */}
      {modalOpen ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('Detalle de tráfico WAN / ISP')}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setAdding(false)
              setEditingWan(null)
              onCloseModal()
            }
          }}
        >
          <div className="modal wan-detail-modal">
            <div className="modal-head">
              <div className="wdm-head-left">
                <span className={`dhc-hw-badge status-${activeWan?.status ?? 'unknown'}`}>
                  <HardwareSvg kind="devIspCloud" width={46} height={26} />
                </span>
                <div>
                  <div className="wdm-title-row">
                    <h2>{activeWan ? activeWan.provider : t('Monitor WAN · ISP')}</h2>
                    {activeWan ? (
                      <span
                        className="mww-isp-badge"
                        style={{ borderColor: activeColor, color: activeColor }}
                      >
                        ISP {activeWan.index} · {roleLabel(activeWan.role, t)}
                      </span>
                    ) : null}
                    {activeWan ? (
                      <span className={`dhc-status-pill status-${activeWan.status}`}>
                        <span className={`dot status-${activeWan.status}`} />
                        {statusLabel(activeWan.status)}
                      </span>
                    ) : null}
                  </div>
                  <p className="mono" style={{ fontSize: 11.5 }}>
                    {activeWan
                      ? `${activeWan.routerName}${activeWan.interfaceName ? ` · ${activeWan.interfaceName}` : ''} · ${t('Plan')} ${formatBps(activeWan.capacityBps)}`
                      : t('Proveedores de Internet conectados al mapa')}
                  </p>
                </div>
              </div>
              <div className="wdm-head-actions">
                {activeWan && onFocusNode ? (
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => {
                      onFocusNode(activeWan.elementId)
                      onCloseModal()
                    }}
                  >
                    <Icon name="target" size={12} /> {t('Enfocar')}
                  </button>
                ) : null}
                {canWrite && activeWan ? (
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => startEditWan(activeWan)}
                  >
                    <Icon name="edit" size={12} /> {t('Editar ISP')}
                  </button>
                ) : null}
                {canWrite && routerElements.length > 0 ? (
                  <button
                    type="button"
                    className={`button ${adding ? 'primary' : 'ghost'} tiny`}
                    onClick={() => {
                      setEditingWan(null)
                      setFormError('')
                      setAdding((v) => !v)
                    }}
                  >
                    + {t('Agregar ISP')}
                  </button>
                ) : null}
                <PopupCloseButton
                  onClick={() => {
                    setAdding(false)
                    setEditingWan(null)
                    onCloseModal()
                  }}
                />
              </div>
            </div>

            {/* Multi-WAN switcher tabs inside modal */}
            {wans.length > 1 ? (
              <div className="wdm-isp-strip" role="tablist">
                {wans.map((wan) => {
                  const isSel = wan.linkId === activeWan?.linkId
                  const color = ISP_COLORS[(wan.index - 1) % ISP_COLORS.length]
                  return (
                    <button
                      key={wan.linkId}
                      type="button"
                      role="tab"
                      aria-selected={isSel}
                      className={`mww-tab${isSel ? ' active' : ''}${wan.status === 'down' ? ' is-down' : ''}`}
                      style={isSel ? { borderColor: color } : undefined}
                      onClick={() => {
                        setAdding(false)
                        setEditingWan(null)
                        onSelectWan(wan.linkId)
                      }}
                    >
                      <span className="mww-tab-top">
                        <i className={`dot ${wan.status === 'down' ? 'status-down' : 'status-up'}`} />
                        <strong className="truncate">{wan.provider}</strong>
                        <span className="mww-role-tag">ISP {wan.index}</span>
                      </span>
                      <span className="mww-tab-bw mono">
                        {wan.status === 'down'
                          ? 'DOWN'
                          : `↓${formatBpsCompact(wan.rxBps)} ↑${formatBpsCompact(wan.txBps)}`}
                      </span>
                    </button>
                  )
                })}
                <div className="wdm-total-pill mono">
                  <span>{t('Total WAN')}</span>
                  <strong>
                    ↓{formatBpsCompact(totalRx)} · ↑{formatBpsCompact(totalTx)}
                  </strong>
                </div>
              </div>
            ) : null}

            {/* Inline + ISP or Edit ISP form */}
            {adding ? (
              <form className="wdm-subform" onSubmit={createWan}>
                <div className="mww-form-title">{t('Conectar proveedor ISP (Multi-WAN)')}</div>
                <div className="form-grid">
                  <label className="field">
                    <span>{t('Nombre del proveedor (ISP) *')}</span>
                    <input
                      required
                      placeholder="Ej. Claro Fibra, Telecom, Starlink"
                      value={newProvider}
                      onChange={(e) => setNewProvider(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>{t('Router')}</span>
                    <select value={newRouterElId} onChange={(e) => setNewRouterElId(e.target.value)}>
                      {routerElements.map(({ element, device }) => (
                        <option key={element.id} value={element.id}>
                          {device.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('Interfaz WAN *')}</span>
                    <select
                      required
                      disabled={loadingIfaces}
                      value={newIfaceId}
                      onChange={(e) => setNewIfaceId(e.target.value)}
                    >
                      {routerIfaces.length === 0 ? (
                        <option value="">{loadingIfaces ? t('Cargando…') : t('Sin interfaces')}</option>
                      ) : (
                        routerIfaces.map((iface) => (
                          <option key={iface.id} value={iface.id}>
                            {formatIfaceOptionLabel(iface, routerIfaces)}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('Rol')}</span>
                    <select value={newRole} onChange={(e) => setNewRole(e.target.value as NetworkNodeWanData['role'])}>
                      <option value="primary">{t('Principal')}</option>
                      <option value="secondary">{t('Secundaria')}</option>
                      <option value="backup">{t('Backup')}</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('Plan (Mbps)')}</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={newCapMbps}
                      onChange={(e) => setNewCapMbps(e.target.value)}
                    />
                  </label>
                </div>
                {formError ? <div className="form-error">{formError}</div> : null}
                <div className="mww-form-actions">
                  <button
                    type="submit"
                    className="button primary small"
                    disabled={saving || !newProvider.trim() || !newIfaceId}
                  >
                    {saving ? t('Agregando…') : t('Agregar WAN al mapa')}
                  </button>
                  <button type="button" className="button ghost small" onClick={() => setAdding(false)}>
                    {t('Cancelar')}
                  </button>
                </div>
              </form>
            ) : editingWan ? (
              <form className="wdm-subform" onSubmit={saveEditWan}>
                <div className="mww-form-title">{t('Configurar proveedor ISP')}</div>
                <div className="form-grid">
                  <label className="field">
                    <span>{t('Nombre del proveedor (ISP) *')}</span>
                    <input
                      required
                      placeholder="Ej. Fibertel 300M, Telecom, Starlink"
                      value={editProvider}
                      onChange={(e) => setEditProvider(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>{t('Interfaz WAN *')} ({editingWan.routerName})</span>
                    <select
                      disabled={loadingEditIfaces}
                      value={editIfaceId}
                      onChange={(e) => setEditIfaceId(e.target.value)}
                    >
                      {editIfaces.length === 0 ? (
                        <option value={editIfaceId}>
                          {loadingEditIfaces
                            ? t('Cargando…')
                            : editingWan.interfaceName || t('Sin interfaces')}
                        </option>
                      ) : (
                        editIfaces.map((iface) => (
                          <option key={iface.id} value={iface.id}>
                            {formatIfaceOptionLabel(iface, editIfaces)}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('Rol')}</span>
                    <select value={editRole} onChange={(e) => setEditRole(e.target.value as NetworkNodeWanData['role'])}>
                      <option value="primary">{t('Principal')}</option>
                      <option value="secondary">{t('Secundaria')}</option>
                      <option value="backup">{t('Backup')}</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>{t('Plan (Mbps)')}</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={editCapMbps}
                      onChange={(e) => setEditCapMbps(e.target.value)}
                    />
                  </label>
                </div>
                {formError ? <div className="form-error">{formError}</div> : null}
                <div className="mww-form-actions">
                  <button type="submit" className="button primary small" disabled={saving || !editProvider.trim()}>
                    {saving ? t('Guardando…') : t('Guardar')}
                  </button>
                  <button type="button" className="button ghost small" onClick={() => setEditingWan(null)}>
                    {t('Cancelar')}
                  </button>
                </div>
              </form>
            ) : null}

            {activeWan ? (
              <div className="wdm-content">
                {/* Real-time live throughput KPIs */}
                <div className="wdm-live-grid">
                  <div className="wdm-kpi is-rx">
                    <span>↓ {t('Bajada en vivo')}</span>
                    <strong className="mono">
                      {activeWan.status === 'down' ? 'DOWN' : formatBps(activeWan.rxBps)}
                    </strong>
                    <small className="muted">
                      {t('Pico')}: {formatBps(windowStats.peakRxBps)}
                    </small>
                  </div>
                  <div className="wdm-kpi is-tx">
                    <span>↑ {t('Subida en vivo')}</span>
                    <strong className="mono">
                      {activeWan.status === 'down' ? '—' : formatBps(activeWan.txBps)}
                    </strong>
                    <small className="muted">
                      {t('Pico')}: {formatBps(windowStats.peakTxBps)}
                    </small>
                  </div>
                  <div className="wdm-kpi">
                    <span>{t('Total en vivo')}</span>
                    <strong className="mono">
                      {activeWan.status === 'down' ? '0 bps' : formatBps(activeWan.rxBps + activeWan.txBps)}
                    </strong>
                    <small className="muted mono">
                      {internetProbe
                        ? `Ping ${internetProbe.target}: ${internetProbe.ok ? `${Math.round(internetProbe.latency_ms)}ms` : 'OFF'}${internetProbe.packet_loss_pct > 0 ? ` · ${Math.round(internetProbe.packet_loss_pct)}% loss` : ''}`
                        : `${t('Actualizado')}: ${formatLiveClock(activeWan.recordedAt)}`}
                    </small>
                  </div>
                  <div className="wdm-kpi">
                    <span>{t('Utilización del plan')}</span>
                    <strong className="mono" style={{ color: utilColor }}>
                      {formatPercent(activeWan.utilization, 1)}
                    </strong>
                    <div className="dhc-bar-track" style={{ marginTop: 4 }}>
                      <div
                        className="dhc-bar-fill"
                        style={{
                          width: `${activeWan.status === 'down' ? 0 : clamp(activeWan.utilization, 0, 100)}%`,
                          background: utilColor,
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Live 60s 1-second real-time oscilloscope */}
                <WanLiveOscilloscope
                  rx={compactSpark.rx}
                  tx={compactSpark.tx}
                  recordedAt={activeWan.recordedAt}
                  isLive1s={Boolean(activeLiveSample?.has_rate)}
                />

                {/* Timeframe selector + Histogram */}
                <div className="wdm-chart-card">
                  <div className="wdm-chart-head">
                    <strong>
                      {t('Histograma de tráfico')} ({rangeShortLabel(range)})
                    </strong>
                    <div className="action-row" style={{ gap: 6 }}>
                      <div className="segmented" role="tablist" aria-label={t('Rango del histograma')}>
                        {([5, 60, 1440, 10080, 43200] as WanRangeMinutes[]).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="tab"
                            aria-selected={range === m}
                            className={range === m ? 'active' : ''}
                            onClick={() => setRange(m)}
                          >
                            {rangeShortLabel(m)}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="button ghost tiny"
                        title={t('Exportar consumo e histograma en CSV')}
                        onClick={() => {
                          const csv = buildWanCsv(activeWan.provider, windowStats, range)
                          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
                          const url = URL.createObjectURL(blob)
                          const a = document.createElement('a')
                          a.href = url
                          a.download = `wan-${activeWan.provider.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${rangeShortLabel(range)}.csv`
                          document.body.appendChild(a)
                          a.click()
                          a.remove()
                          URL.revokeObjectURL(url)
                        }}
                      >
                        CSV
                      </button>
                    </div>
                  </div>
                  <WanHistogramChart
                    buckets={windowStats.buckets}
                    minutes={range}
                    loading={rangeLoading}
                  />
                </div>

                {/* Transferred GBs & NOC statistics for selected window */}
                <div className="wdm-stats-grid">
                  <div className="wdm-stat-box">
                    <span>↓ {t('Descargado')} ({rangeShortLabel(range)})</span>
                    <strong className="mono" style={{ color: '#46cfa4' }}>
                      {formatBytes(windowStats.rxBytes)}
                    </strong>
                  </div>
                  <div className="wdm-stat-box">
                    <span>↑ {t('Subido')} ({rangeShortLabel(range)})</span>
                    <strong className="mono" style={{ color: '#63aff7' }}>
                      {formatBytes(windowStats.txBytes)}
                    </strong>
                  </div>
                  <div className="wdm-stat-box is-total">
                    <span>{t('Total transferido')} · SLA {formatPercent(windowStats.uptimePct, 1)}</span>
                    <strong className="mono">{formatBytes(windowStats.totalBytes)}</strong>
                  </div>
                  <div className="wdm-stat-box">
                    <span>{t('Promedio ↓ / ↑')}</span>
                    <strong className="mono">
                      {formatBpsCompact(windowStats.avgRxBps)} / {formatBpsCompact(windowStats.avgTxBps)}
                    </strong>
                  </div>
                  <div className="wdm-stat-box">
                    <span>{t('Percentil 95 (P95)')}</span>
                    <strong className="mono">
                      ↓{formatBpsCompact(windowStats.p95RxBps)} · ↑{formatBpsCompact(windowStats.p95TxBps)}
                    </strong>
                  </div>
                  <div className="wdm-stat-box">
                    <span>{t('Muestras · Origen')}</span>
                    <strong className="mono">
                      {windowStats.sampleCount} ·{' '}
                      {windowStats.volumeSource === 'snmp_counters' ? 'SNMP' : 'BPS'}
                    </strong>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

interface WanHoverCardProps {
  wan: NetworkNodeWanData
  x: number
  y: number
  onClose?: () => void
}

/**
 * Floating tooltip card shown on hover over an Internet / ISP exit node on the
 * map: displays ISP provider badge, router WAN port, live RX/TX, utilization
 * and the 3-minute historical bandwidth chart.
 */
export function WanNetworkHoverCard({ wan, x, y, onClose }: WanHoverCardProps) {
  const t = useT()
  const targets = useMemo(
    () =>
      wan.routerDeviceId
        ? [{ deviceId: wan.routerDeviceId, interfaceId: wan.interfaceId }]
        : [],
    [wan.routerDeviceId, wan.interfaceId],
  )
  const { series, loading } = useMetricsHistory3m(targets)
  const lines = useMemo(() => {
    const rx = sumMetricSeries(series, 'rx_bps')
    const tx = sumMetricSeries(series, 'tx_bps')
    return [
      ...(rx.length >= 2 ? [{ label: '↓ RX', color: '#46cfa4', points: rx }] : []),
      ...(tx.length >= 2 ? [{ label: '↑ TX', color: '#63aff7', points: tx }] : []),
    ]
  }, [series])

  const utilColor = wan.status === 'down' ? 'var(--danger)' : utilizationColor(wan.utilization)
  const cardWidth = 312
  const estHeight = 290
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800

  let left = x + 18
  if (left + cardWidth + 12 > vw) left = Math.max(12, x - cardWidth - 18)
  let top = y - 16
  if (top + estHeight + 12 > vh) top = Math.max(12, vh - estHeight - 14)
  if (top < 12) top = 12

  return (
    <div
      className={`device-hover-card status-border-${wan.status === 'up' ? 'up' : wan.status === 'down' ? 'down' : 'unknown'}`}
      style={{ left, top, width: cardWidth }}
      role="tooltip"
    >
      <div className="dhc-head">
        <span className={`dhc-hw-badge status-${wan.status}`}>
          <HardwareSvg kind="devIspCloud" width={44} height={24} />
        </span>
        <div className="dhc-title">
          <strong>{wan.provider}</strong>
          <span className="dhc-sub">
            ISP {wan.index} · {roleLabel(wan.role, t)}
          </span>
        </div>
        <span className={`dhc-status-pill status-${wan.status}`}>
          <span className={`dot status-${wan.status}`} />
          {statusLabel(wan.status)}
        </span>
        {onClose ? <PopupCloseButton size="sm" onClick={onClose} /> : null}
      </div>

      <div className="dhc-kv-grid">
        <div>
          <span>{t('Router · Interfaz')}</span>
          <b className="mono">
            {wan.routerName} · {wan.interfaceName || 'WAN'}
          </b>
        </div>
        <div>
          <span>{t('Actualizado')}</span>
          <b className="mono">{wan.recordedAt ? relativeTime(wan.recordedAt) : '—'}</b>
        </div>
        <div>
          <span>{t('↓ Bajada')}</span>
          <b className="mono">{wan.status === 'down' ? 'DOWN' : formatBps(wan.rxBps)}</b>
        </div>
        <div>
          <span>{t('↑ Subida')}</span>
          <b className="mono">{wan.status === 'down' ? '—' : formatBps(wan.txBps)}</b>
        </div>
      </div>

      <div className="lhc-util">
        <div className="lhc-util-head">
          <span>
            {t('Capacidad')} ({formatBps(wan.capacityBps)})
          </span>
          <b className="mono" style={{ color: utilColor }}>
            {formatPercent(wan.utilization, 1)}
          </b>
        </div>
        <div className="dhc-bar-track">
          <div
            className="dhc-bar-fill"
            style={{
              width: `${wan.status === 'down' ? 0 : clamp(wan.utilization, 0, 100)}%`,
              background: utilColor,
            }}
          />
        </div>
      </div>

      <div className="dhc-section">
        <MiniHistoryChart
          title={t('Tráfico WAN · 3m')}
          lines={lines}
          formatValue={formatBps}
          loading={loading}
        />
      </div>
    </div>
  )
}

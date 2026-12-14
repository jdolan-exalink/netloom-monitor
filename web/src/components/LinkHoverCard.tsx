import { useEffect, useMemo, useRef, useState } from 'react'
import type { MetricPoint } from '../api/types'
import type { LinkEdgeData } from '../flow/mapUtils'
import { useT } from '../i18n'
import {
  clamp,
  formatBps,
  formatDateTime,
  formatPercent,
  relativeTime,
  sourceLabel,
  statusLabel,
  utilizationColor,
} from '../utils/format'
import { MiniHistoryChart, sumMetricSeries, useMetricsHistory3m } from './MiniHistoryChart'
import { PopupCloseButton } from './PopupCloseButton'

interface LinkHoverCardProps {
  data: LinkEdgeData
  sourceDeviceId?: string
  targetDeviceId?: string
  vpnGatewayDeviceIds?: string[]
  x: number
  y: number
  onClose?: () => void
}

/**
 * Floating viewport-level detail popup displayed when hovering over a link's
 * compact bandwidth gauge or SVG line. Never clipped by canvas transforms or
 * obscured by neighboring nodes.
 */
export function LinkHoverCard({
  data,
  sourceDeviceId,
  targetDeviceId,
  vpnGatewayDeviceIds,
  x,
  y,
  onClose,
}: LinkHoverCardProps) {
  const t = useT()
  const { link, metrics, sourceName, targetName } = data
  const cfg = (link.config ?? {}) as Record<string, unknown>
  const mediaType = typeof cfg.media_type === 'string' ? cfg.media_type : ''

  const rx = metrics?.rx_bps ?? 0
  const tx = metrics?.tx_bps ?? 0
  const utilization = metrics?.utilization ?? 0
  const status = metrics?.status ?? 'unknown'
  const noData = status === 'unknown' && rx === 0 && tx === 0 && !metrics?.recorded_at
  const color = status === 'down' ? 'var(--danger)' : noData ? 'var(--text-faint)' : utilizationColor(utilization)

  const historyTargets = useMemo(() => {
    if (metrics?.source === 'vpn' && vpnGatewayDeviceIds && vpnGatewayDeviceIds.length > 0) {
      return vpnGatewayDeviceIds.map((deviceId) => ({ deviceId }))
    }
    if (sourceDeviceId && link.source_interface_id) {
      return [{ deviceId: sourceDeviceId, interfaceId: link.source_interface_id }]
    }
    if (targetDeviceId && link.target_interface_id) {
      return [{ deviceId: targetDeviceId, interfaceId: link.target_interface_id }]
    }
    if (sourceDeviceId) return [{ deviceId: sourceDeviceId }]
    if (targetDeviceId) return [{ deviceId: targetDeviceId }]
    return []
  }, [link.source_interface_id, link.target_interface_id, metrics?.source, sourceDeviceId, targetDeviceId, vpnGatewayDeviceIds])

  const { series: historySeries, loading: historyLoading } = useMetricsHistory3m(historyTargets)
  const [liveBuffer, setLiveBuffer] = useState<{ key: string; rx: MetricPoint[]; tx: MetricPoint[] }>({
    key: '',
    rx: [],
    tx: [],
  })
  const lastLiveSigRef = useRef('')

  // Append incoming 1-second live readings to the hovered link's 3m chart.
  useEffect(() => {
    if (!metrics?.recorded_at || noData) return
    const sig = `${link.id}|${metrics.recorded_at}|${Math.round(rx)}|${Math.round(tx)}`
    if (sig === lastLiveSigRef.current) return
    lastLiveSigRef.current = sig
    const nowMs = Date.parse(metrics.recorded_at) || Date.now()
    const cutoff = nowMs - 3 * 60 * 1000
    const iso = new Date(nowMs).toISOString()
    setLiveBuffer((cur) => {
      const baseRx = cur.key === link.id ? cur.rx : []
      const baseTx = cur.key === link.id ? cur.tx : []
      const keep = (pts: MetricPoint[], val: number) => [
        ...pts.filter((p) => {
          const ms = Date.parse(p.t)
          return Number.isFinite(ms) && ms >= cutoff
        }),
        { t: iso, v: val },
      ]
      return { key: link.id, rx: keep(baseRx, rx), tx: keep(baseTx, tx) }
    })
  }, [link.id, metrics?.recorded_at, noData, rx, tx])

  const historyLines = useMemo(() => {
    const mergeLive = (base: MetricPoint[], live: MetricPoint[]) => {
      if (live.length === 0) return base
      const lastBaseMs = base.length > 0 ? Date.parse(base[base.length - 1].t) : -Infinity
      const extra = live.filter((p) => Date.parse(p.t) > lastBaseMs)
      return extra.length > 0 ? [...base, ...extra] : base
    }
    const rxPts = mergeLive(sumMetricSeries(historySeries, 'rx_bps'), liveBuffer.key === link.id ? liveBuffer.rx : [])
    const txPts = mergeLive(sumMetricSeries(historySeries, 'tx_bps'), liveBuffer.key === link.id ? liveBuffer.tx : [])
    return [
      ...(rxPts.length >= 2 ? [{ label: '↓ RX', color: '#46cfa4', points: rxPts }] : []),
      ...(txPts.length >= 2 ? [{ label: '↑ TX', color: '#63aff7', points: txPts }] : []),
    ]
  }, [historySeries, link.id, liveBuffer])

  const cardWidth = 304
  const estHeight = 325
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800

  let left = x + 16
  if (left + cardWidth + 12 > vw) {
    left = Math.max(12, x - cardWidth - 16)
  }
  let top = y - 16
  if (top + estHeight + 12 > vh) {
    top = Math.max(12, vh - estHeight - 14)
  }
  if (top < 12) top = 12

  return (
    <div
      className={`link-hover-card status-border-${status === 'up' ? 'up' : status === 'down' ? 'down' : 'unknown'}`}
      style={{ left, top, width: cardWidth }}
      role="tooltip"
    >
      <div className="lhc-head">
        <div className="lhc-title">
          <strong>{link.label || (mediaType ? mediaType.toUpperCase() : t('Enlace'))}</strong>
          {sourceName || targetName ? (
            <span className="lhc-endpoints">
              {sourceName || '—'}
              {link.source_interface_name ? ` [${link.source_interface_name}]` : ''} ↔ {targetName || '—'}
              {link.target_interface_name ? ` [${link.target_interface_name}]` : ''}
            </span>
          ) : null}
        </div>
        <span className={`dhc-status-pill status-${status === 'up' ? 'up' : status === 'down' ? 'down' : 'unknown'}`}>
          <span className={`dot status-${status === 'up' ? 'up' : status === 'down' ? 'down' : 'unknown'}`} />
          {noData ? t('Sin datos') : statusLabel(status)}
        </span>
        {onClose ? <PopupCloseButton size="sm" onClick={onClose} /> : null}
      </div>

      <div className="lhc-rates">
        <div className="lhc-rate-box">
          <span>↓ {t('Recibido (RX)')}</span>
          <b className="mono">{noData ? '—' : formatBps(rx)}</b>
        </div>
        <div className="lhc-rate-box">
          <span>↑ {t('Enviado (TX)')}</span>
          <b className="mono">{noData ? '—' : formatBps(tx)}</b>
        </div>
      </div>

      <div className="lhc-util">
        <div className="lhc-util-head">
          <span>{t('Utilización')}</span>
          <b className="mono" style={{ color }}>
            {noData ? '—' : formatPercent(utilization, 1)}
          </b>
        </div>
        <div className="dhc-bar-track">
          <div
            className="dhc-bar-fill"
            style={{
              width: `${noData ? 0 : clamp(utilization, 0, 100)}%`,
              background: color,
            }}
          />
        </div>
      </div>

      <div className="dhc-section">
        <MiniHistoryChart
          title={t('Ancho de banda · 3m')}
          lines={historyLines}
          formatValue={formatBps}
          loading={historyLoading}
        />
      </div>

      <div className="lhc-meta">
        <div>
          <span>{t('Capacidad')}</span>
          <b className="mono">{metrics?.capacity_bps ? formatBps(metrics.capacity_bps) : '—'}</b>
        </div>
        <div>
          <span>{t('Medio')}</span>
          <b>{mediaType ? mediaType.toUpperCase() : '—'}</b>
        </div>
        <div>
          <span>{t('Origen')}</span>
          <b>{metrics?.source ? sourceLabel(metrics.source) : '—'}</b>
        </div>
        <div>
          <span>{t('Actualizado')}</span>
          <b className="mono" title={metrics?.recorded_at ? formatDateTime(metrics.recorded_at) : ''}>
            {metrics?.recorded_at
              ? metrics.source === 'snmp_live'
                ? new Date(metrics.recorded_at).toLocaleTimeString('es-AR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                  })
                : relativeTime(metrics.recorded_at)
              : '—'}
          </b>
        </div>
      </div>

      <div className="dhc-foot">
        <span>{t('Clic para editar enlace · Clic der. opciones')}</span>
      </div>
    </div>
  )
}

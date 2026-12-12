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

interface LinkHoverCardProps {
  data: LinkEdgeData
  x: number
  y: number
}

/**
 * Floating viewport-level detail popup displayed when hovering over a link's
 * compact bandwidth gauge or SVG line. Never clipped by canvas transforms or
 * obscured by neighboring nodes.
 */
export function LinkHoverCard({ data, x, y }: LinkHoverCardProps) {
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

  const cardWidth = 286
  const estHeight = 235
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
          <b title={metrics?.recorded_at ? formatDateTime(metrics.recorded_at) : ''}>
            {metrics?.recorded_at ? relativeTime(metrics.recorded_at) : '—'}
          </b>
        </div>
      </div>

      <div className="dhc-foot">
        <span>{t('Clic para editar enlace · Clic der. opciones')}</span>
      </div>
    </div>
  )
}

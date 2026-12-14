import type { VPNPeer, VPNTrafficResponse } from '../api/types'
import { Sparkline } from './Sparkline'
import { useT } from '../i18n'
import { formatBpsCompact, formatBytes, formatDateTime, relativeTime } from '../utils/format'

interface Props {
  peers: VPNPeer[]
  /** Traffic history of the same service; adds the per-user usage column. */
  history?: VPNTrafficResponse | null
  compact?: boolean
}

/** Formats elapsed connected duration like "2d 4h", "3h 18m", "12m", "< 1m". */
export function formatConnectedDuration(sinceIso?: string, nowMs = Date.now()): string {
  if (!sinceIso) return '—'
  const startMs = Date.parse(sinceIso)
  if (!Number.isFinite(startMs)) return '—'
  const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000))
  if (diffSec < 60) return '< 1m'
  const days = Math.floor(diffSec / 86400)
  const hours = Math.floor((diffSec % 86400) / 3600)
  const mins = Math.floor((diffSec % 3600) / 60)
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  return `${mins}m`
}

/**
 * Connected users of one VPN service: who is online, VPN IP / remote endpoint,
 * session uptime ("Tiempo conectado"), last activity, and per-client traffic
 * (bytes + live bps when available).
 */
export function VpnPeersTable({ peers, history, compact }: Props) {
  const t = useT()

  if (peers.length === 0) {
    return <p className="hint">{t('Todavía no hay usuarios registrados en este servicio.')}</p>
  }

  const series = new Map<string, { t: string; v: number }[]>()
  const histTotals = new Map<string, { rx: number; tx: number; hasData: boolean }>()
  for (const peer of history?.peers ?? []) {
    series.set(
      peer.id,
      peer.samples.map((point) => ({ t: point.t, v: point.rx + point.tx })),
    )
    histTotals.set(peer.id, { rx: peer.rx_bytes, tx: peer.tx_bytes, hasData: peer.has_data })
  }

  const sortedPeers = [...peers].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    const aBytes = (a.rx_bytes || 0) + (a.tx_bytes || 0)
    const bBytes = (b.rx_bytes || 0) + (b.tx_bytes || 0)
    if (aBytes !== bBytes) return bBytes - aBytes
    return (a.user || a.name).localeCompare(b.user || b.name)
  })

  const showHistoryCol = Boolean(history && history.peers.some((p) => p.samples.length > 1))

  return (
    <div className="table-wrap vpn-peers-table-wrap">
      <table className={`data-table vpn-peers-table${compact ? ' compact' : ''}`}>
        <thead>
          <tr>
            <th>{t('Cliente / Usuario')}</th>
            <th>{t('IP VPN / Origen')}</th>
            <th>{t('Estado')}</th>
            <th>{t('Tiempo conectado')}</th>
            <th>{t('Tráfico cliente')}</th>
            {showHistoryCol ? <th>{t('Actividad 24h')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {sortedPeers.map((peer) => {
            const points = series.get(peer.id) ?? []
            const hist = histTotals.get(peer.id)
            const hasTraffic = peer.has_traffic || Boolean(hist?.hasData)
            const rxBytes = peer.has_traffic ? peer.rx_bytes : (hist?.rx ?? 0)
            const txBytes = peer.has_traffic ? peer.tx_bytes : (hist?.tx ?? 0)
            const hasLiveRate = (peer.rx_bps ?? 0) > 0 || (peer.tx_bps ?? 0) > 0
            const sessionStart = peer.online ? (peer.connected_since || peer.last_handshake) : undefined

            const state = peer.disabled
              ? { label: t('Deshabilitado'), cls: 'status-down' }
              : peer.online
                ? { label: t('En línea'), cls: 'status-up' }
                : { label: t('Desconectado'), cls: 'status-unknown' }

            return (
              <tr key={peer.id} className={peer.online ? 'vpn-peer-online' : 'vpn-peer-offline'}>
                <td>
                  <div className="vpn-peer-ident">
                    <strong>{peer.user || peer.name || t('sin nombre')}</strong>
                    <div className="vpn-peer-sub">
                      {peer.user && peer.name && peer.name !== peer.user ? <span>{peer.name}</span> : null}
                      {peer.os ? <span className="vpn-peer-os">{peer.os}</span> : null}
                    </div>
                  </div>
                </td>
                <td className="mono">
                  <div>{peer.ip || '—'}</div>
                  {peer.endpoint ? <small className="muted">{peer.endpoint}</small> : null}
                </td>
                <td>
                  <span className={`vpn-state-pill ${state.cls}`}>
                    <span className={`dot ${state.cls}`} />
                    {state.label}
                  </span>
                </td>
                <td>
                  {peer.online ? (
                    <div className="vpn-peer-uptime">
                      <strong className="mono" title={sessionStart ? `${t('Desde')}: ${formatDateTime(sessionStart)}` : undefined}>
                        {formatConnectedDuration(sessionStart)}
                      </strong>
                      {peer.last_handshake ? (
                        <small className="muted" title={formatDateTime(peer.last_handshake)}>
                          {t('visto')} {relativeTime(peer.last_handshake)}
                        </small>
                      ) : null}
                    </div>
                  ) : peer.last_handshake ? (
                    <div className="vpn-peer-uptime">
                      <span className="muted" title={formatDateTime(peer.last_handshake)}>
                        {relativeTime(peer.last_handshake)}
                      </span>
                      <small className="muted">{formatDateTime(peer.last_handshake)}</small>
                    </div>
                  ) : (
                    <span className="muted">{t('sin registro')}</span>
                  )}
                </td>
                <td className="mono">
                  {hasTraffic ? (
                    <div className="vpn-peer-traffic">
                      <div className="vpn-peer-bytes">
                        <span className="rx">↓ {formatBytes(rxBytes)}</span>
                        <span className="tx">↑ {formatBytes(txBytes)}</span>
                      </div>
                      {hasLiveRate ? (
                        <small className="vpn-peer-rate muted">
                          ↓{formatBpsCompact(peer.rx_bps ?? 0)} · ↑{formatBpsCompact(peer.tx_bps ?? 0)}
                        </small>
                      ) : null}
                    </div>
                  ) : (
                    <span className="muted" title={t('Este servidor VPN no expone contadores por cliente')}>
                      {t('Sin datos')}
                    </span>
                  )}
                </td>
                {showHistoryCol ? (
                  <td style={{ minWidth: 120 }}>
                    {points.length > 1 ? (
                      <Sparkline
                        points={points}
                        height={30}
                        ariaLabel={t('Uso de {name}', { name: peer.name })}
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                ) : null}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { Device, VPNService, VPNTrafficResponse } from '../api/types'
import { useT } from '../i18n'
import { kindLabel } from '../pages/settings/vpnProviders'
import { formatBps, formatBpsCompact, formatBytes, relativeTime } from '../utils/format'
import { HardwareSvg } from './HardwareSvg'
import { Icon } from './Icons'
import { MiniHistoryChart, sumMetricSeries, useMetricsHistory3m } from './MiniHistoryChart'
import { PopupCloseButton } from './PopupCloseButton'
import { VpnPeersTable } from './VpnPeers'
import { vpnIconForKind } from '../flow/NetworkNode'
import type { NetworkNodeVpnData } from '../flow/mapUtils'

export interface VpnMapBinding {
  service: VPNService
  device: Device | null
  explicit: boolean
}

function hostOf(raw: string): string {
  try {
    const u = new URL(raw.includes('://') ? raw : `https://${raw}`)
    return u.hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Associates each VPN service with a device on the current map: first by
 * explicit device_id, otherwise by hostname/IP or provider-name heuristic
 * (e.g. a NetBird service automatically highlights `netbird-server`).
 */
export function matchVpnServicesToMapDevices(
  services: VPNService[],
  mapDevices: Device[],
): VpnMapBinding[] {
  const byId = new Map(mapDevices.map((d) => [d.id, d]))
  return services.map((service) => {
    if (service.device_id && byId.has(service.device_id)) {
      return { service, device: byId.get(service.device_id) ?? null, explicit: true }
    }
    if (service.device_id) {
      return { service, device: null, explicit: true }
    }

    const host = hostOf(service.base_url)
    if (host) {
      const byHost = mapDevices.find(
        (d) =>
          (d.primary_ip && d.primary_ip.toLowerCase() === host) ||
          (d.hostname && d.hostname.toLowerCase() === host) ||
          d.name.toLowerCase() === host,
      )
      if (byHost) return { service, device: byHost, explicit: false }
    }

    const findByPattern = (re: RegExp, prefer?: RegExp): Device | null => {
      const hits = mapDevices.filter((d) =>
        re.test(`${d.name} ${d.hostname ?? ''} ${d.vendor ?? ''}`.toLowerCase()),
      )
      if (hits.length === 0) return null
      if (prefer) {
        const preferred = hits.find((d) => prefer.test(d.name.toLowerCase()))
        if (preferred) return preferred
      }
      return hits.length === 1 ? hits[0] : hits[0]
    }

    let matched: Device | null = null
    if (service.kind === 'netbird') {
      matched = findByPattern(/\bnetbird\b/, /server|mgmt|core/)
    } else if (service.kind === 'netloom') {
      matched = findByPattern(/\bnetloom\b/)
    } else if (service.kind === 'opnsense_wg') {
      matched = findByPattern(/\bopnsense\b/)
    } else if (service.kind === 'mikrotik_wg') {
      matched = findByPattern(/\b(mikrotik|routeros)\b.*\b(wg|vpn)\b|\b(wg|vpn)\b.*\b(mikrotik|routeros)\b/)
    }
    return { service, device: matched, explicit: false }
  })
}

export interface VpnKpiCardProps {
  services: VPNService[]
  selectedServiceId?: string | null
  onSelectService?: (serviceId: string) => void
  bandwidthById?: Map<string, { rxBps: number; txBps: number; hasBandwidth: boolean }>
  onOpenModal: (serviceId?: string) => void
  className?: string
}

/**
 * Sleek live VPN KPI card styled identically to WanKpiCard with VPN purple
 * accent colors. Supports ‹ › cycling when multiple VPN services are configured
 * and opens the live VPN modal on click.
 */
export function VpnKpiCard({
  services,
  selectedServiceId,
  onSelectService,
  bandwidthById,
  onOpenModal,
  className = '',
}: VpnKpiCardProps) {
  const t = useT()
  const [localId, setLocalId] = useState<string | null>(null)
  const effectiveId = selectedServiceId ?? localId

  const activeIdx = useMemo(() => {
    if (services.length === 0) return -1
    const idx = services.findIndex((s) => s.id === effectiveId)
    return idx >= 0 ? idx : 0
  }, [services, effectiveId])

  const active = activeIdx >= 0 ? services[activeIdx] : null

  const cycle = (delta: number) => {
    if (services.length < 2) return
    const nextIdx = (activeIdx + delta + services.length) % services.length
    const nextId = services[nextIdx].id
    setLocalId(nextId)
    onSelectService?.(nextId)
  }

  const rate = active ? bandwidthById?.get(active.id) : undefined
  const isError = active?.last_status === 'error'
  const anyError = services.some((s) => s.last_status === 'error')
  const iconKind = active ? vpnIconForKind(active.kind) : 'vpn'

  return (
    <div
      className={`map-kpi-card kpi-live kpi-vpn${isError || anyError ? ' is-error' : ''}${className ? ` ${className}` : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpenModal(active?.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenModal(active?.id)
        }
      }}
      title={
        active
          ? `${active.name} (${kindLabel(active.kind)}) — ${active.peers_online}/${active.peers_total} ${t('en línea')} · ${t('Clic para ver conexiones VPN en vivo')}`
          : t('Configurar servicio VPN (NetBird, NetLoom, WireGuard)')
      }
      aria-label={t('Monitor VPN en tiempo real')}
    >
      <div className="kpi-live-head">
        <span className="kpi-live-title">
          <i className={`dot ${isError ? 'status-down' : active ? 'status-vpn' : 'status-unknown'}`} />
          <span className="kpi-live-kicker">VPN</span>
          {active ? <span className="kpi-live-name truncate">{active.name}</span> : null}
        </span>

        <span className="kpi-live-controls">
          {services.length > 1 ? (
            <span className="kpi-cycle-group" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="kpi-cycle-btn"
                aria-label={t('VPN anterior')}
                title={t('VPN anterior')}
                onClick={() => cycle(-1)}
              >
                ‹
              </button>
              <span className="kpi-cycle-pos mono">
                {activeIdx + 1}/{services.length}
              </span>
              <button
                type="button"
                className="kpi-cycle-btn"
                aria-label={t('Siguiente VPN')}
                title={t('Siguiente VPN')}
                onClick={() => cycle(1)}
              >
                ›
              </button>
            </span>
          ) : active ? (
            <span className="kpi-vpn-badge">{kindLabel(active.kind)}</span>
          ) : null}
        </span>
      </div>

      {active ? (
        <>
          <div className="kpi-live-value kpi-vpn-value mono">
            <span className="vpn-online-num">
              {active.peers_online}
              <small>/{active.peers_total}</small>
            </span>
            <span className="vpn-online-lbl">{t('en línea')}</span>
            {rate?.hasBandwidth ? (
              <span className="vpn-bw-inline">
                <span className="rx">↓{formatBpsCompact(rate.rxBps)}</span>
                <span className="tx">↑{formatBpsCompact(rate.txBps)}</span>
              </span>
            ) : null}
          </div>
          <div className="kpi-live-foot">
            <span className="kpi-live-meta truncate">
              <span className="kpi-vpn-mini-icon" aria-hidden="true">
                <HardwareSvg kind={iconKind} width={16} height={14} />
              </span>
              {services.length > 1 ? kindLabel(active.kind) : active.last_status === 'ok' ? t('Conectado') : t('Con error')}
              {!rate?.hasBandwidth && active.capabilities?.per_user_traffic
                ? ` · ↓${formatBytes(active.rx_bytes)}`
                : ''}
            </span>
            <span className="kpi-vpn-status-pill">
              {active.last_checked_at ? relativeTime(active.last_checked_at) : t('en vivo')}
            </span>
          </div>
        </>
      ) : (
        <div className="kpi-live-empty">
          <strong>{t('Sin VPN')}</strong>
          <small>+ {t('Conectar NetBird / WireGuard')}</small>
        </div>
      )}
    </div>
  )
}

/** Returns a safe http(s) web admin URL for a VPN service (e.g. NetBird dashboard, OPNsense UI). */
export function vpnWebAdminUrl(service: VPNService): string | null {
  const raw = (service.base_url || '').trim()
  if (!raw) return null
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    // Strip trailing /api or /rest suffixes to land on the web admin UI root.
    const cleanPath = parsed.pathname.replace(/\/(api|rest)(\/.*)?$/i, '')
    return `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`
  } catch {
    return null
  }
}

interface Props {
  bindings: VpnMapBinding[]
  bandwidthById?: Map<string, { rxBps: number; txBps: number; hasBandwidth: boolean }>
  mapDevices?: Device[]
  canWrite?: boolean
  onClose: () => void
  onFocusDevice?: (deviceId: string) => void
  onReloadVpns: () => Promise<void>
}

/**
 * Wide live VPN modal showing every connected VPN service, online/total users,
 * live RX/TX bandwidth, per-client traffic & session duration, direct link to
 * the VPN web admin (to create/edit users), and gear link to VPN settings.
 */
export function MapVpnDrawer({
  bindings,
  bandwidthById,
  onClose,
  onReloadVpns,
}: Props) {
  const t = useT()
  const [onlineOnly, setOnlineOnly] = useState(true)
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [trafficById, setTrafficById] = useState<Record<string, VPNTrafficResponse>>({})

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Load 24h per-client traffic history for each displayed VPN service.
  const serviceIdsKey = bindings.map((b) => b.service.id).join(',')
  useEffect(() => {
    if (!serviceIdsKey) return
    let active = true
    const ids = serviceIdsKey.split(',').filter(Boolean)
    Promise.all(
      ids.map((id) =>
        api
          .vpnServiceTraffic(id, 24)
          .then((res) => [id, res] as const)
          .catch(() => null),
      ),
    ).then((results) => {
      if (!active) return
      const next: Record<string, VPNTrafficResponse> = {}
      for (const item of results) {
        if (item) next[item[0]] = item[1]
      }
      setTrafficById(next)
    })
    return () => {
      active = false
    }
  }, [serviceIdsKey])

  const totalOnline = bindings.reduce((sum, b) => sum + b.service.peers_online, 0)
  const totalPeers = bindings.reduce((sum, b) => sum + b.service.peers_total, 0)
  const totalRxBytes = bindings.reduce((sum, b) => sum + (b.service.rx_bytes || 0), 0)
  const totalTxBytes = bindings.reduce((sum, b) => sum + (b.service.tx_bytes || 0), 0)
  let totalRxBps = 0
  let totalTxBps = 0
  let hasTotalBw = false
  for (const { service } of bindings) {
    const rate = bandwidthById?.get(service.id)
    if (rate?.hasBandwidth) {
      totalRxBps += rate.rxBps
      totalTxBps += rate.txBps
      hasTotalBw = true
    }
  }

  const primaryAdminUrl = useMemo(() => {
    for (const { service } of bindings) {
      const url = vpnWebAdminUrl(service)
      if (url) return url
    }
    return null
  }, [bindings])

  async function refreshService(serviceID: string) {
    setBusyId(serviceID)
    setError('')
    try {
      const report = await api.refreshVPNService(serviceID)
      if (!report.ok) setError(report.hint || report.error || t('No se pudo actualizar el servicio VPN'))
      await onReloadVpns()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo actualizar el servicio VPN'))
    } finally {
      setBusyId(null)
    }
  }

  const q = query.trim().toLowerCase()

  return (
    <div
      className="inspector-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside
        className="inspector map-vpn-drawer map-vpn-wide"
        role="dialog"
        aria-modal="true"
        aria-label={t('VPNs en vivo')}
      >
        <div className="inspector-head">
          <div className="inspector-title">
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <i className="dot status-vpn" aria-hidden="true" />
              <h2>{t('VPNs en vivo')}</h2>
              <span className="badge mono">
                {totalOnline}/{totalPeers} {t('en línea')}
              </span>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              {t('{n} servicios conectados', { n: bindings.length })}
            </span>
          </div>
          <div className="inspector-head-actions">
            {primaryAdminUrl && bindings.length === 1 ? (
              <a
                className="button ghost small"
                href={primaryAdminUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={t('Abrir administrador web de la VPN para crear o editar usuarios')}
              >
                <Icon name="external" size={14} /> {t('Administrar VPN')}
              </a>
            ) : null}
            <Link
              className="icon-button"
              to="/settings?section=vpns"
              onClick={onClose}
              title={t('Configurar servicios VPN')}
              aria-label={t('Configurar servicios VPN')}
            >
              <Icon name="settings" size={16} />
            </Link>
            <PopupCloseButton onClick={onClose} />
          </div>
        </div>

        <div className="inspector-body stack">
          <div className="summary-metrics map-vpn-kpis-wide">
            <div>
              <span>{t('Conexiones en línea')}</span>
              <strong className="mono">{totalOnline}</strong>
              <small className="muted">{t('de {n} totales', { n: totalPeers })}</small>
            </div>
            <div>
              <span>{t('Ancho de banda ↓')}</span>
              <strong className="mono" style={{ color: '#46cfa4' }}>
                {hasTotalBw ? formatBps(totalRxBps) : '—'}
              </strong>
              <small className="muted">{t('en vivo')}</small>
            </div>
            <div>
              <span>{t('Ancho de banda ↑')}</span>
              <strong className="mono" style={{ color: '#63aff7' }}>
                {hasTotalBw ? formatBps(totalTxBps) : '—'}
              </strong>
              <small className="muted">{t('en vivo')}</small>
            </div>
            <div>
              <span>{t('Tráfico acumulado')}</span>
              <strong className="mono">
                {totalRxBytes + totalTxBytes > 0 ? formatBytes(totalRxBytes + totalTxBytes) : '—'}
              </strong>
              <small className="muted">
                {totalRxBytes + totalTxBytes > 0
                  ? `↓${formatBytes(totalRxBytes)} · ↑${formatBytes(totalTxBytes)}`
                  : t('sin contadores')}
              </small>
            </div>
          </div>

          <div className="map-vpn-bar">
            <div className="segmented" role="group">
              <button
                type="button"
                className={onlineOnly ? 'active' : ''}
                onClick={() => setOnlineOnly(true)}
              >
                {t('Solo en línea')} ({totalOnline})
              </button>
              <button
                type="button"
                className={!onlineOnly ? 'active' : ''}
                onClick={() => setOnlineOnly(false)}
              >
                {t('Todos')} ({totalPeers})
              </button>
            </div>

            <div className="map-vpn-search">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Filtrar usuario, equipo, IP o SO…')}
                aria-label={t('Filtrar clientes VPN')}
              />
            </div>
          </div>

          {error ? <div className="form-error">{error}</div> : null}

          {bindings.map(({ service }) => {
            const basePeers = onlineOnly
              ? (service.peers ?? []).filter((p) => p.online)
              : (service.peers ?? [])
            const peers = q
              ? basePeers.filter((p) =>
                  `${p.user ?? ''} ${p.name ?? ''} ${p.ip ?? ''} ${p.endpoint ?? ''} ${p.os ?? ''}`
                    .toLowerCase()
                    .includes(q),
                )
              : basePeers
            const adminUrl = vpnWebAdminUrl(service)
            const iconKind = vpnIconForKind(service.kind)
            const rate = bandwidthById?.get(service.id)

            return (
              <section key={service.id} className="mk-card vpn-service-card">
                <div className="mk-card-head">
                  <div className="vpn-service-head-left">
                    <span className="vpn-service-icon" aria-hidden="true">
                      <HardwareSvg kind={iconKind} width={28} height={24} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <h3>{service.name}</h3>
                        <span className="kpi-vpn-badge">{kindLabel(service.kind)}</span>
                        <span
                          className={`dot ${service.last_status === 'ok' ? 'status-up' : service.last_status === 'error' ? 'status-down' : 'status-unknown'}`}
                        />
                        <span className="mono" style={{ fontSize: 12 }}>
                          {service.peers_online}/{service.peers_total}
                        </span>
                        {rate?.hasBandwidth ? (
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            · <b style={{ color: '#46cfa4' }}>↓{formatBpsCompact(rate.rxBps)}</b>{' '}
                            <b style={{ color: '#63aff7' }}>↑{formatBpsCompact(rate.txBps)}</b>
                          </span>
                        ) : null}
                      </div>
                      <small className="muted">
                        {service.base_url} ·{' '}
                        {service.last_checked_at ? relativeTime(service.last_checked_at) : t('sin sondeo')}
                      </small>
                    </div>
                  </div>
                  <div className="action-row">
                    {adminUrl ? (
                      <a
                        className="button ghost tiny"
                        href={adminUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t('Abrir panel web para crear o editar usuarios VPN')}
                      >
                        <Icon name="external" size={13} /> {t('Panel web')}
                      </a>
                    ) : null}
                    <button
                      type="button"
                      className="button ghost tiny"
                      disabled={busyId === service.id}
                      onClick={() => void refreshService(service.id)}
                    >
                      <Icon name="refresh" size={13} />{' '}
                      {busyId === service.id ? t('Actualizando…') : t('Actualizar')}
                    </button>
                  </div>
                </div>

                {service.last_status === 'error' && service.last_error ? (
                  <div className="form-error">{service.last_error}</div>
                ) : null}

                {peers.length === 0 ? (
                  <p className="hint" style={{ margin: '6px 0 0' }}>
                    {q
                      ? t('Ningún cliente coincide con "{q}".', { q: query })
                      : onlineOnly
                        ? t('No hay usuarios conectados en este momento.')
                        : t('Todavía no hay usuarios registrados en este servicio.')}
                  </p>
                ) : (
                  <VpnPeersTable peers={peers} history={trafficById[service.id]} />
                )}
              </section>
            )
          })}
        </div>
      </aside>
    </div>
  )
}

interface VpnHoverCardProps {
  vpn: NetworkNodeVpnData
  gatewayDeviceIds?: string[]
  x: number
  y: number
  onClose?: () => void
}

/**
 * Floating tooltip card shown on hover over a VPN exit NetworkNode on the map:
 * displays the active provider icon (NetBird / NetLoom / WireGuard), online
 * connections counter, 3-minute bandwidth chart and currently connected peers.
 */
export function VpnNetworkHoverCard({ vpn, gatewayDeviceIds, x, y, onClose }: VpnHoverCardProps) {
  const t = useT()
  const { primary, services, online, total, hasError, rxBytes, txBytes, hasTraffic, rxBps, txBps, hasBandwidth } = vpn
  const iconKind = vpnIconForKind(primary.kind)
  const onlinePeers = services.flatMap((s) => (s.peers ?? []).filter((p) => p.online))

  const historyTargets = useMemo(
    () => (gatewayDeviceIds ?? []).map((deviceId) => ({ deviceId })),
    [gatewayDeviceIds],
  )
  const { series: historySeries, loading: historyLoading } = useMetricsHistory3m(historyTargets)
  const historyLines = useMemo(() => {
    const rxPts = sumMetricSeries(historySeries, 'rx_bps')
    const txPts = sumMetricSeries(historySeries, 'tx_bps')
    return [
      ...(rxPts.length >= 2 ? [{ label: '↓ RX', color: '#46cfa4', points: rxPts }] : []),
      ...(txPts.length >= 2 ? [{ label: '↑ TX', color: '#63aff7', points: txPts }] : []),
    ]
  }, [historySeries])

  const cardWidth = 316
  const estHeight = 295 + Math.min(onlinePeers.length, 6) * 20
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800

  let left = x + 18
  if (left + cardWidth + 12 > vw) left = Math.max(12, x - cardWidth - 18)
  let top = y - 16
  if (top + estHeight + 12 > vh) top = Math.max(12, vh - estHeight - 14)
  if (top < 12) top = 12

  return (
    <div
      className={`device-hover-card status-border-${hasError ? 'down' : primary.last_status === 'ok' ? 'up' : 'unknown'}`}
      style={{ left, top, width: cardWidth }}
      role="tooltip"
    >
      <div className="dhc-head">
        <span className={`dhc-hw-badge status-${hasError ? 'down' : 'up'}`}>
          <HardwareSvg kind={iconKind} width={44} height={24} />
        </span>
        <div className="dhc-title">
          <strong>{primary.name}</strong>
          <span className="dhc-sub">
            {kindLabel(primary.kind)}
            {services.length > 1 ? ` · +${services.length - 1} ${t('servicios')}` : ''}
          </span>
        </div>
        <span className={`dhc-status-pill status-${hasError ? 'down' : 'up'}`}>
          <span className={`dot status-${hasError ? 'down' : 'up'}`} />
          {online}/{total}
        </span>
        {onClose ? <PopupCloseButton size="sm" onClick={onClose} /> : null}
      </div>

      <div className="dhc-kv-grid">
        <div>
          <span>{t('Conexiones en línea')}</span>
          <b className="mono">
            {online} / {total}
          </b>
        </div>
        <div>
          <span>{t('Último sondeo')}</span>
          <b className="mono">{primary.last_checked_at ? relativeTime(primary.last_checked_at) : '—'}</b>
        </div>
        {hasBandwidth ? (
          <>
            <div>
              <span>{t('↓ Bajada')}</span>
              <b className="mono">{formatBps(rxBps)}</b>
            </div>
            <div>
              <span>{t('↑ Subida')}</span>
              <b className="mono">{formatBps(txBps)}</b>
            </div>
          </>
        ) : hasTraffic ? (
          <>
            <div>
              <span>{t('↓ Recibido')}</span>
              <b className="mono">{formatBytes(rxBytes)}</b>
            </div>
            <div>
              <span>{t('↑ Enviado')}</span>
              <b className="mono">{formatBytes(txBytes)}</b>
            </div>
          </>
        ) : null}
      </div>

      <div className="dhc-section">
        <MiniHistoryChart
          title={t('Ancho de banda · 3m')}
          lines={historyLines}
          formatValue={formatBps}
          loading={historyLoading}
        />
      </div>

      <div className="dhc-section">
        <div className="dhc-section-head">
          <span>{t('Usuarios conectados')}</span>
          <span className={`dhc-vpn-summary${hasError ? ' is-bad' : ''}`}>
            {t('{o}/{n} en línea', { o: online, n: total })}
          </span>
        </div>
        {onlinePeers.length === 0 ? (
          <div className="dhc-more">{t('No hay usuarios conectados en este momento.')}</div>
        ) : (
          <div className="dhc-services">
            {onlinePeers.slice(0, 6).map((peer) => (
              <div key={peer.id} className="dhc-vpn-peer" style={{ paddingLeft: 0 }}>
                <span className="dot status-up" />
                <span className="dhc-srv-name">{peer.name || peer.user || peer.ip}</span>
                <span className="dhc-srv-val mono">{peer.ip || ''}</span>
              </div>
            ))}
            {onlinePeers.length > 6 ? (
              <div className="dhc-more">
                +{onlinePeers.length - 6} {t('usuarios en línea más')}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="dhc-more" style={{ marginTop: 6 }}>
        {t('Clic para ver todos los usuarios VPN')}
      </div>
    </div>
  )
}

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type {
  Dashboard,
  InternetProbeSample,
  MapElement,
  MapSummary,
  MapView,
  TopTrafficEntry,
  VPNService,
  WanLiveSample,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SeverityBadge } from '../components/Indicators'
import { MapVpnDrawer, VpnKpiCard, matchVpnServicesToMapDevices } from '../components/MapVpnDrawer'
import { MapWanWidget, WanKpiCard } from '../components/MapWanWidget'
import { SlaReportModal } from '../components/SlaReportModal'
import { formatConnectedDuration } from '../components/VpnPeers'
import { useT } from '../i18n'
import { kindLabel } from './settings/vpnProviders'
import {
  clamp,
  formatBpsCompact,
  formatBytes,
  formatNumber,
  relativeTime,
  securityKindLabel,
  severityLabel,
  statusLabel,
  utilizationColor,
} from '../utils/format'
import { computeVpnBandwidthFromView, extractMapWansFromView } from '../utils/wanHelpers'

const DASH_CACHE_KEY = 'monitorloom.dashboard.cache.v1'

interface DashCacheSnapshot {
  data: Dashboard | null
  vpns: VPNService[]
  maps: MapSummary[]
  primaryMap: MapView | null
}

let memoryDashCache: DashCacheSnapshot | null = null

function readInitialDashCache(): DashCacheSnapshot {
  if (memoryDashCache) return memoryDashCache
  try {
    const raw = sessionStorage.getItem(DASH_CACHE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DashCacheSnapshot>
      return {
        data: parsed.data ?? null,
        vpns: Array.isArray(parsed.vpns) ? parsed.vpns : [],
        maps: Array.isArray(parsed.maps) ? parsed.maps : [],
        primaryMap: null,
      }
    }
  } catch {
    // Ignore storage parse errors
  }
  return { data: null, vpns: [], maps: [], primaryMap: null }
}

function persistDashCache(patch: Partial<DashCacheSnapshot>) {
  const base = memoryDashCache ?? readInitialDashCache()
  memoryDashCache = { ...base, ...patch }
  try {
    sessionStorage.setItem(
      DASH_CACHE_KEY,
      JSON.stringify({
        data: memoryDashCache.data,
        vpns: memoryDashCache.vpns,
        maps: memoryDashCache.maps,
      }),
    )
  } catch {
    // Ignore quota errors
  }
}

export function DashboardPage() {
  const { canWrite } = useAuth()
  const navigate = useNavigate()
  const initialCache = useMemo(() => readInitialDashCache(), [])
  const [data, setData] = useState<Dashboard | null>(initialCache.data)
  const [vpns, setVpns] = useState<VPNService[]>(initialCache.vpns)
  const [maps, setMaps] = useState<MapSummary[]>(initialCache.maps)
  const [primaryMap, setPrimaryMap] = useState<MapView | null>(initialCache.primaryMap)
  const [wanLiveByIface, setWanLiveByIface] = useState<Record<string, WanLiveSample>>({})
  const [internetProbe, setInternetProbe] = useState<InternetProbeSample | null>(null)
  const [wanLiveTick, setWanLiveTick] = useState(0)
  const [selectedWanId, setSelectedWanId] = useState<string | null>(null)
  const [wanModalOpen, setWanModalOpen] = useState(false)
  const [wanModalAdd, setWanModalAdd] = useState(false)
  const [selectedVpnId, setSelectedVpnId] = useState<string | null>(null)
  const [vpnModalOpen, setVpnModalOpen] = useState(false)
  const [slaReportOpen, setSlaReportOpen] = useState(false)
  const [vpnTopOnlineOnly, setVpnTopOnlineOnly] = useState(true)
  const [healthTab, setHealthTab] = useState<'problems' | 'latency'>('problems')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!initialCache.data)
  const t = useT()

  const loadVpns = useCallback(async () => {
    try {
      const response = await api.vpnServices()
      const items = response.items ?? []
      setVpns(items)
      persistDashCache({ vpns: items })
    } catch {
      // Do not break dashboard when role cannot read VPNs.
    }
  }, [])

  const loadPrimaryMap = useCallback(async () => {
    try {
      const { items } = await api.maps()
      const list = items ?? []
      setMaps(list)
      persistDashCache({ maps: list })
      if (list.length === 0) {
        setPrimaryMap(null)
        persistDashCache({ primaryMap: null })
        return
      }
      const roots = list.filter((m) => !m.parent_map_id)
      const candidates = roots.length > 0 ? roots : list
      const best = [...candidates].sort((a, b) => (b.device_count ?? 0) - (a.device_count ?? 0))[0]
      if (!best) return
      const view = await api.map(best.id)
      setPrimaryMap(view)
      persistDashCache({ primaryMap: view })
    } catch {
      // Keep dashboard usable even if map fetch fails.
    }
  }, [])

  const load = useCallback(async () => {
    // Launch VPN & map fetches immediately in parallel with dashboard summary.
    void loadVpns()
    void loadPrimaryMap()
    try {
      const fresh = await api.dashboard()
      setData(fresh)
      persistDashCache({ data: fresh })
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el dashboard'))
    } finally {
      setLoading(false)
    }
  }, [loadPrimaryMap, loadVpns, t])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 15000)
    return () => window.clearInterval(timer)
  }, [load])

  const wanList = useMemo(
    () => extractMapWansFromView(primaryMap, wanLiveByIface),
    [primaryMap, wanLiveByIface],
  )

  const vpnBandwidthById = useMemo(
    () => computeVpnBandwidthFromView(vpns, primaryMap, wanLiveByIface),
    [vpns, primaryMap, wanLiveByIface],
  )

  const mapDevices = useMemo(
    () =>
      (primaryMap?.elements ?? [])
        .filter((e): e is MapElement & { device: NonNullable<MapElement['device']> } => e.kind === 'device' && Boolean(e.device))
        .map((e) => e.device),
    [primaryMap],
  )

  const routerElements = useMemo(
    () =>
      (primaryMap?.elements ?? [])
        .filter((e): e is MapElement & { device: NonNullable<MapElement['device']> } => e.kind === 'device' && Boolean(e.device))
        .map((element) => ({ element, device: element.device })),
    [primaryMap],
  )

  const vpnBindings = useMemo(
    () => matchVpnServicesToMapDevices(vpns, mapDevices),
    [vpns, mapDevices],
  )

  // Real-time 1-second SNMP polling for WAN, VPN gateway, and top LAN map interfaces.
  const pollIfaceIdsKey = useMemo(() => {
    const ids = new Set<string>()
    for (const w of wanList) {
      if (w.interfaceId) ids.add(w.interfaceId)
    }
    if (primaryMap) {
      for (const link of primaryMap.links) {
        if (link.source_interface_id) ids.add(link.source_interface_id)
        if (link.target_interface_id) ids.add(link.target_interface_id)
        if (ids.size >= 32) break
      }
    }
    return Array.from(ids).sort().join(',')
  }, [primaryMap, wanList])

  useEffect(() => {
    const mapId = primaryMap?.map.id
    if (!mapId || !pollIfaceIdsKey) return
    const ifaceIds = pollIfaceIdsKey.split(',').filter(Boolean)
    if (ifaceIds.length === 0) return

    let cancelled = false
    let timerId: number | null = null

    const schedule = (delayMs: number) => {
      if (cancelled) return
      timerId = window.setTimeout(() => {
        void pollOnce()
      }, delayMs)
    }

    const pollOnce = async () => {
      if (cancelled) return
      if (document.hidden) {
        schedule(1000)
        return
      }
      const started = performance.now()
      try {
        const res = await api.mapLinksLive(mapId, ifaceIds)
        if (!cancelled) {
          if (res.internet_probe) setInternetProbe(res.internet_probe)
          if (Array.isArray(res.items) && res.items.length > 0) {
            setWanLiveByIface((prev) => {
              const next = { ...prev }
              let changed = false
              for (const item of res.items) {
                if (!item.interface_id) continue
                if (item.has_rate || item.status === 'up' || item.status === 'down') {
                  next[item.interface_id] = item
                  changed = true
                }
              }
              return changed ? next : prev
            })
            setWanLiveTick((n) => n + 1)
          }
        }
      } catch {
        // Retry next second.
      }
      const elapsed = performance.now() - started
      schedule(Math.max(200, 1000 - elapsed))
    }

    const onVisibility = () => {
      if (!document.hidden && !cancelled) {
        if (timerId !== null) window.clearTimeout(timerId)
        void pollOnce()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    void pollOnce()

    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [primaryMap?.map.id, pollIfaceIdsKey])

  // Merge live 1s SNMP readings into the Top 10 LAN traffic list so rates tick live.
  const topLan = useMemo<TopTrafficEntry[]>(() => {
    const base = data?.top_lan_traffic ?? []
    const merged = base.map((entry) => {
      const live = entry.interface_id ? wanLiveByIface[entry.interface_id] : undefined
      if (!live?.has_rate) return entry
      const rx = Math.max(0, live.rx_bps)
      const tx = Math.max(0, live.tx_bps)
      const cap = entry.speed_bps > 0 ? entry.speed_bps : 1_000_000_000
      return {
        ...entry,
        rx_bps: rx,
        tx_bps: tx,
        total_bps: rx + tx,
        utilization: Math.min(100, (Math.max(rx, tx) / cap) * 100),
        recorded_at: live.sampled_at || entry.recorded_at,
      }
    })
    return merged.sort((a, b) => b.total_bps - a.total_bps).slice(0, 10)
  }, [data?.top_lan_traffic, wanLiveByIface])

  const topVpnPeers = useMemo(() => {
    const all = data?.top_vpn_traffic ?? []
    const filtered = vpnTopOnlineOnly ? all.filter((p) => p.online) : all
    return filtered.slice(0, 10)
  }, [data?.top_vpn_traffic, vpnTopOnlineOnly])

  const totalVpnBw = useMemo(() => {
    let rx = 0
    let tx = 0
    let has = false
    for (const rate of vpnBandwidthById.values()) {
      if (rate.hasBandwidth) {
        rx += rate.rxBps
        tx += rate.txBps
        has = true
      }
    }
    return { rx, tx, has }
  }, [vpnBandwidthById])

  const statusOrder = ['up', 'degraded', 'down', 'maintenance', 'unknown']
  const security = data?.security
  const upCount = data?.devices_by_status.up ?? 0
  const downCount = data?.devices_by_status.down ?? 0
  const degradedCount = data?.devices_by_status.degraded ?? 0
  const totalDevs = data?.devices_total ?? 0
  const healthPct = totalDevs > 0 ? Math.round((upCount / totalDevs) * 100) : 100
  const healthTone = downCount > 0 ? 'down' : degradedCount > 0 ? 'degraded' : 'up'
  const problems = data?.problem_devices ?? []
  const topLatency = data?.top_latency_devices ?? []

  const maxLanBps = Math.max(1, ...topLan.map((e) => e.total_bps))
  const maxVpnBytes = Math.max(1, ...topVpnPeers.map((e) => e.total_bytes))
  const anyVpnPeerBytes = topVpnPeers.some((p) => p.has_traffic && p.total_bytes > 0)

  return (
    <div className="stack dash-stack">
      <PageHeader
        title={t('Centro de Comando')}
        subtitle={
          data
            ? t('Vista ejecutiva en tiempo real: conectividad WAN/VPN, Top 10 de tráfico, salud operativa y seguridad.')
            : t('Cargando estado operativo de la red…')
        }
        actions={
          <div className="action-row">
            {data ? (
              <span className={`dash-health-pill status-${healthTone}`}>
                <i className={`dot status-${healthTone}`} />
                {t('Salud')}: <strong className="mono">{healthPct}%</strong>
              </span>
            ) : null}
            {primaryMap ? (
              <Link className="button primary small" to={`/maps/${primaryMap.map.id}`}>
                <Icon name="maps" size={14} /> {primaryMap.map.name}
              </Link>
            ) : null}
            <Link className="button ghost small" to="/kiosk" title={t('Abrir Modo TV / Kiosco NOC')}>
              <Icon name="tv" size={14} /> {t('Modo TV')}
            </Link>
            <button className="button ghost small" type="button" onClick={() => setSlaReportOpen(true)}>
              <Icon name="events" size={14} /> {t('Reporte SLA')}
            </button>
            <button className="button ghost small" onClick={() => void load()}>
              <Icon name="refresh" size={14} /> {t('Actualizar')}
            </button>
          </div>
        }
      />

      {error ? <div className="form-error">{error}</div> : null}
      {loading && !data ? (
        <div className="stack" aria-busy="true" aria-label={t('Cargando resumen…')}>
          <div className="dash-kpi-grid">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="dash-skeleton-card" />
            ))}
          </div>
          <div className="dash-two-col">
            <div className="dash-skeleton-panel" />
            <div className="dash-skeleton-panel" />
          </div>
        </div>
      ) : null}

      {data ? (
        <>
          {/* Row 1: Unified 6-Card WAN & VPN Live (left) + Health KPIs (right) */}
          <div className="dash-kpi-grid">
            <WanKpiCard
              wans={wanList}
              selectedWanId={selectedWanId}
              onSelectWan={setSelectedWanId}
              onOpenModal={(linkId) => {
                if (!primaryMap) {
                  navigate('/maps')
                  return
                }
                if (linkId) setSelectedWanId(linkId)
                setWanModalAdd(false)
                setWanModalOpen(true)
              }}
              onAddWan={
                canWrite && primaryMap && routerElements.length > 0
                  ? () => {
                      setWanModalAdd(true)
                      setWanModalOpen(true)
                    }
                  : undefined
              }
              canWrite={canWrite && Boolean(primaryMap)}
              liveTick={wanLiveTick}
              internetProbe={internetProbe}
              className="dashboard-kpi-live"
            />

            <VpnKpiCard
              services={vpns}
              selectedServiceId={selectedVpnId}
              onSelectService={setSelectedVpnId}
              bandwidthById={vpnBandwidthById}
              onOpenModal={(serviceId) => {
                if (serviceId) setSelectedVpnId(serviceId)
                if (vpns.length === 0) {
                  navigate('/settings?section=vpns&new=netbird')
                  return
                }
                setVpnModalOpen(true)
              }}
              className="dashboard-kpi-live"
            />

            <Link to="/devices" className="metric-card metric-card-link">
              <div className="metric-icon tone-ok">
                <Icon name="devices" size={19} />
              </div>
              <div>
                <span>{t('Disponibilidad')}</span>
                <strong className="mono">
                  {upCount}/{totalDevs}
                </strong>
                <small>{t('{pct}% equipos operativos', { pct: healthPct })}</small>
              </div>
            </Link>

            <Link to="/devices" className={`metric-card metric-card-link${downCount > 0 ? ' tone-danger' : degradedCount > 0 ? ' tone-warning' : ''}`}>
              <div className="metric-icon">
                <Icon name="alert" size={19} />
              </div>
              <div>
                <span>{t('Incidentes')}</span>
                <strong className="mono">{downCount}</strong>
                <small>
                  {degradedCount > 0
                    ? t('{n} degradados por revisar', { n: degradedCount })
                    : downCount > 0
                      ? t('equipos caídos ahora')
                      : t('Sin equipos caídos')}
                </small>
              </div>
            </Link>

            <Link to="/services" className="metric-card metric-card-link">
              <div className="metric-icon">
                <Icon name="services" size={19} />
              </div>
              <div>
                <span>{t('Servicios y Agentes')}</span>
                <strong className="mono">{formatNumber(data.monitors)}</strong>
                <small>
                  {t('Agentes: {o}/{n} en línea', { o: data.agents_online, n: data.agents_total })}
                </small>
              </div>
            </Link>

            <Link to="/security" className="metric-card metric-card-link tone-security">
              <div className="metric-icon">
                <Icon name="security" size={19} />
              </div>
              <div>
                <span>{t('Seguridad 24 h')}</span>
                <strong className="mono">{formatNumber(security?.total_24h ?? 0)}</strong>
                <small>
                  {t('{n} incidentes abiertos', { n: security?.open_incidents ?? 0 })}
                </small>
              </div>
            </Link>
          </div>

          {/* Pending discovery approval alert bar (only shown when actionable) */}
          {data.pending_approval > 0 ? (
            <div className="dash-notice-bar">
              <span>
                <Icon name="check" size={15} />{' '}
                <strong>{t('{n} equipos descubiertos pendientes de aprobación', { n: data.pending_approval })}</strong>
              </span>
              <Link className="button ghost tiny" to="/discovery">
                {t('Revisar inventario')} ↗
              </Link>
            </div>
          ) : null}

          {/* Row 2: Top 10 LAN Traffic + Top 10 VPN Traffic */}
          <div className="dash-two-col">
            <section className="panel dash-top10-panel">
              <div className="panel-head">
                <div>
                  <h2>{t('Top 10 Tráfico LAN')}</h2>
                  <small className="muted">
                    {t('Interfaces y equipos con mayor consumo en vivo (↓ RX / ↑ TX)')}
                  </small>
                </div>
                <Link className="text-link" to={primaryMap ? `/maps/${primaryMap.map.id}` : '/devices'}>
                  {t('Ver topología')} ↗
                </Link>
              </div>

              {topLan.length === 0 ? (
                <EmptyState title={t('Sin tráfico LAN medido')}>
                  {t('Cuando el poller SNMP recolecte muestras de interfaces aparecerá aquí el ranking en vivo.')}
                </EmptyState>
              ) : (
                <div className="top10-list">
                  {topLan.map((entry, idx) => {
                    const rxPct = clamp((entry.rx_bps / maxLanBps) * 100, 0, 100)
                    const txPct = clamp((entry.tx_bps / maxLanBps) * 100, 0, 100 - rxPct)
                    const uColor = utilizationColor(entry.utilization)
                    return (
                      <Link
                        key={`${entry.device_id}|${entry.interface_id || entry.interface_name}`}
                        to="/devices"
                        className="top10-row"
                        title={`${entry.device_name} (${entry.device_ip || '—'}) · ${entry.interface_name} · ${t('Actualizado')} ${relativeTime(entry.recorded_at)}`}
                      >
                        <span className={`top10-rank${idx < 3 ? ' is-top' : ''}`}>{idx + 1}</span>
                        <div className="top10-main">
                          <div className="top10-head-line">
                            <strong className="truncate">{entry.device_name}</strong>
                            <span className="top10-iface-pill mono">{entry.interface_name}</span>
                            {entry.device_ip ? <span className="top10-ip mono muted">{entry.device_ip}</span> : null}
                          </div>
                          <div className="top10-bar-track" aria-hidden="true">
                            <div className="top10-bar-rx" style={{ width: `${Math.max(1.5, rxPct)}%` }} />
                            <div className="top10-bar-tx" style={{ width: `${Math.max(entry.tx_bps > 0 ? 1 : 0, txPct)}%` }} />
                          </div>
                        </div>
                        <div className="top10-metrics mono">
                          <span className="rx">↓ {formatBpsCompact(entry.rx_bps)}</span>
                          <span className="tx">↑ {formatBpsCompact(entry.tx_bps)}</span>
                          <small style={{ color: uColor }}>{entry.utilization.toFixed(1)}%</small>
                        </div>
                      </Link>
                    )
                  })}
                </div>
              )}
            </section>

            <section className="panel dash-top10-panel is-vpn">
              <div className="panel-head">
                <div>
                  <h2>{t('Top 10 Tráfico VPN')}</h2>
                  <small className="muted">
                    {totalVpnBw.has
                      ? `Gateway VPN en vivo: ↓ ${formatBpsCompact(totalVpnBw.rx)} · ↑ ${formatBpsCompact(totalVpnBw.tx)}`
                      : t('Clientes VPN más activos por volumen transferido y tiempo de sesión')}
                  </small>
                </div>
                <div className="action-row" style={{ gap: 6 }}>
                  <div className="segmented" role="group">
                    <button
                      type="button"
                      className={vpnTopOnlineOnly ? 'active' : ''}
                      onClick={() => setVpnTopOnlineOnly(true)}
                    >
                      {t('En línea')}
                    </button>
                    <button
                      type="button"
                      className={!vpnTopOnlineOnly ? 'active' : ''}
                      onClick={() => setVpnTopOnlineOnly(false)}
                    >
                      {t('Todos')}
                    </button>
                  </div>
                  {vpns.length > 0 ? (
                    <button
                      type="button"
                      className="button ghost tiny"
                      onClick={() => setVpnModalOpen(true)}
                    >
                      {t('Ver detalle')}
                    </button>
                  ) : null}
                </div>
              </div>

              {vpns.length === 0 ? (
                <EmptyState title={t('Sin servicios VPN conectados')}>
                  <p>{t('Conectá NetBird, NetLoom 2.0 o WireGuard para monitorear clientes y tráfico VPN.')}</p>
                  <Link className="button primary small" to="/settings?section=vpns&new=netbird">
                    {t('Conectar VPN')}
                  </Link>
                </EmptyState>
              ) : topVpnPeers.length === 0 ? (
                <EmptyState title={vpnTopOnlineOnly ? t('Sin clientes VPN en línea') : t('Sin clientes registrados')}>
                  {vpnTopOnlineOnly ? t('Cambiá el filtro a "Todos" para ver clientes históricos.') : t('Esperando sondeo del servicio VPN.')}
                </EmptyState>
              ) : (
                <div className="top10-list">
                  {topVpnPeers.map((peer, idx) => {
                    const hasVol = peer.has_traffic && peer.total_bytes > 0
                    const pct = anyVpnPeerBytes
                      ? hasVol
                        ? clamp((peer.total_bytes / maxVpnBytes) * 100, 3, 100)
                        : 0
                      : peer.online
                        ? Math.max(18, 100 - idx * 8)
                        : 10
                    const sessionStart = peer.online ? (peer.connected_since || peer.last_handshake) : undefined
                    return (
                      <button
                        key={`${peer.service_id}|${peer.peer_id}`}
                        type="button"
                        className={`top10-row top10-row-btn${!peer.online ? ' is-offline' : ''}`}
                        onClick={() => {
                          setSelectedVpnId(peer.service_id)
                          setVpnModalOpen(true)
                        }}
                      >
                        <span className={`top10-rank is-vpn${idx < 3 ? ' is-top' : ''}`}>{idx + 1}</span>
                        <div className="top10-main">
                          <div className="top10-head-line">
                            <span className={`dot ${peer.online ? 'status-up' : 'status-unknown'}`} />
                            <strong className="truncate">{peer.user || peer.name}</strong>
                            <span className="kpi-vpn-badge">{kindLabel(peer.service_kind as VPNService['kind'])}</span>
                            {peer.ip ? <span className="top10-ip mono muted">{peer.ip}</span> : null}
                          </div>
                          <div className="top10-bar-track" aria-hidden="true">
                            <div className="top10-bar-vpn" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="top10-metrics mono">
                          {hasVol ? (
                            <>
                              <span className="rx">↓ {formatBytes(peer.rx_bytes)}</span>
                              <span className="tx">↑ {formatBytes(peer.tx_bytes)}</span>
                              <small className="muted">
                                {peer.online ? formatConnectedDuration(sessionStart) : t('offline')}
                              </small>
                            </>
                          ) : (
                            <>
                              <span style={{ color: '#fb923c' }}>
                                {peer.online ? formatConnectedDuration(sessionStart) : t('offline')}
                              </span>
                              <small className="muted">
                                {peer.last_handshake ? relativeTime(peer.last_handshake) : '—'}
                              </small>
                            </>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Row 3: Operational Attention / Latency + Availability & Quick Map Launch */}
          <div className="dash-two-col">
            <section className="panel">
              <div className="panel-head">
                <h2>{t('Salud operativa')}</h2>
                <div className="segmented" role="group">
                  <button
                    type="button"
                    className={healthTab === 'problems' ? 'active' : ''}
                    onClick={() => setHealthTab('problems')}
                  >
                    {t('Atención')} ({problems.length})
                  </button>
                  <button
                    type="button"
                    className={healthTab === 'latency' ? 'active' : ''}
                    onClick={() => setHealthTab('latency')}
                  >
                    {t('Mayor latencia')}
                  </button>
                </div>
              </div>

              {healthTab === 'problems' ? (
                problems.length === 0 ? (
                  <div className="dash-all-clear">
                    <span className="dash-clear-badge">✓</span>
                    <div>
                      <strong>{t('Toda la red se encuentra operativa')}</strong>
                      <p className="muted">
                        {t('No hay equipos caídos ni degradados en este momento.')}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mini-list">
                    {problems.map((dev) => (
                      <Link key={dev.id} className="mini-row" to="/devices">
                        <span className={`dot status-${dev.status}`} />
                        <div className="dash-dev-cell">
                          <strong>{dev.name}</strong>
                          <small className="mono muted">
                            {dev.primary_ip || '—'}
                            {dev.vendor ? ` · ${dev.vendor}` : ''}
                          </small>
                        </div>
                        <span className={`badge status-${dev.status}`}>{statusLabel(dev.status)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>
                          {dev.last_seen_at ? relativeTime(dev.last_seen_at) : t('sin señal')}
                        </span>
                      </Link>
                    ))}
                  </div>
                )
              ) : topLatency.length === 0 ? (
                <EmptyState title={t('Sin datos de latencia')}>
                  {t('Aún no hay muestras ICMP recientes.')}
                </EmptyState>
              ) : (
                <div className="mini-list">
                  {topLatency.map((dev) => (
                    <Link key={dev.id} className="mini-row" to="/devices">
                      <span className={`dot status-${dev.status}`} />
                      <div className="dash-dev-cell">
                        <strong>{dev.name}</strong>
                        <small className="mono muted">{dev.primary_ip || '—'}</small>
                      </div>
                      <span
                        className="mono"
                        style={{
                          fontWeight: 700,
                          color:
                            (dev.latency_ms ?? 0) > 100
                              ? 'var(--danger)'
                              : (dev.latency_ms ?? 0) > 40
                                ? 'var(--warning)'
                                : '#46cfa4',
                        }}
                      >
                        {dev.latency_ms !== undefined && dev.latency_ms !== null
                          ? `${dev.latency_ms.toFixed(1)} ms`
                          : '—'}
                      </span>
                      {dev.cpu_percent !== undefined && dev.cpu_percent !== null ? (
                        <span className="muted mono" style={{ fontSize: 11 }}>
                          CPU {Math.round(dev.cpu_percent)}%
                        </span>
                      ) : null}
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{t('Disponibilidad y Mapas')}</h2>
                <Link className="text-link" to="/maps">
                  {t('Todos los mapas')} ↗
                </Link>
              </div>
              <div className="status-bars">
                {statusOrder.map((status) => {
                  const count = data.devices_by_status[status] ?? 0
                  if (count === 0 && (status === 'maintenance' || status === 'unknown')) return null
                  const percent = totalDevs > 0 ? (count / totalDevs) * 100 : 0
                  return (
                    <div key={status} className="status-bar-row">
                      <span className={`dot status-${status}`} />
                      <span className="status-bar-label">{statusLabel(status)}</span>
                      <div className="status-bar-track">
                        <div className={`status-bar-fill status-${status}`} style={{ width: `${percent}%` }} />
                      </div>
                      <strong className="mono">{count}</strong>
                    </div>
                  )
                })}
              </div>

              {maps.length > 0 ? (
                <div className="dash-maps-quick">
                  <span className="dash-sublabel">{t('Acceso rápido a topologías')}</span>
                  <div className="dash-maps-grid">
                    {maps.slice(0, 6).map((m) => (
                      <Link key={m.id} to={`/maps/${m.id}`} className="dash-map-chip">
                        <Icon name="maps" size={14} />
                        <span className="truncate">{m.name}</span>
                        <span className="badge mono">{m.device_count}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
          </div>

          {/* Row 4: Full-Width Security 24h Panel */}
          <section className="panel dash-security-full">
            <div className="panel-head">
              <div>
                <h2>{t('Seguridad 24 h')}</h2>
                <small className="muted">
                  {t('Resumen de detecciones, incidentes abiertos y principales IPs de origen')}
                </small>
              </div>
              <Link className="text-link" to="/security">
                {t('Abrir seguridad')} ↗
              </Link>
            </div>
            {security ? (
              <div className="dash-security-layout">
                <div className="dash-security-col">
                  <div className="security-tiles dash-security-tiles-4">
                    {(['incident', 'block', 'scan', 'drop'] as const).map((kind) => (
                      <div key={kind} className={`security-tile kind-${kind}`}>
                        <span>{securityKindLabel(kind)}</span>
                        <strong className="mono">{formatNumber(security.by_kind[kind] ?? 0)}</strong>
                      </div>
                    ))}
                  </div>
                  {(security.recent ?? []).length > 0 ? (
                    <div className="mini-list">
                      {(security.recent ?? []).slice(0, 5).map((event) => (
                        <Link key={event.id} className="mini-row" to={`/security?ip=${event.src_ip}`}>
                          <span className={`badge kind-${event.kind}`}>{securityKindLabel(event.kind)}</span>
                          <strong className="mono">{event.src_ip}</strong>
                          <span className="muted">{event.country || '—'}</span>
                          <span className="muted" style={{ marginLeft: 'auto', fontSize: 11 }}>
                            {relativeTime(event.occurred_at)}
                          </span>
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <p className="hint">{t('Sin eventos de seguridad recientes en las últimas 24 h.')}</p>
                  )}
                </div>

                <div className="dash-security-col">
                  <span className="dash-sublabel">{t('Top orígenes · últimas 24 h')}</span>
                  {(security.top_sources ?? []).length > 0 ? (
                    <div className="source-list">
                      {(security.top_sources ?? []).slice(0, 6).map((source, index) => (
                        <Link key={source.ip} className="source-row" to={`/security?ip=${source.ip}`}>
                          <span className="rank">{index + 1}</span>
                          <div>
                            <strong className="mono">{source.ip}</strong>
                            <small>{source.country || t('país desconocido')}</small>
                          </div>
                          <span className="source-count mono">{formatNumber(source.count)}</span>
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={t('Sin orígenes')}>
                      {t('Todavía no hay orígenes destacados en las últimas 24 h.')}
                    </EmptyState>
                  )}
                </div>
              </div>
            ) : null}
          </section>

          {/* Row 5: Full-Width Recent Operational Events */}
          <section className="panel">
            <div className="panel-head">
              <h2>{t('Eventos recientes')}</h2>
              <Link className="text-link" to="/events">
                {t('Ver todos')} ↗
              </Link>
            </div>
            {(data.recent_events ?? []).length === 0 ? (
              <EmptyState title={t('Sin eventos')}>
                {t('El log operativo está vacío.')}
              </EmptyState>
            ) : (
              <div className="dash-events-grid">
                {(data.recent_events ?? []).slice(0, 8).map((event) => (
                  <div key={event.id} className="mini-row static">
                    <SeverityBadge severity={event.severity} />
                    <span className="truncate" style={{ flex: 1 }}>{event.message}</span>
                    <span className="muted" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
                      {relativeTime(event.occurred_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {primaryMap ? (
            <MapWanWidget
              mapId={primaryMap.map.id}
              wans={wanList}
              selectedWanId={selectedWanId}
              modalOpen={wanModalOpen}
              modalOnly
              initialAdd={wanModalAdd}
              onOpenModal={(linkId) => {
                if (linkId) setSelectedWanId(linkId)
                setWanModalAdd(false)
                setWanModalOpen(true)
              }}
              onCloseModal={() => {
                setWanModalOpen(false)
                setWanModalAdd(false)
              }}
              onSelectWan={setSelectedWanId}
              onFocusNode={() => navigate(`/maps/${primaryMap.map.id}`)}
              routerElements={routerElements}
              canWrite={canWrite}
              liveTick={wanLiveTick}
              liveByIface={wanLiveByIface}
              internetProbe={internetProbe}
              onMapChanged={loadPrimaryMap}
            />
          ) : null}

          {vpnModalOpen ? (
            <MapVpnDrawer
              bindings={vpnBindings}
              bandwidthById={vpnBandwidthById}
              mapDevices={mapDevices}
              canWrite={canWrite}
              onClose={() => setVpnModalOpen(false)}
              onFocusDevice={primaryMap ? () => navigate(`/maps/${primaryMap.map.id}`) : undefined}
              onReloadVpns={loadVpns}
            />
          ) : null}

          {slaReportOpen ? <SlaReportModal onClose={() => setSlaReportOpen(false)} /> : null}
        </>
      ) : null}
    </div>
  )
}

export { severityLabel }

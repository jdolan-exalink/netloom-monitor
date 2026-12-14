import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Device, WiFiAccessPoint, WiFiClient, WiFiController } from '../api/types'
import { useT } from '../i18n'
import { formatBpsCompact, formatBytes, relativeTime } from '../utils/format'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'

export interface DeviceWifiSummary {
  controllerId: string
  controllerName: string
  controllerKind: 'unifi' | 'omada'
  controllerUrl: string
  apMac: string
  apName: string
  apIp: string
  apModel?: string
  online: boolean
  clientsCount: number
  rxBps: number
  txBps: number
  rxBytes: number
  txBytes: number
  channel2g?: number
  channel5g?: number
  ssids: string[]
  clients: WiFiClient[]
}

function normMac(raw?: string): string {
  return (raw ?? '').trim().toLowerCase().replace(/-/g, ':')
}

function normName(raw?: string): string {
  return (raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/**
 * Matches APs from configured UniFi & Omada controllers to inventory devices on
 * the current map by MAC, IP, or AP name (exact or normalized).
 */
export function matchWifiToMapDevices(
  controllers: WiFiController[],
  mapDevices: Device[],
): Map<string, DeviceWifiSummary> {
  const result = new Map<string, DeviceWifiSummary>()
  if (controllers.length === 0 || mapDevices.length === 0) return result

  const devByMac = new Map<string, Device>()
  const devByIp = new Map<string, Device>()
  const devByName = new Map<string, Device>()
  for (const d of mapDevices) {
    const m = normMac(d.mac)
    if (m) devByMac.set(m, d)
    if (d.primary_ip) devByIp.set(d.primary_ip.trim().toLowerCase(), d)
    const n = normName(d.name)
    if (n) devByName.set(n, d)
    const h = normName(d.hostname)
    if (h && !devByName.has(h)) devByName.set(h, d)
  }

  for (const ctrl of controllers) {
    const aps = ctrl.aps ?? []
    const allClients = ctrl.clients ?? []
    const clientsByApMac = new Map<string, WiFiClient[]>()
    for (const c of allClients) {
      const m = normMac(c.ap_mac)
      if (!m) continue
      const arr = clientsByApMac.get(m) ?? []
      arr.push(c)
      clientsByApMac.set(m, arr)
    }

    for (const ap of aps) {
      const apMac = normMac(ap.mac)
      const apIp = (ap.ip ?? '').trim().toLowerCase()
      const apNormName = normName(ap.name)

      let matched: Device | undefined
      if (apMac && devByMac.has(apMac)) {
        matched = devByMac.get(apMac)
      } else if (apIp && devByIp.has(apIp)) {
        matched = devByIp.get(apIp)
      } else if (apNormName && devByName.has(apNormName)) {
        matched = devByName.get(apNormName)
      } else if (apNormName && apNormName.length >= 4) {
        matched = mapDevices.find((d) => {
          const dn = normName(d.name)
          return dn.length >= 4 && (dn.includes(apNormName) || apNormName.includes(dn))
        })
      }

      if (!matched) continue
      const apClients = clientsByApMac.get(apMac) ?? []
      const ssids = Array.from(new Set(apClients.map((c) => c.ssid).filter((s): s is string => Boolean(s))))
      const rxBps = ap.rx_bps || apClients.reduce((acc, c) => acc + (c.rx_bps || 0), 0)
      const txBps = ap.tx_bps || apClients.reduce((acc, c) => acc + (c.tx_bps || 0), 0)

      result.set(matched.id, {
        controllerId: ctrl.id,
        controllerName: ctrl.name,
        controllerKind: ctrl.kind,
        controllerUrl: ctrl.base_url,
        apMac,
        apName: ap.name || matched.name,
        apIp: ap.ip || matched.primary_ip,
        apModel: ap.model,
        online: ap.online,
        clientsCount: Math.max(ap.clients_count, apClients.length),
        rxBps,
        txBps,
        rxBytes: ap.rx_bytes || apClients.reduce((acc, c) => acc + (c.rx_bytes || 0), 0),
        txBytes: ap.tx_bytes || apClients.reduce((acc, c) => acc + (c.tx_bytes || 0), 0),
        channel2g: ap.channel_2g,
        channel5g: ap.channel_5g,
        ssids,
        clients: apClients,
      })
    }
  }
  return result
}

export function formatWifiUptime(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '—'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m`
  return `${Math.round(sec)}s`
}

export function signalTone(rssi?: number, pct?: number): 'good' | 'warn' | 'bad' {
  if (typeof rssi === 'number' && rssi < 0) {
    if (rssi >= -65) return 'good'
    if (rssi >= -76) return 'warn'
    return 'bad'
  }
  if (typeof pct === 'number' && pct > 0) {
    if (pct >= 65) return 'good'
    if (pct >= 40) return 'warn'
    return 'bad'
  }
  return 'good'
}

interface MapWifiDrawerProps {
  controllers: WiFiController[]
  initialControllerId?: string | null
  initialApMac?: string | null
  initialApName?: string | null
  onClose: () => void
  onRefresh?: () => void
}

type SortKey = 'live' | 'bytes' | 'signal' | 'uptime' | 'name'

interface EnrichedClient extends WiFiClient {
  controllerId: string
  controllerName: string
  controllerKind: 'unifi' | 'omada'
}

/**
 * Wide live WiFi clients modal matching the aesthetics and richness of
 * MapVpnDrawer: KPI strip, AP/SSID/Band filters, search, signal meters,
 * connection uptime, live RX/TX rates and total transferred volume.
 */
export function MapWifiDrawer({
  controllers,
  initialControllerId = null,
  initialApMac = null,
  initialApName = null,
  onClose,
  onRefresh,
}: MapWifiDrawerProps) {
  const t = useT()
  const [controllerFilter, setControllerFilter] = useState<string>(initialControllerId ?? '')
  const [apFilter, setApFilter] = useState<string>(normMac(initialApMac ?? ''))
  const [ssidFilter, setSsidFilter] = useState('')
  const [bandFilter, setBandFilter] = useState('')
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState<SortKey>('live')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const activeControllers = useMemo(
    () => (controllerFilter ? controllers.filter((c) => c.id === controllerFilter) : controllers),
    [controllers, controllerFilter],
  )

  const allAPs = useMemo(() => {
    const list: Array<WiFiAccessPoint & { controllerName: string; controllerKind: 'unifi' | 'omada' }> = []
    for (const c of activeControllers) {
      for (const ap of c.aps ?? []) {
        list.push({ ...ap, controllerName: c.name, controllerKind: c.kind })
      }
    }
    return list
  }, [activeControllers])

  const allClients = useMemo<EnrichedClient[]>(() => {
    const out: EnrichedClient[] = []
    for (const ctrl of activeControllers) {
      for (const c of ctrl.clients ?? []) {
        out.push({
          ...c,
          controllerId: ctrl.id,
          controllerName: ctrl.name,
          controllerKind: ctrl.kind,
        })
      }
    }
    return out
  }, [activeControllers])

  const ssids = useMemo(
    () => Array.from(new Set(allClients.map((c) => c.ssid).filter((s): s is string => Boolean(s)))).sort(),
    [allClients],
  )

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = allClients.filter((c) => {
      if (apFilter && normMac(c.ap_mac) !== apFilter) return false
      if (ssidFilter && c.ssid !== ssidFilter) return false
      if (bandFilter && c.band !== bandFilter) return false
      if (q) {
        const hay = `${c.name} ${c.hostname ?? ''} ${c.ip ?? ''} ${c.mac} ${c.ssid ?? ''} ${c.ap_name ?? ''} ${c.vendor ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'live') return (b.rx_bps + b.tx_bps) - (a.rx_bps + a.tx_bps) || (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes)
      if (sortBy === 'bytes') return (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes)
      if (sortBy === 'signal') return (b.signal_pct ?? 0) - (a.signal_pct ?? 0)
      if (sortBy === 'uptime') return (b.uptime_sec ?? 0) - (a.uptime_sec ?? 0)
      return (a.name || a.mac).localeCompare(b.name || b.mac)
    })
  }, [allClients, apFilter, ssidFilter, bandFilter, search, sortBy])

  const totals = useMemo(() => {
    let rxBps = 0
    let txBps = 0
    let rxBytes = 0
    let txBytes = 0
    let guests = 0
    for (const c of filteredClients) {
      rxBps += c.rx_bps || 0
      txBps += c.tx_bps || 0
      rxBytes += c.rx_bytes || 0
      txBytes += c.tx_bytes || 0
      if (c.is_guest) guests++
    }
    const apsOnline = allAPs.filter((a) => a.online).length
    return { rxBps, txBps, rxBytes, txBytes, guests, apsOnline, apsTotal: allAPs.length }
  }, [filteredClients, allAPs])

  const selectedApObj = useMemo(
    () => (apFilter ? allAPs.find((a) => normMac(a.mac) === apFilter) : null),
    [allAPs, apFilter],
  )

  const primaryController = activeControllers[0] ?? controllers[0]

  return (
    <div
      className="inspector-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('Clientes WiFi conectados')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="inspector map-vpn-drawer map-vpn-wide map-wifi-wide">
        <div className="inspector-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            <span className="wifi-modal-icon">
              <Icon name="wifi" size={20} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="inspector-title">
                <i className="dot status-up" aria-hidden="true" />
                <h2>
                  {selectedApObj
                    ? `${selectedApObj.name} · ${t('Clientes WiFi')}`
                    : initialApName && apFilter
                      ? `${initialApName} · ${t('Clientes WiFi')}`
                      : t('Clientes WiFi conectados (UniFi / Omada)')}
                </h2>
              </div>
              <div className="inspector-sub">
                <span>
                  {filteredClients.length} {t('en línea')}
                  {totals.guests > 0 ? ` · ${totals.guests} ${t('invitados')}` : ''}
                </span>
                {selectedApObj ? (
                  <span className="mono">
                    {selectedApObj.ip} {selectedApObj.model ? `· ${selectedApObj.model}` : ''}
                  </span>
                ) : primaryController?.last_checked_at ? (
                  <span>
                    {t('Actualizado')} {relativeTime(primaryController.last_checked_at)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="inspector-head-actions">
            {primaryController?.base_url ? (
              <a
                href={primaryController.base_url}
                target="_blank"
                rel="noreferrer"
                className="icon-button"
                title={t('Abrir panel web de {name}', { name: primaryController.name })}
              >
                <Icon name="external" size={16} />
              </a>
            ) : null}
            {onRefresh ? (
              <button
                type="button"
                className="icon-button"
                onClick={onRefresh}
                title={t('Actualizar clientes WiFi')}
              >
                <Icon name="refresh" size={16} />
              </button>
            ) : null}
            <Link
              to="/settings?section=wifi"
              className="icon-button"
              onClick={onClose}
              title={t('Configurar controladores UniFi / Omada')}
            >
              <Icon name="settings" size={16} />
            </Link>
            <PopupCloseButton onClick={onClose} label={t('Cerrar ventana WiFi')} />
          </div>
        </div>

        <div className="inspector-body stack" style={{ gap: 14 }}>
          {/* 4 KPI cards */}
          <div className="summary-metrics map-vpn-kpis-wide">
            <div className="mini-stat wifi-stat-card">
              <span>{t('Clientes conectados')}</span>
              <strong className="mono" style={{ color: 'var(--accent)', fontSize: 22 }}>
                {filteredClients.length}
              </strong>
              <small className="muted">
                {totals.guests > 0 ? `${totals.guests} ${t('en red invitados')}` : t('Todos inalámbricos')}
              </small>
            </div>
            <div className="mini-stat wifi-stat-card">
              <span>{t('Puntos de acceso')}</span>
              <strong className="mono" style={{ fontSize: 22 }}>
                {totals.apsOnline}/{totals.apsTotal}
              </strong>
              <small className="muted">
                {activeControllers.map((c) => (c.kind === 'unifi' ? 'UniFi' : 'Omada')).join(' · ') || '—'}
              </small>
            </div>
            <div className="mini-stat wifi-stat-card">
              <span>{t('Tráfico en vivo')}</span>
              <strong className="mono" style={{ fontSize: 16 }}>
                <span style={{ color: '#46cfa4' }}>↓ {formatBpsCompact(totals.rxBps)}</span>
                {' · '}
                <span style={{ color: '#63aff7' }}>↑ {formatBpsCompact(totals.txBps)}</span>
              </strong>
              <small className="muted">{t('Tasa instantánea agregada')}</small>
            </div>
            <div className="mini-stat wifi-stat-card">
              <span>{t('Volumen transferido')}</span>
              <strong className="mono" style={{ fontSize: 16 }}>
                {formatBytes(totals.rxBytes + totals.txBytes)}
              </strong>
              <small className="muted mono">
                ↓ {formatBytes(totals.rxBytes)} · ↑ {formatBytes(totals.txBytes)}
              </small>
            </div>
          </div>

          {/* Filters */}
          <div className="map-vpn-bar" style={{ gap: 8 }}>
            <div className="map-vpn-search">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('Buscar cliente, IP, MAC, SSID, fabricante…')}
              />
            </div>

            {controllers.length > 1 ? (
              <select
                value={controllerFilter}
                onChange={(e) => {
                  setControllerFilter(e.target.value)
                  setApFilter('')
                }}
                style={{ width: 'auto' }}
              >
                <option value="">{t('Todos los controladores')}</option>
                {controllers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.kind === 'unifi' ? 'UniFi' : 'Omada'})
                  </option>
                ))}
              </select>
            ) : null}

            <select
              value={apFilter}
              onChange={(e) => setApFilter(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="">{t('Todos los APs')} ({allAPs.length})</option>
              {allAPs.map((ap) => (
                <option key={ap.mac} value={normMac(ap.mac)}>
                  {ap.name} ({ap.clients_count})
                </option>
              ))}
            </select>

            {ssids.length > 0 ? (
              <select
                value={ssidFilter}
                onChange={(e) => setSsidFilter(e.target.value)}
                style={{ width: 'auto' }}
              >
                <option value="">{t('Todos los SSID')}</option>
                {ssids.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            ) : null}

            <select
              value={bandFilter}
              onChange={(e) => setBandFilter(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="">{t('Todas las bandas')}</option>
              <option value="2.4 GHz">2.4 GHz</option>
              <option value="5 GHz">5 GHz</option>
              <option value="6 GHz">6 GHz</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              style={{ width: 'auto' }}
              title={t('Ordenar por')}
            >
              <option value="live">{t('Orden: Tráfico vivo')}</option>
              <option value="bytes">{t('Orden: Volumen total')}</option>
              <option value="signal">{t('Orden: Mejor señal')}</option>
              <option value="uptime">{t('Orden: Tiempo conectado')}</option>
              <option value="name">{t('Orden: Nombre')}</option>
            </select>
          </div>

          {apFilter ? (
            <div className="action-row" style={{ gap: 8 }}>
              <span className="badge status-up">
                AP: {selectedApObj?.name || initialApName || apFilter}
              </span>
              <button type="button" className="button ghost tiny" onClick={() => setApFilter('')}>
                {t('Ver todos los APs')}
              </button>
            </div>
          ) : null}

          {/* Full Clients Table */}
          {controllers.length === 0 ? (
            <div className="empty-state">
              <h3>{t('Sin controladores WiFi configurados')}</h3>
              <p>{t('Agregá tu controlador Ubiquiti UniFi o TP-Link Omada para ver todos los clientes WiFi en vivo.')}</p>
              <Link to="/settings?section=wifi" className="button primary" onClick={onClose}>
                <Icon name="wifi" size={15} /> {t('Configurar UniFi / Omada')}
              </Link>
            </div>
          ) : filteredClients.length === 0 ? (
            <div className="empty-state">
              <h3>{t('Sin clientes WiFi coincidentes')}</h3>
              <p>{t('No hay dispositivos inalámbricos conectados que coincidan con los filtros actuales.')}</p>
            </div>
          ) : (
            <div className="vpn-peers-table-wrap">
              <table className="data-table compact vpn-peers-table">
                <thead>
                  <tr>
                    <th>{t('Cliente')}</th>
                    <th>{t('Red / Banda')}</th>
                    <th>{t('Punto de acceso')}</th>
                    <th>IP</th>
                    <th>{t('Señal')}</th>
                    <th>{t('Conectado')}</th>
                    <th style={{ textAlign: 'right' }}>{t('Tráfico')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClients.map((c) => {
                    const tone = signalTone(c.rssi, c.signal_pct)
                    return (
                      <tr key={`${c.controllerId}-${c.mac}`}>
                        <td>
                          <div className="vpn-peer-ident">
                            <strong>
                              {c.name || c.hostname || c.mac}
                              {c.is_guest ? (
                                <span className="badge status-degraded" style={{ marginLeft: 6, fontSize: 10 }}>
                                  {t('Invitado')}
                                </span>
                              ) : null}
                            </strong>
                            <div className="vpn-peer-sub mono">
                              <span>{c.mac}</span>
                              {c.vendor ? <span className="vpn-peer-os">{c.vendor}</span> : null}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="vpn-peer-ident">
                            <strong>{c.ssid || '—'}</strong>
                            <div className="vpn-peer-sub">
                              {c.band ? <span className="wifi-band-pill">{c.band}</span> : null}
                              {c.channel ? <span className="mono">CH {c.channel}</span> : null}
                              {c.radio_proto ? <span>{c.radio_proto}</span> : null}
                              {c.vlan ? <span className="mono">VLAN {c.vlan}</span> : null}
                            </div>
                          </div>
                        </td>
                        <td>
                          <strong>{c.ap_name || c.ap_mac || '—'}</strong>
                          <div className="muted mono" style={{ fontSize: 11 }}>
                            {c.controllerKind === 'unifi' ? 'UniFi' : 'Omada'}
                            {c.ap_ip ? ` · ${c.ap_ip}` : ''}
                          </div>
                        </td>
                        <td className="mono">{c.ip || '—'}</td>
                        <td>
                          <div className="wifi-signal-cell">
                            <span className={`wifi-signal-dot tone-${tone}`} />
                            <span className="mono" style={{ fontWeight: 700 }}>
                              {c.rssi ? `${c.rssi} dBm` : c.signal_pct ? `${c.signal_pct}%` : '—'}
                            </span>
                            {c.signal_pct ? <small className="muted mono">({c.signal_pct}%)</small> : null}
                          </div>
                        </td>
                        <td className="mono">{formatWifiUptime(c.uptime_sec)}</td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="vpn-peer-traffic mono" style={{ alignItems: 'flex-end' }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                              <span style={{ color: '#46cfa4' }}>↓ {formatBpsCompact(c.rx_bps)}</span>
                              {' · '}
                              <span style={{ color: '#63aff7' }}>↑ {formatBpsCompact(c.tx_bps)}</span>
                            </div>
                            <div className="muted" style={{ fontSize: 11 }}>
                              ↓ {formatBytes(c.rx_bytes)} · ↑ {formatBytes(c.tx_bytes)}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type {
  Device,
  DeviceTemplate,
  EventItem,
  IPDetail,
  MapElement,
  MetricSeries,
  Monitor,
  NetworkInterface,
  SecurityEvent,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { DEVICE_ICON_CATALOG, pickDeviceIcon } from '../flow/DeviceNode'
import { HardwareSvg } from './HardwareSvg'
import type { MapMode } from '../flow/mapUtils'
import { useT } from '../i18n'
import {
  formatBps,
  formatDateTime,
  formatPercent,
  relativeTime,
  securityKindLabel,
  severityLabel,
  sourceLabel,
  statusLabel,
  utilizationColor,
} from '../utils/format'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'
import { EmptyState, SecurityBadge, SeverityBadge, StatusBadge } from './Indicators'
import { DeviceServicesPanel } from './DeviceServicesPanel'
import { MikroTikDevicePanel } from './MikroTikDevicePanel'
import { ProxmoxDevicePanel } from './ProxmoxDevicePanel'
import { Sparkline } from './Sparkline'
import { VpnDevicePanel } from './VpnDevicePanel'
import { formatWifiUptime, signalTone, type DeviceWifiSummary } from './MapWifiDrawer'
import { formatBpsCompact, formatBytes } from '../utils/format'

type Tab =
  | 'general'
  | 'services'
  | 'interfaces'
  | 'mikrotik'
  | 'proxmox'
  | 'vpn'
  | 'wifi'
  | 'edit'
  | 'security'
  | 'events'

interface Props {
  element: MapElement
  mode: MapMode
  liveTick: number
  wifiSummary?: DeviceWifiSummary
  onOpenWifiModal?: () => void
  onClose: () => void
  onDeleted: () => void
  onChanged: () => void
}

export function DeviceInspector({ element, mode, liveTick, wifiSummary, onOpenWifiModal, onClose, onDeleted, onChanged }: Props) {
  const t = useT()
  const { canWrite } = useAuth()
  const deviceId = element.device!.id

  const [tab, setTab] = useState<Tab>(() => (mode === 'edit' && canWrite ? 'edit' : 'general'))
  const [wide, setWide] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const [device, setDevice] = useState<Device | null>(element.device ?? null)
  const [interfaces, setInterfaces] = useState<NetworkInterface[]>([])
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [series, setSeries] = useState<MetricSeries[]>([])
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([])
  const [events, setEvents] = useState<EventItem[]>([])
  const [selectedInterface, setSelectedInterface] = useState('')
  const [ipDetail, setIpDetail] = useState<IPDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionMsg, setActionMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const [detectingPort, setDetectingPort] = useState(false)
  const [portMatches, setPortMatches] = useState<Array<{
    switch_device_id: string
    switch_name: string
    switch_interface_id?: string
    port_name: string
    mac: string
    vlan?: number
    proxmox_iface?: string
    source: string
  }> | null>(null)
  const [syncingSNMP, setSyncingSNMP] = useState(false)
  const [runningMonId, setRunningMonId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [silencing, setSilencing] = useState(false)

  // Editable device fields
  const [name, setName] = useState(element.device?.name ?? '')
  const [primaryIP, setPrimaryIP] = useState(element.device?.primary_ip ?? '')
  const [hostname, setHostname] = useState(element.device?.hostname ?? '')
  const [mac, setMac] = useState(element.device?.mac ?? '')
  const [vendor, setVendor] = useState(element.device?.vendor ?? '')
  const [modelStr, setModelStr] = useState(element.device?.model ?? '')
  const [osStr, setOsStr] = useState(element.device?.os ?? '')
  const [statusVal, setStatusVal] = useState<string>(element.device?.status ?? 'unknown')

  const [templates, setTemplates] = useState<DeviceTemplate[]>([])
  const [selectedTemplate, setSelectedTemplate] = useState('')
  const [allDevices, setAllDevices] = useState<Device[]>([])
  const [parentDevId, setParentDevId] = useState(element.device?.parent_device_id ?? '')
  const [customIcon, setCustomIcon] = useState(
    typeof element.device?.config?.icon === 'string' ? element.device.config.icon : '',
  )
  const [snmpCommunity, setSnmpCommunity] = useState(
    typeof element.device?.config?.snmp_community === 'string' ? element.device.config.snmp_community : '',
  )
  const [latStr, setLatStr] = useState(element.device?.lat != null ? String(element.device.lat) : '')
  const [lngStr, setLngStr] = useState(element.device?.lng != null ? String(element.device.lng) : '')
  const [refreshCounter, setRefreshCounter] = useState(0)

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'general', label: 'General' },
    { id: 'services', label: 'Servicios' },
    { id: 'interfaces', label: 'Interfaces' },
    { id: 'mikrotik', label: 'MikroTik' },
    { id: 'proxmox', label: 'Proxmox' },
    { id: 'vpn', label: 'VPN' },
    ...(wifiSummary ? [{ id: 'wifi' as Tab, label: `WiFi (${wifiSummary.clientsCount})` }] : []),
    ...(canWrite ? [{ id: 'edit' as Tab, label: 'Editar' }] : []),
    { id: 'security', label: 'Seguridad' },
    { id: 'events', label: 'Eventos' },
  ]

  useEffect(() => {
    if (!canWrite) return
    api.deviceTemplates().then((r) => setTemplates(r.items)).catch(() => undefined)
    api.devices().then((r) => setAllDevices(r.items.filter((d) => d.id !== deviceId))).catch(() => undefined)
  }, [canWrite, deviceId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let active = true
    setLoading(true)
    Promise.all([
      api.device(deviceId),
      api.interfaces(deviceId),
      api.metrics(deviceId, { minutes: 30 }),
      api.deviceSecurity(deviceId, { limit: 50 }),
      api.deviceEvents(deviceId, { limit: 40 }),
      api.monitors().catch(() => ({ items: [] as Monitor[] })),
    ])
      .then(([dev, ifaces, metrics, security, log, allMons]) => {
        if (!active) return
        setDevice(dev)
        setName(dev.name)
        setPrimaryIP(dev.primary_ip)
        setHostname(dev.hostname)
        setMac(dev.mac)
        setVendor(dev.vendor)
        setModelStr(dev.model)
        setOsStr(dev.os)
        setStatusVal(dev.status)
        setParentDevId(dev.parent_device_id ?? '')
        setCustomIcon(typeof dev.config?.icon === 'string' ? dev.config.icon : '')
        setSnmpCommunity(typeof dev.config?.snmp_community === 'string' ? dev.config.snmp_community : '')
        setLatStr(dev.lat != null ? String(dev.lat) : '')
        setLngStr(dev.lng != null ? String(dev.lng) : '')

        setInterfaces(ifaces.items)
        setSeries(metrics.series)
        setSecurityEvents(security.items)
        setEvents(log.items)
        setMonitors(allMons.items.filter((m) => m.device_id === deviceId))
        setSelectedInterface((current) =>
          ifaces.items.some((i) => i.id === current) ? current : ifaces.items[0]?.id || '',
        )
        setError('')
      })
      .catch((err: Error) => active && setError(err.message))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [deviceId, liveTick, refreshCounter])

  const generalSeries = useMemo(() => {
    const find = (metric: string) => series.find((item) => item.metric === metric && item.interface_id === null)
    return {
      cpu: find('cpu_percent'),
      mem: find('mem_percent'),
      latency: find('latency_ms'),
    }
  }, [series])

  const interfaceSeries = useMemo(() => {
    const find = (metric: string) => series.find((item) => item.metric === metric && item.interface_id === selectedInterface)
    return { rx: find('rx_bps'), tx: find('tx_bps'), util: find('utilization') }
  }, [series, selectedInterface])

  const currentInterface = interfaces.find((item) => item.id === selectedInterface)
  const latest = (item?: MetricSeries) => (item && item.points.length > 0 ? item.points[item.points.length - 1].v : undefined)
  const source = generalSeries.cpu?.source ?? interfaceSeries.rx?.source ?? ''
  const uptime = latest(findMetric(series, 'uptime_seconds'))
  const currentIcon = device ? pickDeviceIcon({ ...device, config: { ...(device.config ?? {}), icon: customIcon || undefined } }) : 'devGeneric'

  async function saveDeviceDetails(e: React.FormEvent) {
    e.preventDefault()
    if (!device) return
    setSaving(true)
    setError('')
    setActionMsg('')
    try {
      const updated = await api.patchDevice(device.id, {
        name: name.trim(),
        primary_ip: primaryIP.trim(),
        hostname: hostname.trim(),
        mac: mac.trim(),
        vendor: vendor.trim(),
        model: modelStr.trim(),
        os: osStr.trim(),
        status: statusVal,
        parent_device_id: parentDevId,
        config: {
          ...(device.config ?? {}),
          icon: customIcon || undefined,
          snmp_community: snmpCommunity.trim() || undefined,
        },
      })
      setDevice(updated)
      setActionMsg(t('Dispositivo actualizado'))
      onChanged()
      if (mode === 'edit') onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo guardar el dispositivo'))
    } finally {
      setSaving(false)
    }
  }

  async function selectIconImmediate(iconId: string) {
    if (!device) return
    setCustomIcon(iconId)
    setError('')
    try {
      const nextCfg = { ...(device.config ?? {}), icon: iconId || undefined }
      const updated = await api.patchDevice(device.id, { config: nextCfg })
      setDevice(updated)
      setActionMsg(iconId ? t('Ícono actualizado') : t('Ícono en modo automático'))
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cambiar el ícono'))
    }
  }

  async function runQuickRescan() {
    if (!device) return
    setRescanning(true)
    setError('')
    setActionMsg('')
    try {
      const res = await api.deviceRescan(device.id, {
        community: snmpCommunity.trim() || undefined,
        refresh_monitors: true,
      })
      if (res.device) {
        setDevice(res.device)
        setMac(res.device.mac)
        setHostname(res.device.hostname)
        setVendor(res.device.vendor)
        setOsStr(res.device.os)
        setStatusVal(res.device.status)
      }
      if (res.monitors) setMonitors(res.monitors)
      setActionMsg(
        t('Re-escaneo OK: MAC {mac} · {srv} servicios refrescados · {ifaces} interfaces SNMP', {
          mac: res.mac || '—',
          srv: res.monitors_refreshed,
          ifaces: res.interfaces_synced,
        }),
      )
      setRefreshCounter((c) => c + 1)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo re-escanear el equipo'))
    } finally {
      setRescanning(false)
    }
  }

  async function syncSNMPInterfaces() {
    if (!device) return
    setSyncingSNMP(true)
    setError('')
    setActionMsg('')
    try {
      const res = await api.deviceToolSNMP(device.id, {
        community: snmpCommunity.trim() || undefined,
        sync_interfaces: true,
      })
      if (!res.ok) {
        setError(res.output || t('SNMP no respondió'))
      } else {
        setActionMsg(t('SNMP OK: {n} interfaces sincronizadas', { n: res.interfaces_synced ?? 0 }))
        setRefreshCounter((c) => c + 1)
        onChanged()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error en consulta SNMP'))
    } finally {
      setSyncingSNMP(false)
    }
  }

  async function runMonitor(monId: string) {
    setRunningMonId(monId)
    try {
      const updated = await api.runMonitorNow(monId)
      setMonitors((cur) => cur.map((m) => (m.id === monId ? updated : m)))
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al ejecutar monitor'))
    } finally {
      setRunningMonId(null)
    }
  }

  async function removeElement() {
    if (!window.confirm(t('¿Quitar este dispositivo del mapa? El inventario y el monitoreo no se eliminan.'))) return
    setDeleting(true)
    try {
      await api.deleteElement(element.map_id, element.id)
      onDeleted()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo quitar el elemento'))
      setDeleting(false)
    }
  }

  async function silenceDevice2h() {
    setSilencing(true)
    setError('')
    setActionMsg('')
    try {
      await api.createMaintenanceWindow({
        name: `${t('Mantenimiento rápido')} · ${device?.name ?? element.label ?? ''}`,
        scope: 'device',
        device_id: deviceId,
        duration_minutes: 120,
        reason: t('Silenciado desde el mapa (2 horas)'),
        suppress_alerts: true,
      })
      setActionMsg(t('Alertas silenciadas por 2 horas para este equipo (ventana de mantenimiento activa).'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear la ventana de mantenimiento'))
    } finally {
      setSilencing(false)
    }
  }

  async function openIP(ip: string) {
    try {
      setIpDetail(await api.securityIP(ip))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el detalle de IP'))
    }
  }

  const downMonitors = monitors.filter((m) => m.last_status === 'down').length

  return (
    <div
      className="inspector-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('Inspector del dispositivo')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className={`inspector ${wide ? 'is-wide' : ''}`}>
      <div className="inspector-head">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
          <span className={`dhc-hw-badge status-${device?.status ?? 'unknown'}`} style={{ marginTop: 2 }}>
            <HardwareSvg kind={currentIcon} width={44} height={24} />
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="inspector-title">
              <span className={`dot status-${device?.status ?? 'unknown'}`} />
              <h2 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {device?.name ?? element.label ?? t('Dispositivo')}
              </h2>
            </div>
            <div className="inspector-sub">
              <span className="mono">{device?.primary_ip || t('sin IP')}</span>
              <span>{[device?.vendor, device?.model].filter(Boolean).join(' · ') || device?.os}</span>
              <SecurityBadge status={device?.security_status ?? 'clear'} />
            </div>
          </div>
        </div>
        <div className="inspector-head-actions">
          {canWrite ? (
            <button
              type="button"
              className="icon-button"
              disabled={silencing}
              onClick={() => void silenceDevice2h()}
              title={t('Silenciar alertas 2h (Mantenimiento)')}
              aria-label={t('Silenciar alertas 2h (Mantenimiento)')}
            >
              <Icon name="wrench" size={15} />
            </button>
          ) : null}
          <button
            className="icon-button"
            onClick={() => setWide((v) => !v)}
            title={wide ? t('Vista normal') : t('Expandir panel')}
            aria-label={wide ? t('Vista normal') : t('Expandir panel')}
          >
            <Icon name={wide ? 'collapse' : 'expand'} size={15} />
          </button>
          <PopupCloseButton onClick={onClose} label={t('Cerrar inspector')} />
        </div>
      </div>

      <div className="tabs" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            role="tab"
            aria-selected={tab === item.id}
            className={`tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {t(item.label)}
            {item.id === 'services' && monitors.length > 0 ? (
              <span
                className="tab-count"
                style={downMonitors > 0 ? { background: 'rgba(250,120,138,0.22)', color: 'var(--danger)' } : undefined}
              >
                {downMonitors > 0 ? `${downMonitors}↓` : monitors.length}
              </span>
            ) : null}
            {item.id === 'interfaces' && interfaces.length > 0 ? (
              <span className="tab-count">{interfaces.length}</span>
            ) : null}
            {item.id === 'security' && securityEvents.length > 0 ? (
              <span className="tab-count">{securityEvents.length}</span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="inspector-body">
        {error ? <div className="form-error">{error}</div> : null}
        {actionMsg ? <div className="notice">{actionMsg}</div> : null}
        {loading && !device ? <div className="loading-block">{t('Cargando telemetría…')}</div> : null}

        {tab === 'general' ? (
          <div className="stack">
            <div className="device-hero-box">
              <HardwareSvg kind={currentIcon} width={170} height={78} />
            </div>

            <div className="stat-grid">
              <div className="mini-stat">
                <span>{t('Estado')}</span>
                <StatusBadge status={device?.status ?? 'unknown'} label={statusLabel(device?.status ?? 'unknown')} />
              </div>
              <div className="mini-stat">
                <span>{t('Uptime')}</span>
                <strong>{uptime === undefined ? '—' : formatUptime(uptime)}</strong>
              </div>
              <div className="mini-stat">
                <span>{t('CPU')}</span>
                <strong>{formatPercent(latest(generalSeries.cpu))}</strong>
              </div>
              <div className="mini-stat">
                <span>{t('RAM')}</span>
                <strong>{formatPercent(latest(generalSeries.mem))}</strong>
              </div>
              <div className="mini-stat">
                <span>{t('Latencia')}</span>
                <strong>
                  {latest(generalSeries.latency) === undefined ? '—' : `${latest(generalSeries.latency)!.toFixed(1)} ms`}
                </strong>
              </div>
              <div className="mini-stat">
                <span>{t('Último contacto')}</span>
                <strong>{relativeTime(device?.last_seen_at)}</strong>
              </div>
            </div>

            {monitors.length > 0 ? (
              <div className="mk-card">
                <div className="mk-card-head">
                  <h3>
                    {t('Servicios monitoreados')} ({monitors.filter((m) => m.last_status === 'up').length}/{monitors.length})
                  </h3>
                  <button type="button" className="button ghost tiny" onClick={() => setTab('services')}>
                    {t('Administrar / Editar')}
                  </button>
                </div>
                <div className="event-list">
                  {monitors.map((mon) => (
                    <div key={mon.id} className="event-row static">
                      <div className="event-main">
                        <span
                          className={`dot status-${mon.last_status === 'up' ? 'up' : mon.last_status === 'down' ? 'down' : 'unknown'}`}
                        />
                        <strong>{mon.name}</strong>
                        <span className="muted mono">{mon.kind}</span>
                        {mon.last_error ? (
                          <span style={{ color: 'var(--danger)', fontSize: 11 }}>{mon.last_error}</span>
                        ) : null}
                      </div>
                      <div className="event-meta">
                        <span className="mono">
                          {mon.last_value != null ? `${mon.last_value.toFixed(1)} ms` : mon.last_status || '—'}
                        </span>
                        {canWrite ? (
                          <button
                            type="button"
                            className="button ghost tiny"
                            disabled={runningMonId === mon.id}
                            onClick={() => runMonitor(mon.id)}
                          >
                            {runningMonId === mon.id ? '…' : t('Probar')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="chart-card">
              <div className="chart-head">
                <span>{t('CPU')}</span>
                <b>{formatPercent(latest(generalSeries.cpu), 1)}</b>
              </div>
              <Sparkline points={generalSeries.cpu?.points ?? []} color="var(--accent)" ariaLabel={t('CPU')} />
            </div>
            <div className="chart-card">
              <div className="chart-head">
                <span>{t('Memoria')}</span>
                <b>{formatPercent(latest(generalSeries.mem), 1)}</b>
              </div>
              <Sparkline points={generalSeries.mem?.points ?? []} color="var(--info)" ariaLabel={t('Memoria')} />
            </div>
            <div className="chart-card">
              <div className="chart-head">
                <span>{t('Latencia')}</span>
                <b>{latest(generalSeries.latency)?.toFixed(1) ?? '—'} ms</b>
              </div>
              <Sparkline points={generalSeries.latency?.points ?? []} color="var(--warning)" ariaLabel={t('Latencia')} />
            </div>

            <div className="detail-list">
              <div><span>{t('Hostname')}</span><strong>{device?.hostname || '—'}</strong></div>
              <div><span>{t('Sistema')}</span><strong>{device?.os || '—'}</strong></div>
              <div><span>{t('MAC')}</span><strong className="mono">{device?.mac || '—'}</strong></div>
              <div>
                <span>{t('Boca de Switch')}</span>
                <strong className="mono">
                  {(() => {
                    const raw = device?.config?.switch_uplinks
                    if (raw && typeof raw === 'object') {
                      const parts = Object.values(raw as Record<string, Record<string, unknown>>)
                        .filter((u) => u && typeof u.switch_port_name === 'string' && u.switch_port_name)
                        .map((u) => `${u.switch_name ? `${String(u.switch_name)} · ` : ''}${String(u.switch_port_name)}`)
                      if (parts.length > 0) return parts.join(' / ')
                    }
                    return '—'
                  })()}
                </strong>
              </div>
              <div><span>{t('Origen')}</span><strong>{device?.source || '—'}</strong></div>
            </div>

            {canWrite && device ? (
              <div className="stack" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="button ghost small"
                  disabled={detectingPort}
                  onClick={async () => {
                    setDetectingPort(true)
                    setActionMsg('')
                    setError('')
                    try {
                      const res = await api.discoverDeviceSwitchPorts(device.id)
                      setPortMatches(res.matches)
                      if (res.matches.length === 0) {
                        setActionMsg(t('Sin coincidencias MAC en {n} switches escaneados.', { n: res.probed_switches }))
                      }
                    } catch (err) {
                      setError(err instanceof Error ? err.message : t('No se pudo detectar la boca del switch'))
                    } finally {
                      setDetectingPort(false)
                    }
                  }}
                >
                  <Icon name="link" size={14} />{' '}
                  {detectingPort ? t('Buscando boca en switches…') : t('Detectar boca de switch por MAC')}
                </button>
                {portMatches && portMatches.length > 0 ? (
                  <div className="mk-card">
                    <div className="mk-card-head">
                      <h3>{t('Bocas detectadas por MAC')}</h3>
                    </div>
                    {portMatches.map((m) => (
                      <div
                        key={`${m.switch_device_id}-${m.port_name}-${m.mac}`}
                        className="action-row"
                        style={{ justifyContent: 'space-between', fontSize: 12 }}
                      >
                        <span className="mono">
                          <strong>{m.switch_name}</strong> · {m.port_name}
                          {m.vlan ? ` (VLAN ${m.vlan})` : ''}
                        </span>
                        <button
                          type="button"
                          className="button primary tiny"
                          onClick={async () => {
                            await api.bindProxmoxUplink(device.id, {
                              proxmox_iface: m.proxmox_iface || 'uplink',
                              switch_device_id: m.switch_device_id,
                              switch_interface_id: m.switch_interface_id,
                              switch_port_name: m.port_name,
                              mac: m.mac,
                              vlan: m.vlan,
                              source: m.source,
                              map_id: element.map_id,
                            })
                            setPortMatches(null)
                            setActionMsg(t('Vinculado a {sw} · {port}', { sw: m.switch_name, port: m.port_name }))
                            setRefreshCounter((c) => c + 1)
                            onChanged()
                          }}
                        >
                          {t('Vincular en mapa')}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {device?.primary_ip ? (
              <div className="quick-links">
                <a className="button ghost small" href={`https://${device.primary_ip}`} target="_blank" rel="noreferrer">
                  <Icon name="external" size={14} /> {t('Web')}
                </a>
                <a className="button ghost small" href={`ssh://${device.primary_ip}`}>
                  <Icon name="server" size={14} /> SSH
                </a>
                <a className="button ghost small" href={`winbox://${device.primary_ip}`}>
                  <Icon name="devMikrotik" size={14} /> WinBox
                </a>
                <button type="button" className="button ghost small" onClick={() => setTab('mikrotik')}>
                  <Icon name="cpu" size={14} /> MikroTik Live
                </button>
                <button type="button" className="button ghost small" onClick={() => setTab('proxmox')}>
                  <Icon name="server" size={14} /> Proxmox VE
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'services' && device ? (
          <DeviceServicesPanel
            device={device}
            monitors={monitors}
            canWrite={canWrite}
            snmpCommunity={snmpCommunity}
            onMonitorsChange={setMonitors}
            onDeviceUpdated={(updated) => {
              if (updated) setDevice(updated)
              setRefreshCounter((c) => c + 1)
              onChanged()
            }}
          />
        ) : null}

        {tab === 'interfaces' ? (
          <div className="stack">
            {canWrite ? (
              <div className="action-row">
                <button
                  type="button"
                  className="button ghost small"
                  onClick={syncSNMPInterfaces}
                  disabled={syncingSNMP}
                >
                  <Icon name="refresh" size={13} /> {syncingSNMP ? t('Consultando SNMP…') : t('Sincronizar vía SNMP')}
                </button>
                <button type="button" className="button ghost small" onClick={() => setTab('mikrotik')}>
                  <Icon name="devMikrotik" size={13} /> {t('Ver / Sincronizar MikroTik')}
                </button>
              </div>
            ) : null}

            {interfaces.length === 0 ? (
              <EmptyState title={t('Sin interfaces')}>
                {t('Sincronizá vía SNMP o conectá RouterOS desde la pestaña MikroTik para descubrir todas las interfaces.')}
              </EmptyState>
            ) : (
              <>
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>{t('Interfaz')}</th>
                        <th>{t('Estado')}</th>
                        <th>MAC</th>
                        <th>{t('RX / TX')}</th>
                        <th>{t('Uso')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {interfaces.map((item) => {
                        const utilCol = utilizationColor(item.utilization)
                        return (
                          <tr
                            key={item.id}
                            className={selectedInterface === item.id ? 'selected-row' : ''}
                            onClick={() => setSelectedInterface(item.id)}
                            style={{ cursor: 'pointer' }}
                          >
                            <td>
                              <strong>{item.name}</strong>
                              <small>
                                #{item.if_index} · {item.speed_bps ? formatBps(item.speed_bps) : '—'}
                              </small>
                            </td>
                            <td>
                              <span
                                className={`dot status-${item.status === 'up' ? 'up' : item.status === 'down' ? 'down' : 'unknown'}`}
                              />{' '}
                              {item.status}
                            </td>
                            <td className="mono" style={{ fontSize: 10.5 }}>
                              {item.mac || '—'}
                            </td>
                            <td className="mono">
                              ↓{formatBps(item.rx_bps)}
                              <small>↑{formatBps(item.tx_bps)}</small>
                            </td>
                            <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                              <span className="iface-bar">
                                <span
                                  className="iface-bar-fill"
                                  style={{
                                    width: `${Math.min(100, Math.max(0, item.utilization || 0))}%`,
                                    background: utilCol,
                                  }}
                                />
                              </span>
                              {formatPercent(item.utilization)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {currentInterface ? (
                  <>
                    <div className="detail-list">
                      <div><span>{t('Interfaz seleccionada')}</span><strong>{currentInterface.name}</strong></div>
                      <div><span>ifIndex</span><strong className="mono">{currentInterface.if_index}</strong></div>
                      <div><span>MAC</span><strong className="mono">{currentInterface.mac || '—'}</strong></div>
                      <div><span>{t('Velocidad')}</span><strong className="mono">{formatBps(currentInterface.speed_bps)}</strong></div>
                    </div>
                    <div className="chart-card">
                      <div className="chart-head">
                        <span>{currentInterface.name} · {t('RX')}</span>
                        <b>{formatBps(latest(interfaceSeries.rx) ?? currentInterface.rx_bps)}</b>
                      </div>
                      <Sparkline points={interfaceSeries.rx?.points ?? []} color="var(--success)" ariaLabel={t('RX')} />
                    </div>
                    <div className="chart-card">
                      <div className="chart-head">
                        <span>{currentInterface.name} · {t('TX')}</span>
                        <b>{formatBps(latest(interfaceSeries.tx) ?? currentInterface.tx_bps)}</b>
                      </div>
                      <Sparkline points={interfaceSeries.tx?.points ?? []} color="var(--info)" ariaLabel={t('TX')} />
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {tab === 'mikrotik' && device ? (
          <MikroTikDevicePanel
            device={device}
            onSynced={() => {
              setRefreshCounter((c) => c + 1)
              onChanged()
            }}
          />
        ) : null}

        {tab === 'proxmox' && device ? (
          <ProxmoxDevicePanel
            device={device}
            mapId={element.map_id}
            onSynced={() => {
              setRefreshCounter((c) => c + 1)
              onChanged()
            }}
          />
        ) : null}

        {tab === 'vpn' && device ? <VpnDevicePanel device={device} /> : null}

        {tab === 'wifi' && wifiSummary ? (
          <div className="stack">
            <div className="action-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <strong>
                  {wifiSummary.apName} ({wifiSummary.controllerKind === 'unifi' ? 'UniFi' : 'Omada'})
                </strong>
                <div className="muted mono" style={{ fontSize: 12 }}>
                  {wifiSummary.clientsCount} {t('clientes')} · ↓ {formatBpsCompact(wifiSummary.rxBps)} · ↑{' '}
                  {formatBpsCompact(wifiSummary.txBps)}
                </div>
              </div>
              {onOpenWifiModal ? (
                <button type="button" className="button primary small" onClick={onOpenWifiModal}>
                  <Icon name="wifi" size={14} /> {t('Abrir vista completa WiFi')}
                </button>
              ) : null}
            </div>
            {wifiSummary.clients.length === 0 ? (
              <EmptyState title={t('Sin clientes WiFi en este AP')}>
                {t('No hay dispositivos inalámbricos asociados a este punto de acceso en este momento.')}
              </EmptyState>
            ) : (
              <div className="vpn-peers-table-wrap">
                <table className="data-table compact vpn-peers-table">
                  <thead>
                    <tr>
                      <th>{t('Cliente')}</th>
                      <th>SSID / {t('Banda')}</th>
                      <th>IP</th>
                      <th>{t('Señal')}</th>
                      <th>{t('Conectado')}</th>
                      <th style={{ textAlign: 'right' }}>{t('Tráfico')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wifiSummary.clients.map((c) => (
                      <tr key={c.mac}>
                        <td>
                          <strong>{c.name || c.hostname || c.mac}</strong>
                          <div className="muted mono" style={{ fontSize: 11 }}>{c.mac}</div>
                        </td>
                        <td>
                          <strong>{c.ssid || '—'}</strong>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {[c.band, c.channel ? `CH ${c.channel}` : '', c.radio_proto].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td className="mono">{c.ip || '—'}</td>
                        <td>
                          <span className={`wifi-signal-dot tone-${signalTone(c.rssi, c.signal_pct)}`} />{' '}
                          <span className="mono">{c.rssi ? `${c.rssi} dBm` : `${c.signal_pct ?? 0}%`}</span>
                        </td>
                        <td className="mono">{formatWifiUptime(c.uptime_sec)}</td>
                        <td className="mono" style={{ textAlign: 'right', fontSize: 12 }}>
                          <div>
                            <span style={{ color: '#46cfa4' }}>↓ {formatBpsCompact(c.rx_bps)}</span> ·{' '}
                            <span style={{ color: '#63aff7' }}>↑ {formatBpsCompact(c.tx_bps)}</span>
                          </div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {formatBytes(c.rx_bytes + c.tx_bytes)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}

        {tab === 'edit' && canWrite && device ? (
          <div className="stack">
            {/* Visual Icon Picker */}
            <div className="mk-card">
              <div className="mk-card-head">
                <h3>{t('Ícono en el mapa')}</h3>
                <button
                  type="button"
                  className={`button ghost tiny ${customIcon === '' ? 'active' : ''}`}
                  onClick={() => selectIconImmediate('')}
                >
                  {t('Automático')}
                </button>
              </div>
              <div className="icon-picker-grid">
                {DEVICE_ICON_CATALOG.map((item) => {
                  const isActive = customIcon === item.id || (customIcon === '' && currentIcon === item.id)
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`icon-picker-item ${customIcon === item.id ? 'active' : ''}`}
                      style={customIcon === '' && isActive ? { borderStyle: 'dashed', borderColor: 'var(--accent)' } : undefined}
                      onClick={() => selectIconImmediate(item.id)}
                      title={`${item.label} (${item.category})`}
                    >
                      <HardwareSvg kind={item.id} width={54} height={28} />
                      <span>{t(item.label)}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Core Device Form */}
            <form className="mk-card" onSubmit={saveDeviceDetails}>
              <div className="mk-card-head">
                <h3>{t('Propiedades del dispositivo')}</h3>
                <button
                  type="button"
                  className="button ghost tiny"
                  disabled={rescanning || (!primaryIP.trim() && !hostname.trim())}
                  onClick={() => void runQuickRescan()}
                  title={t('Vuelve a escanear MAC, fabricante, SNMP y servicios del equipo')}
                >
                  <Icon name="refresh" size={13} /> {rescanning ? t('Escaneando…') : t('Re-escanear MAC/Servicios')}
                </button>
              </div>
              <label className="field">
                <span>{t('Nombre')}</span>
                <input value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span>{t('IP primaria')}</span>
                  <input value={primaryIP} onChange={(e) => setPrimaryIP(e.target.value)} placeholder="10.87.0.1" />
                </label>
                <label className="field">
                  <span>MAC</span>
                  <input value={mac} onChange={(e) => setMac(e.target.value)} placeholder="dc:2c:6e:..." />
                </label>
              </div>
              <div className="form-grid">
                <label className="field">
                  <span>{t('Fabricante')}</span>
                  <input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="MikroTik, Ubiquiti…" />
                </label>
                <label className="field">
                  <span>{t('Modelo')}</span>
                  <input value={modelStr} onChange={(e) => setModelStr(e.target.value)} placeholder="RB5009, CRS326…" />
                </label>
              </div>
              <div className="form-grid">
                <label className="field">
                  <span>{t('Hostname')}</span>
                  <input value={hostname} onChange={(e) => setHostname(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('Sistema operativo')}</span>
                  <input value={osStr} onChange={(e) => setOsStr(e.target.value)} placeholder="RouterOS 7.16" />
                </label>
              </div>

              <div className="form-grid">
                <label className="field">
                  <span>{t('Estado')}</span>
                  <select value={statusVal} onChange={(e) => setStatusVal(e.target.value)}>
                    <option value="up">{t('Operativo')}</option>
                    <option value="down">{t('Caído')}</option>
                    <option value="degraded">{t('Degradado')}</option>
                    <option value="maintenance">{t('Mantenimiento')}</option>
                    <option value="unreachable">{t('Inalcanzable')}</option>
                    <option value="unknown">{t('Desconocido')}</option>
                  </select>
                </label>
                <label className="field">
                  <span>{t('Comunidad SNMP v2c')}</span>
                  <input value={snmpCommunity} onChange={(e) => setSnmpCommunity(e.target.value)} placeholder="public" />
                </label>
              </div>

              <label className="field">
                <span>{t('Dependencia padre (Root-Cause)')}</span>
                <select value={parentDevId} onChange={(e) => setParentDevId(e.target.value)}>
                  <option value="">{t('Sin dependencia (nodo raíz)')}</option>
                  {allDevices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} {d.primary_ip ? `(${d.primary_ip})` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <div className="action-row">
                <button type="submit" className="button primary small" disabled={saving}>
                  {saving ? t('Guardando…') : t('Guardar cambios')}
                </button>
                <button type="button" className="button ghost small" onClick={() => setTab('services')}>
                  <Icon name="services" size={14} /> {t('Editar servicios')} ({monitors.length})
                </button>
                <button type="button" className="button ghost small" onClick={() => setTab('mikrotik')}>
                  <Icon name="devMikrotik" size={14} /> {t('Conexión MikroTik…')}
                </button>
              </div>
            </form>

            {/* Templates & GIS */}
            <div className="mk-card">
              <div className="mk-card-head">
                <h3>{t('Plantillas y ubicación GIS')}</h3>
              </div>
              {templates.length > 0 ? (
                <div className="inline-action">
                  <select value={selectedTemplate} onChange={(e) => setSelectedTemplate(e.target.value)}>
                    <option value="">{t('Aplicar plantilla de monitores…')}</option>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="button ghost small"
                    type="button"
                    disabled={!selectedTemplate}
                    onClick={async () => {
                      if (!selectedTemplate) return
                      try {
                        const r = await api.applyDeviceTemplate(deviceId, selectedTemplate)
                        setActionMsg(t('Plantilla aplicada: {n} monitores creados', { n: r.monitors_created }))
                        setSelectedTemplate('')
                        setRefreshCounter((c) => c + 1)
                      } catch (err) {
                        setError(err instanceof Error ? err.message : t('Error'))
                      }
                    }}
                  >
                    {t('Aplicar')}
                  </button>
                </div>
              ) : null}

              <div className="form-grid">
                <label className="field">
                  <span>{t('Latitud (GIS)')}</span>
                  <input value={latStr} placeholder="-34.6037" onChange={(e) => setLatStr(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('Longitud (GIS)')}</span>
                  <input value={lngStr} placeholder="-58.3816" onChange={(e) => setLngStr(e.target.value)} />
                </label>
              </div>
              <div className="action-row">
                <button
                  className="button ghost small"
                  type="button"
                  onClick={async () => {
                    const lat = Number(latStr)
                    const lng = Number(lngStr)
                    if (!latStr.trim() && !lngStr.trim()) {
                      await api.patchDevice(deviceId, { clear_geo: true })
                      setActionMsg(t('Coordenadas eliminadas'))
                      onChanged()
                      return
                    }
                    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                      setError(t('Coordenadas inválidas'))
                      return
                    }
                    await api.patchDevice(deviceId, { lat, lng })
                    setActionMsg(t('Coordenadas GIS guardadas'))
                    onChanged()
                  }}
                >
                  {t('Guardar coordenadas GIS')}
                </button>
              </div>
            </div>

            {mode === 'edit' || canWrite ? (
              <div className="edit-actions">
                <button className="button danger" onClick={removeElement} disabled={deleting}>
                  <Icon name="trash" size={15} /> {deleting ? t('Quitando…') : t('Quitar del mapa')}
                </button>
                <p className="hint">{t('Quitar del mapa no elimina el dispositivo ni su monitoreo.')}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'security' ? (
          <div className="stack">
            <div className="notice">
              <Icon name="shield" size={16} />
              <div>
                <strong>{t('Un drop no prueba un ataque.')}</strong>{' '}
                {t('Los escaneos, drops y bloqueos se muestran por separado y provienen de eventos reales de firewall. La geolocalización es aproximada.')}
              </div>
            </div>
            <div className="security-counts">
              {(['incident', 'block', 'scan', 'drop'] as const).map((kind) => (
                <div key={kind} className={`sec-count kind-${kind}`}>
                  <span>{securityKindLabel(kind)}</span>
                  <strong>{securityEvents.filter((event) => event.kind === kind).length}</strong>
                </div>
              ))}
            </div>
            {securityEvents.length === 0 ? (
              <EmptyState title={t('Sin eventos de seguridad')}>{t('No hay eventos recientes para este dispositivo.')}</EmptyState>
            ) : (
              <div className="event-list">
                {securityEvents.map((event) => (
                  <button key={event.id || event.source_event_id} className="event-row" onClick={() => openIP(event.src_ip)}>
                    <div className="event-main">
                      <span className={`badge kind-${event.kind}`}>{securityKindLabel(event.kind)}</span>
                      <strong>{event.src_ip}</strong>
                      <span className="muted">{event.country} · {event.asn}</span>
                      <SeverityBadge severity={event.severity} />
                    </div>
                    <div className="event-meta">
                      <span>:{event.dst_port ?? '—'}</span>
                      <span>{relativeTime(event.occurred_at)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
            {ipDetail ? <IPDetailPanel detail={ipDetail} onClose={() => setIpDetail(null)} /> : null}
          </div>
        ) : null}

        {tab === 'events' ? (
          <div className="stack">
            {events.length === 0 ? (
              <EmptyState title={t('Sin eventos operativos')}>{t('Los eventos aparecerán acá cuando el motor de monitoreo los genere.')}</EmptyState>
            ) : (
              <div className="event-list">
                {events.map((event) => (
                  <div key={event.id} className="event-row static">
                    <div className="event-main">
                      <span className={`badge severity-${event.severity}`}>{severityLabel(event.severity)}</span>
                      <strong>{event.message}</strong>
                    </div>
                    <div className="event-meta">
                      <span>{event.source}</span>
                      <span>{formatDateTime(event.occurred_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <div className="inspector-foot">
        <span>{t('Fuente: {source}', { source: source ? sourceLabel(source) : t('sin datos') })}</span>
        <span>{t('Retención: 30 min en esta vista')}</span>
      </div>
      </aside>
    </div>
  )
}

function findMetric(series: MetricSeries[], metric: string): MetricSeries | undefined {
  return series.find((item) => item.metric === metric && item.interface_id === null)
}

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function IPDetailPanel({ detail, onClose }: { detail: IPDetail; onClose: () => void }) {
  const t = useT()
  return (
    <div className="ip-detail">
      <div className="ip-detail-head">
        <div>
          <strong>{detail.ip}</strong>
          <span>{detail.country || '—'} · {detail.asn || '—'} · {t('{n} eventos', { n: detail.count })}</span>
        </div>
        <PopupCloseButton size="sm" onClick={onClose} label={t('Cerrar detalle IP')} />
      </div>
      <div className="ip-detail-grid">
        <div><span>{t('Primera vez')}</span><strong>{formatDateTime(detail.first_seen)}</strong></div>
        <div><span>{t('Última vez')}</span><strong>{formatDateTime(detail.last_seen)}</strong></div>
        <div><span>{t('Bloqueada')}</span><strong>{detail.blocked ? t('Sí ({aliases})', { aliases: detail.block_aliases.join(', ') }) : t('No')}</strong></div>
        <div><span>{t('Puertos')}</span><strong>{detail.ports.join(', ') || '—'}</strong></div>
        <div><span>{t('Dispositivos')}</span><strong>{detail.devices.join(', ') || '—'}</strong></div>
        <div><span>{t('Tipos')}</span><strong>{Object.entries(detail.by_kind).map(([kind, count]) => `${securityKindLabel(kind)} ${count}`).join(' · ') || '—'}</strong></div>
      </div>
      <p className="hint">{t('GeoIP aproximada. Un bloqueo no implica ataque confirmado.')}</p>
    </div>
  )
}

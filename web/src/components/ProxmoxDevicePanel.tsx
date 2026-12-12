import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type {
  Device,
  DeviceProxmoxConfig,
  DiscoveredSwitchPort,
  NetworkInterface,
  ProxmoxGuest,
  ProxmoxLiveResponse,
  ProxmoxNetworkSettings,
  ProxmoxTestResponse,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useT } from '../i18n'
import { formatBps } from '../utils/format'
import { EmptyState } from './Indicators'
import { Icon } from './Icons'

type SubTab = 'vms' | 'lxcs' | 'storage' | 'network' | 'tasks'

interface Props {
  device: Device
  mapId?: string
  onSynced: () => void
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

function formatTaskTime(ts: number): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function ProxmoxDevicePanel({ device, mapId, onSynced }: Props) {
  const t = useT()
  const { canWrite } = useAuth()

  const [cfg, setCfg] = useState<DeviceProxmoxConfig | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [host, setHost] = useState(device.primary_ip || '')
  const [port, setPort] = useState('8006')
  const [verifyTLS, setVerifyTLS] = useState(false)
  const [authType, setAuthType] = useState<'token' | 'password'>('token')
  const [tokenID, setTokenID] = useState('')
  const [tokenSecret, setTokenSecret] = useState('')
  const [username, setUsername] = useState('root@pam')
  const [password, setPassword] = useState('')
  const [nodeName, setNodeName] = useState('')

  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [testResult, setTestResult] = useState<ProxmoxTestResponse | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const [live, setLive] = useState<ProxmoxLiveResponse | null>(null)
  const [liveLoading, setLiveLoading] = useState(false)
  const [subTab, setSubTab] = useState<SubTab>('vms')
  const [selectedNode, setSelectedNode] = useState<string>('all')
  const [filter, setFilter] = useState('')

  // Network settings & Switch Port discovery/binding state
  const [netSettings, setNetSettings] = useState<ProxmoxNetworkSettings>({
    ignore_bridge_slaves: true,
    disabled_interfaces: [],
    switch_uplinks: {},
  })
  const [savingNetSettings, setSavingNetSettings] = useState(false)
  const [discoveringPorts, setDiscoveringPorts] = useState(false)
  const [discoveredPorts, setDiscoveredPorts] = useState<DiscoveredSwitchPort[] | null>(null)
  const [probedSwitchCount, setProbedSwitchCount] = useState(0)
  const [hostMACs, setHostMACs] = useState<string[]>([])

  const [switchDevices, setSwitchDevices] = useState<Device[]>([])
  const [bindPveIface, setBindPveIface] = useState('vmbr0')
  const [bindSwitchID, setBindSwitchID] = useState('')
  const [switchPorts, setSwitchPorts] = useState<NetworkInterface[]>([])
  const [bindPortID, setBindPortID] = useState('')
  const [bindPortCustom, setBindPortCustom] = useState('')
  const [bindingUplink, setBindingUplink] = useState(false)

  const loadConfig = useCallback(async () => {
    try {
      const c = await api.deviceProxmoxConfig(device.id)
      setCfg(c)
      setHost(c.host || device.primary_ip || '')
      setPort(String(c.port || 8006))
      setVerifyTLS(Boolean(c.verify_tls))
      setAuthType(c.auth_type === 'password' ? 'password' : 'token')
      setTokenID(c.token_id || '')
      setUsername(c.username || 'root@pam')
      setNodeName(c.node || '')
      setShowForm(!c.configured)
      return c
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar la configuración de Proxmox'))
      return null
    }
  }, [device.id, device.primary_ip, t])

  const loadLive = useCallback(async () => {
    setLiveLoading(true)
    setError('')
    try {
      const res = await api.deviceProxmoxLive(device.id)
      setLive(res)
      if (res.network_settings) {
        setNetSettings(res.network_settings)
      }
      if (res.networks.length > 0 && !res.networks.some((n) => n.iface === bindPveIface)) {
        const firstBridge = res.networks.find((n) => n.type === 'bridge') ?? res.networks[0]
        if (firstBridge) setBindPveIface(firstBridge.iface)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo consultar Proxmox VE'))
    } finally {
      setLiveLoading(false)
    }
  }, [bindPveIface, device.id, t])

  useEffect(() => {
    let active = true
    setTestResult(null)
    setNotice('')
    setError('')
    setTokenSecret('')
    setPassword('')
    setSelectedNode('all')
    setDiscoveredPorts(null)
    loadConfig().then((c) => {
      if (active && c?.configured) {
        void loadLive()
      } else if (active) {
        setLive(null)
      }
    })
    if (canWrite) {
      api
        .devices()
        .then((res) => {
          if (!active) return
          const cands = res.items.filter((d) => d.id !== device.id)
          // Prioritize switches, MikroTiks, and routers at the top of the dropdown.
          const rank = (d: Device) => {
            const hay = `${d.name} ${d.vendor} ${d.model} ${String(d.config?.icon ?? '')}`.toLowerCase()
            if (hay.includes('switch') || hay.includes('devswitch') || hay.includes('crs')) return 0
            if (hay.includes('mikrotik') || hay.includes('router') || hay.includes('devmikrotik')) return 1
            return 2
          }
          cands.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
          setSwitchDevices(cands)
        })
        .catch(() => undefined)
    }
    return () => {
      active = false
    }
  }, [canWrite, device.id, loadConfig, loadLive])

  useEffect(() => {
    if (!bindSwitchID) {
      setSwitchPorts([])
      setBindPortID('')
      return
    }
    let active = true
    api
      .interfaces(bindSwitchID)
      .then((r) => {
        if (!active) return
        setSwitchPorts(r.items)
        setBindPortID(r.items[0]?.id ?? '')
      })
      .catch(() => active && setSwitchPorts([]))
    return () => {
      active = false
    }
  }, [bindSwitchID])

  function formPayload() {
    return {
      host: host.trim(),
      port: Number(port) || 8006,
      verify_tls: verifyTLS,
      auth_type: authType,
      token_id: tokenID.trim() || undefined,
      token_secret: tokenSecret.trim() || undefined,
      username: username.trim() || undefined,
      password: password || undefined,
      node: nodeName.trim() || undefined,
    }
  }

  async function handleTest() {
    setTesting(true)
    setError('')
    setNotice('')
    setTestResult(null)
    try {
      const res = await api.testDeviceProxmox(device.id, formPayload())
      setTestResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al probar la conexión con Proxmox'))
    } finally {
      setTesting(false)
    }
  }

  async function handleSave() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await api.saveDeviceProxmoxConfig(device.id, formPayload())
      setCfg(saved)
      setTokenSecret('')
      setPassword('')
      setShowForm(false)
      setNotice(t('Conexión Proxmox VE guardada cifrada (AES-256).'))
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo guardar la conexión Proxmox'))
    } finally {
      setSaving(false)
    }
  }

  async function handleSync(importGuests: boolean, syncMode: 'cluster' | 'node') {
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const res = await api.syncDeviceProxmox(device.id, {
        ...formPayload(),
        import_guests: importGuests,
        sync_mode: syncMode,
        map_id: importGuests ? mapId : undefined,
      })
      if (importGuests) {
        const cleaned = res.stale_links_removed ? t(', {n} enlaces duplicados corregidos', { n: res.stale_links_removed }) : ''
        setNotice(
          t('Proxmox ({mode}): {nodes} nodo(s), {vms} VMs, {lxcs} LXCs ({created} nuevos, {added} en mapa{cleaned}).', {
            mode: syncMode === 'cluster' ? 'cluster' : 'nodo local',
            nodes: res.nodes_synced ?? 1,
            vms: res.vms_found,
            lxcs: res.lxcs_found,
            created: res.guests_created,
            added: res.map_elements_added,
            cleaned,
          }),
        )
      } else {
        setNotice(
          t('Host sincronizado: Proxmox {ver}, {ifaces} interfaces de red.', {
            ver: res.version || 'VE',
            ifaces: res.interfaces_synced,
          }),
        )
      }
      onSynced()
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo sincronizar Proxmox'))
    } finally {
      setSyncing(false)
    }
  }

  async function handleDeleteConfig() {
    if (!window.confirm(t('¿Eliminar las credenciales de Proxmox de este equipo?'))) return
    try {
      await api.deleteDeviceProxmoxConfig(device.id)
      setLive(null)
      setTestResult(null)
      setNotice(t('Credenciales de Proxmox eliminadas.'))
      await loadConfig()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron eliminar las credenciales'))
    }
  }

  async function updateNetworkSettings(patch: { ignore_bridge_slaves?: boolean; disabled_interfaces?: string[] }) {
    setSavingNetSettings(true)
    setError('')
    try {
      const res = await api.saveProxmoxNetworkSettings(device.id, patch)
      setNetSettings(res.network_settings)
      setNotice(t('Política de monitoreo de interfaces / bridges actualizada.'))
      onSynced()
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo actualizar la configuración de red'))
    } finally {
      setSavingNetSettings(false)
    }
  }

  async function toggleInterfaceMonitoring(ifaceName: string, currentlyMonitored: boolean) {
    const lower = ifaceName.toLowerCase()
    const current = new Set(netSettings.disabled_interfaces.map((s) => s.toLowerCase()))
    let next: string[]
    if (currentlyMonitored) {
      current.add(lower)
      next = [...netSettings.disabled_interfaces.filter((s) => s.toLowerCase() !== lower), ifaceName]
    } else {
      next = netSettings.disabled_interfaces.filter((s) => s.toLowerCase() !== lower)
    }
    await updateNetworkSettings({ disabled_interfaces: next })
  }

  async function handleDiscoverSwitchPorts() {
    setDiscoveringPorts(true)
    setError('')
    setNotice('')
    try {
      const res = await api.discoverProxmoxSwitchPorts(device.id)
      setDiscoveredPorts(res.matches)
      setProbedSwitchCount(res.probed_switches)
      setHostMACs(res.host_macs)
      if (res.matches.length === 0) {
        setNotice(
          t('Escaneados {n} switches/routers por MAC ({macs} MACs del host) sin coincidencias en tablas FDB. Podés asignar la boca manualmente abajo.', {
            n: res.probed_switches,
            macs: res.host_macs.length,
          }),
        )
      } else {
        setNotice(t('Detectadas {n} bocas de switch vía tabla MAC/FDB.', { n: res.matches.length }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo escanear la tabla MAC de los switches'))
    } finally {
      setDiscoveringPorts(false)
    }
  }

  async function handleBindUplink(payload: {
    proxmox_iface: string
    switch_device_id: string
    switch_interface_id?: string
    switch_port_name?: string
    mac?: string
    vlan?: number
    source?: string
  }) {
    setBindingUplink(true)
    setError('')
    setNotice('')
    try {
      const res = await api.bindProxmoxUplink(device.id, { ...payload, map_id: mapId })
      const linkMsg = res.map_link_created
        ? t(' · enlace creado en el mapa')
        : res.map_link_updated
          ? t(' · enlace del mapa actualizado')
          : ''
      setNotice(
        t('Vinculado {pve} ↔ {sw} ({port}){link}.', {
          pve: res.uplink.proxmox_iface,
          sw: res.uplink.switch_name || 'Switch',
          port: res.uplink.switch_port_name || 'puerto',
          link: linkMsg,
        }),
      )
      onSynced()
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo vincular la boca del switch'))
    } finally {
      setBindingUplink(false)
    }
  }

  const q = filter.trim().toLowerCase()
  const matchesNode = useCallback(
    (node: string) => selectedNode === 'all' || node.toLowerCase() === selectedNode.toLowerCase(),
    [selectedNode],
  )

  const filterGuests = useCallback(
    (list: ProxmoxGuest[]) =>
      list.filter((g) => {
        if (!matchesNode(g.node)) return false
        if (!q) return true
        return (
          g.name.toLowerCase().includes(q) ||
          String(g.vmid).includes(q) ||
          (g.ip || '').toLowerCase().includes(q) ||
          (g.node || '').toLowerCase().includes(q) ||
          (g.tags || '').toLowerCase().includes(q)
        )
      }),
    [matchesNode, q],
  )

  const visibleNodes = useMemo(
    () => (live?.nodes ?? []).filter((n) => matchesNode(n.node)),
    [live?.nodes, matchesNode],
  )
  const filteredVMs = useMemo(() => filterGuests(live?.vms ?? []), [filterGuests, live?.vms])
  const filteredLXCs = useMemo(() => filterGuests(live?.lxcs ?? []), [filterGuests, live?.lxcs])
  const filteredStorage = useMemo(() => {
    const items = (live?.storages ?? []).filter((s) => matchesNode(s.node))
    if (!q) return items
    return items.filter(
      (s) =>
        s.storage.toLowerCase().includes(q) ||
        s.type.toLowerCase().includes(q) ||
        s.content.toLowerCase().includes(q),
    )
  }, [live?.storages, matchesNode, q])
  const filteredNet = useMemo(() => {
    const items = (live?.networks ?? []).filter((n) => matchesNode(n.node))
    if (!q) return items
    return items.filter(
      (n) =>
        n.iface.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        (n.cidr || n.address || '').toLowerCase().includes(q) ||
        (n.ports || '').toLowerCase().includes(q),
    )
  }, [live?.networks, matchesNode, q])

  const renderGuestTable = (guests: ProxmoxGuest[], emptyLabel: string) => {
    if (guests.length === 0) {
      return <EmptyState title={emptyLabel} />
    }
    return (
      <div className="table-wrap">
        <table className="data-table compact">
          <thead>
            <tr>
              <th>VMID / {t('Nombre')}</th>
              <th>{t('Estado')}</th>
              <th>CPU</th>
              <th>RAM</th>
              <th>{t('Red (RX / TX)')}</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {guests.map((g) => {
              const running = g.status === 'running'
              return (
                <tr key={`${g.node}-${g.kind}-${g.vmid}`}>
                  <td>
                    <strong>{g.name || `${g.kind}-${g.vmid}`}</strong>
                    <small className="mono">
                      #{g.vmid} · <b>{g.node}</b>
                      {g.os_type ? ` · ${g.os_type}` : ''}
                      {g.template ? ' · template' : ''}
                    </small>
                  </td>
                  <td>
                    <span className={`dot status-${running ? 'up' : 'down'}`} /> {g.status}
                    {running && g.uptime > 0 ? <small className="mono">{formatUptime(g.uptime)}</small> : null}
                  </td>
                  <td className="mono">
                    {running ? `${g.cpu_percent.toFixed(1)}%` : '—'}
                    <small>{g.cpus} vCPU</small>
                  </td>
                  <td className="mono">
                    {running ? `${g.mem_percent.toFixed(0)}%` : '—'}
                    <small>
                      {running ? `${formatBytes(g.mem_used)} / ` : ''}
                      {formatBytes(g.mem_total)}
                    </small>
                  </td>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }} title={`Total RX ${formatBytes(g.net_in)} / TX ${formatBytes(g.net_out)}`}>
                    {running ? (
                      <>
                        <span style={{ color: 'var(--accent)' }}>↓{formatBps(g.net_rx_bps)}</span>
                        <small style={{ color: 'var(--info)' }}>↑{formatBps(g.net_tx_bps)}</small>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="mono" style={{ fontSize: 10.5 }}>
                    {g.ip || '—'}
                    {g.mac ? <small>{g.mac}</small> : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  const isCluster = Boolean(live?.cluster?.is_cluster && (live?.cluster?.nodes?.length ?? 0) > 1)

  return (
    <div className="stack">
      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}

      {/* Connection Settings Card */}
      <div className="mk-card">
        <div className="mk-card-head">
          <div>
            <h3>{t('Conexión Proxmox VE (/api2/json)')}</h3>
            {cfg?.configured ? (
              <small className="muted">
                https://{cfg.host}:{cfg.port} · {cfg.auth_type === 'token' ? cfg.token_id : cfg.username}
                {cfg.node ? ` · nodo ${cfg.node}` : live?.local_node ? ` · local ${live.local_node}` : ''}
              </small>
            ) : (
              <small className="muted">
                {t('Conectá vía API Token o usuario para traer cluster, nodos, VMs, LXCs, tráfico y puertos de switch.')}
              </small>
            )}
          </div>
          <div className="action-row">
            {cfg?.configured ? (
              <button type="button" className="button ghost tiny" onClick={() => setShowForm((v) => !v)}>
                {showForm ? t('Ocultar ajustes') : t('Ajustes')}
              </button>
            ) : null}
            {cfg?.configured ? (
              <button type="button" className="button ghost tiny" onClick={() => void loadLive()} disabled={liveLoading}>
                <Icon name="refresh" size={13} /> {liveLoading ? t('Leyendo…') : t('Actualizar')}
              </button>
            ) : null}
          </div>
        </div>

        {showForm && canWrite ? (
          <div className="stack">
            <div className="form-grid">
              <label className="field">
                <span>{t('Host / IP')}</span>
                <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="10.87.0.10" />
              </label>
              <label className="field">
                <span>{t('Puerto')}</span>
                <input value={port} onChange={(e) => setPort(e.target.value)} placeholder="8006" />
              </label>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>{t('Autenticación')}</span>
                <select value={authType} onChange={(e) => setAuthType(e.target.value as 'token' | 'password')}>
                  <option value="token">{t('API Token (recomendado)')}</option>
                  <option value="password">{t('Usuario y contraseña')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t('Nodo específico (vacío = detectar cluster)')}</span>
                <input value={nodeName} onChange={(e) => setNodeName(e.target.value)} placeholder="pve01" />
              </label>
            </div>

            {authType === 'token' ? (
              <>
                <label className="field">
                  <span>{t('Token ID')}</span>
                  <input
                    value={tokenID}
                    onChange={(e) => setTokenID(e.target.value)}
                    placeholder="monitor@pve!monitorloom"
                  />
                </label>
                <label className="field">
                  <span>
                    {t('Token Secret')}
                    {cfg?.has_secret ? ` (${t('guardado cifrado — dejar vacío para conservar')})` : ''}
                  </span>
                  <input
                    type="password"
                    value={tokenSecret}
                    onChange={(e) => setTokenSecret(e.target.value)}
                    placeholder={cfg?.has_secret ? '••••••••' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}
                    autoComplete="new-password"
                  />
                </label>
              </>
            ) : (
              <div className="form-grid">
                <label className="field">
                  <span>{t('Usuario')}</span>
                  <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root@pam" />
                </label>
                <label className="field">
                  <span>{t('Contraseña')}</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={cfg?.has_secret ? '••••••••' : t('Contraseña de Proxmox')}
                    autoComplete="new-password"
                  />
                </label>
              </div>
            )}

            <label className="checkbox-row">
              <input type="checkbox" checked={verifyTLS} onChange={(e) => setVerifyTLS(e.target.checked)} />
              <span>{t('Verificar certificado TLS (desactivar para certificados autofirmados de Proxmox)')}</span>
            </label>

            <div className="action-row" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="button ghost small" onClick={handleTest} disabled={testing || !host.trim()}>
                {testing ? t('Probando…') : t('Probar conexión')}
              </button>
              <button type="button" className="button primary small" onClick={handleSave} disabled={saving || !host.trim()}>
                {saving ? t('Guardando…') : t('Guardar conexión')}
              </button>
              {cfg?.configured ? (
                <button type="button" className="button danger tiny" onClick={handleDeleteConfig}>
                  {t('Quitar')}
                </button>
              ) : null}
            </div>

            {testResult ? (
              <div className={testResult.ok ? 'notice' : 'form-error'}>
                {testResult.ok ? (
                  <>
                    <strong>{t('Conexión exitosa')}</strong> · Proxmox VE {testResult.version} ({testResult.latency_ms?.toFixed(0)} ms)
                    {testResult.cluster_name ? ` · Cluster: ${testResult.cluster_name}` : ''}
                    {testResult.nodes?.length ? ` · Nodos: ${testResult.nodes.join(', ')}` : ''}
                  </>
                ) : (
                  <>
                    <strong>{t('Error de conexión')}:</strong> {testResult.error}
                    {testResult.hint ? <div style={{ marginTop: 4 }}>{testResult.hint}</div> : null}
                  </>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Cluster Topology Banner + Per-Node Filter */}
      {live?.connected && isCluster ? (
        <div className="mk-card">
          <div className="mk-card-head">
            <div>
              <h3>
                Cluster: {live.cluster.name || 'Proxmox Cluster'}{' '}
                <span className={`rollup-pill ${live.cluster.quorate ? 'up' : 'down'}`} style={{ marginLeft: 6 }}>
                  {live.cluster.quorate ? 'Quorum OK' : 'Sin quorum'}
                </span>
              </h3>
              <small className="muted">
                {t('{n} nodos detectados · cada VM/LXC se vincula únicamente a su nodo propietario', {
                  n: live.cluster.nodes.length,
                })}
              </small>
            </div>
          </div>
          <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className={`button ghost tiny ${selectedNode === 'all' ? 'active' : ''}`}
              onClick={() => setSelectedNode('all')}
            >
              {t('Todos')} ({live.nodes.length})
            </button>
            {live.cluster.nodes.map((cn) => (
              <button
                key={cn.name}
                type="button"
                className={`button ghost tiny ${selectedNode === cn.name ? 'active' : ''}`}
                onClick={() => setSelectedNode(cn.name)}
              >
                <span className={`dot status-${cn.online ? 'up' : 'down'}`} /> {cn.name}
                {cn.local ? ' ★' : ''}
                {cn.ip ? ` (${cn.ip})` : ''}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Sync actions bar */}
      {cfg?.configured && canWrite ? (
        <div className="action-row" style={{ flexWrap: 'wrap' }}>
          {isCluster ? (
            <>
              <button
                type="button"
                className="button primary small"
                onClick={() => void handleSync(true, 'cluster')}
                disabled={syncing}
                title={t('Crea/actualiza todos los nodos del cluster en el mapa y vincula cada VM/LXC únicamente a su nodo dueño (elimina duplicados)')}
              >
                <Icon name="plus" size={13} />{' '}
                {syncing ? t('Sincronizando…') : t('Sincronizar Cluster completo al mapa')}
              </button>
              <button
                type="button"
                className="button ghost small"
                onClick={() => void handleSync(true, 'node')}
                disabled={syncing}
                title={t('Importa solo las VMs y LXCs que corren en este nodo local y limpia enlaces de otros nodos')}
              >
                {t('Solo nodo local ({n})', { n: live?.local_node || cfg.node || 'local' })}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button primary small"
              onClick={() => void handleSync(true, 'node')}
              disabled={syncing}
              title={t('Importa VMs y LXCs al inventario y los enlaza como rama de este Proxmox en el mapa')}
            >
              <Icon name="plus" size={13} />{' '}
              {syncing
                ? t('Sincronizando…')
                : mapId
                  ? t('Importar VMs y LXCs al mapa')
                  : t('Importar VMs y LXCs al inventario')}
            </button>
          )}
          <button type="button" className="button ghost small" onClick={() => void handleSync(false, 'node')} disabled={syncing}>
            <Icon name="refresh" size={13} /> {t('Solo Host')}
          </button>
        </div>
      ) : null}

      {live && !live.connected && live.error ? (
        <div className="form-error">
          <strong>{t('Sin conexión a Proxmox VE')} ({live.host}):</strong> {live.error}
        </div>
      ) : null}

      {/* Live node telemetry */}
      {live?.connected && visibleNodes.length > 0 ? (
        <>
          {visibleNodes.map((node) => (
            <div key={node.node} className="mk-hero">
              <div className="mk-hero-head">
                <div className="mk-hero-title">
                  <strong>
                    {node.node}{' '}
                    {node.local ? <span className="rollup-pill up" style={{ fontSize: 9.5 }}>local</span> : null}{' '}
                    <span className="muted mono" style={{ fontWeight: 500, fontSize: 11 }}>
                      Proxmox VE {live.version || node.version}
                      {node.ip ? ` · ${node.ip}` : ''}
                    </span>
                  </strong>
                  <span>
                    {node.cpu_cores} cores{node.cpu_model ? ` · ${node.cpu_model}` : ''}
                    {node.kernel ? ` · ${node.kernel}` : ''}
                  </span>
                </div>
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {live.vms.filter((v) => v.node === node.node).length} VMs ·{' '}
                  {live.lxcs.filter((c) => c.node === node.node).length} LXC · {live.latency_ms?.toFixed(0)}ms
                </span>
              </div>

              <div className="mk-meters">
                <div className="mk-meter">
                  <div className="mk-meter-head">
                    <span>CPU</span>
                    <b>{node.cpu_percent.toFixed(1)}%</b>
                  </div>
                  <div className="dhc-bar-track">
                    <div
                      className="dhc-bar-fill"
                      style={{
                        width: `${Math.min(100, node.cpu_percent)}%`,
                        background: node.cpu_percent > 85 ? 'var(--danger)' : 'var(--accent)',
                      }}
                    />
                  </div>
                  <small>{node.load_avg.length > 0 ? `Load: ${node.load_avg.join(' / ')}` : `${node.cpu_cores} vCPU`}</small>
                </div>
                <div className="mk-meter">
                  <div className="mk-meter-head">
                    <span>RAM</span>
                    <b>{node.mem_percent.toFixed(1)}%</b>
                  </div>
                  <div className="dhc-bar-track">
                    <div
                      className="dhc-bar-fill"
                      style={{
                        width: `${Math.min(100, node.mem_percent)}%`,
                        background: node.mem_percent > 85 ? 'var(--danger)' : 'var(--info)',
                      }}
                    />
                  </div>
                  <small>
                    {formatBytes(node.mem_used)} / {formatBytes(node.mem_total)}
                  </small>
                </div>
                <div className="mk-meter">
                  <div className="mk-meter-head">
                    <span>Rootfs</span>
                    <b>{node.disk_percent.toFixed(1)}%</b>
                  </div>
                  <div className="dhc-bar-track">
                    <div
                      className="dhc-bar-fill"
                      style={{
                        width: `${Math.min(100, node.disk_percent)}%`,
                        background: node.disk_percent > 85 ? 'var(--warning)' : 'var(--success)',
                      }}
                    />
                  </div>
                  <small>
                    Uptime {formatUptime(node.uptime)} · {formatBytes(node.disk_used)} / {formatBytes(node.disk_total)}
                  </small>
                </div>
              </div>
            </div>
          ))}

          <div className="mk-subtabs" role="tablist">
            {(
              [
                ['vms', `VMs (${filteredVMs.length})`],
                ['lxcs', `LXC (${filteredLXCs.length})`],
                ['network', `${t('Red / Switch')} (${filteredNet.length})`],
                ['storage', `Storage (${filteredStorage.length})`],
                ['tasks', `${t('Tareas')} (${live.tasks.length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={subTab === id}
                className={subTab === id ? 'active' : ''}
                onClick={() => setSubTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            className="search-input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('Filtrar por nombre, VMID, IP, interfaz o nodo…')}
          />

          {subTab === 'vms' ? renderGuestTable(filteredVMs, t('Sin máquinas virtuales QEMU')) : null}
          {subTab === 'lxcs' ? renderGuestTable(filteredLXCs, t('Sin contenedores LXC')) : null}

          {subTab === 'network' ? (
            <div className="stack">
              {/* Bridge slave suppression & rollup policy */}
              {canWrite ? (
                <div className="mk-card">
                  <div className="mk-card-head">
                    <h3>{t('Control de bridges y bocas de switch')}</h3>
                    <button
                      type="button"
                      className="button primary tiny"
                      onClick={() => void handleDiscoverSwitchPorts()}
                      disabled={discoveringPorts}
                      title={t('Busca las MACs de este Proxmox en tablas FDB de MikroTik y switches SNMP')}
                    >
                      <Icon name="refresh" size={12} />{' '}
                      {discoveringPorts ? t('Escaneando MACs…') : t('Detectar boca por MAC')}
                    </button>
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={netSettings.ignore_bridge_slaves}
                      disabled={savingNetSettings}
                      onChange={(e) => void updateNetworkSettings({ ignore_bridge_slaves: e.target.checked })}
                    />
                    <span>
                      {t('Desactivar monitoreo de interfaces físicas dentro del bridge (mostrar caída directo en el bridge)')}
                    </span>
                  </label>

                  {/* Auto-discovered switch ports via MAC/FDB */}
                  {discoveredPorts !== null ? (
                    <div className="stack" style={{ marginTop: 6 }}>
                      <small className="muted mono">
                        {t('Switches consultados')}: {probedSwitchCount} · MACs: {hostMACs.join(', ') || '—'}
                      </small>
                      {discoveredPorts.length > 0 ? (
                        <div className="table-wrap">
                          <table className="data-table compact">
                            <thead>
                              <tr>
                                <th>Switch</th>
                                <th>{t('Boca')}</th>
                                <th>MAC / VLAN</th>
                                <th>{t('Interfaz PVE')}</th>
                                <th />
                              </tr>
                            </thead>
                            <tbody>
                              {discoveredPorts.map((m) => (
                                <tr key={`${m.switch_device_id}-${m.port_name}-${m.mac}`}>
                                  <td>
                                    <strong>{m.switch_name}</strong>
                                    <small className="mono">{m.switch_ip}</small>
                                  </td>
                                  <td className="mono">
                                    <strong>{m.port_name}</strong>
                                    <small>
                                      {m.source === 'mikrotik_fdb' ? 'MikroTik FDB' : 'SNMP FDB'}
                                      {m.port_mac_count ? ` · ${m.port_mac_count} MACs` : ''}
                                      {m.is_trunk ? ' · trunk' : ''}
                                    </small>
                                  </td>
                                  <td className="mono" style={{ fontSize: 10.5 }}>
                                    {m.mac}
                                    {m.vlan ? <small>VLAN {m.vlan}</small> : null}
                                  </td>
                                  <td className="mono">{m.proxmox_iface || 'vmbr0'}</td>
                                  <td>
                                    <button
                                      type="button"
                                      className="button primary tiny"
                                      disabled={bindingUplink}
                                      onClick={() =>
                                        void handleBindUplink({
                                          proxmox_iface: m.proxmox_iface || 'vmbr0',
                                          switch_device_id: m.switch_device_id,
                                          switch_interface_id: m.switch_interface_id,
                                          switch_port_name: m.port_name,
                                          mac: m.mac,
                                          vlan: m.vlan,
                                          source: m.source,
                                        })
                                      }
                                    >
                                      {t('Vincular')}
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Manual Switch + Port binding form */}
                  <div className="form-grid" style={{ marginTop: 8 }}>
                    <label className="field">
                      <span>{t('Bridge / Interfaz Proxmox')}</span>
                      <select value={bindPveIface} onChange={(e) => setBindPveIface(e.target.value)}>
                        {filteredNet.map((n) => (
                          <option key={`${n.node}-${n.iface}`} value={n.iface}>
                            {n.iface} ({n.type}{n.ports ? ` · ${n.ports}` : ''})
                          </option>
                        ))}
                        {filteredNet.length === 0 ? <option value="vmbr0">vmbr0</option> : null}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('Switch conectado')}</span>
                      <select value={bindSwitchID} onChange={(e) => setBindSwitchID(e.target.value)}>
                        <option value="">{t('Elegir switch…')}</option>
                        {switchDevices.map((sw) => (
                          <option key={sw.id} value={sw.id}>
                            {sw.name} {sw.primary_ip ? `(${sw.primary_ip})` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {bindSwitchID ? (
                    <div className="form-grid">
                      {switchPorts.length > 0 ? (
                        <label className="field">
                          <span>{t('Boca / Puerto del switch')}</span>
                          <select value={bindPortID} onChange={(e) => setBindPortID(e.target.value)}>
                            {switchPorts.map((sp) => (
                              <option key={sp.id} value={sp.id}>
                                {sp.name} ({sp.status})
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <label className="field">
                          <span>{t('Nombre de boca (ej. ether3, Gi0/12)')}</span>
                          <input
                            value={bindPortCustom}
                            onChange={(e) => setBindPortCustom(e.target.value)}
                            placeholder="ether3"
                          />
                        </label>
                      )}
                      <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                        <button
                          type="button"
                          className="button primary small"
                          disabled={bindingUplink || (!bindPortID && !bindPortCustom.trim())}
                          onClick={() => {
                            const chosen = switchPorts.find((sp) => sp.id === bindPortID)
                            void handleBindUplink({
                              proxmox_iface: bindPveIface,
                              switch_device_id: bindSwitchID,
                              switch_interface_id: chosen?.id,
                              switch_port_name: chosen?.name || bindPortCustom.trim(),
                              source: 'manual',
                            })
                          }}
                        >
                          {bindingUplink ? t('Vinculando…') : t('Guardar boca y enlazar')}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {filteredNet.length === 0 ? (
                <EmptyState title={t('Sin interfaces de red')} />
              ) : (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>{t('Interfaz')}</th>
                        <th>{t('Estado')}</th>
                        <th>IP / {t('Puertos')}</th>
                        <th>{t('Boca Switch')}</th>
                        {canWrite ? <th>{t('Control')}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredNet.map((n) => {
                        const dotStatus =
                          n.effective_status === 'up'
                            ? 'up'
                            : n.effective_status === 'down'
                              ? 'down'
                              : n.effective_status === 'degraded'
                                ? 'degraded'
                                : 'unknown'
                        return (
                          <tr key={`${n.node}-${n.iface}`} style={!n.monitored ? { opacity: 0.68 } : undefined}>
                            <td>
                              <strong>{n.iface}</strong>
                              <small className="mono">
                                {n.type} · {n.node}
                                {n.bridge_master ? ` · en ${n.bridge_master}` : ''}
                              </small>
                            </td>
                            <td>
                              <span className={`dot status-${dotStatus}`} />{' '}
                              {n.underlying_down
                                ? t('CAÍDO (link)')
                                : n.effective_status === 'ignored'
                                  ? t('Omitido')
                                  : n.effective_status}
                              {n.status_detail ? <small>{n.status_detail}</small> : null}
                            </td>
                            <td className="mono" style={{ fontSize: 10.5 }}>
                              {n.cidr || n.address || '—'}
                              {n.ports ? <small>{t('miembros')}: {n.ports}</small> : null}
                            </td>
                            <td className="mono" style={{ fontSize: 10.5 }}>
                              {n.uplink ? (
                                <>
                                  <strong>{n.uplink.switch_name || 'Switch'}</strong>
                                  <small>{n.uplink.switch_port_name || '—'}</small>
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            {canWrite ? (
                              <td>
                                {n.bridge_master && netSettings.ignore_bridge_slaves ? (
                                  <small className="muted">{t('vía')} {n.bridge_master}</small>
                                ) : (
                                  <button
                                    type="button"
                                    className="button ghost tiny"
                                    disabled={savingNetSettings}
                                    onClick={() => void toggleInterfaceMonitoring(n.iface, n.monitored)}
                                  >
                                    {n.monitored ? t('Omitir') : t('Activar')}
                                  </button>
                                )}
                              </td>
                            ) : null}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {subTab === 'storage' ? (
            filteredStorage.length === 0 ? (
              <EmptyState title={t('Sin pools de storage')} />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>Storage</th>
                      <th>{t('Tipo')}</th>
                      <th>{t('Contenido')}</th>
                      <th>{t('Uso')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStorage.map((s) => (
                      <tr key={`${s.node}-${s.storage}`}>
                        <td>
                          <strong>{s.storage}</strong>
                          <small>{s.node}</small>
                        </td>
                        <td className="mono">{s.type}</td>
                        <td style={{ fontSize: 11 }}>{s.content || '—'}</td>
                        <td className="mono">
                          {s.used_percent.toFixed(0)}%
                          <small>
                            {formatBytes(s.used)} / {formatBytes(s.total)}
                          </small>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {subTab === 'tasks' ? (
            live.tasks.length === 0 ? (
              <EmptyState title={t('Sin tareas recientes')} />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>{t('Tipo')}</th>
                      <th>{t('Estado')}</th>
                      <th>{t('Usuario')}</th>
                      <th>{t('Inicio')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {live.tasks.map((tk) => (
                      <tr key={tk.upid}>
                        <td>
                          <strong>{tk.type}</strong>
                          <small>{tk.node}</small>
                        </td>
                        <td>
                          <span className={`dot status-${tk.status === 'OK' ? 'up' : tk.status ? 'down' : 'unknown'}`} />{' '}
                          {tk.status || 'running'}
                        </td>
                        <td className="mono" style={{ fontSize: 11 }}>{tk.user}</td>
                        <td className="mono" style={{ fontSize: 11 }}>{formatTaskTime(tk.start_time)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </>
      ) : null}
    </div>
  )
}

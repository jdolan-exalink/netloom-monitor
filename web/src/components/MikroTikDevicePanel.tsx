import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type {
  Device,
  DeviceMikrotikConfig,
  MikroTikLiveResponse,
  MikroTikTestResponse,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useT } from '../i18n'
import { EmptyState } from './Indicators'
import { Icon } from './Icons'

type SubTab = 'interfaces' | 'addresses' | 'neighbors' | 'dhcp' | 'routes' | 'queues' | 'vpn' | 'logs'

interface Props {
  device: Device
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

export function MikroTikDevicePanel({ device, onSynced }: Props) {
  const t = useT()
  const { canWrite } = useAuth()

  const [cfg, setCfg] = useState<DeviceMikrotikConfig | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [host, setHost] = useState(device.primary_ip || '')
  const [port, setPort] = useState('443')
  const [scheme, setScheme] = useState<'https' | 'http'>('https')
  const [verifyTLS, setVerifyTLS] = useState(false)
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')

  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [testResult, setTestResult] = useState<MikroTikTestResponse | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const [live, setLive] = useState<MikroTikLiveResponse | null>(null)
  const [liveLoading, setLiveLoading] = useState(false)
  const [subTab, setSubTab] = useState<SubTab>('interfaces')
  const [filter, setFilter] = useState('')

  const loadConfig = useCallback(async () => {
    try {
      const c = await api.deviceMikrotikConfig(device.id)
      setCfg(c)
      setHost(c.host || device.primary_ip || '')
      setPort(String(c.port || (c.scheme === 'http' ? 80 : 443)))
      setScheme(c.scheme === 'http' ? 'http' : 'https')
      setVerifyTLS(Boolean(c.verify_tls))
      setUsername(c.username || 'admin')
      setShowForm(!c.configured)
      return c
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar la configuración de MikroTik'))
      return null
    }
  }, [device.id, device.primary_ip, t])

  const loadLive = useCallback(async () => {
    setLiveLoading(true)
    setError('')
    try {
      const res = await api.deviceMikrotikLive(device.id)
      setLive(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo consultar el MikroTik'))
    } finally {
      setLiveLoading(false)
    }
  }, [device.id, t])

  useEffect(() => {
    let active = true
    setTestResult(null)
    setNotice('')
    setError('')
    setPassword('')
    loadConfig().then((c) => {
      if (active && c?.configured) {
        void loadLive()
      } else if (active) {
        setLive(null)
      }
    })
    return () => {
      active = false
    }
  }, [device.id, loadConfig, loadLive])

  async function handleTest() {
    setTesting(true)
    setError('')
    setNotice('')
    setTestResult(null)
    try {
      const res = await api.testDeviceMikrotik(device.id, {
        host: host.trim(),
        port: Number(port) || (scheme === 'http' ? 80 : 443),
        scheme,
        verify_tls: verifyTLS,
        username: username.trim(),
        password: password || undefined,
      })
      setTestResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al probar la conexión'))
    } finally {
      setTesting(false)
    }
  }

  async function handleSave() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await api.saveDeviceMikrotikConfig(device.id, {
        host: host.trim(),
        port: Number(port) || (scheme === 'http' ? 80 : 443),
        scheme,
        verify_tls: verifyTLS,
        username: username.trim(),
        password: password || undefined,
      })
      setCfg(saved)
      setPassword('')
      setShowForm(false)
      setNotice(t('Conexión MikroTik guardada cifrada (AES-256).'))
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo guardar la conexión'))
    } finally {
      setSaving(false)
    }
  }

  async function handleSync() {
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const res = await api.syncDeviceMikrotik(device.id, {
        host: host.trim() || undefined,
        port: Number(port) || undefined,
        scheme,
        verify_tls: verifyTLS,
        username: username.trim() || undefined,
        password: password || undefined,
      })
      setNotice(
        t('Sincronizado: {n} interfaces importadas ({ver})', {
          n: res.interfaces_synced,
          ver: res.system?.version || 'RouterOS',
        }),
      )
      onSynced()
      await loadLive()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo sincronizar el MikroTik'))
    } finally {
      setSyncing(false)
    }
  }

  async function handleDelete() {
    if (!window.confirm(t('¿Eliminar la credencial MikroTik específica de este dispositivo?'))) return
    try {
      await api.deleteDeviceMikrotikConfig(device.id)
      setNotice(t('Credencial eliminada.'))
      const c = await loadConfig()
      if (!c?.configured) setLive(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al eliminar credencial'))
    }
  }

  const q = filter.trim().toLowerCase()
  const filteredIfaces = useMemo(
    () =>
      (live?.interfaces ?? []).filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.type.toLowerCase().includes(q) ||
          i.mac.toLowerCase().includes(q) ||
          (i.comment ?? '').toLowerCase().includes(q),
      ),
    [live?.interfaces, q],
  )
  const filteredDHCP = useMemo(
    () =>
      (live?.dhcp_leases ?? []).filter(
        (d) =>
          !q ||
          d.address.toLowerCase().includes(q) ||
          d.mac.toLowerCase().includes(q) ||
          d.host_name.toLowerCase().includes(q) ||
          (d.comment ?? '').toLowerCase().includes(q),
      ),
    [live?.dhcp_leases, q],
  )
  const filteredARP = useMemo(
    () =>
      (live?.arp ?? []).filter(
        (a) =>
          !q ||
          a.address.toLowerCase().includes(q) ||
          a.mac.toLowerCase().includes(q) ||
          a.interface.toLowerCase().includes(q),
      ),
    [live?.arp, q],
  )

  const vpnTotal = (live?.ipsec.length ?? 0) + (live?.wireguard.length ?? 0) + (live?.ppp_active.length ?? 0)

  return (
    <div className="stack">
      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}

      {/* Connection Settings Card */}
      <div className="mk-card">
        <div className="mk-card-head">
          <div>
            <h3>{t('Conexión RouterOS 7 (REST API)')}</h3>
            {cfg?.configured ? (
              <small className="muted">
                {cfg.scheme}://{cfg.host}:{cfg.port} · {cfg.username}
                {cfg.inherited ? ` · ${t('heredada del sitio')}` : ''}
              </small>
            ) : (
              <small className="muted">{t('Configurá acceso REST para leer CPU, interfaces, vecinos, DHCP, VPN y logs.')}</small>
            )}
          </div>
          <div className="action-row">
            {cfg?.configured ? (
              <button
                type="button"
                className="button ghost tiny"
                onClick={() => setShowForm((v) => !v)}
              >
                {showForm ? t('Ocultar ajustes') : t('Ajustes')}
              </button>
            ) : null}
            {cfg?.configured ? (
              <button
                type="button"
                className="button ghost tiny"
                onClick={loadLive}
                disabled={liveLoading}
              >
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
                <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="10.87.0.1" />
              </label>
              <label className="field">
                <span>{t('Puerto')}</span>
                <input value={port} onChange={(e) => setPort(e.target.value)} placeholder="443" />
              </label>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>{t('Protocolo')}</span>
                <select
                  value={scheme}
                  onChange={(e) => {
                    const next = e.target.value === 'http' ? 'http' : 'https'
                    setScheme(next)
                    if (port === '443' && next === 'http') setPort('80')
                    if (port === '80' && next === 'https') setPort('443')
                  }}
                >
                  <option value="https">HTTPS (www-ssl)</option>
                  <option value="http">HTTP (www)</option>
                </select>
              </label>
              <label className="field">
                <span>{t('Usuario RouterOS')}</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="admin" />
              </label>
            </div>
            <label className="field">
              <span>
                {t('Contraseña')}
                {cfg?.has_password ? ` (${t('guardada cifrada — dejar vacío para conservar')})` : ''}
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={cfg?.has_password ? '••••••••' : t('Contraseña de API/REST')}
                autoComplete="new-password"
              />
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={verifyTLS} onChange={(e) => setVerifyTLS(e.target.checked)} />
              <span>{t('Verificar certificado TLS (desactivar para certificados autofirmados)')}</span>
            </label>

            <div className="action-row">
              <button type="button" className="button ghost small" onClick={handleTest} disabled={testing}>
                {testing ? t('Probando…') : t('Probar conexión')}
              </button>
              <button type="button" className="button primary small" onClick={handleSave} disabled={saving}>
                {saving ? t('Guardando…') : t('Guardar conexión')}
              </button>
              <button type="button" className="button ghost small" onClick={handleSync} disabled={syncing}>
                {syncing ? t('Sincronizando…') : t('Sincronizar interfaces')}
              </button>
              {cfg?.configured && !cfg.inherited ? (
                <button type="button" className="button danger small" onClick={handleDelete}>
                  {t('Quitar')}
                </button>
              ) : null}
            </div>

            {testResult ? (
              <div className={testResult.ok ? 'notice' : 'form-error'}>
                {testResult.ok ? (
                  <div>
                    <strong>
                      OK ({testResult.latency_ms?.toFixed(0)} ms) — {testResult.system?.identity || testResult.host}
                    </strong>
                    <div>
                      {testResult.system?.board_name} · RouterOS {testResult.system?.version} · CPU{' '}
                      {testResult.system?.cpu_load}% · Uptime {testResult.system?.uptime}
                    </div>
                  </div>
                ) : (
                  <div>
                    <strong>{testResult.error}</strong>
                    {testResult.hint ? <p className="hint mono">{testResult.hint}</p> : null}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Live RouterOS Telemetry */}
      {liveLoading && !live ? <div className="loading-block">{t('Consultando RouterOS en vivo…')}</div> : null}

      {live && live.configured && !live.connected ? (
        <div className="form-error">
          <strong>{t('Sin conexión al MikroTik')} ({live.host}):</strong> {live.error}
        </div>
      ) : null}

      {live?.connected && live.system ? (
        <>
          <div className="mk-hero">
            <div className="mk-hero-head">
              <div className="mk-hero-title">
                <strong>
                  {live.system.identity || device.name}{' '}
                  <span className="muted mono" style={{ fontWeight: 500, fontSize: 11 }}>
                    {live.system.board_name || live.system.model}
                  </span>
                </strong>
                <span>
                  RouterOS {live.system.version} ({live.system.architecture})
                  {live.system.firmware ? ` · FW ${live.system.firmware}` : ''}
                  {live.system.serial_number ? ` · S/N ${live.system.serial_number}` : ''}
                </span>
              </div>
              <div className="action-row">
                {canWrite ? (
                  <button type="button" className="button ghost tiny" onClick={handleSync} disabled={syncing}>
                    {syncing ? t('Sincronizando…') : t('Sincronizar a DB')}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="mk-meters">
              <div className="mk-meter">
                <div className="mk-meter-head">
                  <span>CPU</span>
                  <b>{live.system.cpu_load.toFixed(0)}%</b>
                </div>
                <div className="dhc-bar-track">
                  <div
                    className="dhc-bar-fill"
                    style={{
                      width: `${Math.min(100, live.system.cpu_load)}%`,
                      background: live.system.cpu_load > 80 ? 'var(--danger)' : 'var(--accent)',
                    }}
                  />
                </div>
                <small>
                  {live.system.cpu_count}c · {live.system.cpu_freq_mhz} MHz
                </small>
              </div>
              <div className="mk-meter">
                <div className="mk-meter-head">
                  <span>RAM</span>
                  <b>{live.system.mem_percent.toFixed(0)}%</b>
                </div>
                <div className="dhc-bar-track">
                  <div
                    className="dhc-bar-fill"
                    style={{
                      width: `${Math.min(100, live.system.mem_percent)}%`,
                      background: live.system.mem_percent > 85 ? 'var(--danger)' : 'var(--info)',
                    }}
                  />
                </div>
                <small>
                  {formatBytes(live.system.total_memory - live.system.free_memory)} / {formatBytes(live.system.total_memory)}
                </small>
              </div>
              <div className="mk-meter">
                <div className="mk-meter-head">
                  <span>{t('Disco')}</span>
                  <b>{live.system.hdd_percent.toFixed(0)}%</b>
                </div>
                <div className="dhc-bar-track">
                  <div
                    className="dhc-bar-fill"
                    style={{
                      width: `${Math.min(100, live.system.hdd_percent)}%`,
                      background: live.system.hdd_percent > 85 ? 'var(--warning)' : 'var(--success)',
                    }}
                  />
                </div>
                <small>
                  Uptime: {live.system.uptime} · {live.latency_ms?.toFixed(0)}ms
                </small>
              </div>
            </div>

            {live.health.length > 0 || live.conntrack ? (
              <div className="mk-health-strip">
                {live.conntrack ? (
                  <span className="mk-health-chip mono">
                    <span>Conntrack:</span>
                    <b>
                      {live.conntrack.total_entries.toLocaleString('es-AR')}
                      {live.conntrack.max_entries > 0
                        ? ` / ${live.conntrack.max_entries.toLocaleString('es-AR')}`
                        : ''}
                    </b>
                  </span>
                ) : null}
                {live.health.map((h) => (
                  <span key={h.name} className="mk-health-chip mono">
                    <span>{h.name}:</span>
                    <b>
                      {h.value}
                      {h.type === 'C' ? '°C' : h.type}
                    </b>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="mk-subtabs" role="tablist">
            {(
              [
                ['interfaces', `${t('Interfaces')} (${live.interfaces.length})`],
                ['addresses', `IPs (${live.addresses.length})`],
                ['neighbors', `${t('Vecinos')} (${live.neighbors.length})`],
                ['dhcp', `DHCP/ARP (${live.dhcp_leases.length + live.arp.length})`],
                ['routes', `${t('Rutas')} (${live.routes.length})`],
                ['queues', `${t('Colas')} (${(live.queues ?? []).length})`],
                ['vpn', `VPN (${vpnTotal})`],
                ['logs', `Firewall/Logs (${live.logs.length})`],
              ] as Array<[SubTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`mk-subtab ${subTab === id ? 'active' : ''}`}
                onClick={() => setSubTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {subTab === 'interfaces' || subTab === 'dhcp' ? (
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('Filtrar por nombre, IP, MAC o comentario…')}
            />
          ) : null}

          {subTab === 'interfaces' ? (
            <div className="table-wrap">
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>{t('Interfaz')}</th>
                    <th>{t('Estado')}</th>
                    <th>{t('Vel / MTU')}</th>
                    <th>MAC</th>
                    <th>RX / TX</th>
                    <th>{t('Caídas')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIfaces.map((it) => (
                    <tr key={it.id || it.name}>
                      <td>
                        <strong>{it.name}</strong>
                        <small>
                          {it.type}
                          {it.comment ? ` · ${it.comment}` : ''}
                        </small>
                      </td>
                      <td>
                        <span className={`dot status-${it.disabled ? 'unknown' : it.running ? 'up' : 'down'}`} />{' '}
                        {it.disabled ? t('Deshab.') : it.running ? 'UP' : 'DOWN'}
                      </td>
                      <td className="mono">
                        {it.speed || '—'}
                        {it.mtu ? <small>MTU {it.mtu}</small> : null}
                      </td>
                      <td className="mono">{it.mac || '—'}</td>
                      <td className="mono">
                        ↓{formatBytes(it.rx_byte)}
                        <small>↑{formatBytes(it.tx_byte)}</small>
                      </td>
                      <td className="mono">{it.link_downs}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {subTab === 'queues' ? (
            (live.queues ?? []).length === 0 ? (
              <EmptyState title={t('Sin colas simples')}>
                {t('No hay Simple Queues configuradas en /queue/simple.')}
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>{t('Nombre')}</th>
                      <th>{t('Objetivo')}</th>
                      <th>{t('Límite máx.')}</th>
                      <th>{t('Tasa actual')}</th>
                      <th>{t('Estado')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(live.queues ?? []).map((q) => (
                      <tr key={q.id || q.name}>
                        <td>
                          <strong>{q.name}</strong>
                          {q.comment ? <small>{q.comment}</small> : null}
                        </td>
                        <td className="mono">{q.target || '—'}</td>
                        <td className="mono">{q.max_limit || '∞'}</td>
                        <td className="mono">{q.rate || '0/0'}</td>
                        <td>
                          <span className={`dot status-${q.disabled ? 'unknown' : 'up'}`} />{' '}
                          {q.disabled ? t('Deshab.') : t('Activa')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {subTab === 'addresses' ? (
            live.addresses.length === 0 ? (
              <EmptyState title={t('Sin direcciones IP')}>{t('No se reportaron direcciones en /ip/address.')}</EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>{t('Dirección')}</th>
                      <th>{t('Red')}</th>
                      <th>{t('Interfaz')}</th>
                      <th>{t('Flags')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {live.addresses.map((a) => (
                      <tr key={a.id || a.address}>
                        <td className="mono">
                          <strong>{a.address}</strong>
                          {a.comment ? <small>{a.comment}</small> : null}
                        </td>
                        <td className="mono">{a.network}</td>
                        <td>{a.interface}</td>
                        <td className="mono">
                          {a.disabled ? 'X ' : ''}
                          {a.dynamic ? 'D' : 'S'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {subTab === 'neighbors' ? (
            live.neighbors.length === 0 ? (
              <EmptyState title={t('Sin vecinos detectados')}>
                {t('No hay equipos visibles por MNDP/LLDP/CDP en este MikroTik.')}
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>{t('Identidad')}</th>
                      <th>IP / MAC</th>
                      <th>{t('Interfaz')}</th>
                      <th>{t('Plataforma')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {live.neighbors.map((n, idx) => (
                      <tr key={`${n.mac}-${idx}`}>
                        <td>
                          <strong>{n.identity || '—'}</strong>
                          <small>{n.board}</small>
                        </td>
                        <td className="mono">
                          {n.address || '—'}
                          <small>{n.mac}</small>
                        </td>
                        <td>{n.interface}</td>
                        <td>
                          {n.platform || '—'}
                          <small>{n.version}</small>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {subTab === 'dhcp' ? (
            <div className="stack">
              <strong style={{ fontSize: 12 }}>DHCP Leases ({filteredDHCP.length})</strong>
              {filteredDHCP.length === 0 ? (
                <p className="hint">{t('Sin leases DHCP activos.')}</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>IP</th>
                        <th>Host / MAC</th>
                        <th>Server</th>
                        <th>{t('Estado')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDHCP.slice(0, 60).map((d, idx) => (
                        <tr key={`${d.address}-${idx}`}>
                          <td className="mono">
                            <strong>{d.address}</strong>
                            {d.comment ? <small>{d.comment}</small> : null}
                          </td>
                          <td>
                            {d.host_name || '—'}
                            <small className="mono">{d.mac}</small>
                          </td>
                          <td>{d.server}</td>
                          <td>
                            {d.status}
                            {d.expires_after ? <small className="mono">{d.expires_after}</small> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <strong style={{ fontSize: 12 }}>Tabla ARP ({filteredARP.length})</strong>
              {filteredARP.length > 0 ? (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>IP</th>
                        <th>MAC</th>
                        <th>{t('Interfaz')}</th>
                        <th>{t('Estado')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredARP.slice(0, 60).map((a, idx) => (
                        <tr key={`${a.address}-${a.mac}-${idx}`}>
                          <td className="mono">{a.address}</td>
                          <td className="mono">{a.mac || '—'}</td>
                          <td>{a.interface}</td>
                          <td>{a.status || (a.complete ? 'reachable' : 'incomplete')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {subTab === 'routes' ? (
            <div className="table-wrap">
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>{t('Destino')}</th>
                    <th>Gateway</th>
                    <th>Dist.</th>
                    <th>{t('Estado')}</th>
                  </tr>
                </thead>
                <tbody>
                  {live.routes.map((r, idx) => (
                    <tr key={r.id || `${r.dst}-${idx}`}>
                      <td className="mono">
                        <strong>{r.dst}</strong>
                        {r.comment ? <small>{r.comment}</small> : null}
                      </td>
                      <td className="mono">{r.gateway || '—'}</td>
                      <td className="mono">{r.distance}</td>
                      <td>
                        <span className={`dot status-${r.disabled ? 'unknown' : r.active ? 'up' : 'degraded'}`} />{' '}
                        {r.active ? 'A' : ''}
                        {r.dynamic ? 'D' : 'S'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {subTab === 'vpn' ? (
            <div className="stack">
              {vpnTotal === 0 ? (
                <EmptyState title={t('Sin túneles VPN activos')}>
                  {t('No se detectaron peers IPsec, WireGuard ni sesiones PPP activas.')}
                </EmptyState>
              ) : null}

              {live.ipsec.length > 0 ? (
                <>
                  <strong style={{ fontSize: 12 }}>IPsec Peers ({live.ipsec.length})</strong>
                  <div className="event-list">
                    {live.ipsec.map((tun) => (
                      <div key={tun.id} className="event-row static">
                        <div className="event-main">
                          <span className={`dot status-${tun.active ? 'up' : tun.disabled ? 'unknown' : 'down'}`} />
                          <strong>{tun.name}</strong>
                          <span className="mono muted">{tun.remote}</span>
                        </div>
                        <div className="event-meta">
                          <span>{tun.active ? t('Activo') : tun.disabled ? t('Deshabilitado') : t('Caído')}</span>
                          {tun.uptime ? <span className="mono">{tun.uptime}</span> : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}

              {live.wireguard.length > 0 ? (
                <>
                  <strong style={{ fontSize: 12 }}>WireGuard Peers ({live.wireguard.length})</strong>
                  <div className="table-wrap">
                    <table className="data-table compact">
                      <thead>
                        <tr>
                          <th>Peer</th>
                          <th>Endpoint</th>
                          <th>Handshake</th>
                          <th>RX / TX</th>
                        </tr>
                      </thead>
                      <tbody>
                        {live.wireguard.map((p, idx) => (
                          <tr key={`${p.public_key}-${idx}`}>
                            <td>
                              <strong>{p.name || p.interface}</strong>
                              <small className="mono">{p.allowed_address}</small>
                            </td>
                            <td className="mono">{p.endpoint || '—'}</td>
                            <td className="mono">{p.last_handshake || '—'}</td>
                            <td className="mono">
                              ↓{formatBytes(p.rx_bytes)}
                              <small>↑{formatBytes(p.tx_bytes)}</small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}

              {live.ppp_active.length > 0 ? (
                <>
                  <strong style={{ fontSize: 12 }}>PPP / PPPoE / L2TP ({live.ppp_active.length})</strong>
                  <div className="table-wrap">
                    <table className="data-table compact">
                      <thead>
                        <tr>
                          <th>{t('Usuario')}</th>
                          <th>{t('Servicio')}</th>
                          <th>IP</th>
                          <th>Uptime</th>
                        </tr>
                      </thead>
                      <tbody>
                        {live.ppp_active.map((s, idx) => (
                          <tr key={`${s.name}-${idx}`}>
                            <td>
                              <strong>{s.name}</strong>
                              <small className="mono">{s.caller_id}</small>
                            </td>
                            <td>{s.service}</td>
                            <td className="mono">{s.address}</td>
                            <td className="mono">{s.uptime}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          {subTab === 'logs' ? (
            <div className="stack">
              <div className="mk-fw-grid">
                <div className="mk-fw-stat">
                  <span>Filter</span>
                  <strong>{live.firewall.filter_count}</strong>
                </div>
                <div className="mk-fw-stat">
                  <span>NAT</span>
                  <strong>{live.firewall.nat_count}</strong>
                </div>
                <div className="mk-fw-stat">
                  <span>Mangle</span>
                  <strong>{live.firewall.mangle_count}</strong>
                </div>
                <div className="mk-fw-stat">
                  <span>Addr-List</span>
                  <strong>{live.firewall.address_list_total}</strong>
                </div>
              </div>

              {Object.keys(live.firewall.address_lists).length > 0 ? (
                <div className="mk-health-strip">
                  {Object.entries(live.firewall.address_lists).map(([name, count]) => (
                    <span key={name} className="mk-health-chip mono">
                      <span>{name}:</span>
                      <b>{count}</b>
                    </span>
                  ))}
                </div>
              ) : null}

              <strong style={{ fontSize: 12 }}>{t('Últimos logs de RouterOS')}</strong>
              <div className="mk-log-list">
                {live.logs.map((entry, idx) => {
                  const topics = entry.topics.toLowerCase()
                  const cls = topics.includes('error') || topics.includes('critical')
                    ? 'is-error'
                    : topics.includes('warning')
                      ? 'is-warn'
                      : topics.includes('firewall')
                        ? 'is-fw'
                        : ''
                  return (
                    <div key={idx} className={`mk-log-row ${cls}`}>
                      <span className="mk-log-time mono">{entry.time}</span>
                      <span className="mk-log-topic mono" title={entry.topics}>
                        {entry.topics}
                      </span>
                      <span className="mk-log-msg">{entry.message}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

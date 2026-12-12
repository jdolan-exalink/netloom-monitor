import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import type { Device, Monitor } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState } from '../components/Indicators'
import { useT } from '../i18n'
import { relativeTime } from '../utils/format'
import { buildServiceTarget, SERVICE_KIND_GROUPS } from '../utils/serviceCatalog'

export function ServicesPage() {
  const { canWrite } = useAuth()
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [runningId, setRunningId] = useState<string | null>(null)
  const [form, setForm] = useState({
    name: '',
    kind: 'icmp',
    device_id: '',
    target: '',
    interval_seconds: '60',
    timeout_ms: '3000',
    community: 'public',
  })
  const t = useT()

  async function load() {
    try {
      const [m, d] = await Promise.all([api.monitors(), api.devices()])
      setMonitors(m.items)
      setDevices(d.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar los monitores'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function create(e: FormEvent) {
    e.preventDefault()
    setError('')
    try {
      const config: Record<string, unknown> = {}
      if (form.kind === 'snmp') config.community = form.community || 'public'
      await api.createMonitor({
        name: form.name.trim(),
        kind: form.kind,
        device_id: form.device_id || undefined,
        target: form.target.trim(),
        interval_seconds: Number(form.interval_seconds) || 60,
        timeout_ms: Number(form.timeout_ms) || 3000,
        enabled: true,
        config,
      })
      setShowCreate(false)
      setForm({ name: '', kind: 'icmp', device_id: '', target: '', interval_seconds: '60', timeout_ms: '3000', community: 'public' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el monitor'))
    }
  }

  async function runNow(id: string) {
    setRunningId(id)
    try {
      const updated = await api.runMonitorNow(id)
      setMonitors((cur) => cur.map((m) => (m.id === id ? updated : m)))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo ejecutar el monitor'))
    } finally {
      setRunningId(null)
    }
  }

  async function toggleEnabled(m: Monitor) {
    try {
      const updated = await api.patchMonitor(m.id, { enabled: !m.enabled })
      setMonitors((cur) => cur.map((x) => (x.id === m.id ? updated : x)))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo actualizar'))
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t('¿Eliminar este monitor?'))) return
    try {
      await api.deleteMonitor(id)
      setMonitors((cur) => cur.filter((x) => x.id !== id))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo eliminar'))
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Servicios y Monitores')}
        subtitle={t('Sondas activas ICMP, MySQL, PostgreSQL, IIS, HTTP/HTTPS, SSH, Telnet, FTP, UniFi, NetBird/WireGuard VPN, SMTP, Redis, RDP, DNS, TLS y SNMP.')}
        actions={
          canWrite ? (
            <button className="button primary" onClick={() => setShowCreate((v) => !v)}>
              <Icon name="plus" size={15} /> {t('Nuevo monitor')}
            </button>
          ) : null
        }
      />

      {error ? <div className="form-error">{error}</div> : null}

      {showCreate ? (
        <form className="card form-grid" onSubmit={create}>
          <label className="field">
            <span>{t('Nombre *')}</span>
            <input required value={form.name} placeholder="ping / https / ssh" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('Tipo *')}</span>
            <select
              value={form.kind}
              onChange={(e) => {
                const k = e.target.value
                const dev = devices.find((d) => d.id === form.device_id)
                const baseHost = dev?.primary_ip || ''
                setForm({
                  ...form,
                  kind: k,
                  name: form.name || k,
                  target: baseHost ? buildServiceTarget(baseHost, k) : form.target,
                })
              }}
            >
              {SERVICE_KIND_GROUPS.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('Dispositivo (opcional)')}</span>
            <select
              value={form.device_id}
              onChange={(e) => {
                const dev = devices.find((d) => d.id === e.target.value)
                const ip = dev?.primary_ip || ''
                setForm({
                  ...form,
                  device_id: e.target.value,
                  target: ip ? buildServiceTarget(ip, form.kind) : form.target,
                })
              }}
            >
              <option value="">{t('Independiente')}</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>{d.name} {d.primary_ip ? `(${d.primary_ip})` : ''}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('Objetivo (IP / URL / host:puerto) *')}</span>
            <input required value={form.target} placeholder="10.87.0.1" onChange={(e) => setForm({ ...form, target: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('Intervalo (s)')}</span>
            <input type="number" min={10} value={form.interval_seconds} onChange={(e) => setForm({ ...form, interval_seconds: e.target.value })} />
          </label>
          {form.kind === 'snmp' ? (
            <label className="field">
              <span>{t('Comunidad SNMP')}</span>
              <input value={form.community} onChange={(e) => setForm({ ...form, community: e.target.value })} />
            </label>
          ) : null}
          <div className="field">
            <span>&nbsp;</span>
            <div className="action-row">
              <button className="button primary" type="submit">{t('Crear')}</button>
              <button className="button ghost" type="button" onClick={() => setShowCreate(false)}>{t('Cancelar')}</button>
            </div>
          </div>
        </form>
      ) : null}

      {loading ? <div className="loading-block">{t('Cargando monitores…')}</div> : null}

      {!loading && monitors.length === 0 ? (
        <EmptyState title={t('Sin monitores')}>{t('Creá un monitor, usá Auto-Descubrimiento o importá desde The Dude.')}</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('Monitor')}</th>
                <th>{t('Tipo')}</th>
                <th>{t('Dispositivo')}</th>
                <th>{t('Objetivo')}</th>
                <th>{t('Último resultado')}</th>
                <th>{t('Intervalo')}</th>
                <th>{t('Estado')}</th>
                {canWrite ? <th>{t('Acciones')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {monitors.map((monitor) => (
                <tr key={monitor.id}>
                  <td><strong>{monitor.name}</strong></td>
                  <td><span className="badge kind-scan">{monitor.kind.toUpperCase()}</span></td>
                  <td>{monitor.device_name || t('independiente')}</td>
                  <td className="mono">{monitor.target || '—'}</td>
                  <td>
                    <span className={`badge status-${monitor.last_status || 'unknown'}`}>
                      {monitor.last_status || 'unknown'}
                    </span>{' '}
                    {monitor.last_value != null ? (
                      <small className="mono">{monitor.last_value.toFixed(1)}</small>
                    ) : null}
                    {monitor.last_error ? <small className="muted" title={monitor.last_error}> · {monitor.last_error.slice(0, 36)}</small> : null}
                    {monitor.last_checked_at ? <div><small className="muted">{relativeTime(monitor.last_checked_at)}</small></div> : null}
                  </td>
                  <td>{monitor.interval_seconds}s</td>
                  <td>
                    <span className={`badge ${monitor.enabled ? 'status-up' : 'status-unknown'}`}>
                      {monitor.enabled ? t('Activo') : t('Pausado')}
                    </span>
                  </td>
                  {canWrite ? (
                    <td>
                      <div className="action-row">
                        <button className="button ghost tiny" onClick={() => void runNow(monitor.id)} disabled={runningId === monitor.id}>
                          {runningId === monitor.id ? '…' : t('Probar')}
                        </button>
                        <button className="button ghost tiny" onClick={() => void toggleEnabled(monitor)}>
                          {monitor.enabled ? t('Pausar') : t('Activar')}
                        </button>
                        <button className="button danger tiny" onClick={() => void remove(monitor.id)}>
                          ×
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

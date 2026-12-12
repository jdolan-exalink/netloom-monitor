import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type { Device, DeviceStatus } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SecurityBadge, StatusBadge } from '../components/Indicators'
import { useT } from '../i18n'
import { relativeTime, statusLabel } from '../utils/format'

const STATUSES: Array<{ value: DeviceStatus | ''; label: string }> = [
  { value: '', label: 'Todos los estados' },
  { value: 'up', label: 'Operativo' },
  { value: 'down', label: 'Caído' },
  { value: 'degraded', label: 'Degradado' },
  { value: 'maintenance', label: 'Mantenimiento' },
  { value: 'unknown', label: 'Desconocido' },
]

export function DevicesPage() {
  const { sites, canWrite } = useAuth()
  const t = useT()
  const [devices, setDevices] = useState<Device[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<DeviceStatus | ''>('')
  const [siteId, setSiteId] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [busyId, setBusyId] = useState('')

  async function load() {
    try {
      const response = await api.devices({
        q: query || undefined,
        status: status || undefined,
        site_id: siteId || undefined,
      })
      setDevices(response.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el inventario'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(load, 250)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, status, siteId])

  const pending = useMemo(() => devices.filter((device) => !device.approved), [devices])
  const approved = useMemo(() => devices.filter((device) => device.approved), [devices])

  async function approve(device: Device) {
    setBusyId(device.id)
    try {
      await api.approveDevice(device.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo aprobar el dispositivo'))
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Dispositivos')}
        subtitle={t('Inventario único por tenant y sitio. Una IP no es clave global: dos clientes pueden repetirla.')}
        actions={
          canWrite ? (
            <button className="button primary" onClick={() => setShowCreate(true)}>
              <Icon name="plus" size={15} /> {t('Agregar dispositivo')}
            </button>
          ) : null
        }
      />

      {error ? <div className="form-error">{error}</div> : null}

      <div className="filter-bar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('Buscar por nombre, IP o fabricante')}
          />
        </label>
        <select value={status} onChange={(event) => setStatus(event.target.value as DeviceStatus | '')}>
          {STATUSES.map((item) => (
            <option key={item.value} value={item.value}>
              {t(item.label)}
            </option>
          ))}
        </select>
        <select value={siteId} onChange={(event) => setSiteId(event.target.value)}>
          <option value="">{t('Todos los sitios')}</option>
          {sites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
            </option>
          ))}
        </select>
        <span className="filter-count">{t('{n} resultados', { n: devices.length })}</span>
      </div>

      {pending.length > 0 ? (
        <section className="panel approval-panel">
          <div className="panel-head">
            <h2>{t('Pendientes de aprobación')}</h2>
            <span className="badge warning">{pending.length}</span>
          </div>
          <p className="panel-note">
            {t('Los dispositivos descubiertos no se agregan a mapas hasta ser aprobados por un operador.')}
          </p>
          <div className="approval-list">
            {pending.map((device) => (
              <div key={device.id} className="approval-row">
                <div>
                  <strong>{device.name}</strong>
                  <span>{device.primary_ip || t('sin IP')} · {device.vendor || t('fabricante desconocido')} · {device.hostname}</span>
                </div>
                {canWrite ? (
                  <button className="button primary small" onClick={() => approve(device)} disabled={busyId === device.id}>
                    <Icon name="check" size={14} /> {busyId === device.id ? t('Aprobando…') : t('Aprobar')}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {loading ? <div className="loading-block">{t('Cargando inventario…')}</div> : null}

      {!loading && devices.length === 0 ? (
        <EmptyState title={t('Sin dispositivos')}>{t('Ajustá los filtros o agregá un dispositivo manualmente.')}</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('Dispositivo')}</th>
                <th>{t('Estado')}</th>
                <th>{t('Seguridad')}</th>
                <th>{t('Fabricante')}</th>
                <th>{t('IP primaria')}</th>
                <th>{t('Origen')}</th>
                <th>{t('Último contacto')}</th>
              </tr>
            </thead>
            <tbody>
              {approved.map((device) => (
                <tr key={device.id}>
                  <td>
                    <strong>{device.name}</strong>
                    <small>{device.hostname || t('sin hostname')} · {device.model || t('modelo N/A')}</small>
                  </td>
                  <td>
                    <StatusBadge status={device.status} label={statusLabel(device.status)} />
                  </td>
                  <td>
                    <SecurityBadge status={device.security_status} />
                  </td>
                  <td>
                    {device.vendor || '—'}
                    <small>{device.os || t('SO N/A')}</small>
                  </td>
                  <td className="mono">{device.primary_ip || '—'}</td>
                  <td>
                    <span className={`source-pill source-${device.source}`}>{device.source}</span>
                  </td>
                  <td>{relativeTime(device.last_seen_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showCreate ? (
        <CreateDeviceDialog
          sites={sites}
          onClose={() => setShowCreate(false)}
          onCreated={() => {
            setShowCreate(false)
            void load()
          }}
        />
      ) : null}
    </div>
  )
}

function CreateDeviceDialog({
  sites,
  onClose,
  onCreated,
}: {
  sites: Array<{ id: string; name: string }>
  onClose: () => void
  onCreated: () => void
}) {
  const t = useT()
  const [form, setForm] = useState({
    name: '',
    hostname: '',
    vendor: '',
    model: '',
    os: '',
    primary_ip: '',
    site_id: sites[0]?.id ?? '',
    source: 'manual',
    approved: true,
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  function update(key: keyof typeof form, value: string | boolean) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function submit() {
    if (!form.name.trim()) {
      setError(t('El nombre es obligatorio'))
      return
    }
    if (!form.site_id) {
      setError(t('Seleccioná un sitio'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await api.createDevice({
        name: form.name.trim(),
        hostname: form.hostname.trim(),
        vendor: form.vendor.trim(),
        model: form.model.trim(),
        os: form.os.trim(),
        primary_ip: form.primary_ip.trim(),
        site_id: form.site_id,
        source: form.source,
        approved: form.approved,
      })
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el dispositivo'))
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2>{t('Agregar dispositivo')}</h2>
            <p>{t('Alta manual en el inventario. El polling real llega en la Fase 03.')}</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('Cerrar')}>
            <Icon name="close" />
          </button>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>{t('Nombre *')}</span>
            <input value={form.name} onChange={(event) => update('name', event.target.value)} maxLength={120} />
          </label>
          <label className="field">
            <span>{t('Hostname')}</span>
            <input value={form.hostname} onChange={(event) => update('hostname', event.target.value)} maxLength={120} />
          </label>
          <label className="field">
            <span>{t('Fabricante')}</span>
            <input value={form.vendor} onChange={(event) => update('vendor', event.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span>{t('Modelo')}</span>
            <input value={form.model} onChange={(event) => update('model', event.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span>{t('Sistema operativo')}</span>
            <input value={form.os} onChange={(event) => update('os', event.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span>{t('IP primaria')}</span>
            <input value={form.primary_ip} onChange={(event) => update('primary_ip', event.target.value)} placeholder="192.0.2.10" />
          </label>
          <label className="field">
            <span>{t('Sitio *')}</span>
            <select value={form.site_id} onChange={(event) => update('site_id', event.target.value)}>
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('Origen')}</span>
            <select value={form.source} onChange={(event) => update('source', event.target.value)}>
              <option value="manual">{t('Manual')}</option>
              <option value="discovered">{t('Descubierto (requiere aprobación)')}</option>
              <option value="agent">{t('Agente')}</option>
            </select>
          </label>
        </div>
        {form.source === 'discovered' ? (
          <p className="hint">{t('Los dispositivos descubiertos se crean sin aprobar y no pueden agregarse a mapas hasta su aprobación.')}</p>
        ) : null}
        {error ? <div className="form-error">{error}</div> : null}
        <div className="modal-actions">
          <button className="button ghost" onClick={onClose} disabled={saving}>
            {t('Cancelar')}
          </button>
          <button className="button primary" onClick={submit} disabled={saving}>
            {saving ? t('Guardando…') : t('Crear dispositivo')}
          </button>
        </div>
      </div>
    </div>
  )
}

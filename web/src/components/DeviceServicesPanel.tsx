import { useState } from 'react'
import { api } from '../api/client'
import type { Device, DeviceRescanResult, Monitor, RescanDetectedService } from '../api/types'
import { useT } from '../i18n'
import { relativeTime } from '../utils/format'
import {
  buildServiceTarget,
  SERVICE_KIND_GROUPS,
  SERVICE_PRESETS,
  type ServicePreset,
} from '../utils/serviceCatalog'
import { Icon } from './Icons'
import { EmptyState } from './Indicators'

interface Props {
  device: Device
  monitors: Monitor[]
  canWrite: boolean
  snmpCommunity?: string
  onMonitorsChange: (next: Monitor[]) => void
  onDeviceUpdated: (dev?: Device) => void
}

const PRESET_CATEGORIES: ReadonlyArray<ServicePreset['category'] | 'Todos'> = [
  'Todos',
  'Web & Red',
  'Bases de Datos',
  'Acceso & Archivos',
  'VPN & Túneles',
  'Correo & Directorio',
  'Infraestructura',
]

export function DeviceServicesPanel({
  device,
  monitors,
  canWrite,
  snmpCommunity,
  onMonitorsChange,
  onDeviceUpdated,
}: Props) {
  const t = useT()
  const host = device.primary_ip || device.hostname || ''

  const [rescanning, setRescanning] = useState(false)
  const [addMissingOnRescan, setAddMissingOnRescan] = useState(false)
  const [rescanResult, setRescanResult] = useState<DeviceRescanResult | null>(null)
  const [runningId, setRunningId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Inline edit form state
  const [editName, setEditName] = useState('')
  const [editKind, setEditKind] = useState('tcp')
  const [editTarget, setEditTarget] = useState('')
  const [editInterval, setEditInterval] = useState('60')
  const [editTimeout, setEditTimeout] = useState('3000')
  const [editEnabled, setEditEnabled] = useState(true)

  // New monitor form state
  const [presetCat, setPresetCat] = useState<ServicePreset['category'] | 'Todos'>('Todos')
  const [newName, setNewName] = useState('')
  const [newKind, setNewKind] = useState('mysql')
  const [newTarget, setNewTarget] = useState(host)
  const [newInterval, setNewInterval] = useState('60')
  const [newTimeout, setNewTimeout] = useState('3000')

  function startEdit(mon: Monitor) {
    setEditingId(mon.id)
    setEditName(mon.name)
    setEditKind(mon.kind)
    setEditTarget(mon.target || host)
    setEditInterval(String(mon.interval_seconds || 60))
    setEditTimeout(String(mon.timeout_ms || 3000))
    setEditEnabled(mon.enabled)
    setError('')
    setNotice('')
  }

  async function saveEdit(monId: string) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const updated = await api.patchMonitor(monId, {
        name: editName.trim(),
        kind: editKind,
        target: editTarget.trim(),
        interval_seconds: Math.max(10, Number(editInterval) || 60),
        timeout_ms: Math.max(500, Number(editTimeout) || 3000),
        enabled: editEnabled,
      })
      let finalMon = updated
      if (updated.enabled) {
        try {
          finalMon = await api.runMonitorNow(monId)
        } catch {
          // Keep saved monitor even if instant check fails.
        }
      }
      onMonitorsChange(monitors.map((m) => (m.id === monId ? finalMon : m)))
      setEditingId(null)
      setNotice(t('Servicio actualizado y verificado'))
      onDeviceUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo actualizar el servicio'))
    } finally {
      setSaving(false)
    }
  }

  async function runOne(monId: string) {
    setRunningId(monId)
    setError('')
    try {
      const updated = await api.runMonitorNow(monId)
      onMonitorsChange(monitors.map((m) => (m.id === monId ? updated : m)))
      onDeviceUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo ejecutar el servicio'))
    } finally {
      setRunningId(null)
    }
  }

  async function removeOne(mon: Monitor) {
    if (!window.confirm(t('¿Eliminar el servicio "{name}" de este dispositivo?', { name: mon.name }))) return
    setError('')
    try {
      await api.deleteMonitor(mon.id)
      onMonitorsChange(monitors.filter((m) => m.id !== mon.id))
      if (editingId === mon.id) setEditingId(null)
      setNotice(t('Servicio eliminado'))
      onDeviceUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo eliminar el servicio'))
    }
  }

  async function runRescan(addMissing = addMissingOnRescan) {
    setRescanning(true)
    setError('')
    setNotice('')
    try {
      const res = await api.deviceRescan(device.id, {
        community: snmpCommunity?.trim() || undefined,
        add_missing_services: addMissing,
        refresh_monitors: true,
      })
      setRescanResult(res)
      if (res.monitors) onMonitorsChange(res.monitors)
      setNotice(
        t('Escaneo completo: {ref} servicios refrescados, {add} agregados, {ifaces} interfaces SNMP', {
          ref: res.monitors_refreshed,
          add: res.monitors_created,
          ifaces: res.interfaces_synced,
        }),
      )
      onDeviceUpdated(res.device)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo re-escanear el dispositivo'))
    } finally {
      setRescanning(false)
    }
  }

  async function addDetectedService(svc: RescanDetectedService) {
    setSaving(true)
    setError('')
    try {
      const created = await api.createMonitor({
        device_id: device.id,
        name: svc.name,
        kind: svc.kind,
        target: svc.target || host,
        interval_seconds: 60,
        timeout_ms: 3000,
        enabled: true,
        config: svc.port ? { port: svc.port } : {},
      })
      let tested = created
      try {
        tested = await api.runMonitorNow(created.id)
      } catch {
        // ignore
      }
      onMonitorsChange([...monitors, tested])
      setRescanResult((cur) =>
        cur
          ? {
              ...cur,
              detected_services: cur.detected_services.map((item) =>
                item.name === svc.name && item.kind === svc.kind ? { ...item, already_monitored: true } : item,
              ),
            }
          : cur,
      )
      setNotice(t('Servicio "{name}" agregado al monitoreo', { name: svc.name }))
      onDeviceUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo agregar el servicio'))
    } finally {
      setSaving(false)
    }
  }

  async function createCustomService(e: React.FormEvent) {
    e.preventDefault()
    if (!newName.trim()) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const created = await api.createMonitor({
        device_id: device.id,
        name: newName.trim(),
        kind: newKind,
        target: newTarget.trim() || host,
        interval_seconds: Math.max(10, Number(newInterval) || 60),
        timeout_ms: Math.max(500, Number(newTimeout) || 3000),
        enabled: true,
        config: {},
      })
      let tested = created
      try {
        tested = await api.runMonitorNow(created.id)
      } catch {
        // ignore
      }
      onMonitorsChange([...monitors, tested])
      setNewName('')
      setNewTarget(host)
      setShowAdd(false)
      setNotice(t('Servicio "{name}" creado y verificado', { name: tested.name }))
      onDeviceUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el servicio'))
    } finally {
      setSaving(false)
    }
  }

  function applyPreset(preset: ServicePreset) {
    setNewName(preset.name)
    setNewKind(preset.kind)
    setNewTarget(buildServiceTarget(host, preset.kind, preset.port))
  }

  const upCount = monitors.filter((m) => m.last_status === 'up').length

  return (
    <div className="stack">
      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}

      {/* Re-scan card: refresh MAC, SNMP, vendor/OS, ports & all monitors */}
      {canWrite ? (
        <div className="mk-card">
          <div className="mk-card-head">
            <div>
              <h3>{t('Re-escanear equipo (MAC, SNMP y servicios)')}</h3>
              <small className="muted">
                {t('Refresca dirección MAC, fabricante, interfaces SNMP, puertos abiertos y todos los servicios monitoreados.')}
              </small>
            </div>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={addMissingOnRescan}
              onChange={(e) => setAddMissingOnRescan(e.target.checked)}
            />
            <span>{t('Agregar automáticamente los servicios abiertos que falten')}</span>
          </label>
          <div className="action-row">
            <button
              type="button"
              className="button primary small"
              disabled={rescanning || !host}
              onClick={() => void runRescan(addMissingOnRescan)}
            >
              <Icon name="refresh" size={14} />{' '}
              {rescanning ? t('Escaneando equipo…') : t('Re-escanear equipo ahora')}
            </button>
            <button
              type="button"
              className="button ghost small"
              onClick={() => setShowAdd((v) => !v)}
            >
              <Icon name="plus" size={14} /> {showAdd ? t('Cerrar formulario') : t('Agregar servicio')}
            </button>
          </div>

          {rescanResult ? (
            <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <div className="mk-health-strip">
                <span className="mk-health-chip mono">
                  <span>Ping:</span>
                  <b>{rescanResult.reachable ? `${rescanResult.rtt_ms?.toFixed(1) ?? '0'} ms` : t('Sin respuesta')}</b>
                </span>
                {rescanResult.mac ? (
                  <span className="mk-health-chip mono">
                    <span>MAC:</span>
                    <b>{rescanResult.mac}</b>
                  </span>
                ) : null}
                {rescanResult.vendor ? (
                  <span className="mk-health-chip">
                    <span>Fabricante:</span>
                    <b>{rescanResult.vendor}</b>
                  </span>
                ) : null}
                <span className="mk-health-chip">
                  <span>SNMP:</span>
                  <b>{rescanResult.snmp_ok ? `OK (${rescanResult.interfaces_synced} if)` : '—'}</b>
                </span>
              </div>

              {rescanResult.detected_services.length > 0 ? (
                <div className="stack" style={{ gap: 5 }}>
                  <small className="muted">{t('Servicios detectados en el escaneo:')}</small>
                  <div className="mk-health-strip">
                    {rescanResult.detected_services.map((svc) => (
                      <span key={`${svc.kind}-${svc.name}-${svc.port ?? 0}`} className="mk-health-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <strong className="mono">{svc.name}</strong>
                        {svc.port ? <span className="mono">:{svc.port}</span> : null}
                        {svc.already_monitored ? (
                          <span style={{ color: 'var(--success)', fontSize: 10 }}>✓ {t('activo')}</span>
                        ) : (
                          <button
                            type="button"
                            className="button ghost tiny"
                            disabled={saving}
                            onClick={() => void addDetectedService(svc)}
                          >
                            + {t('Monitorear')}
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Create New Service Form */}
      {showAdd && canWrite ? (
        <form className="mk-card" onSubmit={createCustomService}>
          <div className="mk-card-head">
            <h3>{t('Nuevo servicio a monitorear')}</h3>
          </div>
          <div className="action-row" style={{ flexWrap: 'wrap', gap: 4 }}>
            {PRESET_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`button ghost tiny ${presetCat === cat ? 'active' : ''}`}
                onClick={() => setPresetCat(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="mk-health-strip">
            {SERVICE_PRESETS.filter((p) => presetCat === 'Todos' || p.category === presetCat).map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="layer-chip"
                onClick={() => applyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="form-grid">
            <label className="field">
              <span>{t('Nombre')}</span>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="mysql / iis / netbird / wireguard" required />
            </label>
            <label className="field">
              <span>{t('Tipo de sonda')}</span>
              <select
                value={newKind}
                onChange={(e) => {
                  const k = e.target.value
                  setNewKind(k)
                  if (!newName.trim()) setNewName(k)
                  setNewTarget(buildServiceTarget(host, k))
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
          </div>
          <label className="field">
            <span>{t('Destino (IP, IP:puerto o URL)')}</span>
            <input value={newTarget} onChange={(e) => setNewTarget(e.target.value)} placeholder={host ? `${host}:8291` : '10.87.0.1:80'} />
          </label>
          <div className="form-grid">
            <label className="field">
              <span>{t('Intervalo (seg)')}</span>
              <input type="number" min={10} value={newInterval} onChange={(e) => setNewInterval(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('Timeout (ms)')}</span>
              <input type="number" min={500} value={newTimeout} onChange={(e) => setNewTimeout(e.target.value)} />
            </label>
          </div>
          <div className="action-row">
            <button type="submit" className="button primary small" disabled={saving || !newName.trim()}>
              {saving ? t('Agregando…') : t('Agregar y probar')}
            </button>
            <button type="button" className="button ghost small" onClick={() => setShowAdd(false)}>
              {t('Cancelar')}
            </button>
          </div>
        </form>
      ) : null}

      {/* Monitored Services List with Inline Edit / Refresh / Delete */}
      <div className="mk-card">
        <div className="mk-card-head">
          <h3>
            {t('Servicios monitoreados')} ({upCount}/{monitors.length})
          </h3>
        </div>

        {monitors.length === 0 ? (
          <EmptyState title={t('Sin servicios configurados')}>
            {t('Usá "Re-escanear equipo" o "Agregar servicio" para empezar a monitorear ICMP, puertos TCP, HTTP o SNMP.')}
          </EmptyState>
        ) : (
          <div className="event-list">
            {monitors.map((mon) => {
              const isEditing = editingId === mon.id
              if (isEditing) {
                return (
                  <div key={mon.id} className="mk-card" style={{ background: 'var(--bg-elevated)' }}>
                    <div className="form-grid">
                      <label className="field">
                        <span>{t('Nombre')}</span>
                        <input value={editName} onChange={(e) => setEditName(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>{t('Tipo')}</span>
                        <select value={editKind} onChange={(e) => setEditKind(e.target.value)}>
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
                    </div>
                    <label className="field">
                      <span>{t('Destino (IP, IP:puerto o URL)')}</span>
                      <input value={editTarget} onChange={(e) => setEditTarget(e.target.value)} />
                    </label>
                    <div className="form-grid">
                      <label className="field">
                        <span>{t('Intervalo (seg)')}</span>
                        <input type="number" min={10} value={editInterval} onChange={(e) => setEditInterval(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>{t('Timeout (ms)')}</span>
                        <input type="number" min={500} value={editTimeout} onChange={(e) => setEditTimeout(e.target.value)} />
                      </label>
                    </div>
                    <label className="checkbox-row">
                      <input type="checkbox" checked={editEnabled} onChange={(e) => setEditEnabled(e.target.checked)} />
                      <span>{t('Servicio habilitado')}</span>
                    </label>
                    <div className="action-row">
                      <button
                        type="button"
                        className="button primary tiny"
                        disabled={saving || !editName.trim()}
                        onClick={() => void saveEdit(mon.id)}
                      >
                        {saving ? t('Guardando…') : t('Guardar y probar')}
                      </button>
                      <button type="button" className="button ghost tiny" onClick={() => setEditingId(null)}>
                        {t('Cancelar')}
                      </button>
                    </div>
                  </div>
                )
              }

              return (
                <div key={mon.id} className="event-row static" style={!mon.enabled ? { opacity: 0.55 } : undefined}>
                  <div className="event-main">
                    <span
                      className={`dot status-${!mon.enabled ? 'unknown' : mon.last_status === 'up' ? 'up' : mon.last_status === 'down' ? 'down' : 'unknown'}`}
                    />
                    <strong>{mon.name}</strong>
                    <span className="muted mono">{mon.kind}</span>
                    {mon.target ? <span className="muted mono" style={{ fontSize: 10.5 }}>{mon.target}</span> : null}
                    {!mon.enabled ? <span className="badge">{t('pausado')}</span> : null}
                    {mon.last_error && mon.last_status === 'down' ? (
                      <span style={{ color: 'var(--danger)', fontSize: 10.5 }}>{mon.last_error}</span>
                    ) : null}
                  </div>
                  <div className="event-meta" style={{ gap: 6 }}>
                    <span className="mono" title={mon.last_checked_at ? relativeTime(mon.last_checked_at) : ''}>
                      {mon.last_value != null ? `${mon.last_value.toFixed(1)} ms` : mon.last_status || '—'}
                    </span>
                    <span className="muted mono" style={{ fontSize: 10 }}>{mon.interval_seconds}s</span>
                    {canWrite ? (
                      <>
                        <button
                          type="button"
                          className="button ghost tiny"
                          disabled={runningId === mon.id}
                          onClick={() => void runOne(mon.id)}
                          title={t('Refrescar servicio ahora')}
                        >
                          {runningId === mon.id ? '…' : t('Refrescar')}
                        </button>
                        <button
                          type="button"
                          className="button ghost tiny"
                          onClick={() => startEdit(mon)}
                          title={t('Editar servicio')}
                        >
                          {t('Editar')}
                        </button>
                        <button
                          type="button"
                          className="button danger tiny"
                          onClick={() => void removeOne(mon)}
                          title={t('Eliminar servicio')}
                        >
                          ×
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

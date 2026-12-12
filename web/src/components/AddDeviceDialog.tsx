import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type { Device } from '../api/types'
import { Icon } from './Icons'
import { StatusBadge } from './Indicators'
import { useT } from '../i18n'
import { statusLabel } from '../utils/format'

interface Props {
  mapId: string
  existingDeviceIds: Set<string>
  onClose: () => void
  onAdded: () => void
}

export function AddDeviceDialog({ mapId, existingDeviceIds, onClose, onAdded }: Props) {
  const t = useT()
  const [devices, setDevices] = useState<Device[]>([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    api
      .devices({ approved: true })
      .then((response) => {
        if (!active) return
        setDevices(response.items)
        const first = response.items.find((device) => !existingDeviceIds.has(device.id))
        setSelected(first?.id ?? '')
      })
      .catch((err: Error) => active && setError(err.message))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [existingDeviceIds])

  const available = useMemo(() => {
    const lower = query.toLowerCase()
    return devices.filter(
      (device) =>
        !existingDeviceIds.has(device.id) &&
        (!lower ||
          device.name.toLowerCase().includes(lower) ||
          device.primary_ip.includes(lower) ||
          device.vendor.toLowerCase().includes(lower)),
    )
  }, [devices, existingDeviceIds, query])

  async function submit() {
    if (!selected) {
      setError(t('Seleccioná un dispositivo'))
      return
    }
    setSaving(true)
    setError('')
    try {
      const index = available.length
      await api.addElement(mapId, {
        kind: 'device',
        device_id: selected,
        x: 120 + (index % 4) * 240,
        y: 140 + Math.floor(index / 4) * 160,
        width: 190,
        height: 92,
        config: {},
      })
      onAdded()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo agregar el dispositivo'))
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2>{t('Agregar dispositivo al mapa')}</h2>
            <p>{t('Un dispositivo puede aparecer en varios mapas sin duplicar el monitoreo.')}</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('Cerrar')}>
            <Icon name="close" />
          </button>
        </div>
        <label className="field">
          <span>{t('Buscar')}</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Nombre, IP o fabricante')} />
        </label>
        {loading ? (
          <div className="loading-block">{t('Cargando inventario…')}</div>
        ) : available.length === 0 ? (
          <div className="empty-state compact">
            <h3>{t('No hay dispositivos disponibles')}</h3>
            <p>{t('Todos los dispositivos aprobados ya están en este mapa.')}</p>
          </div>
        ) : (
          <div className="device-picker">
            {available.map((device) => (
              <button
                key={device.id}
                className={`device-pick ${selected === device.id ? 'selected' : ''}`}
                onClick={() => setSelected(device.id)}
              >
                <div>
                  <strong>{device.name}</strong>
                  <span>{device.primary_ip} · {device.vendor}</span>
                </div>
                <StatusBadge status={device.status} label={statusLabel(device.status)} />
              </button>
            ))}
          </div>
        )}
        {error ? <div className="form-error">{error}</div> : null}
        <div className="modal-actions">
          <button className="button ghost" onClick={onClose} disabled={saving}>
            {t('Cancelar')}
          </button>
          <button className="button primary" onClick={submit} disabled={saving || !selected}>
            {saving ? t('Agregando…') : t('Agregar al mapa')}
          </button>
        </div>
      </div>
    </div>
  )
}

import { useState } from 'react'
import { api, ApiError } from '../api/client'
import type { MapData } from '../api/types'
import { safeImageSrc } from '../flow/mapUtils'
import { useT } from '../i18n'
import { Icon } from './Icons'

interface Props {
  map: MapData
  showGrid: boolean
  snapEnabled: boolean
  onClose: () => void
  onSaved: () => void
  onSettingsChange: (patch: { showGrid?: boolean; snapEnabled?: boolean }) => void
  onDeleted: () => void
}

const VARIANTS = [
  { id: 'dots', label: 'Puntos' },
  { id: 'lines', label: 'Líneas' },
  { id: 'cross', label: 'Cruces' },
  { id: 'none', label: 'Sin retícula' },
]

/**
 * MapSettingsDialog edits map-level properties: name, background (pattern,
 * colour and optional image), the grid and magnetic snap toggles, plus map
 * deletion. The image URL is validated with the same allow-list the image
 * node uses, so a javascript: URL never reaches the canvas.
 */
export function MapSettingsDialog({ map, showGrid, snapEnabled, onClose, onSaved, onSettingsChange, onDeleted }: Props) {
  const t = useT()
  const background = (map.background ?? {}) as { variant?: string; color?: string; image?: string }
  const [name, setName] = useState(map.name)
  const [variant, setVariant] = useState(background.variant ?? 'dots')
  const [color, setColor] = useState(background.color ?? '')
  const [image, setImage] = useState(background.image ?? '')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  const imageProblem = image.trim() !== '' && safeImageSrc(image) === null

  async function save() {
    if (!name.trim()) {
      setError(t('El mapa necesita un nombre.'))
      return
    }
    if (imageProblem) {
      setError(t('La imagen de fondo debe ser http(s) o una imagen en data:image.'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await api.updateMap(map.id, {
        name: name.trim(),
        background: { variant, color: color || undefined, image: image.trim() || undefined },
      })
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('No se pudo guardar'))
      setSaving(false)
    }
  }

  async function remove() {
    const message = t('¿Eliminar el mapa "{name}" con todos sus elementos y enlaces? El inventario no se modifica.', {
      name: map.name,
    })
    if (!window.confirm(message)) return
    setDeleting(true)
    setError('')
    try {
      await api.deleteMap(map.id)
      onDeleted()
    } catch (err) {
      setDeleting(false)
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('No se pudo eliminar'))
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{t('Configuración del mapa')}</h2>
            <p>{t('Apariencia y comportamiento del lienzo.')}</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('Cerrar')}>
            <Icon name="close" />
          </button>
        </div>

        {error ? <div className="form-error">{error}</div> : null}

        <label className="field">
          <span>{t('Nombre')}</span>
          <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </label>

        <div className="field">
          <span>{t('Retícula')}</span>
          <div className="segmented">
            {VARIANTS.map((item) => (
              <button
                key={item.id}
                className={variant === item.id ? 'active' : ''}
                onClick={() => setVariant(item.id)}
                type="button"
              >
                {t(item.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="form-grid">
          <label className="field">
            <span>{t('Color de fondo')}</span>
            <input type="color" value={color || '#0b1220'} onChange={(event) => setColor(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('Imagen de fondo (opcional)')}</span>
            <input value={image} placeholder="https://…" onChange={(event) => setImage(event.target.value)} />
          </label>
        </div>
        {imageProblem ? <div className="hint">{t('URL rechazada: se permite http(s) o data:image.')}</div> : null}

        <div className="field">
          <span>{t('Lienzo')}</span>
          <label className="check-field">
            <input
              type="checkbox"
              checked={showGrid}
              onChange={(event) => onSettingsChange({ showGrid: event.target.checked })}
            />
            {t('Mostrar retícula')}
          </label>
          <label className="check-field">
            <input
              type="checkbox"
              checked={snapEnabled}
              onChange={(event) => onSettingsChange({ snapEnabled: event.target.checked })}
            />
            {t('Ajuste magnético a la retícula')}
          </label>
        </div>

        <div className="modal-actions split">
          <button className="button danger" onClick={remove} disabled={deleting}>
            <Icon name="trash" size={15} /> {deleting ? t('Eliminando…') : t('Eliminar mapa')}
          </button>
          <span className="spacer" />
          <button className="button ghost" onClick={onClose} disabled={saving}>
            {t('Cancelar')}
          </button>
          <button className="button primary" onClick={save} disabled={saving}>
            {saving ? t('Guardando…') : t('Guardar')}
          </button>
        </div>
      </div>
    </div>
  )
}

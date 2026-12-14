import { useState } from 'react'
import { api, ApiError } from '../api/client'
import type { MapData } from '../api/types'
import { safeImageSrc } from '../flow/mapUtils'
import { useT } from '../i18n'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'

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
  const background = (map.background ?? {}) as {
    variant?: string
    color?: string
    image?: string
    opacity?: number
    size?: 'contain' | 'cover' | 'auto'
  }
  const [name, setName] = useState(map.name)
  const [variant, setVariant] = useState(background.variant ?? 'dots')
  const [color, setColor] = useState(background.color ?? '')
  const [image, setImage] = useState(background.image ?? '')
  const [opacity, setOpacity] = useState(String(background.opacity ?? 0.35))
  const [size, setSize] = useState<'contain' | 'cover' | 'auto'>(background.size ?? 'contain')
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
        background: {
          variant,
          color: color || undefined,
          image: image.trim() || undefined,
          opacity: Math.min(1, Math.max(0.05, Number(opacity) || 0.35)),
          size,
        },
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
          <PopupCloseButton onClick={onClose} />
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
            <span>{t('Subir mapa / imagen de fondo')}</span>
            <input
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (!file) return
                if (file.size > 4 * 1024 * 1024) {
                  setError(t('La imagen de fondo supera 4 MB; comprimila antes de subirla.'))
                  return
                }
                const reader = new FileReader()
                reader.onload = () => {
                  if (typeof reader.result === 'string') {
                    setImage(reader.result)
                    setError('')
                  }
                }
                reader.readAsDataURL(file)
              }}
            />
          </label>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>{t('O URL de imagen de fondo')}</span>
            <input value={image} placeholder="https://…" onChange={(event) => setImage(event.target.value)} />
          </label>
          <label className="field">
            <span>{t('Ajuste de imagen')}</span>
            <select value={size} onChange={(e) => setSize(e.target.value as 'contain' | 'cover' | 'auto')}>
              <option value="contain">{t('Ajustar completa (Contain)')}</option>
              <option value="cover">{t('Cubrir lienzo (Cover)')}</option>
              <option value="auto">{t('Tamaño original')}</option>
            </select>
          </label>
        </div>
        {image.trim() ? (
          <div className="form-grid">
            <label className="field">
              <span>{t('Opacidad del mapa de fondo')} ({Math.round((Number(opacity) || 0.35) * 100)}%)</span>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={opacity}
                onChange={(event) => setOpacity(event.target.value)}
              />
            </label>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="button ghost small" onClick={() => setImage('')}>
                {t('Quitar imagen de fondo')}
              </button>
            </div>
          </div>
        ) : null}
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

import { useEffect, useRef } from 'react'
import type { DiagnosticResult } from '../api/types'
import { useT } from '../i18n'
import { PopupCloseButton } from './PopupCloseButton'

export interface ContextMenuItem {
  id: string
  label: string
  danger?: boolean
  dividerBefore?: boolean
  onClick: () => void
}

interface MenuProps {
  x: number
  y: number
  title?: string
  items: ContextMenuItem[]
  onClose: () => void
}

export function MapContextMenu({ x, y, title, items, onClose }: MenuProps) {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // Keep menu inside viewport bounds.
  const left = Math.min(x, Math.max(12, window.innerWidth - 240))
  const top = Math.min(y, Math.max(12, window.innerHeight - Math.min(420, items.length * 34 + 48)))

  return (
    <div ref={ref} className="map-context-menu" style={{ left, top }} role="menu">
      <div className="map-context-head">
        <span className="map-context-title">{title || 'Acciones'}</span>
        <PopupCloseButton size="sm" onClick={onClose} />
      </div>
      {items.map((item) => (
        <div key={item.id}>
          {item.dividerBefore ? <div className="map-context-divider" /> : null}
          <button
            className={`map-context-item ${item.danger ? 'danger' : ''}`}
            role="menuitem"
            onClick={() => {
              onClose()
              item.onClick()
            }}
          >
            {item.label}
          </button>
        </div>
      ))}
    </div>
  )
}

interface DiagProps {
  title: string
  loading: boolean
  result: DiagnosticResult | null
  error: string
  onClose: () => void
}

export function DiagnosticModal({ title, loading, result, error, onClose }: DiagProps) {
  const t = useT()
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal modal-wide">
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {result ? (
              <p>
                {result.target} ·{' '}
                <strong className={result.ok ? 'status-up' : 'status-down'}>
                  {result.ok ? t('OK') : t('Error / Sin respuesta')}
                </strong>
                {result.rtt_ms ? ` · ${result.rtt_ms.toFixed(1)} ms` : ''}
                {result.interfaces_synced ? ` · ${t('{n} interfaces sincronizadas', { n: result.interfaces_synced })}` : ''}
              </p>
            ) : null}
          </div>
          <PopupCloseButton onClick={onClose} />
        </div>
        {loading ? <div className="loading-block">{t('Ejecutando diagnóstico en vivo…')}</div> : null}
        {error ? <div className="form-error">{error}</div> : null}
        {result ? <pre className="diag-output mono">{result.output || t('Sin salida')}</pre> : null}
        <div className="modal-actions">
          <button className="button primary" onClick={onClose}>
            {t('Cerrar')}
          </button>
        </div>
      </div>
    </div>
  )
}

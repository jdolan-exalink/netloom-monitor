import { useState } from 'react'
import { useReactFlow, useStore } from '@xyflow/react'
import { useT } from '../i18n'

const PRESETS = [
  { zoom: 0.25, label: '25% · Macro' },
  { zoom: 0.5, label: '50% · Panorama' },
  { zoom: 0.75, label: '75%' },
  { zoom: 1, label: '100% · Operación' },
  { zoom: 1.5, label: '150% · Micro' },
  { zoom: 2, label: '200%' },
]

const zoomSelector = (s: { transform: [number, number, number] }) => s.transform[2]

interface Props {
  hasSelection?: boolean
  onFitSelection?: () => void
}

/**
 * Figma/UniFi-grade floating zoom HUD inside React Flow: smooth zoom in/out,
 * percentage presets dropdown, Fit All, Fit Selection, and live LOD tier pill.
 */
export function MapZoomHud({ hasSelection = false, onFitSelection }: Props) {
  const t = useT()
  const zoom = useStore(zoomSelector)
  const rf = useReactFlow()
  const [menuOpen, setMenuOpen] = useState(false)

  const pct = Math.round(zoom * 100)
  const lodLabel =
    zoom < 0.45 ? t('Macro') : zoom < 0.75 ? t('Panorama') : zoom <= 1.3 ? t('Operación') : t('Micro')

  return (
    <div className="map-zoom-hud" role="group" aria-label={t('Controles de zoom')}>
      <button
        type="button"
        className="zoom-hud-btn"
        onClick={() => void rf.zoomOut({ duration: 180 })}
        title={t('Alejar (-)')}
        aria-label={t('Alejar')}
      >
        −
      </button>

      <div className="zoom-hud-pct-wrap">
        <button
          type="button"
          className="zoom-hud-pct mono"
          onClick={() => setMenuOpen((v) => !v)}
          title={t('Elegir nivel de zoom (0 para 100%)')}
        >
          {pct}% <span className="zoom-lod-tag">{lodLabel}</span>
        </button>
        {menuOpen ? (
          <div className="zoom-preset-menu">
            {PRESETS.map((p) => (
              <button
                key={p.zoom}
                type="button"
                className={Math.abs(zoom - p.zoom) < 0.06 ? 'active' : ''}
                onClick={() => {
                  void rf.zoomTo(p.zoom, { duration: 220 })
                  setMenuOpen(false)
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className="zoom-hud-btn"
        onClick={() => void rf.zoomIn({ duration: 180 })}
        title={t('Acercar (+)')}
        aria-label={t('Acercar')}
      >
        +
      </button>

      <span className="zoom-hud-sep" aria-hidden="true" />

      <button
        type="button"
        className="zoom-hud-btn"
        onClick={() => void rf.fitView({ padding: 0.16, duration: 260 })}
        title={t('Ajustar todo el mapa (F)')}
        aria-label={t('Ajustar todo el mapa')}
      >
        ⛶
      </button>

      {hasSelection && onFitSelection ? (
        <button
          type="button"
          className="zoom-hud-btn"
          onClick={onFitSelection}
          title={t('Ajustar a la selección')}
          aria-label={t('Ajustar a la selección')}
        >
          ◎
        </button>
      ) : null}
    </div>
  )
}

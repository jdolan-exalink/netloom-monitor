import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { Icon } from '../components/Icons'
import { PopupCloseButton } from '../components/PopupCloseButton'
import { useT } from '../i18n'
import { DashboardPage } from './DashboardPage'
import { SecurityPage } from './SecurityPage'
import { MapPage } from './MapPage'

type SlideKey = 'dashboard' | 'map' | 'security'

const SLIDES: Array<{ key: SlideKey; label: string }> = [
  { key: 'dashboard', label: 'Dashboard NOC' },
  { key: 'map', label: 'Topología Principal' },
  { key: 'security', label: 'Seguridad / AttackMap' },
]

/**
 * Full-screen rotating NOC TV / Kiosk view.
 * Cycles automatically between Dashboard, Main Topology Map and Security/AttackMap
 * on configurable 15s / 30s / 60s intervals with pause, prev/next & fullscreen controls.
 */
export function KioskPage() {
  const t = useT()
  const navigate = useNavigate()
  const [slideIdx, setSlideIdx] = useState(0)
  const [intervalSec, setIntervalSec] = useState(30)
  const [paused, setPaused] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [mainMapId, setMainMapId] = useState<string | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    let active = true
    api
      .maps()
      .then((res) => {
        if (!active) return
        if (res.items.length > 0) {
          const sorted = [...res.items].sort((a, b) => (b.element_count ?? 0) - (a.element_count ?? 0))
          setMainMapId(sorted[0].id)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  // Smooth progress ticker + automatic slide rotation
  useEffect(() => {
    if (paused) return
    const tickMs = 250
    const id = window.setInterval(() => {
      setElapsedMs((prev) => {
        const next = prev + tickMs
        if (next >= intervalSec * 1000) {
          setSlideIdx((idx) => (idx + 1) % SLIDES.length)
          return 0
        }
        return next
      })
    }, tickMs)
    return () => window.clearInterval(id)
  }, [paused, intervalSec])

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  // Keyboard shortcuts: Space pause/resume, Left/Right switch slide, Esc exit
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault()
        setPaused((p) => !p)
      } else if (e.key === 'ArrowRight') {
        setSlideIdx((i) => (i + 1) % SLIDES.length)
        setElapsedMs(0)
      } else if (e.key === 'ArrowLeft') {
        setSlideIdx((i) => (i - 1 + SLIDES.length) % SLIDES.length)
        setElapsedMs(0)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function jumpTo(idx: number) {
    setSlideIdx(idx)
    setElapsedMs(0)
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => undefined)
    } else {
      document.exitFullscreen?.().catch(() => undefined)
    }
  }

  const current = SLIDES[slideIdx]
  const pct = Math.min(100, (elapsedMs / (intervalSec * 1000)) * 100)

  return (
    <div className="kiosk-shell">
      <div className={`kiosk-stage ${current.key === 'map' ? 'kiosk-stage--map' : ''}`}>
        {current.key === 'dashboard' ? <DashboardPage /> : null}
        {current.key === 'map' ? (
          mainMapId ? (
            <MapPage overrideMapId={mainMapId} />
          ) : (
            <div className="loading-block">{t('Cargando mapa principal…')}</div>
          )
        ) : null}
        {current.key === 'security' ? <SecurityPage /> : null}
      </div>

      <div className="kiosk-bar" role="toolbar" aria-label={t('Controles Modo TV')}>
        <button
          type="button"
          className="icon-button"
          title={t('Vista anterior')}
          onClick={() => jumpTo((slideIdx - 1 + SLIDES.length) % SLIDES.length)}
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={paused ? t('Reanudar rotación') : t('Pausar rotación')}
          onClick={() => setPaused((p) => !p)}
        >
          <Icon name={paused ? 'play' : 'pause'} size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          title={t('Siguiente vista')}
          onClick={() => jumpTo((slideIdx + 1) % SLIDES.length)}
        >
          <Icon name="chevronRight" size={15} />
        </button>

        <div style={{ display: 'flex', gap: 4 }}>
          {SLIDES.map((s, idx) => (
            <button
              key={s.key}
              type="button"
              className={`kiosk-slide-pill ${idx === slideIdx ? 'active' : ''}`}
              onClick={() => jumpTo(idx)}
            >
              {t(s.label)}
            </button>
          ))}
        </div>

        <select
          value={intervalSec}
          onChange={(e) => {
            setIntervalSec(Number(e.target.value))
            setElapsedMs(0)
          }}
          aria-label={t('Intervalo de rotación')}
          style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
        >
          <option value={15}>15s</option>
          <option value={30}>30s</option>
          <option value={60}>60s</option>
        </select>

        <button
          type="button"
          className="icon-button"
          title={isFullscreen ? t('Salir de pantalla completa') : t('Pantalla completa')}
          onClick={toggleFullscreen}
        >
          <Icon name={isFullscreen ? 'collapse' : 'fullscreen'} size={15} />
        </button>

        <PopupCloseButton
          size="sm"
          label={t('Salir de Modo TV')}
          onClick={() => {
            if (document.fullscreenElement) {
              document.exitFullscreen?.().catch(() => undefined)
            }
            navigate('/')
          }}
        />
      </div>

      <div className="kiosk-progress-track">
        <div className="kiosk-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

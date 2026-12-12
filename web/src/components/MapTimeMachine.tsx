import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { MapSnapshotResponse } from '../api/types'
import { useT } from '../i18n'
import { formatDateTime } from '../utils/format'
import { Icon } from './Icons'

interface Props {
  mapId: string
  snapshot: MapSnapshotResponse | null
  onSnapshot: (snap: MapSnapshotResponse | null) => void
  onClose: () => void
  onFocusDevice?: (deviceId: string) => void
}

const RANGES = [
  { minutes: 60, label: '1h' },
  { minutes: 360, label: '6h' },
  { minutes: 1440, label: '24h' },
]

/**
 * Time Machine scrubber powered by real persisted PostgreSQL metric_samples
 * and events. Lets operators rewind up to 24h and replay outages on the map.
 */
export function MapTimeMachine({ mapId, snapshot, onSnapshot, onClose, onFocusDevice }: Props) {
  const t = useT()
  const [rangeMin, setRangeMin] = useState(360)
  const [offsetMin, setOffsetMin] = useState(15) // minutes ago (0 = now)
  const [playing, setPlaying] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const at = new Date(Date.now() - offsetMin * 60_000).toISOString()
    setLoading(true)
    const timer = window.setTimeout(() => {
      api
        .mapSnapshot(mapId, at)
        .then((res) => {
          if (!active) return
          onSnapshot(res)
          setError('')
        })
        .catch((err: Error) => {
          if (active) setError(err.message)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, 180)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [mapId, offsetMin, onSnapshot])

  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => {
      setOffsetMin((cur) => {
        const step = Math.max(1, Math.round(rangeMin / 48))
        if (cur <= 0) {
          setPlaying(false)
          return 0
        }
        return Math.max(0, cur - step)
      })
    }, 1100)
    return () => window.clearInterval(id)
  }, [playing, rangeMin])

  const nowMs = Date.now()
  const targetDate = new Date(nowMs - offsetMin * 60_000)
  const markers = (snapshot?.timeline_markers ?? []).filter((m) => {
    const ageMin = (nowMs - new Date(m.time).getTime()) / 60_000
    return ageMin >= 0 && ageMin <= rangeMin
  })

  const sliderVal = rangeMin - offsetMin

  return (
    <div className="map-timemachine" role="region" aria-label={t('Time Machine')}>
      <div className="tm-head">
        <div className="tm-title">
          <span className="tm-badge">⏱ TIME MACHINE</span>
          <strong className="mono">{formatDateTime(targetDate.toISOString())}</strong>
          <span className="muted">
            {offsetMin === 0 ? t('Ahora') : t('hace {n} min', { n: offsetMin })}
          </span>
          {loading ? <span className="muted">· {t('cargando…')}</span> : null}
          {error ? <span style={{ color: 'var(--danger)' }}>· {error}</span> : null}
        </div>
        <div className="tm-controls">
          <button
            type="button"
            className="button ghost tiny"
            onClick={() => {
              if (offsetMin === 0) setOffsetMin(rangeMin)
              setPlaying((p) => !p)
            }}
          >
            {playing ? '⏸ ' + t('Pausar') : '▶ ' + t('Reproducir')}
          </button>
          <div className="segmented">
            {RANGES.map((r) => (
              <button
                key={r.minutes}
                type="button"
                className={rangeMin === r.minutes ? 'active' : ''}
                onClick={() => {
                  setRangeMin(r.minutes)
                  setOffsetMin((cur) => Math.min(cur, r.minutes))
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="button primary tiny"
            onClick={() => {
              onSnapshot(null)
              onClose()
            }}
          >
            {t('Volver a En Vivo')}
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              onSnapshot(null)
              onClose()
            }}
            aria-label={t('Cerrar Time Machine')}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

      <div className="tm-track-wrap">
        <div className="tm-markers" aria-hidden="true">
          {markers.map((m, idx) => {
            const ageMin = (nowMs - new Date(m.time).getTime()) / 60_000
            const leftPct = Math.min(100, Math.max(0, ((rangeMin - ageMin) / rangeMin) * 100))
            const isCrit = m.severity === 'critical' || m.severity === 'error' || m.severity === 'high'
            return (
              <i
                key={idx}
                className={`tm-marker ${isCrit ? 'is-crit' : 'is-warn'}`}
                style={{ left: `${leftPct}%` }}
                title={`${formatDateTime(m.time)} — ${m.message}`}
              />
            )
          })}
        </div>
        <input
          type="range"
          min={0}
          max={rangeMin}
          step={Math.max(1, Math.round(rangeMin / 120))}
          value={sliderVal}
          onChange={(e) => {
            setPlaying(false)
            setOffsetMin(rangeMin - Number(e.target.value))
          }}
          className="tm-slider"
          aria-label={t('Línea de tiempo')}
        />
      </div>

      {snapshot && snapshot.window_events.length > 0 ? (
        <div className="tm-events">
          {snapshot.window_events.slice(0, 4).map((ev) => (
            <button
              key={ev.id}
              type="button"
              className="tm-event-chip"
              onClick={() => ev.device_id && onFocusDevice?.(ev.device_id)}
              title={ev.message}
            >
              <span className={`dot status-${ev.severity === 'critical' || ev.severity === 'error' ? 'down' : ev.severity === 'warning' ? 'degraded' : 'up'}`} />
              <span>{ev.device_name ? `${ev.device_name}: ` : ''}{ev.message}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

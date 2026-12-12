import { useEffect, useState } from 'react'
import type { Viewport } from '@xyflow/react'
import { api } from '../api/client'
import type { EventItem, SuggestedLink } from '../api/types'
import { useT } from '../i18n'
import { relativeTime, severityLabel } from '../utils/format'
import { Icon } from './Icons'

export interface MapBookmark {
  id: string
  name: string
  viewport: Viewport
}

interface Props {
  mapId: string
  canWrite: boolean
  liveTick: number
  bookmarks: MapBookmark[]
  onSaveBookmark: (name: string) => void
  onApplyBookmark: (bm: MapBookmark) => void
  onDeleteBookmark: (id: string) => void
  onFocusDeviceId: (deviceId: string) => void
  onLinkCreated: () => void
  onClose: () => void
}

type DrawerTab = 'feed' | 'bookmarks' | 'neighbors'

export function MapToolsDrawer({
  mapId,
  canWrite,
  liveTick,
  bookmarks,
  onSaveBookmark,
  onApplyBookmark,
  onDeleteBookmark,
  onFocusDeviceId,
  onLinkCreated,
  onClose,
}: Props) {
  const t = useT()
  const [tab, setTab] = useState<DrawerTab>('feed')
  const [events, setEvents] = useState<EventItem[]>([])
  const [bmName, setBmName] = useState('')
  const [suggestions, setSuggestions] = useState<SuggestedLink[]>([])
  const [scanned, setScanned] = useState<number | null>(null)
  const [scanning, setScanning] = useState(false)
  const [creatingKey, setCreatingKey] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (tab !== 'feed') return
    api
      .events({ limit: 35 })
      .then((res) => setEvents(res.items ?? []))
      .catch(() => undefined)
  }, [tab, liveTick])

  async function scanNeighbors() {
    setScanning(true)
    setError('')
    try {
      const res = await api.suggestMapLinks(mapId)
      setSuggestions(res.items ?? [])
      setScanned(res.scanned)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron detectar vecinos'))
    } finally {
      setScanning(false)
    }
  }

  async function createSuggestedLink(s: SuggestedLink) {
    const key = `${s.source_element_id}|${s.target_element_id}`
    setCreatingKey(key)
    setError('')
    try {
      await api.createLink(mapId, {
        source_element_id: s.source_element_id,
        target_element_id: s.target_element_id,
        label: s.source_interface || s.protocol,
        config: { media_type: 'ethernet', protocol: s.protocol },
      })
      setSuggestions((cur) => cur.filter((item) => `${item.source_element_id}|${item.target_element_id}` !== key))
      onLinkCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el enlace'))
    } finally {
      setCreatingKey('')
    }
  }

  return (
    <aside className="map-tools-drawer" aria-label={t('Herramientas NOC del mapa')}>
      <div className="mtd-head">
        <div className="mtd-tabs" role="tablist">
          <button type="button" className={tab === 'feed' ? 'active' : ''} onClick={() => setTab('feed')}>
            {t('Feed en vivo')}
          </button>
          <button type="button" className={tab === 'bookmarks' ? 'active' : ''} onClick={() => setTab('bookmarks')}>
            {t('Vistas')} ({bookmarks.length})
          </button>
          <button type="button" className={tab === 'neighbors' ? 'active' : ''} onClick={() => setTab('neighbors')}>
            MNDP/LLDP
          </button>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('Cerrar')}>
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className="mtd-body">
        {error ? <div className="form-error">{error}</div> : null}

        {tab === 'feed' ? (
          <div className="stack">
            {events.length === 0 ? (
              <p className="hint">{t('Sin eventos recientes.')}</p>
            ) : (
              events.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  className="mtd-feed-row"
                  onClick={() => ev.device_id && onFocusDeviceId(ev.device_id)}
                  disabled={!ev.device_id}
                >
                  <div className="mtd-feed-top">
                    <span className={`badge severity-${ev.severity}`}>{severityLabel(ev.severity)}</span>
                    <strong>{ev.device_name || ev.source}</strong>
                    <small className="muted">{relativeTime(ev.occurred_at)}</small>
                  </div>
                  <p>{ev.message}</p>
                </button>
              ))
            )}
          </div>
        ) : null}

        {tab === 'bookmarks' ? (
          <div className="stack">
            <form
              className="inline-action"
              onSubmit={(e) => {
                e.preventDefault()
                if (!bmName.trim()) return
                onSaveBookmark(bmName.trim())
                setBmName('')
              }}
            >
              <input
                value={bmName}
                onChange={(e) => setBmName(e.target.value)}
                placeholder={t('Ej. Core / Datacenter / Piso 1')}
              />
              <button type="submit" className="button primary tiny" disabled={!bmName.trim()}>
                {t('Guardar vista')}
              </button>
            </form>
            <p className="hint">{t('Atajo: teclas 1–9 saltan a tus vistas guardadas.')}</p>
            {bookmarks.length === 0 ? (
              <p className="hint">{t('Todavía no guardaste encuadres en este mapa.')}</p>
            ) : (
              bookmarks.map((bm, idx) => (
                <div key={bm.id} className="mtd-bm-row">
                  <button type="button" className="mtd-bm-go" onClick={() => onApplyBookmark(bm)}>
                    <span className="mtd-bm-key mono">{idx + 1}</span>
                    <strong>{bm.name}</strong>
                    <small className="mono muted">{Math.round(bm.viewport.zoom * 100)}%</small>
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => onDeleteBookmark(bm.id)}
                    aria-label={t('Eliminar vista')}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        ) : null}

        {tab === 'neighbors' ? (
          <div className="stack">
            <p className="hint">
              {t('Consulta vecinos reales por MikroTik MNDP/LLDP y SNMP LLDP/CDP en los equipos del mapa para sugerir enlaces físicos faltantes.')}
            </p>
            <button type="button" className="button primary small" onClick={() => void scanNeighbors()} disabled={scanning}>
              <Icon name="refresh" size={14} /> {scanning ? t('Escaneando vecinos…') : t('Detectar vecinos MNDP/LLDP')}
            </button>
            {scanned !== null ? (
              <small className="muted">
                {t('{n} equipos escaneados · {s} enlaces sugeridos', { n: scanned, s: suggestions.length })}
              </small>
            ) : null}
            {suggestions.map((s) => {
              const key = `${s.source_element_id}|${s.target_element_id}`
              return (
                <div key={key} className="mtd-sug-row">
                  <div>
                    <strong>
                      {s.source_name} ↔ {s.target_name}
                    </strong>
                    <small className="mono muted">
                      {s.protocol}
                      {s.source_interface ? ` · ${s.source_interface}` : ''}
                    </small>
                  </div>
                  {canWrite ? (
                    <button
                      type="button"
                      className="button ghost tiny"
                      disabled={creatingKey === key}
                      onClick={() => void createSuggestedLink(s)}
                    >
                      {creatingKey === key ? '…' : '+ ' + t('Enlazar')}
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    </aside>
  )
}

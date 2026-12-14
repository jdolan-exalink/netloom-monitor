import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { MapPreview, MapSummary } from '../api/types'
import { PageHeader } from '../components/AppShell'
import { useAuth } from '../auth/AuthContext'
import { Icon } from '../components/Icons'
import { PopupCloseButton } from '../components/PopupCloseButton'
import { EmptyState } from '../components/Indicators'
import { relativeTime } from '../utils/format'
import { useT } from '../i18n'

function MapThumbnail({ preview }: { preview?: MapPreview }) {
  if (!preview || preview.nodes.length === 0) {
    return (
      <div className="map-card-preview" aria-hidden="true">
        <div className="preview-node n1" />
        <div className="preview-node n2" />
        <div className="preview-node n3" />
        <div className="preview-link l1" />
        <div className="preview-link l2" />
      </div>
    )
  }
  const xs = preview.nodes.map((n) => n.x)
  const ys = preview.nodes.map((n) => n.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(maxX - minX, 100)
  const spanY = Math.max(maxY - minY, 60)
  const W = 280
  const H = 110
  const pad = 16
  const pos = new Map<string, { x: number; y: number }>()
  for (const n of preview.nodes) {
    pos.set(n.id, {
      x: pad + ((n.x - minX) / spanX) * (W - pad * 2),
      y: pad + ((n.y - minY) / spanY) * (H - pad * 2),
    })
  }
  const colorOf = (status: string, kind: string) => {
    if (kind === 'network') return '#38bdf8'
    if (kind === 'portal') return '#a78bfa'
    switch (status) {
      case 'up':
        return '#22c55e'
      case 'down':
        return '#ef4444'
      case 'degraded':
        return '#f59e0b'
      case 'maintenance':
        return '#38bdf8'
      case 'unreachable':
        return '#a855f7'
      default:
        return '#64748b'
    }
  }
  return (
    <div className="map-card-preview" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" className="map-thumb-svg">
        {preview.links.map((l, idx) => {
          const a = pos.get(l.source)
          const b = pos.get(l.target)
          if (!a || !b) return null
          return <line key={idx} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(148,163,184,0.4)" strokeWidth={1.4} />
        })}
        {preview.nodes.map((n) => {
          const p = pos.get(n.id)!
          return (
            <circle
              key={n.id}
              cx={p.x}
              cy={p.y}
              r={n.kind === 'network' ? 5 : 4}
              fill={colorOf(n.status, n.kind)}
              stroke="#0d1117"
              strokeWidth={1}
            />
          )
        })}
      </svg>
    </div>
  )
}

export function MapsPage() {
  const { sites, canWrite } = useAuth()
  const navigate = useNavigate()
  const [maps, setMaps] = useState<MapSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [siteId, setSiteId] = useState('')
  const [parentId, setParentId] = useState('')
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'all' | 'root' | 'submaps'>('all')
  const t = useT()

  async function load() {
    try {
      const response = await api.maps()
      setMaps(response.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar los mapas'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const byId = useMemo(() => new Map(maps.map((item) => [item.id, item])), [maps])
  const rootCount = useMemo(() => maps.filter((m) => !m.parent_map_id).length, [maps])
  const submapCount = maps.length - rootCount
  const filteredMaps = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = maps.filter((m) => {
      if (scope === 'root' && m.parent_map_id) return false
      if (scope === 'submaps' && !m.parent_map_id) return false
      if (!q) return true
      const parentName = m.parent_map_id ? (byId.get(m.parent_map_id)?.name ?? '') : ''
      return m.name.toLowerCase().includes(q) || parentName.toLowerCase().includes(q)
    })
    return [...list].sort((a, b) => {
      const aRoot = a.parent_map_id ? 1 : 0
      const bRoot = b.parent_map_id ? 1 : 0
      if (aRoot !== bRoot) return aRoot - bRoot
      return a.name.localeCompare(b.name)
    })
  }, [maps, query, scope, byId])

  async function create() {
    if (!name.trim()) return
    setCreating(true)
    setError('')
    try {
      const map = await api.createMap({
        name: name.trim(),
        site_id: siteId,
        parent_map_id: parentId,
      })
      setShowCreate(false)
      setName('')
      setParentId('')
      navigate(`/maps/${map.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el mapa'))
      setCreating(false)
    }
  }

  async function clone(map: MapSummary, e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    const copyName = window.prompt(t('Nombre para la copia del mapa'), `${map.name} (copia)`)
    if (!copyName || !copyName.trim()) return
    try {
      const created = await api.cloneMap(map.id, copyName.trim())
      navigate(`/maps/${created.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo clonar el mapa'))
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Mapas')}
        subtitle={t('Mapas por cliente, sitio o sector. Un dispositivo puede estar en varios mapas sin duplicar el polling.')}
        actions={
          <div className="action-row">
            <Link className="button ghost" to="/discovery">
              {t('Descubrir red')}
            </Link>
            <Link className="button ghost" to="/setup">
              {t('Importar The Dude')}
            </Link>
            {canWrite ? (
              <button className="button primary" onClick={() => setShowCreate(true)}>
                <Icon name="plus" size={15} /> {t('Nuevo mapa')}
              </button>
            ) : null}
          </div>
        }
      />
      {error ? <div className="form-error">{error}</div> : null}
      {loading ? <div className="loading-block">{t('Cargando mapas…')}</div> : null}
      {!loading && maps.length === 0 ? (
        <EmptyState title={t('Todavía no hay mapas')}>{t('Creá el primer mapa, descubrí tu red o importá un dude.db para empezar.')}</EmptyState>
      ) : (
        <>
          {maps.length > 6 ? (
            <div className="action-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Buscar mapa o submapa…')}
                style={{ minWidth: 240, maxWidth: 340, flex: '1 1 240px' }}
              />
              <div className="action-row" style={{ gap: 6 }}>
                <button type="button" className={`button small ${scope === 'all' ? 'primary' : 'ghost'}`} onClick={() => setScope('all')}>
                  {t('Todos')} ({maps.length})
                </button>
                <button type="button" className={`button small ${scope === 'root' ? 'primary' : 'ghost'}`} onClick={() => setScope('root')}>
                  {t('Raíz')} ({rootCount})
                </button>
                {submapCount > 0 ? (
                  <button type="button" className={`button small ${scope === 'submaps' ? 'primary' : 'ghost'}`} onClick={() => setScope('submaps')}>
                    {t('Submapas')} ({submapCount})
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="map-grid">
            {filteredMaps.map((map) => (
            <Link key={map.id} to={`/maps/${map.id}`} className="map-card">
              <MapThumbnail preview={map.preview} />
              <div className="map-card-body">
                <div className="map-card-title">
                  <h2>{map.name}</h2>
                  <div className="map-card-badges">
                    {map.parent_map_id ? <span className="badge">{t('submapa')}</span> : null}
                    {canWrite ? (
                      <button
                        type="button"
                        className="button ghost tiny"
                        onClick={(e) => void clone(map, e)}
                        title={t('Clonar mapa')}
                      >
                        {t('Clonar')}
                      </button>
                    ) : null}
                  </div>
                </div>
                {map.parent_map_id && byId.get(map.parent_map_id) ? (
                  <small className="muted">{t('Dentro de {name}', { name: byId.get(map.parent_map_id)!.name })}</small>
                ) : (
                  <small className="muted">{t('Mapa raíz')}</small>
                )}
                {map.health && map.device_count > 0 ? (
                  <div className="rollup-pills">
                    {map.health.up > 0 ? <span className="rollup-pill up">{map.health.up} OK</span> : null}
                    {map.health.degraded > 0 ? <span className="rollup-pill degraded">{map.health.degraded} !</span> : null}
                    {map.health.down > 0 ? <span className="rollup-pill down">{map.health.down} ↓</span> : null}
                    {map.health.unreachable > 0 ? <span className="rollup-pill unreachable">{map.health.unreachable} ⊘</span> : null}
                    {map.health.unknown > 0 ? <span className="rollup-pill unknown">{map.health.unknown} ?</span> : null}
                  </div>
                ) : null}
                <div className="map-card-stats">
                  <span><Icon name="devices" size={14} /> {t('{n} equipos', { n: map.device_count })}</span>
                  <span><Icon name="link" size={14} /> {t('{n} enlaces', { n: map.link_count })}</span>
                  <span><Icon name="events" size={14} /> {t('{n} elementos', { n: map.element_count })}</span>
                </div>
                <span className="map-card-updated">{t('Actualizado {when}', { when: relativeTime(map.updated_at) })}</span>
              </div>
            </Link>
          ))}
          </div>
        </>
      )}

      {showCreate ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal">
            <div className="modal-head">
              <div>
                <h2>{t('Nuevo mapa')}</h2>
                <p>{t('Los submapas heredan la jerarquía del mapa padre.')}</p>
              </div>
              <PopupCloseButton onClick={() => setShowCreate(false)} />
            </div>
            <label className="field">
              <span>{t('Nombre')}</span>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('Ej. Sucursal Norte')} maxLength={80} />
            </label>
            <label className="field">
              <span>{t('Sitio')}</span>
              <select value={siteId} onChange={(event) => setSiteId(event.target.value)}>
                <option value="">{t('Sin sitio')}</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>{site.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('Mapa padre (opcional)')}</span>
              <select value={parentId} onChange={(event) => setParentId(event.target.value)}>
                <option value="">{t('Mapa raíz')}</option>
                {maps.map((map) => (
                  <option key={map.id} value={map.id}>{map.name}</option>
                ))}
              </select>
            </label>
            <div className="modal-actions">
              <button className="button ghost" onClick={() => setShowCreate(false)} disabled={creating}>{t('Cancelar')}</button>
              <button className="button primary" onClick={create} disabled={creating || !name.trim()}>
                {creating ? t('Creando…') : t('Crear mapa')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

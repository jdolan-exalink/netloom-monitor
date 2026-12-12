import { useMemo, useRef, useState, type MouseEvent, type WheelEvent } from 'react'
import type { MapElement, MapLink } from '../api/types'
import { useT } from '../i18n'
import { statusLabel } from '../utils/format'

interface Props {
  elements: MapElement[]
  links: MapLink[]
  editable: boolean
  onSelectDevice: (elementId: string) => void
  onPlaceDevice?: (deviceId: string, lat: number, lng: number) => Promise<void>
}

const TILE_SIZE = 256

function latLngToWorld(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom)
  const x = ((lng + 180) / 360) * scale
  const sinLat = Math.sin((lat * Math.PI) / 180)
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale
  return { x, y }
}

function worldToLatLng(x: number, y: number, zoom: number): { lat: number; lng: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom)
  const lng = (x / scale) * 360 - 180
  const n = Math.PI - (2 * Math.PI * y) / scale
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  return { lat, lng }
}

/**
 * Interactive Geographic (GIS) slippy-tile topology map powered by
 * OpenStreetMap tiles (zero external library dependency). Shows devices with
 * lat/lng coordinates, live colored links between sites, and lets operators
 * place unlocated devices on the map in edit mode.
 */
export function GeoMapCanvas({ elements, links, editable, onSelectDevice, onPlaceDevice }: Props) {
  const t = useT()
  const devices = useMemo(() => elements.filter((e) => e.kind === 'device' && e.device), [elements])
  const located = useMemo(
    () => devices.filter((e) => typeof e.device?.lat === 'number' && typeof e.device?.lng === 'number'),
    [devices],
  )
  const unlocated = useMemo(
    () => devices.filter((e) => typeof e.device?.lat !== 'number' || typeof e.device?.lng !== 'number'),
    [devices],
  )

  const initialCenter = useMemo(() => {
    if (located.length > 0) {
      const avgLat = located.reduce((s, e) => s + (e.device!.lat as number), 0) / located.length
      const avgLng = located.reduce((s, e) => s + (e.device!.lng as number), 0) / located.length
      return { lat: avgLat, lng: avgLng, zoom: 12 }
    }
    return { lat: -34.6037, lng: -58.3816, zoom: 4 }
  }, [located])

  const [center, setCenter] = useState({ lat: initialCenter.lat, lng: initialCenter.lng })
  const [zoom, setZoom] = useState(initialCenter.zoom)
  const [placingDeviceId, setPlacingDeviceId] = useState('')
  const dragging = useRef<{ x: number; y: number; startWorld: { x: number; y: number } } | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)

  const width = boxRef.current?.clientWidth || 1000
  const height = boxRef.current?.clientHeight || 620
  const centerWorld = latLngToWorld(center.lat, center.lng, zoom)
  const originX = centerWorld.x - width / 2
  const originY = centerWorld.y - height / 2

  const tiles = useMemo(() => {
    const maxTile = Math.pow(2, zoom)
    const minTx = Math.floor(originX / TILE_SIZE)
    const maxTx = Math.floor((originX + width) / TILE_SIZE)
    const minTy = Math.max(0, Math.floor(originY / TILE_SIZE))
    const maxTy = Math.min(maxTile - 1, Math.floor((originY + height) / TILE_SIZE))
    const list: Array<{ key: string; url: string; left: number; top: number }> = []
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedTx = ((tx % maxTile) + maxTile) % maxTile
      for (let ty = minTy; ty <= maxTy; ty++) {
        list.push({
          key: `${zoom}-${tx}-${ty}`,
          url: `https://tile.openstreetmap.org/${zoom}/${wrappedTx}/${ty}.png`,
          left: tx * TILE_SIZE - originX,
          top: ty * TILE_SIZE - originY,
        })
      }
    }
    return list
  }, [height, originX, originY, width, zoom])

  const posByElemId = useMemo(() => {
    const map = new Map<string, { x: number; y: number; el: MapElement }>()
    for (const el of located) {
      const w = latLngToWorld(el.device!.lat as number, el.device!.lng as number, zoom)
      map.set(el.id, { x: w.x - originX, y: w.y - originY, el })
    }
    return map
  }, [located, originX, originY, zoom])

  function onMouseDown(e: MouseEvent) {
    if (placingDeviceId) return
    dragging.current = { x: e.clientX, y: e.clientY, startWorld: centerWorld }
  }

  function onMouseMove(e: MouseEvent) {
    if (!dragging.current) return
    const dx = e.clientX - dragging.current.x
    const dy = e.clientY - dragging.current.y
    const next = worldToLatLng(dragging.current.startWorld.x - dx, dragging.current.startWorld.y - dy, zoom)
    setCenter({ lat: Math.max(-82, Math.min(82, next.lat)), lng: next.lng })
  }

  function onMouseUp() {
    dragging.current = null
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    setZoom((z) => Math.max(2, Math.min(17, z + (e.deltaY < 0 ? 1 : -1))))
  }

  async function onMapClick(e: MouseEvent) {
    if (!placingDeviceId || !onPlaceDevice || !boxRef.current) return
    const rect = boxRef.current.getBoundingClientRect()
    const clickX = e.clientX - rect.left + originX
    const clickY = e.clientY - rect.top + originY
    const coords = worldToLatLng(clickX, clickY, zoom)
    const devId = placingDeviceId
    setPlacingDeviceId('')
    await onPlaceDevice(devId, Number(coords.lat.toFixed(6)), Number(coords.lng.toFixed(6)))
  }

  return (
    <div
      ref={boxRef}
      className={`geo-canvas ${placingDeviceId ? 'is-placing' : ''}`}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onMouseLeave={onMouseUp}
      onWheel={onWheel}
      onClick={(e) => void onMapClick(e)}
    >
      <div className="geo-tiles" aria-hidden="true">
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.url}
            alt=""
            draggable={false}
            className="geo-tile"
            style={{ left: tile.left, top: tile.top, width: TILE_SIZE, height: TILE_SIZE }}
          />
        ))}
      </div>

      <svg className="geo-links-layer" width="100%" height="100%">
        {links.map((link) => {
          const a = posByElemId.get(link.source_element_id)
          const b = posByElemId.get(link.target_element_id)
          if (!a || !b) return null
          const color =
            link.metrics?.status === 'down'
              ? '#ef4444'
              : link.metrics?.status === 'up'
                ? '#22c55e'
                : '#38bdf8'
          return (
            <line
              key={link.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={color}
              strokeWidth={3}
              strokeOpacity={0.85}
            />
          )
        })}
      </svg>

      {located.map((el) => {
        const pt = posByElemId.get(el.id)
        if (!pt) return null
        const st = el.device!.status
        return (
          <button
            key={el.id}
            type="button"
            className={`geo-pin status-border-${st}`}
            style={{ left: pt.x, top: pt.y }}
            onClick={(e) => {
              e.stopPropagation()
              onSelectDevice(el.id)
            }}
            title={`${el.device!.name} (${statusLabel(st)})`}
          >
            <span className={`dot status-${st}`} />
            <span>{el.device!.name}</span>
          </button>
        )
      })}

      <div className="geo-controls" onClick={(e) => e.stopPropagation()}>
        <button className="icon-button" onClick={() => setZoom((z) => Math.min(17, z + 1))} title={t('Acercar')}>+</button>
        <button className="icon-button" onClick={() => setZoom((z) => Math.max(2, z - 1))} title={t('Alejar')}>−</button>
        <span className="geo-meta">
          {t('{n} ubicados · {u} sin coordenadas', { n: located.length, u: unlocated.length })}
        </span>
        {editable && unlocated.length > 0 ? (
          <select
            className="toolbar-select"
            value={placingDeviceId}
            onChange={(e) => setPlacingDeviceId(e.target.value)}
            aria-label={t('Ubicar dispositivo en el mapa')}
          >
            <option value="">{t('Ubicar equipo en mapa…')}</option>
            {unlocated.map((el) => (
              <option key={el.id} value={el.device!.id}>
                {el.device!.name}
              </option>
            ))}
          </select>
        ) : null}
        {placingDeviceId ? <span className="badge warning">{t('Hacé clic en el mapa para fijar ubicación')}</span> : null}
      </div>
      <div className="geo-attribution">© OpenStreetMap contributors</div>
    </div>
  )
}

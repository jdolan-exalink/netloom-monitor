import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { MapElement, MapSummary, VPNService } from '../api/types'
import { isVpnNetworkElement } from '../flow/NetworkNode'
import { kindLabel as vpnKindLabel } from '../pages/settings/vpnProviders'
import type { MapMode } from '../flow/mapUtils'
import { ELEMENT_LABELS, configText, safeImageSrc, svgDataUrl } from '../flow/mapUtils'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'

interface Props {
  element: MapElement
  mode: MapMode
  onClose: () => void
  onDeleted: () => void
  onChanged: () => void
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

// The unit tests render this panel outside I18nProvider, where useT() throws;
// the identity translator keeps the Spanish source strings intact (every other
// error keeps propagating). The provider is always mounted in the app, so the
// panel still re-renders through the context when the language changes.
function useSafeT(): typeof tr {
  try {
    return useT()
  } catch (error) {
    if (error instanceof Error && error.message.includes('I18nProvider')) return tr
    throw error
  }
}

/**
 * ElementInspector edits the attributes of a non-device map element (text,
 * shape, image, note, group or portal). Every change is written through
 * PATCH /maps/{id}/elements/{id}, which is tenant scoped and validated
 * server-side; the panel never edits the inventory.
 */
export function ElementInspector({ element, mode, onClose, onDeleted, onChanged }: Props) {
  const [label, setLabel] = useState(element.label)
  const [text, setText] = useState(configText(element.config, 'text', element.label))
  const [color, setColor] = useState(configText(element.config, 'color', '#e6edf3'))
  const [fontSize, setFontSize] = useState(String(element.config.fontSize ?? 16))
  const [align, setAlign] = useState(configText(element.config, 'align', 'left'))
  const [shape, setShape] = useState(configText(element.config, 'shape', 'rounded'))
  const [fill, setFill] = useState(configText(element.config, 'fill', 'rgba(61, 214, 196, 0.14)'))
  const [fillOpacity, setFillOpacity] = useState(String(element.config.fillOpacity ?? 0.14))
  const [stroke, setStroke] = useState(configText(element.config, 'stroke', 'rgba(61, 214, 196, 0.60)'))
  const [strokeWidth, setStrokeWidth] = useState(String(element.config.strokeWidth ?? 1.5))
  const [borderStyle, setBorderStyle] = useState(configText(element.config, 'borderStyle', 'solid'))
  const [showLabel, setShowLabel] = useState(element.config.show_label !== false)
  const [src, setSrc] = useState(configText(element.config, 'src'))
  const [svg, setSvg] = useState(configText(element.config, 'svg'))
  const [imageOpacity, setImageOpacity] = useState(String(element.config.opacity ?? 1))
  const [subnet, setSubnet] = useState(configText(element.config, 'subnet'))
  const [ispProvider, setIspProvider] = useState(configText(element.config, 'isp_provider'))
  const [wanRole, setWanRole] = useState(configText(element.config, 'wan_role', 'primary'))
  const [wanCapMbps, setWanCapMbps] = useState(
    element.config.wan_capacity_mbps ? String(element.config.wan_capacity_mbps) : '',
  )
  const [vpnServiceId, setVpnServiceId] = useState(configText(element.config, 'vpn_service_id'))
  const [vpnServices, setVpnServices] = useState<VPNService[]>([])
  const [width, setWidth] = useState(String(element.width))
  const [height, setHeight] = useState(String(element.height))
  const [maps, setMaps] = useState<MapSummary[]>([])
  const [target, setTarget] = useState(configText(element.config, 'target_map_id'))
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const t = useSafeT()

  const dirty =
    label !== element.label ||
    width !== String(element.width) ||
    height !== String(element.height) ||
    text !== configText(element.config, 'text', element.label) ||
    color !== configText(element.config, 'color', '#e6edf3') ||
    fontSize !== String(element.config.fontSize ?? 16) ||
    align !== configText(element.config, 'align', 'left') ||
    shape !== configText(element.config, 'shape', 'rounded') ||
    fill !== configText(element.config, 'fill', 'rgba(61, 214, 196, 0.14)') ||
    fillOpacity !== String(element.config.fillOpacity ?? 0.14) ||
    stroke !== configText(element.config, 'stroke', 'rgba(61, 214, 196, 0.60)') ||
    strokeWidth !== String(element.config.strokeWidth ?? 1.5) ||
    borderStyle !== configText(element.config, 'borderStyle', 'solid') ||
    showLabel !== (element.config.show_label !== false) ||
    src !== configText(element.config, 'src') ||
    svg !== configText(element.config, 'svg') ||
    imageOpacity !== String(element.config.opacity ?? 1) ||
    subnet !== configText(element.config, 'subnet') ||
    ispProvider !== configText(element.config, 'isp_provider') ||
    wanRole !== configText(element.config, 'wan_role', 'primary') ||
    wanCapMbps !== (element.config.wan_capacity_mbps ? String(element.config.wan_capacity_mbps) : '') ||
    vpnServiceId !== configText(element.config, 'vpn_service_id') ||
    target !== configText(element.config, 'target_map_id')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (element.kind !== 'portal') return
    let active = true
    api
      .maps()
      .then((response) => active && setMaps(response.items))
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [element.kind])

  const isVpnNetwork = isVpnNetworkElement(element)
  useEffect(() => {
    if (!isVpnNetwork) return
    let active = true
    api
      .vpnServices()
      .then((response) => active && setVpnServices(response.items ?? []))
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [isVpnNetwork])

  const srcProblem =
    element.kind === 'image' && src.trim() !== '' && safeImageSrc(src) === null
      ? t('La URL debe ser http(s) o una imagen en data:image.')
      : ''

  function buildBody(): Record<string, unknown> | null {
    const numericWidth = Number(width)
    const numericHeight = Number(height)
    if (!Number.isFinite(numericWidth) || !Number.isFinite(numericHeight) || numericWidth <= 0 || numericHeight <= 0) {
      setError(t('El ancho y el alto deben ser números mayores que cero.'))
      return null
    }
    if (srcProblem) {
      setError(srcProblem)
      return null
    }
    if (element.kind === 'image' && src.trim() === '' && svg.trim() !== '' && svgDataUrl(svg) === null) {
      setError(t('El SVG fue rechazado: contiene scripts, eventos o referencias no permitidas.'))
      return null
    }
    const config: Record<string, unknown> = { ...element.config }
    if (element.kind === 'note' || element.kind === 'text') config.text = text
    if (element.kind === 'text') {
      config.color = color
      config.fontSize = Number(fontSize) || 16
      config.align = align
    }
    if (element.kind === 'shape') {
      config.shape = shape
      config.fill = fill
      config.fillOpacity = Math.min(0.45, Math.max(0.04, Number(fillOpacity) || 0.14))
      config.stroke = stroke
      config.strokeWidth = Number(strokeWidth) || 1.5
      config.borderStyle = borderStyle
      config.show_label = showLabel
    }
    if (element.kind === 'image') {
      config.src = src.trim()
      config.svg = svg.trim()
      config.opacity = Math.min(1, Math.max(0.1, Number(imageOpacity) || 1))
    }
    if (element.kind === 'network') {
      config.subnet = subnet.trim()
      if (vpnServiceId.trim()) config.vpn_service_id = vpnServiceId.trim()
      else delete config.vpn_service_id
      if (ispProvider.trim()) config.isp_provider = ispProvider.trim()
      else delete config.isp_provider
      if (!isVpnNetwork) {
        config.wan_role = wanRole
        const cap = Number(wanCapMbps)
        if (Number.isFinite(cap) && cap > 0) config.wan_capacity_mbps = cap
        else delete config.wan_capacity_mbps
      }
    }
    if (element.kind === 'portal') config.target_map_id = target

    const body: Record<string, unknown> = {
      label,
      width: numericWidth,
      height: numericHeight,
      config,
    }
    return body
  }

  async function save() {
    const body = buildBody()
    if (!body) return
    setSaveState('saving')
    setError('')
    try {
      await api.patchElement(element.map_id, element.id, body)
      setSaveState('saved')
      onChanged()
      if (mode === 'edit') onClose()
    } catch (err) {
      setSaveState('error')
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('No se pudo guardar'))
    }
  }

  async function remove() {
    if (!window.confirm(t('¿Eliminar este elemento del mapa? El inventario no se modifica.'))) return
    setDeleting(true)
    try {
      await api.deleteElement(element.map_id, element.id)
      onDeleted()
    } catch (err) {
      setDeleting(false)
      setError(err instanceof Error ? err.message : t('No se pudo eliminar'))
    }
  }

  const kindLabel = t(ELEMENT_LABELS[element.kind] ?? element.kind)
  const imagePreview =
    element.kind === 'image' ? safeImageSrc(src) ?? (svg.trim() ? svgDataUrl(svg) : null) : null

  return (
    <div
      className="inspector-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="inspector" role="dialog" aria-modal="true" aria-label={t('Propiedades: {kind}', { kind: kindLabel })}>
      <div className="inspector-head">
        <div>
          <div className="inspector-title">
            <Icon name="edit" size={16} />
            <h2>{label || kindLabel}</h2>
          </div>
          <div className="inspector-sub">
            <span className="badge">{kindLabel}</span>
            <span>{mode === 'edit' ? t('Modo edición') : t('Solo lectura')}</span>
          </div>
        </div>
        <PopupCloseButton onClick={onClose} label={t('Cerrar inspector')} />
      </div>

      <div className="inspector-body">
        {error ? <div className="form-error">{error}</div> : null}

        <div className="stack">
          <label className="field">
            <span>{t('Nombre')}</span>
            <input value={label} maxLength={200} onChange={(event) => setLabel(event.target.value)} disabled={mode !== 'edit'} />
          </label>

          {element.kind === 'note' || element.kind === 'text' ? (
            <label className="field">
              <span>{t('Texto')}</span>
              <textarea
                value={text}
                rows={4}
                maxLength={2000}
                onChange={(event) => setText(event.target.value)}
                disabled={mode !== 'edit'}
              />
            </label>
          ) : null}

          {element.kind === 'text' ? (
            <div className="form-grid">
              <label className="field">
                <span>{t('Color')}</span>
                <input type="color" value={toHexColor(color)} onChange={(event) => setColor(event.target.value)} disabled={mode !== 'edit'} />
              </label>
              <label className="field">
                <span>{t('Tamaño')}</span>
                <input
                  type="number"
                  min={8}
                  max={96}
                  value={fontSize}
                  onChange={(event) => setFontSize(event.target.value)}
                  disabled={mode !== 'edit'}
                />
              </label>
              <label className="field">
                <span>{t('Alineación')}</span>
                <select value={align} onChange={(event) => setAlign(event.target.value)} disabled={mode !== 'edit'}>
                  <option value="left">{t('Izquierda')}</option>
                  <option value="center">{t('Centro')}</option>
                  <option value="right">{t('Derecha')}</option>
                </select>
              </label>
            </div>
          ) : null}

          {element.kind === 'shape' ? (
            <>
              <div className="form-grid">
                <label className="field">
                  <span>{t('Forma')}</span>
                  <select value={shape} onChange={(event) => setShape(event.target.value)} disabled={mode !== 'edit'}>
                    <option value="rounded">{t('Cuadro redondeado')}</option>
                    <option value="rect">{t('Cuadro recto')}</option>
                    <option value="zone">{t('Zona / Marco con título')}</option>
                    <option value="ellipse">{t('Círculo / Óvalo')}</option>
                    <option value="cloud">{t('Nube')}</option>
                    <option value="star">{t('Estrella')}</option>
                    <option value="diamond">{t('Rombo')}</option>
                    <option value="hexagon">{t('Hexágono')}</option>
                  </select>
                </label>
                <label className="field">
                  <span>{t('Borde')}</span>
                  <select value={borderStyle} onChange={(event) => setBorderStyle(event.target.value)} disabled={mode !== 'edit'}>
                    <option value="solid">{t('Sólido')}</option>
                    <option value="dashed">{t('Punteado')}</option>
                  </select>
                </label>
                <label className="field">
                  <span>{t('Grosor')}</span>
                  <input
                    type="number"
                    min={0}
                    max={12}
                    step={0.5}
                    value={strokeWidth}
                    onChange={(event) => setStrokeWidth(event.target.value)}
                    disabled={mode !== 'edit'}
                  />
                </label>
                <label className="field">
                  <span>{t('Opacidad relleno')} ({Math.round((Number(fillOpacity) || 0.14) * 100)}%)</span>
                  <input
                    type="range"
                    min={0.04}
                    max={0.45}
                    step={0.02}
                    value={fillOpacity}
                    onChange={(event) => setFillOpacity(event.target.value)}
                    disabled={mode !== 'edit'}
                  />
                </label>
                <label className="field">
                  <span>{t('Relleno')}</span>
                  <input type="color" value={toHexColor(fill)} onChange={(event) => setFill(event.target.value)} disabled={mode !== 'edit'} />
                </label>
                <label className="field">
                  <span>{t('Borde')}</span>
                  <input type="color" value={toHexColor(stroke)} onChange={(event) => setStroke(event.target.value)} disabled={mode !== 'edit'} />
                </label>
              </div>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={showLabel}
                  onChange={(event) => setShowLabel(event.target.checked)}
                  disabled={mode !== 'edit'}
                />
                {t('Mostrar el nombre sobre la figura')}
              </label>
            </>
          ) : null}

          {element.kind === 'image' ? (
            <>
              {mode === 'edit' ? (
                <label className="field">
                  <span>{t('Subir imagen / mapa desde tu PC (PNG, JPG, WEBP, SVG)')}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      if (file.size > 3 * 1024 * 1024) {
                        setError(t('La imagen supera 3 MB; comprimila antes de subirla.'))
                        return
                      }
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === 'string') {
                          setSrc(reader.result)
                          setError('')
                        }
                      }
                      reader.readAsDataURL(file)
                    }}
                  />
                </label>
              ) : null}
              <label className="field">
                <span>{t('O pegar URL de imagen (http/https)')}</span>
                <input value={src} placeholder="https://…" onChange={(event) => setSrc(event.target.value)} disabled={mode !== 'edit'} />
              </label>
              <label className="field">
                <span>{t('Opacidad de imagen')} ({Math.round((Number(imageOpacity) || 1) * 100)}%)</span>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={imageOpacity}
                  onChange={(event) => setImageOpacity(event.target.value)}
                  disabled={mode !== 'edit'}
                />
              </label>
              {srcProblem ? <div className="hint">{srcProblem}</div> : null}
              {imagePreview && !srcProblem ? (
                <div className="image-preview">
                  <img src={imagePreview} alt={t('Vista previa')} />
                </div>
              ) : null}
              <label className="field">
                <span>{t('O SVG en línea')}</span>
                <textarea
                  value={svg}
                  rows={4}
                  placeholder="<svg …>…</svg>"
                  onChange={(event) => setSvg(event.target.value)}
                  disabled={mode !== 'edit'}
                />
              </label>
              <p className="hint">
                {t('El SVG se guarda y se renderiza como imagen aislada: sin scripts, eventos ni referencias externas.')}
              </p>
            </>
          ) : null}

          {element.kind === 'network' ? (
            <>
              <label className="field">
                <span>{t('Subred / CIDR (opcional)')}</span>
                <input
                  value={subnet}
                  placeholder="0.0.0.0/0"
                  onChange={(event) => setSubnet(event.target.value)}
                  disabled={mode !== 'edit'}
                />
              </label>
              {isVpnNetwork ? (
                <label className="field">
                  <span>{t('Servicio VPN de esta salida')}</span>
                  <select
                    value={vpnServiceId}
                    onChange={(event) => setVpnServiceId(event.target.value)}
                    disabled={mode !== 'edit'}
                  >
                    <option value="">{t('Automático (todos los servicios VPN activos)')}</option>
                    {vpnServices.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} · {vpnKindLabel(svc.kind)} ({svc.peers_online}/{svc.peers_total})
                      </option>
                    ))}
                  </select>
                  <small className="hint">
                    {t(
                      'El ícono (NetBird, NetLoom o WireGuard) y los usuarios en línea se actualizan solos.',
                    )}
                  </small>
                </label>
              ) : (
                <>
                  <label className="field">
                    <span>{t('Proveedor ISP (ej. Telecom, Fibertel, Starlink)')}</span>
                    <input
                      value={ispProvider}
                      placeholder={t('Nombre del proveedor')}
                      onChange={(event) => setIspProvider(event.target.value)}
                      disabled={mode !== 'edit'}
                    />
                  </label>
                  <div className="form-grid">
                    <label className="field">
                      <span>{t('Rol WAN')}</span>
                      <select
                        value={wanRole}
                        onChange={(event) => setWanRole(event.target.value)}
                        disabled={mode !== 'edit'}
                      >
                        <option value="primary">{t('Principal')}</option>
                        <option value="secondary">{t('Secundaria')}</option>
                        <option value="backup">{t('Backup')}</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('Plan contratado (Mbps)')}</span>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        placeholder="1000"
                        value={wanCapMbps}
                        onChange={(event) => setWanCapMbps(event.target.value)}
                        disabled={mode !== 'edit'}
                      />
                    </label>
                  </div>
                </>
              )}
            </>
          ) : null}

          {element.kind === 'portal' ? (
            <label className="field">
              <span>{t('Mapa de destino')}</span>
              <select value={target} onChange={(event) => setTarget(event.target.value)} disabled={mode !== 'edit'}>
                <option value="">{t('Elegir mapa…')}</option>
                {maps
                  .filter((map) => map.id !== element.map_id)
                  .map((map) => (
                    <option key={map.id} value={map.id}>
                      {map.name}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}

          <div className="form-grid">
            <label className="field">
              <span>{t('Ancho')}</span>
              <input type="number" min={1} max={20000} value={width} onChange={(event) => setWidth(event.target.value)} disabled={mode !== 'edit'} />
            </label>
            <label className="field">
              <span>{t('Alto')}</span>
              <input type="number" min={1} max={20000} value={height} onChange={(event) => setHeight(event.target.value)} disabled={mode !== 'edit'} />
            </label>
          </div>

          <div className="detail-list compact">
            <div>
              <span>{t('Posición')}</span>
              <strong>
                {Math.round(element.x)}, {Math.round(element.y)}
              </strong>
            </div>
            <div>
              <span>{t('Elemento')}</span>
              <strong className="mono">{element.id.slice(0, 8)}</strong>
            </div>
          </div>
        </div>
      </div>

      <div className="inspector-foot">
        <span className={`save-state save-${saveState}`}>
          {saveState === 'saving' ? t('Guardando…') : saveState === 'saved' ? t('Guardado') : saveState === 'error' ? t('Error') : dirty ? t('Sin guardar') : t('Al día')}
        </span>
        <span>{mode === 'edit' ? t('Cambios en el mapa, no en el inventario') : t('Modo operación')}</span>
      </div>

      {mode === 'edit' ? (
        <div className="inspector-actions">
          <button className="button primary" onClick={save} disabled={saveState === 'saving' || (!dirty && saveState !== 'error')}>
            <Icon name="check" size={15} /> {t('Guardar')}
          </button>
          <button className="button danger" onClick={remove} disabled={deleting}>
            <Icon name="trash" size={15} /> {t('Eliminar')}
          </button>
        </div>
      ) : null}
      </aside>
    </div>
  )
}

// toHexColor maps rgba()/named colors onto the #rrggbb that <input type=color>
// accepts; anything it cannot parse falls back to a neutral tone.
function toHexColor(value: string): string {
  const hex = value.trim()
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex
  const rgba = hex.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (rgba) {
    const toHex = (part: string) => Number(part).toString(16).padStart(2, '0')
    return `#${toHex(rgba[1])}${toHex(rgba[2])}${toHex(rgba[3])}`
  }
  return '#3dd6c4'
}

import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { MapElement, MapLink, NetworkInterface } from '../api/types'
import type { MapMode } from '../flow/mapUtils'
import { formatBps, formatDateTime, formatPercent, sourceLabel, statusLabel } from '../utils/format'
import { useT } from '../i18n'
import { Icon } from './Icons'
import { SimulatedTag } from './Indicators'

interface Props {
  mapId: string
  link: MapLink
  sourceElement?: MapElement
  targetElement?: MapElement
  mode: MapMode
  onClose: () => void
  onChanged: () => void
  onDeleted: () => void
}

const SPEED_OPTIONS = [
  { label: 'Auto (interfaz)', bps: 0 },
  { label: '100 Mbps', bps: 100_000_000 },
  { label: '1 Gbps', bps: 1_000_000_000 },
  { label: '2.5 Gbps', bps: 2_500_000_000 },
  { label: '10 Gbps', bps: 10_000_000_000 },
  { label: '40 Gbps', bps: 40_000_000_000 },
]

export function LinkInspector({ mapId, link, sourceElement, targetElement, mode, onClose, onChanged, onDeleted }: Props) {
  const t = useT()
  const cfg = (link.config ?? {}) as Record<string, unknown>
  const [label, setLabel] = useState(link.label)
  const [srcIface, setSrcIface] = useState(link.source_interface_id ?? '')
  const [dstIface, setDstIface] = useState(link.target_interface_id ?? '')
  const [srcHandle, setSrcHandle] = useState(link.source_handle || 'right')
  const [dstHandle, setDstHandle] = useState(link.target_handle || 'left')
  const [mediaType, setMediaType] = useState(typeof cfg.media_type === 'string' ? cfg.media_type : 'ethernet')
  const [lineStyle, setLineStyle] = useState(typeof cfg.line === 'string' ? cfg.line : 'solid')
  const [routing, setRouting] = useState(typeof cfg.routing === 'string' ? cfg.routing : 'straight')
  const [capacityBps, setCapacityBps] = useState(typeof cfg.capacity_bps === 'number' ? cfg.capacity_bps : 0)
  const [srcInterfaces, setSrcInterfaces] = useState<NetworkInterface[]>([])
  const [dstInterfaces, setDstInterfaces] = useState<NetworkInterface[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const loadA = sourceElement?.device?.id ? api.interfaces(sourceElement.device.id) : Promise.resolve({ items: [] })
    const loadB = targetElement?.device?.id ? api.interfaces(targetElement.device.id) : Promise.resolve({ items: [] })
    Promise.all([loadA, loadB])
      .then(([a, b]) => {
        if (!active) return
        setSrcInterfaces(a.items)
        setDstInterfaces(b.items)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [sourceElement, targetElement])

  async function save() {
    setSaving(true)
    setError('')
    try {
      const nextCfg: Record<string, unknown> = {
        ...cfg,
        media_type: mediaType,
        line: lineStyle,
        routing,
      }
      if (capacityBps > 0) nextCfg.capacity_bps = capacityBps
      else delete nextCfg.capacity_bps
      await api.patchLink(mapId, link.id, {
        label: label.trim(),
        source_interface_id: srcIface,
        target_interface_id: dstIface,
        source_handle: srcHandle,
        target_handle: dstHandle,
        config: nextCfg,
      })
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo guardar el enlace'))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!window.confirm(t('¿Eliminar este enlace del mapa? No se modifica el inventario.'))) return
    try {
      await api.deleteLink(mapId, link.id)
      onDeleted()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo eliminar el enlace'))
    }
  }

  const m = link.metrics
  const srcName = sourceElement?.device?.name || sourceElement?.label || t('Origen')
  const dstName = targetElement?.device?.name || targetElement?.label || t('Destino')

  return (
    <aside className="inspector" aria-label={t('Inspector de enlace')}>
      <div className="inspector-head">
        <div>
          <div className="inspector-title">
            <Icon name="link" size={16} />
            <h2>{link.label || `${srcName} ↔ ${dstName}`}</h2>
            <SimulatedTag source={m?.source} />
          </div>
          <div className="inspector-sub">
            <span>{srcName} ↔ {dstName}</span>
          </div>
        </div>
        <button className="icon-button" onClick={onClose} aria-label={t('Cerrar inspector')}>
          <Icon name="close" />
        </button>
      </div>

      <div className="inspector-body">
        {error ? <div className="form-error">{error}</div> : null}

        <div className="stack">
          <div className="stat-grid">
            <div className="mini-stat">
              <span>{t('Estado')}</span>
              <strong>{statusLabel(m?.status ?? 'unknown')}</strong>
            </div>
            <div className="mini-stat">
              <span>{t('Utilización')}</span>
              <strong>{m ? formatPercent(m.utilization) : '—'}</strong>
            </div>
            <div className="mini-stat">
              <span>{t('↓ Recibido')}</span>
              <strong>{m ? formatBps(m.rx_bps) : '—'}</strong>
            </div>
            <div className="mini-stat">
              <span>{t('↑ Enviado')}</span>
              <strong>{m ? formatBps(m.tx_bps) : '—'}</strong>
            </div>
            <div className="mini-stat">
              <span>{t('Capacidad')}</span>
              <strong>{m?.capacity_bps ? formatBps(m.capacity_bps) : '—'}</strong>
            </div>
            <div className="mini-stat">
              <span>{t('Origen')}</span>
              <strong>{sourceLabel(m?.source)}</strong>
            </div>
          </div>
          {m?.recorded_at ? <p className="hint">{t('Última muestra')}: {formatDateTime(m.recorded_at)}</p> : null}

          <label className="field">
            <span>{t('Etiqueta')}</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} disabled={mode !== 'edit'} maxLength={80} />
          </label>

          {sourceElement?.device ? (
            <label className="field">
              <span>{t('Interfaz en {name}', { name: srcName })}</span>
              <select value={srcIface} onChange={(e) => setSrcIface(e.target.value)} disabled={mode !== 'edit'}>
                <option value="">{t('Sin interfaz')}</option>
                {srcInterfaces.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} · {formatBps(it.speed_bps)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {targetElement?.device ? (
            <label className="field">
              <span>{t('Interfaz en {name}', { name: dstName })}</span>
              <select value={dstIface} onChange={(e) => setDstIface(e.target.value)} disabled={mode !== 'edit'}>
                <option value="">{t('Sin interfaz')}</option>
                {dstInterfaces.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} · {formatBps(it.speed_bps)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="form-grid">
            <label className="field">
              <span>{t('Medio')}</span>
              <select value={mediaType} onChange={(e) => setMediaType(e.target.value)} disabled={mode !== 'edit'}>
                <option value="ethernet">Ethernet</option>
                <option value="fiber">{t('Fibra óptica')}</option>
                <option value="wireless">Wireless</option>
                <option value="vlan">VLAN</option>
                <option value="p2p">{t('Túnel / P2P')}</option>
                <option value="lag">LACP / LAG</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Estilo de línea')}</span>
              <select value={lineStyle} onChange={(e) => setLineStyle(e.target.value)} disabled={mode !== 'edit'}>
                <option value="solid">{t('Sólida')}</option>
                <option value="dashed">{t('Guiones')}</option>
                <option value="dotted">{t('Punteada')}</option>
                <option value="double">{t('Doble (LAG)')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Trazado')}</span>
              <select value={routing} onChange={(e) => setRouting(e.target.value)} disabled={mode !== 'edit'}>
                <option value="smoothstep">{t('Ortogonal')}</option>
                <option value="bezier">{t('Curva')}</option>
                <option value="straight">{t('Recta')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Capacidad manual')}</span>
              <select value={capacityBps} onChange={(e) => setCapacityBps(Number(e.target.value))} disabled={mode !== 'edit'}>
                {SPEED_OPTIONS.map((opt) => (
                  <option key={opt.bps} value={opt.bps}>{opt.label}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('Anclaje origen')}</span>
              <select value={srcHandle} onChange={(e) => setSrcHandle(e.target.value)} disabled={mode !== 'edit'}>
                <option value="top">{t('Arriba')}</option>
                <option value="right">{t('Derecha')}</option>
                <option value="bottom">{t('Abajo')}</option>
                <option value="left">{t('Izquierda')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Anclaje destino')}</span>
              <select value={dstHandle} onChange={(e) => setDstHandle(e.target.value)} disabled={mode !== 'edit'}>
                <option value="top">{t('Arriba')}</option>
                <option value="right">{t('Derecha')}</option>
                <option value="bottom">{t('Abajo')}</option>
                <option value="left">{t('Izquierda')}</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      {mode === 'edit' ? (
        <div className="inspector-actions">
          <button className="button primary" onClick={() => void save()} disabled={saving}>
            <Icon name="check" size={15} /> {saving ? t('Guardando…') : t('Guardar')}
          </button>
          <button className="button danger" onClick={() => void remove()}>
            <Icon name="trash" size={15} /> {t('Eliminar')}
          </button>
        </div>
      ) : null}
    </aside>
  )
}

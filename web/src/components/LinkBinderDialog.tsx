import { useCallback, useEffect, useState } from 'react'
import { api } from '../api/client'
import type { DiscoveredSwitchPort, MapElement, NetworkInterface } from '../api/types'
import { pickDeviceIcon } from '../flow/DeviceNode'
import { formatBps } from '../utils/format'
import { useT } from '../i18n'
import { Icon } from './Icons'

interface Props {
  source: MapElement
  target: MapElement
  sourceHandle?: string
  targetHandle?: string
  onClose: () => void
  onConfirm: (payload: {
    source_interface_id: string
    target_interface_id: string
    source_handle: string
    target_handle: string
    label: string
    config: Record<string, unknown>
    detectedUplink?: {
      deviceId: string
      switchDeviceId: string
      switchName: string
      switchInterfaceId: string
      switchPortName: string
      proxmoxIface: string
      mac?: string
      vlan?: number
      source?: string
    }
  }) => Promise<void>
}

const SPEED_OPTIONS: Array<{ label: string; bps: number }> = [
  { label: 'Auto (interfaz)', bps: 0 },
  { label: '100 Mbps', bps: 100_000_000 },
  { label: '1 Gbps', bps: 1_000_000_000 },
  { label: '2.5 Gbps', bps: 2_500_000_000 },
  { label: '10 Gbps', bps: 10_000_000_000 },
  { label: '40 Gbps', bps: 40_000_000_000 },
]

function isSwitchLike(el: MapElement): boolean {
  if (!el.device) return false
  const icon = pickDeviceIcon(el.device)
  return icon === 'devSwitch' || icon === 'devMikrotik' || icon === 'devRouter' || icon === 'devFirewall'
}

export function LinkBinderDialog({ source, target, sourceHandle, targetHandle, onClose, onConfirm }: Props) {
  const [sourceInterfaces, setSourceInterfaces] = useState<NetworkInterface[]>([])
  const [targetInterfaces, setTargetInterfaces] = useState<NetworkInterface[]>([])
  const [sourceInterface, setSourceInterface] = useState('')
  const [targetInterface, setTargetInterface] = useState('')
  const [label, setLabel] = useState('')
  const [mediaType, setMediaType] = useState('ethernet')
  const [lineStyle, setLineStyle] = useState('solid')
  const [routing, setRouting] = useState('smoothstep')
  const [capacityBps, setCapacityBps] = useState(0)
  const [loading, setLoading] = useState(true)
  const [detecting, setDetecting] = useState(false)
  const [detectedInfo, setDetectedInfo] = useState<string>('')
  const [detectedMatch, setDetectedMatch] = useState<DiscoveredSwitchPort | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const t = useT()

  const srcName = source.device?.name || source.label || t('Origen')
  const dstName = target.device?.name || target.label || t('Destino')

  const runMACDetect = useCallback(
    async (srcIfs: NetworkInterface[], dstIfs: NetworkInterface[], silent = false) => {
      if (!source.device?.id || !target.device?.id) return
      setDetecting(true)
      if (!silent) setDetectedInfo('')
      try {
        // Prefer scanning the endpoint (non-switch) device against switches; fallback to scanning the other side.
        const srcIsSw = isSwitchLike(source)
        const dstIsSw = isSwitchLike(target)
        const endpointEl = srcIsSw && !dstIsSw ? target : source
        const switchEl = endpointEl.id === source.id ? target : source

        const res = await api.discoverDeviceSwitchPorts(endpointEl.device!.id)
        const match =
          res.matches.find((m) => m.switch_device_id === switchEl.device!.id) ??
          res.matches[0] ??
          null

        if (match && match.switch_device_id === switchEl.device!.id) {
          setDetectedMatch(match)
          // Refresh switch interfaces so a newly discovered port is present in the dropdown.
          const freshSwitchIfs = await api.interfaces(switchEl.device!.id).then((r) => r.items).catch(() =>
            switchEl.id === source.id ? srcIfs : dstIfs,
          )
          const swPort =
            freshSwitchIfs.find((i) => i.id === match.switch_interface_id) ??
            freshSwitchIfs.find((i) => i.name.toLowerCase() === match.port_name.toLowerCase())

          if (switchEl.id === source.id) {
            setSourceInterfaces(freshSwitchIfs)
            if (swPort) setSourceInterface(swPort.id)
          } else {
            setTargetInterfaces(freshSwitchIfs)
            if (swPort) setTargetInterface(swPort.id)
          }

          // Also select matching endpoint interface (e.g. vmbr0) if found.
          const epIfs = endpointEl.id === source.id ? srcIfs : dstIfs
          const epPort = match.proxmox_iface
            ? epIfs.find((i) => i.name.toLowerCase() === match.proxmox_iface!.toLowerCase())
            : undefined
          if (epPort) {
            if (endpointEl.id === source.id) setSourceInterface(epPort.id)
            else setTargetInterface(epPort.id)
          }

          const portLabel = epPort ? `${match.port_name} ↔ ${epPort.name}` : match.port_name
          setLabel(portLabel)
          setDetectedInfo(
            t('Detectado por MAC ({mac}): {sw} · boca {port}{vlan}', {
              mac: match.mac,
              sw: match.switch_name,
              port: match.port_name,
              vlan: match.vlan ? ` (VLAN ${match.vlan})` : '',
            }),
          )
        } else if (match && !silent) {
          setDetectedInfo(
            t('MAC {mac} vista en otro switch: {sw} · boca {port}', {
              mac: match.mac,
              sw: match.switch_name,
              port: match.port_name,
            }),
          )
        } else if (!silent) {
          setDetectedInfo(
            t('No se encontró coincidencia MAC entre {a} y {b} ({n} switches escaneados). Elegí la boca manualmente.', {
              a: srcName,
              b: dstName,
              n: res.probed_switches,
            }),
          )
        }
      } catch {
        if (!silent) setDetectedInfo(t('No se pudo consultar la tabla MAC/FDB en este momento.'))
      } finally {
        setDetecting(false)
      }
    },
    [dstName, source, srcName, t, target],
  )

  useEffect(() => {
    let active = true
    const loadSrc = source.device?.id ? api.interfaces(source.device.id) : Promise.resolve({ items: [] })
    const loadDst = target.device?.id ? api.interfaces(target.device.id) : Promise.resolve({ items: [] })
    Promise.all([loadSrc, loadDst])
      .then(([a, b]) => {
        if (!active) return
        setSourceInterfaces(a.items)
        setTargetInterfaces(b.items)
        // Do NOT blindly default a switch side to items[0] (e.g. port 3) — wait for
        // real MAC/FDB auto-detection or explicit user choice so we never bind the wrong port!
        const defaultForSide = (el: MapElement, ifs: NetworkInterface[]) => {
          if (isSwitchLike(el)) return ''
          const vmbr = ifs.find((i) => i.name.toLowerCase() === 'vmbr0')
          return vmbr?.id ?? ifs[0]?.id ?? ''
        }
        setSourceInterface(defaultForSide(source, a.items))
        setTargetInterface(defaultForSide(target, b.items))
        setLabel(`${srcName} ↔ ${dstName}`)
        // Auto-detect switch port via MAC when connecting a switch/router to a device!
        if (source.device?.id && target.device?.id && (isSwitchLike(source) || isSwitchLike(target))) {
          void runMACDetect(a.items, b.items, false)
        }
      })
      .catch((err: Error) => active && setError(err.message))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [source, target, srcName, dstName, runMACDetect])

  function onMediaChange(val: string) {
    setMediaType(val)
    if (val === 'wireless') setLineStyle('dotted')
    else if (val === 'vlan' || val === 'p2p') setLineStyle('dashed')
    else if (val === 'lag') setLineStyle('double')
    else setLineStyle('solid')
  }

  async function submit() {
    setSaving(true)
    setError('')
    try {
      const config: Record<string, unknown> = {
        media_type: mediaType,
        line: lineStyle,
        routing,
      }
      if (capacityBps > 0) config.capacity_bps = capacityBps

      // Determine if one side is a switch with a selected port so we can persist switch uplink metadata!
      let detectedUplink: Parameters<Props['onConfirm']>[0]['detectedUplink']
      if (source.device?.id && target.device?.id) {
        const srcIfObj = sourceInterfaces.find((i) => i.id === sourceInterface)
        const dstIfObj = targetInterfaces.find((i) => i.id === targetInterface)
        if (isSwitchLike(source) && srcIfObj) {
          detectedUplink = {
            deviceId: target.device.id,
            switchDeviceId: source.device.id,
            switchName: source.device.name,
            switchInterfaceId: srcIfObj.id,
            switchPortName: srcIfObj.name,
            proxmoxIface: dstIfObj?.name || 'uplink',
            mac: detectedMatch?.mac || target.device.mac,
            vlan: detectedMatch?.vlan,
            source: detectedMatch ? detectedMatch.source : 'manual',
          }
        } else if (isSwitchLike(target) && dstIfObj) {
          detectedUplink = {
            deviceId: source.device.id,
            switchDeviceId: target.device.id,
            switchName: target.device.name,
            switchInterfaceId: dstIfObj.id,
            switchPortName: dstIfObj.name,
            proxmoxIface: srcIfObj?.name || 'uplink',
            mac: detectedMatch?.mac || source.device.mac,
            vlan: detectedMatch?.vlan,
            source: detectedMatch ? detectedMatch.source : 'manual',
          }
        }
      }

      await onConfirm({
        source_interface_id: sourceInterface,
        target_interface_id: targetInterface,
        source_handle: sourceHandle || 'bottom',
        target_handle: targetHandle || 'top',
        label: label.trim(),
        config,
        detectedUplink,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el enlace'))
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal">
        <div className="modal-head">
          <div>
            <h2>{t('Vincular enlace')}</h2>
            <p>{t('Elegí las interfaces/bocas en cada extremo o usá la detección automática por MAC.')}</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('Cerrar')}>
            <Icon name="close" />
          </button>
        </div>

        {source.device?.id && target.device?.id ? (
          <div className="action-row" style={{ marginBottom: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="button ghost small"
              disabled={detecting || loading}
              onClick={() => void runMACDetect(sourceInterfaces, targetInterfaces, false)}
            >
              <Icon name="refresh" size={13} />{' '}
              {detecting ? t('Buscando boca por MAC…') : t('Detectar boca de switch por MAC')}
            </button>
            {detectedMatch ? (
              <span className="rollup-pill up mono" style={{ fontSize: 11 }}>
                ✓ {detectedMatch.switch_name} · {detectedMatch.port_name}
              </span>
            ) : null}
          </div>
        ) : null}

        {detectedInfo ? (
          <div className="notice" style={{ marginBottom: 10, fontSize: 12 }}>
            {detectedInfo}
          </div>
        ) : null}

        {loading ? (
          <div className="loading-block">{t('Cargando interfaces…')}</div>
        ) : (
          <div className="binder-grid">
            <div className="binder-side">
              <div className="binder-device">
                <strong>{srcName}</strong>
                <span>{source.device?.primary_ip || source.kind}</span>
              </div>
              {source.device ? (
                <label className="field">
                  <span>{isSwitchLike(source) ? t('Boca / puerto del switch') : t('Interfaz origen (opcional)')}</span>
                  <select value={sourceInterface} onChange={(event) => setSourceInterface(event.target.value)}>
                    <option value="">{t('Sin interfaz (enlace lógico)')}</option>
                    {sourceInterfaces.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {formatBps(item.speed_bps)} · {item.status}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="hint">{t('Elemento de red/nube sin interfaz física')}</p>
              )}
            </div>
            <div className="binder-arrow" aria-hidden="true">
              <Icon name="link" size={26} />
            </div>
            <div className="binder-side">
              <div className="binder-device">
                <strong>{dstName}</strong>
                <span>{target.device?.primary_ip || target.kind}</span>
              </div>
              {target.device ? (
                <label className="field">
                  <span>{isSwitchLike(target) ? t('Boca / puerto del switch') : t('Interfaz destino (opcional)')}</span>
                  <select value={targetInterface} onChange={(event) => setTargetInterface(event.target.value)}>
                    <option value="">{t('Sin interfaz (enlace lógico)')}</option>
                    {targetInterfaces.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {formatBps(item.speed_bps)} · {item.status}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="hint">{t('Elemento de red/nube sin interfaz física')}</p>
              )}
            </div>
          </div>
        )}
        <div className="form-grid">
          <label className="field">
            <span>{t('Etiqueta del enlace')}</span>
            <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} />
          </label>
          <label className="field">
            <span>{t('Tipo de medio')}</span>
            <select value={mediaType} onChange={(e) => onMediaChange(e.target.value)}>
              <option value="ethernet">Ethernet</option>
              <option value="fiber">{t('Fibra óptica')}</option>
              <option value="wireless">Wireless / Radio</option>
              <option value="vlan">VLAN</option>
              <option value="p2p">{t('Túnel / Punto a punto')}</option>
              <option value="lag">LACP / Bonding</option>
            </select>
          </label>
          <label className="field">
            <span>{t('Trazado')}</span>
            <select value={routing} onChange={(e) => setRouting(e.target.value)}>
              <option value="smoothstep">{t('Ortogonal suave')}</option>
              <option value="bezier">{t('Curva')}</option>
              <option value="straight">{t('Recta')}</option>
            </select>
          </label>
          <label className="field">
            <span>{t('Capacidad')}</span>
            <select value={capacityBps} onChange={(e) => setCapacityBps(Number(e.target.value))}>
              {SPEED_OPTIONS.map((opt) => (
                <option key={opt.bps} value={opt.bps}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error ? <div className="form-error">{error}</div> : null}
        <div className="modal-foot">
          <button className="button ghost" onClick={onClose}>
            {t('Cancelar')}
          </button>
          <button className="button primary" onClick={submit} disabled={saving}>
            {saving ? t('Creando…') : t('Crear enlace')}
          </button>
        </div>
      </div>
    </div>
  )
}

import { memo } from 'react'
import { Handle, Position, useStore, type Node, type NodeProps } from '@xyflow/react'
import { HardwareSvg } from '../components/HardwareSvg'
import { Icon } from '../components/Icons'
import type { Device } from '../api/types'
import type { DeviceNodeData } from './mapUtils'
import { useT } from '../i18n'
import { formatPercent, statusLabel } from '../utils/format'
import '../styles/map-nodes.css'

/** Glyph / hardware variants for map device nodes and the visual icon picker. */
export type DeviceIconName =
  | 'devMikrotik'
  | 'devRouter'
  | 'devSwitch'
  | 'devFirewall'
  | 'devVpnNetbird'
  | 'devVpnNetloom'
  | 'devVpnWireguard'
  | 'devAp'
  | 'devProxmox'
  | 'devServer'
  | 'devVm'
  | 'devLxc'
  | 'devDatabase'
  | 'devNas'
  | 'devPrinter'
  | 'devPc'
  | 'devPcWindows'
  | 'devPcLinux'
  | 'devPcMac'
  | 'devCamera'
  | 'devPhone'
  | 'devUps'
  | 'devAntenna'
  | 'devCloud'
  | 'devGeneric'

export interface DeviceIconOption {
  id: DeviceIconName
  label: string
  category: string
}

/** Visual catalog shared by DeviceNode and the DeviceInspector visual icon picker. */
export const DEVICE_ICON_CATALOG: ReadonlyArray<DeviceIconOption> = [
  { id: 'devMikrotik', label: 'MikroTik', category: 'Red' },
  { id: 'devRouter', label: 'Router', category: 'Red' },
  { id: 'devSwitch', label: 'Switch', category: 'Red' },
  { id: 'devFirewall', label: 'Firewall', category: 'Seguridad' },
  { id: 'devVpnNetbird', label: 'VPN NetBird (Salida)', category: 'VPN' },
  { id: 'devVpnNetloom', label: 'VPN NetLoom 2.0 (Salida)', category: 'VPN' },
  { id: 'devVpnWireguard', label: 'VPN WireGuard (Salida)', category: 'VPN' },
  { id: 'devAp', label: 'Access Point', category: 'Inalámbrico' },
  { id: 'devAntenna', label: 'Radio / Enlace', category: 'Inalámbrico' },
  { id: 'devProxmox', label: 'Proxmox VE', category: 'Virtualización' },
  { id: 'devVm', label: 'Máquina Virtual', category: 'Virtualización' },
  { id: 'devLxc', label: 'Contenedor LXC', category: 'Virtualización' },
  { id: 'devServer', label: 'Servidor', category: 'Cómputo' },
  { id: 'devDatabase', label: 'Base de datos', category: 'Cómputo' },
  { id: 'devNas', label: 'NAS / Storage', category: 'Cómputo' },
  { id: 'devPcWindows', label: 'PC Windows', category: 'Cliente' },
  { id: 'devPcLinux', label: 'PC Linux', category: 'Cliente' },
  { id: 'devPcMac', label: 'Mac / macOS', category: 'Cliente' },
  { id: 'devPc', label: 'PC / Estación', category: 'Cliente' },
  { id: 'devPrinter', label: 'Impresora', category: 'Periférico' },
  { id: 'devCamera', label: 'Cámara IP', category: 'Seguridad' },
  { id: 'devPhone', label: 'VoIP / PBX', category: 'Telefonía' },
  { id: 'devUps', label: 'UPS / Energía', category: 'Energía' },
  { id: 'devCloud', label: 'ISP / Nube', category: 'Red' },
  { id: 'devGeneric', label: 'Genérico', category: 'Otro' },
]

const VALID_ICON_SET = new Set<string>(DEVICE_ICON_CATALOG.map((item) => item.id))

const DEVICE_ICON_RULES: ReadonlyArray<readonly [DeviceIconName, RegExp]> = [
  ['devVpnNetbird', /\b(netbird)\b/],
  ['devVpnNetloom', /\b(netloom)\b/],
  ['devVpnWireguard', /\b(wireguard|wg-?vpn|wg\d+)\b/],
  ['devFirewall', /\b(opnsense|pfsense|fortigate|fortinet|firewall|sonicwall|watchguard|checkpoint)\b/],
  ['devMikrotik', /\b(mikrotik|routeros|rb\d{3,4}|ccr\d+|crs\d+|hex|hap|cap|wap|mk\s*router)\b/i],
  ['devSwitch', /\b(switch|catalyst|arista|procurve|tp-?link)\b|(^|[^a-z0-9])sw\d*([^a-z0-9]|$)/],
  ['devLxc', /\b(lxc|container|contenedor)\b|(^|[^a-z0-9])ct-?\d+([^a-z0-9]|$)/],
  ['devVm', /\b(proxmox\s*vm|qemu|kvm|virtual\s*machine)\b|(^|[^a-z0-9])vm-?\d+([^a-z0-9]|$)/],
  ['devProxmox', /\b(proxmox|pve)\b/],
  ['devDatabase', /\b(mariadb|mysql|postgres|postgresql|mongodb|redis|oracle|mssql|sqlserver)\b|(^|[^a-z0-9])db\d*([^a-z0-9]|$)/],
  ['devCamera', /\b(camera|camara|cctv|nvr|dvr|hikvision|dahua|axis)\b|(^|[^a-z0-9])cam\d*([^a-z0-9]|$)/],
  ['devPhone', /\b(voip|pbx|asterisk|freepbx|issabel|yealink|grandstream|sip|telefono)\b/],
  ['devUps', /\b(ups|apc|eaton|cyberpower|tripp)\b/],
  ['devAntenna', /\b(nanostation|litebeam|powerbeam|airfiber|cambium|mimosa|rocket|antena|radio|ptp)\b/],
  ['devPrinter', /\b(printer|impresora|laserjet|deskjet|canon|epson|brother|dcp|xerox|ricoh|lexmark|kyocera|m428|m130|4103)\b/],
  ['devNas', /(^|[^a-z0-9])nas\d*([^a-z0-9]|$)|\b(synology|qnap|freenas|truenas)\b/],
  ['devPcMac', /\b(macbook|imac|macos|mac\s*mini|mac\s*studio|mac\s*pro|darwin|apple)\b/],
  ['devPcWindows', /\b(windows|win10|win11|win7|winxp)\b/],
  [
    'devServer',
    /\b(server|hyper-?v|esxi|vmware|hypervisor|poweredge|proliant|ilo|ad|rdp|docker)\b|(^|[^a-z0-9])srv\d*([^a-z0-9]|$)/,
  ],
  ['devPcLinux', /\b(linux|ubuntu|debian|fedora|arch|mint|manjaro|popos|centos|rocky|alma)\b/],
  ['devPc', /\b(desktop|workstation|laptop|notebook|thinkpad|optiplex|contabilidad|facturacion|discapacidad)\b|(^|[^a-z0-9])pc\d*([^a-z0-9]|$)/],
  ['devPrinter', /\b(hp|hewlett)\b/],
  ['devRouter', /\b(router|enrutador|edgeos|openwrt|juniper|cisco)\b|(^|[^a-z0-9])rtr\d*([^a-z0-9]|$)/],
  ['devAp', /\b(unifi|ubiquiti|accesspoint|wifi|wlan|ruckus|aruba|meraki)\b|(^|[^a-z0-9])ap\d*([^a-z0-9]|$)/],
  ['devCloud', /\b(internet|cloud|isp|wan|vpn)\b/],
]

/** Picks the device hardware illustration from explicit config override or vendor/os/name. */
export function pickDeviceIcon(device: Pick<Device, 'name' | 'vendor' | 'os' | 'config'>): DeviceIconName {
  const override = device.config?.icon
  if (typeof override === 'string' && VALID_ICON_SET.has(override)) {
    return override as DeviceIconName
  }
  const haystack = `${device.name ?? ''} ${device.vendor ?? ''} ${device.os ?? ''}`.toLowerCase()
  for (const [icon, pattern] of DEVICE_ICON_RULES) {
    if (pattern.test(haystack)) return icon
  }
  return 'devGeneric'
}

function primarySwitchPort(device: Pick<Device, 'config'>): { switchName: string; portName: string } | null {
  const raw = device.config?.switch_uplinks
  if (!raw || typeof raw !== 'object') return null
  for (const val of Object.values(raw as Record<string, unknown>)) {
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>
      const portName = typeof rec.switch_port_name === 'string' ? rec.switch_port_name.trim() : ''
      const switchName = typeof rec.switch_name === 'string' ? rec.switch_name.trim() : ''
      if (portName) return { switchName, portName }
    }
  }
  return null
}

const zoomSelector = (s: { transform: [number, number, number] }) => s.transform[2]

export const DeviceNode = memo(function DeviceNode({
  data,
  selected,
}: NodeProps<Node<DeviceNodeData, 'device'>>) {
  const t = useT()
  const zoom = useStore(zoomSelector)
  const {
    element,
    device,
    metrics,
    security,
    monitors,
    density = 'dude',
    dimmed = false,
    highlighted = false,
    showServices = true,
    showLatency = true,
    leafCount = 0,
    clusteredCount = 0,
    onToggleCluster,
    xrayColor,
    xrayBadge,
    blastImpacted = false,
    blastOrigin = false,
    vpn,
    wifi,
    onOpenWifi,
  } = data

  const status = device.status
  const ip = device.primary_ip || device.hostname || ''
  const subtitle = [device.vendor, device.model].filter(Boolean).join(' ') || ip || t('Dispositivo')
  const cpu = metrics.cpu_percent
  const memory = metrics.mem_percent
  const latency = metrics.latency_ms
  const monDown = monitors?.down ?? 0
  const monUp = monitors?.up ?? 0
  const monTotal = monitors?.total ?? 0
  const monItems = monitors?.items ?? []
  const secIncidents = security?.incidents ?? 0
  const alertCount = monDown + secIncidents
  const iconName = pickDeviceIcon(device)
  const switchPort = primarySwitchPort(device)

  // 4-tier semantic zoom LOD:
  // Macro (<0.45) -> Panorama (0.45..0.75) -> Operation (0.75..1.30) -> Micro (>1.30)
  const zoomMacro = zoom < 0.45
  const zoomPanorama = zoom >= 0.45 && zoom < 0.75
  const zoomMicro = zoom > 1.3

  const classes = [
    'device-node',
    `status-border-${status}`,
    `density-${density}`,
    selected ? 'selected' : '',
    dimmed ? 'is-dimmed' : '',
    highlighted ? 'is-highlighted' : '',
    monDown > 0 ? 'has-srv-down' : '',
    vpn ? 'has-vpn' : '',
    blastImpacted ? 'is-blast-impacted' : '',
    blastOrigin ? 'is-blast-origin' : '',
    zoomMacro ? 'lod-macro' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const alertTitle =
    monDown > 0
      ? t('{down} de {total} servicios caídos', { down: monDown, total: monTotal })
      : t('{n} incidentes de seguridad', { n: secIncidents })

  return (
    <div className={classes}>
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />

      {/* Live WiFi connected-clients badge on UniFi / Omada Access Points */}
      {wifi ? (
        <button
          type="button"
          className={`device-wifi-pill nodrag mono${!wifi.online ? ' is-error' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            onOpenWifi?.(device.id)
          }}
          title={`${wifi.apName} (${wifi.controllerKind === 'unifi' ? 'UniFi' : 'Omada'}) — ${wifi.clientsCount} ${t('clientes WiFi conectados')} · ${t('Clic para ver listado y tráfico')}`}
        >
          <span className="device-wifi-icon" aria-hidden="true">
            <Icon name="wifi" size={12} />
          </span>
          <strong>{wifi.clientsCount}</strong>
        </button>
      ) : null}

      {/* Live VPN online-users pill floating cleanly at the top-left of the card */}
      {vpn ? (
        <span
          className={`device-vpn-pill mono${vpn.hasError ? ' is-error' : ''}`}
          title={vpn.services
            .map((s) => `${s.name}: ${s.peers_online}/${s.peers_total} en línea`)
            .join('\n')}
        >
          <i className="dot status-vpn" aria-hidden="true" />
          VPN {vpn.online}/{vpn.total}
        </span>
      ) : null}

      {/* Alert badge sits outside the clipped card surface so the number is never cut off. */}
      {showServices && alertCount > 0 ? (
        <span className={`device-alert-pill ${status === 'down' || monDown > 0 ? 'is-danger' : 'is-warn'}`} title={alertTitle}>
          {alertCount > 99 ? '99+' : alertCount}
        </span>
      ) : null}

      {/* X-Ray overlay badge (Subnet or Heatmap value) */}
      {xrayBadge ? (
        <span className="device-xray-pill mono" style={xrayColor ? { borderColor: xrayColor, color: xrayColor } : undefined}>
          {xrayBadge}
        </span>
      ) : null}

      {/* Circular device compaction/expansion counter badge (switches, routers, Proxmox) */}
      {(leafCount >= 1 || clusteredCount > 0) && onToggleCluster ? (
        <button
          type="button"
          className={`device-branch-pill nodrag ${clusteredCount > 0 ? 'is-clustered' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            onToggleCluster(element.id)
          }}
          onDoubleClick={(e) => {
            e.stopPropagation()
          }}
          title={
            clusteredCount > 0
              ? t('{n} equipos compactados — clic para expandir', { n: clusteredCount })
              : t('{n} equipos conectados — clic para compactar', { n: leafCount })
          }
          aria-label={
            clusteredCount > 0
              ? t('Expandir {n} equipos compactados', { n: clusteredCount })
              : t('Compactar {n} equipos conectados', { n: leafCount })
          }
        >
          <span className="device-branch-num">{clusteredCount > 0 ? clusteredCount : leafCount}</span>
        </button>
      ) : null}

      <div
        className="device-surface"
        style={
          xrayColor
            ? {
                borderColor: xrayColor,
                boxShadow: `0 0 18px color-mix(in srgb, ${xrayColor} 32%, transparent)`,
              }
            : undefined
        }
      >
        <span className="device-status-bar" style={xrayColor ? { background: xrayColor } : undefined} aria-hidden="true" />
        {!(showServices && alertCount > 0) ? (
          <span className={`device-corner-dot status-${status}`} aria-hidden="true" />
        ) : null}

        {density === 'dude' ? (
          zoomMacro ? (
            <div className="device-macro-card">
              <strong className="device-macro-name" title={device.name}>
                {device.name}
              </strong>
              <span className={`device-hw-state status-${status}`}>{statusLabel(status)}</span>
            </div>
          ) : (
            <div className="device-hw-card">
              <div className="device-hw-art">
                <HardwareSvg kind={iconName} width={92} height={44} />
              </div>
              <strong className="device-hw-name" title={device.name}>
                {device.name}
              </strong>
              {!zoomPanorama ? (
                <>
                  <span className="device-hw-sub mono" title={ip || subtitle}>
                    {ip || subtitle}
                  </span>
                  <span className="device-hw-foot">
                    <span className={`device-hw-state status-${status}`}>
                      {zoomMicro && showLatency && latency !== undefined
                        ? `${latency < 10 ? latency.toFixed(1) : latency.toFixed(0)} ms${cpu !== undefined ? ` · ${cpu.toFixed(0)}%` : ''}`
                        : statusLabel(status)}
                    </span>
                    {switchPort ? (
                      <span
                        className="device-card-srv-pill mono"
                        style={{ color: 'var(--info)', borderColor: 'rgba(99, 175, 247, 0.35)' }}
                        title={`${switchPort.switchName || 'Switch'} · ${switchPort.portName}`}
                      >
                        ⇄{switchPort.portName}
                      </span>
                    ) : null}
                    {showServices && monTotal > 0 ? (
                      <span className={`device-card-srv-pill ${monDown > 0 ? 'is-bad' : 'is-ok'}`}>
                        {monUp}/{monTotal}
                      </span>
                    ) : null}
                  </span>
                  {zoomMicro && showServices && monItems.length > 0 ? (
                    <span className="device-micro-dots" aria-hidden="true">
                      {monItems.slice(0, 8).map((srv) => (
                        <i
                          key={srv.id}
                          className={`dot status-${srv.status === 'up' ? 'up' : srv.status === 'down' ? 'down' : 'unknown'}`}
                          title={`${srv.name}: ${srv.status}`}
                        />
                      ))}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className={`device-hw-state status-${status}`}>{statusLabel(status)}</span>
              )}
            </div>
          )
        ) : (
          <div className="device-card">
            <span className="device-card-hw-mini" aria-hidden="true">
              <HardwareSvg kind={iconName} width={38} height={22} />
            </span>
            <span className="device-card-text">
              <strong className="device-card-name" title={device.name}>
                {device.name}
              </strong>

              {density === 'compact' ? (
                <span className="device-card-state">
                  <span className={`dot status-${status}`} />
                  <span className={`device-card-state-label status-${status}`}>{statusLabel(status)}</span>
                  {showLatency && latency !== undefined ? (
                    <span className="device-card-rtt mono">{latency.toFixed(0)}ms</span>
                  ) : null}
                </span>
              ) : null}

              {density === 'standard' ? (
                <>
                  <span className="device-card-ip mono">{ip || t('sin IP')}</span>
                  <span className="device-card-state">
                    <span className={`dot status-${status}`} />
                    <span className={`device-card-state-label status-${status}`}>{statusLabel(status)}</span>
                    {showLatency && latency !== undefined ? (
                      <span className="device-card-rtt mono">{latency.toFixed(0)}ms</span>
                    ) : null}
                  </span>
                </>
              ) : null}

              {density === 'detailed' ? (
                <>
                  <span className="device-card-ip mono">{ip || t('sin IP')}</span>
                  <span className="device-card-noc-metrics">
                    <span className="device-noc-pills">
                      <span>CPU {formatPercent(cpu)}</span>
                      <span>RAM {formatPercent(memory)}</span>
                      {showLatency && latency !== undefined ? <span>{latency.toFixed(0)}ms</span> : null}
                    </span>
                  </span>
                </>
              ) : null}
            </span>
          </div>
        )}
      </div>
    </div>
  )
})

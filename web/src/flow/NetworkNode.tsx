import { memo } from 'react'
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react'
import type { MapElement, VPNKind, VPNService } from '../api/types'
import { HardwareSvg } from '../components/HardwareSvg'
import { configText, type NetworkNodeData } from './mapUtils'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'
import { kindLabel } from '../pages/settings/vpnProviders'
import { formatBpsCompact, formatBytes } from '../utils/format'

function useSafeT(): typeof tr {
  try {
    return useT()
  } catch (error) {
    if (error instanceof Error && error.message.includes('I18nProvider')) return tr
    throw error
  }
}

/** True when a network map element represents a VPN exit/gateway cloud. */
export function isVpnNetworkElement(element: Pick<MapElement, 'kind' | 'label' | 'config'>): boolean {
  if (element.kind !== 'network') return false
  if (configText(element.config, 'vpn_service_id')) return true
  return /vpn|tunnel|ipsec|wireguard|netbird|netloom/i.test(element.label || '')
}

/** Maps a VPN provider kind to its dedicated HardwareSvg gateway illustration. */
export function vpnIconForKind(kind: VPNKind): 'devVpnNetbird' | 'devVpnNetloom' | 'devVpnWireguard' {
  switch (kind) {
    case 'netbird':
      return 'devVpnNetbird'
    case 'netloom':
      return 'devVpnNetloom'
    case 'mikrotik_wg':
    case 'opnsense_wg':
      return 'devVpnWireguard'
  }
}

/** Visual accent theme class for the active VPN technology. */
export function vpnThemeForKind(kind: VPNKind): 'netbird' | 'netloom' | 'wireguard' {
  switch (kind) {
    case 'netbird':
      return 'netbird'
    case 'netloom':
      return 'netloom'
    case 'mikrotik_wg':
    case 'opnsense_wg':
      return 'wireguard'
  }
}

/** Derives a compact VPN network prefix (e.g. 100.64.0.0/16) from active peer IPs. */
export function inferVpnPrefix(service: VPNService): string {
  const ips = (service.peers ?? [])
    .map((p) => (p.ip || '').split('/')[0].trim())
    .filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip))
  if (ips.length === 0) return ''
  const parts = ips[0].split('.')
  return `${parts[0]}.${parts[1]}.0.0/16`
}

/**
 * NetworkNode renders a cloud / external network element (such as "Internet"
 * or the "VPNs" exit). When a VPN service is configured, the VPN exit node
 * automatically transforms into that provider (NetBird, NetLoom or WireGuard)
 * with its live icon, service name, online user count and status.
 */
export const NetworkNode = memo(function NetworkNode({
  data,
  selected,
}: NodeProps<Node<NetworkNodeData, 'network'>>) {
  const t = useSafeT()
  const { element, mode, vpn, wan } = data
  const subnet = configText(element.config, 'subnet')
  const rawName = element.label || t('Red / Nube')
  const isVPN = isVpnNetworkElement(element)

  const active = isVPN && vpn ? vpn : null
  const primary = active?.primary ?? null
  const activeWan = !isVPN && wan ? wan : null

  const iconKind = primary
    ? vpnIconForKind(primary.kind)
    : activeWan
      ? 'devIspCloud'
      : isVPN
        ? 'vpn'
        : 'cloud'
  const themeClass = primary
    ? `network-vpn-${vpnThemeForKind(primary.kind)}${active?.hasError ? ' is-error' : ''}`
    : activeWan
      ? `network-wan network-wan-${activeWan.role}${activeWan.status === 'down' ? ' is-error' : ''}`
      : ''

  const title = primary
    ? active!.services.length > 1
      ? `${primary.name} (+${active!.services.length - 1})`
      : primary.name
    : activeWan
      ? activeWan.provider
      : rawName

  const providerLabel = primary ? kindLabel(primary.kind) : ''
  const inferredPrefix = primary ? inferVpnPrefix(primary) : ''
  const subtitle = primary
    ? inferredPrefix
      ? `${providerLabel} · ${inferredPrefix}`
      : subnet
        ? `${providerLabel} · ${subnet}`
        : providerLabel
    : activeWan
      ? activeWan.interfaceName
        ? `${activeWan.routerName} · ${activeWan.interfaceName}`
        : activeWan.routerName || 'WAN · ISP'
      : subnet || (isVPN ? t('Túneles · VPN') : 'WAN · ISP')

  const bwText =
    active && active.hasBandwidth
      ? `↓${formatBpsCompact(active.rxBps)} · ↑${formatBpsCompact(active.txBps)}`
      : active && active.hasTraffic
        ? `↓${formatBytes(active.rxBytes)} · ↑${formatBytes(active.txBytes)}`
        : activeWan && activeWan.status !== 'down' && (activeWan.rxBps > 0 || activeWan.txBps > 0 || activeWan.recordedAt)
          ? `↓${formatBpsCompact(activeWan.rxBps)} · ↑${formatBpsCompact(activeWan.txBps)}`
          : ''

  const stateClass = primary
    ? active!.hasError
      ? 'is-error'
      : primary.last_status === 'ok'
        ? 'is-ok'
        : ''
    : activeWan
      ? activeWan.status === 'down'
        ? 'is-error'
        : activeWan.status === 'up'
          ? 'is-ok'
          : ''
      : ''

  const wanBadgeLabel = activeWan
    ? activeWan.role === 'backup'
      ? `ISP ${activeWan.index} · BACKUP`
      : `ISP ${activeWan.index}`
    : ''

  return (
    <div
      className={`network-node ${isVPN ? 'network-vpn' : 'network-cloud'} ${themeClass} ${stateClass} ${selected ? 'selected' : ''}`}
    >
      {mode === 'edit' ? (
        <NodeResizer
          isVisible={selected}
          minWidth={140}
          minHeight={82}
          lineClassName="resizer-line"
          handleClassName="resizer-handle"
        />
      ) : null}
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />

      {active ? (
        <span
          className={`network-vpn-pill mono${active.hasError ? ' is-error' : ''}`}
          title={active.services
            .map((s) => `${s.name} (${kindLabel(s.kind)}): ${s.peers_online}/${s.peers_total}`)
            .join('\n')}
        >
          <i className={`dot ${active.hasError ? 'status-down' : 'status-up'}`} aria-hidden="true" />
          <strong>{active.online}</strong>/{active.total} {t('en línea')}
        </span>
      ) : activeWan ? (
        <span
          className={`network-wan-pill mono${activeWan.status === 'down' ? ' is-error' : ''}`}
          title={`${activeWan.provider} · ${activeWan.routerName} [${activeWan.interfaceName || 'WAN'}]`}
        >
          <i
            className={`dot ${activeWan.status === 'down' ? 'status-down' : activeWan.status === 'up' ? 'status-up' : 'status-unknown'}`}
            aria-hidden="true"
          />
          <strong>{wanBadgeLabel}</strong>
          <span>{activeWan.status === 'down' ? 'DOWN' : 'WAN'}</span>
        </span>
      ) : null}

      <span className="device-status-bar" aria-hidden="true" />
      <span className="network-corner-dot" aria-hidden="true" />

      <div className="network-hw-card">
        <HardwareSvg kind={iconKind} width={88} height={40} />
        <strong title={title}>{title}</strong>
        <span className="network-node-subnet mono" title={subtitle}>
          {subtitle}
        </span>
        {bwText ? (
          <span className={`network-vpn-bw mono${activeWan ? ' is-wan' : ''}`} title={t('Ancho de banda en vivo')}>
            {bwText}
          </span>
        ) : null}
      </div>
    </div>
  )
})

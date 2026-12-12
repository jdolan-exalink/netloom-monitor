import { memo } from 'react'
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react'
import { HardwareSvg } from '../components/HardwareSvg'
import { configText, type NetworkNodeData } from './mapUtils'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'

function useSafeT(): typeof tr {
  try {
    return useT()
  } catch (error) {
    if (error instanceof Error && error.message.includes('I18nProvider')) return tr
    throw error
  }
}

/**
 * NetworkNode renders a cloud / external network element (such as "Internet"
 * or "VPNs" imported from The Dude) using the realistic HardwareSvg cloud/padlock
 * card style from the MonitorLoom NOC design system.
 */
export const NetworkNode = memo(function NetworkNode({
  data,
  selected,
}: NodeProps<Node<NetworkNodeData, 'network'>>) {
  const t = useSafeT()
  const { element, mode } = data
  const subnet = configText(element.config, 'subnet')
  const name = element.label || t('Red / Nube')
  const isVPN = /vpn|tunnel|ipsec|wireguard/i.test(name)

  return (
    <div className={`network-node ${isVPN ? 'network-vpn' : 'network-cloud'} ${selected ? 'selected' : ''}`}>
      {mode === 'edit' ? (
        <NodeResizer isVisible={selected} minWidth={128} minHeight={74} lineClassName="resizer-line" handleClassName="resizer-handle" />
      ) : null}
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />
      <span className="device-status-bar" aria-hidden="true" />
      <span className="network-corner-dot" aria-hidden="true" />
      <div className="network-hw-card">
        <HardwareSvg kind={isVPN ? 'vpn' : 'cloud'} width={82} height={40} />
        <strong title={name}>{name}</strong>
        <span className="network-node-subnet mono">{subnet || (isVPN ? t('Túneles · VPN') : 'WAN · ISP')}</span>
      </div>
    </div>
  )
})

import type { Edge } from '@xyflow/react'
import type { Device, MapHealth } from '../api/types'
import { DEVICE_ICON_CATALOG, pickDeviceIcon, type DeviceIconName } from './DeviceNode'
import { tracePathToGateway } from './autoLayout'
import type { DeviceNodeData, LinkEdgeData, MapNode } from './mapUtils'

export type XRayMode = 'none' | 'subnet' | 'heatmap'

export interface ClusterMember {
  nodeId: string
  device: Device
  icon: DeviceIconName
  latencyMs?: number
  monitorsDown: number
}

export interface ClusterNodeData extends Record<string, unknown> {
  parentId: string
  parentName: string
  members: ClusterMember[]
  health: MapHealth
  categories: Array<{ icon: DeviceIconName; label: string; count: number }>
  onExpand: (parentId: string) => void
  onSelectMember: (nodeId: string) => void
}

export interface ClusterOptions {
  /** Auto-collapse leaf children when a parent has more than threshold leaves (0 = disabled). */
  threshold: number
  /** Parents explicitly expanded by the user (overrides auto-clustering). */
  expandedParents: Set<string>
  /** Parents explicitly collapsed by the user regardless of threshold. */
  collapsedParents: Set<string>
  /** Keep down/degraded/unreachable leaves visible outside the auto-cluster (NOC safety). */
  keepProblemsOut: boolean
  onExpand: (parentId: string) => void
  onToggleParent: (parentId: string) => void
  onSelectMember: (nodeId: string) => void
}

export interface ClusteredGraph {
  nodes: MapNode[]
  edges: Edge<LinkEdgeData>[]
  /** Maps parent node ID -> number of leaf children currently hidden inside its cluster. */
  clusteredCounts: Record<string, number>
  /** Maps parent node ID -> total eligible leaf children (so parents can show a collapse pill). */
  leafCounts: Record<string, number>
}

const ICON_LABEL_MAP = new Map<DeviceIconName, string>(
  DEVICE_ICON_CATALOG.map((item) => [item.id, item.label]),
)

function nodeDisplayName(node: MapNode): string {
  if (node.type === 'device') return (node.data as DeviceNodeData).device.name
  return (node.data as { element?: { label?: string } }).element?.label || node.id
}

function isProblemDevice(data: DeviceNodeData): boolean {
  const s = data.device.status
  return s === 'down' || s === 'degraded' || s === 'unreachable' || (data.monitors?.down ?? 0) > 0
}

/**
 * UniFi-inspired automatic & manual leaf clustering.
 *
 * Any infrastructure parent (router, switch, AP, firewall, network) that owns
 * more than `threshold` leaf devices (degree 1) compacts them into a single
 * interactive ClusterNode bubble showing "+N", category breakdown, and health
 * rollup. Problem devices can optionally stay popped out for immediate NOC
 * visibility.
 */
export function buildClusteredGraph(
  nodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
  opts: ClusterOptions,
): ClusteredGraph {
  const nodeById = new Map<string, MapNode>(nodes.map((n) => [n.id, n]))
  const adj = new Map<string, Set<string>>()
  for (const n of nodes) adj.set(n.id, new Set())
  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue
    adj.get(e.source)?.add(e.target)
    adj.get(e.target)?.add(e.source)
  }

  // Map device.id -> map element node.id for explicit parent_device_id ownership (e.g. Proxmox -> VMs/LXCs).
  const nodeIdByDeviceId = new Map<string, string>()
  const explicitParents = new Set<string>()
  for (const n of nodes) {
    if (n.type === 'device') {
      const dev = (n.data as DeviceNodeData).device
      nodeIdByDeviceId.set(dev.id, n.id)
    }
  }
  for (const n of nodes) {
    if (n.type === 'device') {
      const pid = (n.data as DeviceNodeData).device.parent_device_id
      if (pid && nodeIdByDeviceId.has(pid)) {
        explicitParents.add(nodeIdByDeviceId.get(pid)!)
      }
    }
  }

  // Group leaf / child device nodes under their parent hub (Proxmox host, switch, AP, router, server).
  // Core infrastructure (routers, MikroTiks, firewalls) and nodes that own children themselves are never swallowed.
  const parentLeaves = new Map<string, MapNode[]>()
  for (const n of nodes) {
    if (n.type !== 'device') continue
    if (explicitParents.has(n.id)) continue
    const dev = (n.data as DeviceNodeData).device
    const icon = pickDeviceIcon(dev)

    // Case 1: Explicit parent_device_id on the canvas (e.g. Proxmox VE -> VM / LXC).
    const explicitParentNodeId = dev.parent_device_id ? nodeIdByDeviceId.get(dev.parent_device_id) : undefined
    if (explicitParentNodeId && explicitParentNodeId !== n.id) {
      const neighbors = adj.get(n.id)
      const deg = neighbors?.size ?? 0
      const onlyConnectedToParent = deg === 0 || (deg === 1 && neighbors!.has(explicitParentNodeId))
      if (onlyConnectedToParent) {
        const list = parentLeaves.get(explicitParentNodeId) ?? []
        list.push(n)
        parentLeaves.set(explicitParentNodeId, list)
        continue
      }
    }

    // Case 2: Topology leaf (degree === 1) attached to a hub or hypervisor/server.
    if (icon === 'devFirewall' || icon === 'devRouter' || icon === 'devMikrotik') continue
    const neighbors = adj.get(n.id)
    if (!neighbors || neighbors.size !== 1) continue
    const [parentId] = neighbors
    const parent = nodeById.get(parentId)
    if (!parent) continue
    const parentDeg = adj.get(parentId)?.size ?? 0
    const parentIsHypervisor =
      parent.type === 'device' &&
      (pickDeviceIcon((parent.data as DeviceNodeData).device) === 'devProxmox' ||
        pickDeviceIcon((parent.data as DeviceNodeData).device) === 'devServer')
    const childIsGuest = icon === 'devVm' || icon === 'devLxc'
    if (parentDeg < 2 && !(parentIsHypervisor && childIsGuest)) continue
    const list = parentLeaves.get(parentId) ?? []
    list.push(n)
    parentLeaves.set(parentId, list)
  }

  const leafCounts: Record<string, number> = {}
  const clusteredCounts: Record<string, number> = {}
  const hiddenLeafIds = new Set<string>()
  const clusterNodes: MapNode[] = []
  const clusterEdges: Edge<LinkEdgeData>[] = []

  for (const [parentId, leaves] of parentLeaves) {
    leafCounts[parentId] = leaves.length
    const manuallyCollapsed = opts.collapsedParents.has(parentId)
    const manuallyExpanded = opts.expandedParents.has(parentId)
    const shouldAutoCluster = opts.threshold > 0 && leaves.length > opts.threshold && !manuallyExpanded
    if (!manuallyCollapsed && !shouldAutoCluster) continue

    // Pick which leaves enter the cluster bubble.
    const toCompact = leaves.filter((leaf) => {
      if (manuallyCollapsed) return true
      if (!opts.keepProblemsOut) return true
      return !isProblemDevice(leaf.data as DeviceNodeData)
    })

    // Manual per-device collapse works even for a single child (e.g. Proxmox with 1 VM);
    // automatic clustering requires at least 2 leaves.
    if (toCompact.length < (manuallyCollapsed ? 1 : 2)) continue

    const health: MapHealth = { up: 0, down: 0, degraded: 0, maintenance: 0, unreachable: 0, unknown: 0 }
    const catCounts = new Map<DeviceIconName, number>()
    const members: ClusterMember[] = []
    let sumX = 0
    let sumY = 0

    for (const leaf of toCompact) {
      hiddenLeafIds.add(leaf.id)
      const d = leaf.data as DeviceNodeData
      const icon = pickDeviceIcon(d.device)
      catCounts.set(icon, (catCounts.get(icon) ?? 0) + 1)
      switch (d.device.status) {
        case 'up':
          health.up++
          break
        case 'down':
          health.down++
          break
        case 'degraded':
          health.degraded++
          break
        case 'maintenance':
          health.maintenance++
          break
        case 'unreachable':
          health.unreachable++
          break
        default:
          health.unknown++
          break
      }
      members.push({
        nodeId: leaf.id,
        device: d.device,
        icon,
        latencyMs: d.metrics?.latency_ms,
        monitorsDown: d.monitors?.down ?? 0,
      })
      sumX += leaf.position.x
      sumY += leaf.position.y
    }

    members.sort((a, b) => {
      const rank = (s: string) => (s === 'down' ? 0 : s === 'degraded' || s === 'unreachable' ? 1 : s === 'up' ? 3 : 2)
      return rank(a.device.status) - rank(b.device.status) || a.device.name.localeCompare(b.device.name)
    })

    const categories = [...catCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([icon, count]) => ({
        icon,
        label: ICON_LABEL_MAP.get(icon) ?? 'Equipo',
        count,
      }))

    const parent = nodeById.get(parentId)!
    const clusterId = `cluster:${parentId}`
    const cx = Math.round(sumX / toCompact.length)
    const cy = Math.round(sumY / toCompact.length)

    clusteredCounts[parentId] = toCompact.length

    const clusterData: ClusterNodeData = {
      parentId,
      parentName: nodeDisplayName(parent),
      members,
      health,
      categories,
      onExpand: opts.onExpand,
      onSelectMember: opts.onSelectMember,
    }

    clusterNodes.push({
      id: clusterId,
      type: 'cluster',
      position: { x: cx, y: cy },
      style: { width: 176, height: 102 },
      draggable: false,
      selectable: true,
      data: clusterData as unknown as MapNode['data'],
    })

    const worstStatus =
      health.down > 0 ? 'down' : health.degraded > 0 || health.unreachable > 0 ? 'up' : health.up > 0 ? 'up' : 'unknown'

    clusterEdges.push({
      id: `cluster-edge:${parentId}`,
      source: parentId,
      target: clusterId,
      type: 'link',
      data: {
        link: {
          id: `cluster-edge:${parentId}`,
          tenant_id: '',
          map_id: '',
          source_element_id: parentId,
          target_element_id: clusterId,
          physical_link_id: null,
          source_interface_id: null,
          target_interface_id: null,
          source_handle: 'bottom',
          target_handle: 'top',
          label: `${toCompact.length} equipos`,
          config: { line: 'double' },
          created_at: '',
        },
        metrics: {
          rx_bps: 0,
          tx_bps: 0,
          utilization: 0,
          capacity_bps: 0,
          status: worstStatus,
          source: 'cluster',
        },
        showTraffic: false,
        showLabel: true,
        sourceName: nodeDisplayName(parent),
        targetName: `+${toCompact.length} equipos`,
      },
    })
  }

  const outNodes = nodes
    .filter((n) => !hiddenLeafIds.has(n.id))
    .map((n) => {
      if (n.type === 'device' && leafCounts[n.id] && leafCounts[n.id] >= 1) {
        return {
          ...n,
          data: {
            ...(n.data as DeviceNodeData),
            leafCount: leafCounts[n.id],
            clusteredCount: clusteredCounts[n.id] ?? 0,
            onToggleCluster: opts.onToggleParent,
          },
        }
      }
      return n
    })
    .concat(clusterNodes)

  const outEdges = edges
    .filter((e) => !hiddenLeafIds.has(e.source) && !hiddenLeafIds.has(e.target))
    .concat(clusterEdges)

  return { nodes: outNodes, edges: outEdges, clusteredCounts, leafCounts }
}

/**
 * UniFi-inspired Topology Spotlight: isolates the upstream path to the
 * gateway plus the full downstream branch beneath `focusNodeId`.
 */
export function computeSpotlight(
  nodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
  focusNodeId: string,
): { focusedNodes: Set<string>; focusedEdges: Set<string> } {
  const upstream = tracePathToGateway(nodes, edges, focusNodeId)
  const focusedNodes = new Set<string>([focusNodeId, ...upstream.nodeIds])
  const focusedEdges = new Set<string>(upstream.edgeIds)

  // Build adjacency and traverse downstream away from the upstream nodes.
  const adj = new Map<string, Array<{ to: string; edgeId: string }>>()
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, [])
    if (!adj.has(e.target)) adj.set(e.target, [])
    adj.get(e.source)!.push({ to: e.target, edgeId: e.id })
    adj.get(e.target)!.push({ to: e.source, edgeId: e.id })
  }

  const upstreamOnly = new Set(upstream.nodeIds)
  upstreamOnly.delete(focusNodeId)

  const queue: string[] = [focusNodeId]
  const visited = new Set<string>([focusNodeId, ...upstreamOnly])
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const step of adj.get(cur) ?? []) {
      if (visited.has(step.to)) continue
      visited.add(step.to)
      focusedNodes.add(step.to)
      focusedEdges.add(step.edgeId)
      queue.push(step.to)
    }
  }
  return { focusedNodes, focusedEdges }
}

export interface BlastRadiusResult {
  failedNodeId: string
  impactedNodes: Set<string>
  impactedEdges: Set<string>
  impactedServices: number
}

/**
 * Simulates powering off / failing `failedNodeId` and computes every device
 * that loses connectivity to the map's gateways (network clouds / core routers),
 * plus any devices declaring `parent_device_id` cascading from it.
 */
export function computeBlastRadius(
  nodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
  failedNodeId: string,
): BlastRadiusResult {
  const gateways = nodes
    .filter((n) => {
      if (n.id === failedNodeId) return false
      if (n.type === 'network') return true
      if (n.type === 'device') {
        const icon = pickDeviceIcon((n.data as DeviceNodeData).device)
        return icon === 'devFirewall' || icon === 'devMikrotik' || icon === 'devRouter'
      }
      return false
    })
    .map((n) => n.id)

  // Prefer network clouds as roots when present; otherwise routers/firewalls.
  const networkRoots = nodes.filter((n) => n.type === 'network' && n.id !== failedNodeId).map((n) => n.id)
  const roots = networkRoots.length > 0 ? networkRoots : gateways

  const adj = new Map<string, Array<{ to: string; edgeId: string }>>()
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, [])
    if (!adj.has(e.target)) adj.set(e.target, [])
    adj.get(e.source)!.push({ to: e.target, edgeId: e.id })
    adj.get(e.target)!.push({ to: e.source, edgeId: e.id })
  }

  // BFS from roots WITHOUT traversing `failedNodeId`.
  const reachable = new Set<string>()
  const q: string[] = []
  for (const r of roots) {
    reachable.add(r)
    q.push(r)
  }
  while (q.length > 0) {
    const cur = q.shift()!
    for (const step of adj.get(cur) ?? []) {
      if (step.to === failedNodeId || reachable.has(step.to)) continue
      reachable.add(step.to)
      q.push(step.to)
    }
  }

  // Also capture explicit parent_device_id cascades.
  const failedNode = nodes.find((n) => n.id === failedNodeId)
  const failedDevId = failedNode?.type === 'device' ? (failedNode.data as DeviceNodeData).device.id : ''
  const impactedDevIds = new Set<string>(failedDevId ? [failedDevId] : [])
  let grew = true
  while (grew) {
    grew = false
    for (const n of nodes) {
      if (n.type !== 'device') continue
      const dev = (n.data as DeviceNodeData).device
      if (dev.parent_device_id && impactedDevIds.has(dev.parent_device_id) && !impactedDevIds.has(dev.id)) {
        impactedDevIds.add(dev.id)
        grew = true
      }
    }
  }

  const impactedNodes = new Set<string>([failedNodeId])
  let impactedServices = 0
  for (const n of nodes) {
    if (n.type !== 'device') continue
    const d = n.data as DeviceNodeData
    const disconnectedFromGateway = roots.length > 0 && !reachable.has(n.id) && (adj.get(n.id)?.length ?? 0) > 0
    if (n.id === failedNodeId || disconnectedFromGateway || impactedDevIds.has(d.device.id)) {
      impactedNodes.add(n.id)
      impactedServices += d.monitors?.total ?? 0
    }
  }

  const impactedEdges = new Set<string>()
  for (const e of edges) {
    if (impactedNodes.has(e.source) || impactedNodes.has(e.target)) {
      if (e.source === failedNodeId || e.target === failedNodeId || (impactedNodes.has(e.source) && impactedNodes.has(e.target))) {
        impactedEdges.add(e.id)
      }
    }
  }

  return { failedNodeId, impactedNodes, impactedEdges, impactedServices }
}

const SUBNET_PALETTE = [
  '#49d4c3',
  '#63aff7',
  '#af9af6',
  '#f2ba61',
  '#f472b6',
  '#34d399',
  '#fb923c',
  '#38bdf8',
  '#a3e635',
  '#e879f9',
]

export function subnetOfIP(ip?: string | null): string {
  if (!ip) return ''
  const parts = ip.trim().split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p))) return ''
  return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`
}

export function subnetColor(subnet: string): string {
  if (!subnet) return '#6f849a'
  let hash = 0
  for (let i = 0; i < subnet.length; i++) {
    hash = (hash * 31 + subnet.charCodeAt(i)) >>> 0
  }
  return SUBNET_PALETTE[hash % SUBNET_PALETTE.length]
}

export function extractSubnets(nodes: MapNode[]): Array<{ subnet: string; count: number; color: string }> {
  const counts = new Map<string, number>()
  for (const n of nodes) {
    if (n.type !== 'device') continue
    const sub = subnetOfIP((n.data as DeviceNodeData).device.primary_ip)
    if (!sub) continue
    counts.set(sub, (counts.get(sub) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([subnet, count]) => ({ subnet, count, color: subnetColor(subnet) }))
}

/** Computes a normalized [0..1] thermal stress score for Heatmap X-Ray mode. */
export function computeHeatScore(metrics: Record<string, number>, status: string): number {
  if (status === 'down') return 1
  if (status === 'unreachable') return 0.85
  let score = status === 'degraded' ? 0.65 : 0.1
  const cpu = metrics.cpu_percent
  if (typeof cpu === 'number' && Number.isFinite(cpu)) {
    score = Math.max(score, Math.min(1, cpu / 100))
  }
  const mem = metrics.mem_percent
  if (typeof mem === 'number' && Number.isFinite(mem)) {
    score = Math.max(score, Math.min(1, mem / 100))
  }
  const rtt = metrics.latency_ms
  if (typeof rtt === 'number' && Number.isFinite(rtt)) {
    score = Math.max(score, Math.min(1, rtt / 120))
  }
  return Math.round(score * 100) / 100
}

export function heatColor(score: number): string {
  if (score >= 0.8) return '#fa526c'
  if (score >= 0.55) return '#f29f4b'
  if (score >= 0.3) return '#f2d161'
  return '#46cfa4'
}

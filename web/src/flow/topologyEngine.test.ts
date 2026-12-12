import { describe, expect, it, vi } from 'vitest'
import type { Edge } from '@xyflow/react'
import type { Device } from '../api/types'
import type { DeviceNodeData, LinkEdgeData, MapNode } from './mapUtils'
import {
  buildClusteredGraph,
  computeBlastRadius,
  computeHeatScore,
  computeSpotlight,
  extractSubnets,
  subnetOfIP,
} from './topologyEngine'

function makeDevNode(id: string, name: string, status: Device['status'] = 'up', ip = '10.87.0.10', x = 0, y = 0): MapNode {
  const device: Device = {
    id: `dev-${id}`,
    tenant_id: 't1',
    site_id: 's1',
    name,
    hostname: name,
    vendor: name.includes('SW') ? 'MikroTik' : 'HP',
    model: '',
    os: '',
    primary_ip: ip,
    mac: '',
    status,
    security_status: 'clear',
    source: 'manual',
    approved: true,
    last_seen_at: null,
    created_at: '2026-12-12T00:00:00Z',
  }
  const data: DeviceNodeData = {
    element: {
      id,
      tenant_id: 't1',
      map_id: 'm1',
      device_id: device.id,
      kind: 'device',
      label: name,
      x,
      y,
      width: 144,
      height: 92,
      config: {},
      created_at: '2026-12-12T00:00:00Z',
      device,
    },
    device,
    metrics: {},
    security: { last_24h: 0, incidents: 0 },
    monitors: { total: 2, up: status === 'up' ? 2 : 1, down: status === 'down' ? 2 : 0 },
    mode: 'operation',
  }
  return { id, type: 'device', position: { x, y }, data, style: { width: 144, height: 92 } }
}

function makeEdge(id: string, source: string, target: string): Edge<LinkEdgeData> {
  return {
    id,
    source,
    target,
    type: 'link',
    data: {
      link: {
        id,
        tenant_id: 't1',
        map_id: 'm1',
        source_element_id: source,
        target_element_id: target,
        physical_link_id: null,
        source_interface_id: null,
        target_interface_id: null,
        source_handle: 'bottom',
        target_handle: 'top',
        label: '',
        created_at: '2026-12-12T00:00:00Z',
      },
      metrics: { rx_bps: 0, tx_bps: 0, utilization: 0, capacity_bps: 0, status: 'up', source: '' },
    },
  }
}

describe('topologyEngine', () => {
  it('auto-clusters leaf devices when a switch exceeds threshold while keeping problem nodes visible', () => {
    const nodes: MapNode[] = [
      makeDevNode('router', 'Mk Router', 'up', '10.87.0.1', 0, 0),
      makeDevNode('sw', 'SW-Core', 'up', '10.87.0.2', 0, 150),
    ]
    const edges: Edge<LinkEdgeData>[] = [makeEdge('e-r-sw', 'router', 'sw')]
    for (let i = 1; i <= 12; i++) {
      const status = i === 12 ? 'down' : 'up'
      nodes.push(makeDevNode(`leaf-${i}`, `Printer-${i}`, status, `10.87.0.${10 + i}`, i * 100, 300))
      edges.push(makeEdge(`e-${i}`, 'sw', `leaf-${i}`))
    }

    const res = buildClusteredGraph(nodes, edges, {
      threshold: 10,
      expandedParents: new Set(),
      collapsedParents: new Set(),
      keepProblemsOut: true,
      onExpand: vi.fn(),
      onToggleParent: vi.fn(),
      onSelectMember: vi.fn(),
    })

    // 11 healthy leaves compacted into 1 ClusterNode; leaf-12 (down) stays visible!
    expect(res.clusteredCounts.sw).toBe(11)
    expect(res.nodes.some((n) => n.id === 'cluster:sw')).toBe(true)
    expect(res.nodes.some((n) => n.id === 'leaf-12')).toBe(true)
    expect(res.nodes.some((n) => n.id === 'leaf-1')).toBe(false)
  })

  it('compacts and expands per-device branches (e.g. Proxmox host with VMs/LXCs) manually', () => {
    const pve = makeDevNode('pve1', 'Proxmox-01', 'up', '10.87.0.5', 0, 0)
    const vm1 = makeDevNode('vm1', 'vm-101-win', 'up', '10.87.0.51', -80, 140)
    const lxc1 = makeDevNode('lxc1', 'ct-201-dns', 'up', '10.87.0.52', 80, 140)
    ;(vm1.data as DeviceNodeData).device.parent_device_id = (pve.data as DeviceNodeData).device.id
    ;(lxc1.data as DeviceNodeData).device.parent_device_id = (pve.data as DeviceNodeData).device.id

    const nodes: MapNode[] = [pve, vm1, lxc1]
    const edges: Edge<LinkEdgeData>[] = [makeEdge('e1', 'pve1', 'vm1'), makeEdge('e2', 'pve1', 'lxc1')]

    const collapsed = buildClusteredGraph(nodes, edges, {
      threshold: 10,
      expandedParents: new Set(),
      collapsedParents: new Set(['pve1']),
      keepProblemsOut: true,
      onExpand: vi.fn(),
      onToggleParent: vi.fn(),
      onSelectMember: vi.fn(),
    })

    expect(collapsed.leafCounts.pve1).toBe(2)
    expect(collapsed.clusteredCounts.pve1).toBe(2)
    expect(collapsed.nodes.some((n) => n.id === 'cluster:pve1')).toBe(true)
    expect(collapsed.nodes.some((n) => n.id === 'vm1')).toBe(false)
    expect(collapsed.nodes.some((n) => n.id === 'lxc1')).toBe(false)

    const expanded = buildClusteredGraph(nodes, edges, {
      threshold: 10,
      expandedParents: new Set(['pve1']),
      collapsedParents: new Set(),
      keepProblemsOut: true,
      onExpand: vi.fn(),
      onToggleParent: vi.fn(),
      onSelectMember: vi.fn(),
    })
    expect(expanded.clusteredCounts.pve1).toBeUndefined()
    expect(expanded.nodes.some((n) => n.id === 'vm1')).toBe(true)
    expect(expanded.nodes.some((n) => n.id === 'lxc1')).toBe(true)
  })

  it('computes Blast Radius accurately when a distribution switch fails', () => {
    const nodes: MapNode[] = [
      makeDevNode('router', 'Mk Router', 'up', '10.87.0.1'),
      makeDevNode('sw1', 'SW-1', 'up', '10.87.0.2'),
      makeDevNode('sw2', 'SW-2', 'up', '10.87.0.3'),
      makeDevNode('pc1', 'PC-1', 'up', '10.87.0.11'),
      makeDevNode('pc2', 'PC-2', 'up', '10.87.0.12'),
    ]
    const edges = [
      makeEdge('e1', 'router', 'sw1'),
      makeEdge('e2', 'router', 'sw2'),
      makeEdge('e3', 'sw1', 'pc1'),
      makeEdge('e4', 'sw2', 'pc2'),
    ]
    const blast = computeBlastRadius(nodes, edges, 'sw1')
    expect(blast.impactedNodes.has('sw1')).toBe(true)
    expect(blast.impactedNodes.has('pc1')).toBe(true)
    expect(blast.impactedNodes.has('router')).toBe(false)
    expect(blast.impactedNodes.has('sw2')).toBe(false)
    expect(blast.impactedNodes.has('pc2')).toBe(false)
  })

  it('computes Topology Spotlight isolating upstream gateway path + downstream branch', () => {
    const nodes: MapNode[] = [
      makeDevNode('router', 'Mk Router', 'up', '10.87.0.1'),
      makeDevNode('sw1', 'SW-1', 'up', '10.87.0.2'),
      makeDevNode('sw2', 'SW-2', 'up', '10.87.0.3'),
      makeDevNode('pc1', 'PC-1', 'up', '10.87.0.11'),
      makeDevNode('pc2', 'PC-2', 'up', '10.87.0.12'),
    ]
    const edges = [
      makeEdge('e1', 'router', 'sw1'),
      makeEdge('e2', 'router', 'sw2'),
      makeEdge('e3', 'sw1', 'pc1'),
      makeEdge('e4', 'sw2', 'pc2'),
    ]
    const spot = computeSpotlight(nodes, edges, 'sw1')
    expect(spot.focusedNodes.has('router')).toBe(true)
    expect(spot.focusedNodes.has('sw1')).toBe(true)
    expect(spot.focusedNodes.has('pc1')).toBe(true)
    expect(spot.focusedNodes.has('sw2')).toBe(false)
    expect(spot.focusedNodes.has('pc2')).toBe(false)
  })

  it('extracts subnets and computes thermal heatmap score', () => {
    expect(subnetOfIP('10.87.0.154')).toBe('10.87.0.0/24')
    const subs = extractSubnets([
      makeDevNode('a', 'A', 'up', '10.87.0.1'),
      makeDevNode('b', 'B', 'up', '10.87.0.2'),
      makeDevNode('c', 'C', 'up', '192.168.10.5'),
    ])
    expect(subs).toHaveLength(2)
    expect(subs[0].subnet).toBe('10.87.0.0/24')
    expect(subs[0].count).toBe(2)
    expect(computeHeatScore({ cpu_percent: 90 }, 'up')).toBe(0.9)
    expect(computeHeatScore({}, 'down')).toBe(1)
  })
})

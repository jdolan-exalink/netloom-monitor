import { describe, expect, it } from 'vitest'
import type { Edge } from '@xyflow/react'
import type { Device, MapElement, MapView } from '../api/types'
import { buildMapExportSVG, computeAutoLayout, hasNodeOverlap, tracePathToGateway } from './autoLayout'
import { computeGroupHealth, isGroupNode, toFlowEdges, toFlowNodes, type LinkEdgeData } from './mapUtils'

function makeDevice(id: string, name: string, status: Device['status'], vendor = ''): Device {
  return {
    id,
    tenant_id: 't1',
    site_id: 's1',
    name,
    hostname: '',
    vendor,
    model: '',
    os: '',
    primary_ip: '10.0.0.1',
    mac: '',
    status,
    security_status: 'clear',
    source: 'dude',
    approved: true,
    last_seen_at: null,
    created_at: '2026-01-01T00:00:00Z',
  }
}

function makeView(): MapView {
  const elNet: MapElement = {
    id: 'e-net', tenant_id: 't1', map_id: 'm1', device_id: null, kind: 'network',
    label: 'Internet', x: 0, y: 0, width: 148, height: 68, config: { subnet: '0.0.0.0/0' }, created_at: '2026-01-01T00:00:00Z',
  }
  const elGroup: MapElement = {
    id: 'e-grp', tenant_id: 't1', map_id: 'm1', device_id: null, kind: 'group',
    label: 'Core', x: 10, y: 10, width: 300, height: 200, config: {}, created_at: '2026-01-01T00:00:00Z',
  }
  const elRtr: MapElement = {
    id: 'e-rtr', tenant_id: 't1', map_id: 'm1', device_id: 'd-rtr', kind: 'device',
    label: 'Mk Router', x: 100, y: 100, width: 132, height: 64, config: { group_id: 'e-grp' },
    created_at: '2026-01-01T00:00:00Z', device: makeDevice('d-rtr', 'Mk Router', 'up', 'MikroTik'),
  }
  const elSw: MapElement = {
    id: 'e-sw', tenant_id: 't1', map_id: 'm1', device_id: 'd-sw', kind: 'device',
    label: 'SW-Core', x: 200, y: 200, width: 132, height: 64, config: { group_id: 'e-grp' },
    created_at: '2026-01-01T00:00:00Z', device: makeDevice('d-sw', 'SW-Core', 'down', 'Cisco'),
  }
  const elPc: MapElement = {
    id: 'e-pc', tenant_id: 't1', map_id: 'm1', device_id: 'd-pc', kind: 'device',
    label: 'PC-01', x: 300, y: 300, width: 132, height: 64, config: {},
    created_at: '2026-01-01T00:00:00Z', device: makeDevice('d-pc', 'PC-01', 'unreachable', 'Dell'),
  }
  return {
    map: { id: 'm1', tenant_id: 't1', site_id: 's1', name: 'Local', parent_map_id: null, background: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    elements: [elNet, elGroup, elRtr, elSw, elPc],
    links: [
      { id: 'l1', tenant_id: 't1', map_id: 'm1', source_element_id: 'e-rtr', target_element_id: 'e-net', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'top', target_handle: 'bottom', label: 'WAN', created_at: '2026-01-01T00:00:00Z' },
      { id: 'l2', tenant_id: 't1', map_id: 'm1', source_element_id: 'e-rtr', target_element_id: 'e-sw', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: 'Trunk-1', created_at: '2026-01-01T00:00:00Z' },
      { id: 'l3', tenant_id: 't1', map_id: 'm1', source_element_id: 'e-rtr', target_element_id: 'e-sw', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: 'Trunk-2', created_at: '2026-01-01T00:00:00Z' },
      { id: 'l4', tenant_id: 't1', map_id: 'm1', source_element_id: 'e-sw', target_element_id: 'e-pc', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: 'Access', created_at: '2026-01-01T00:00:00Z' },
    ],
    child_maps: [],
  }
}

describe('P0/P2 NOC map engine', () => {
  it('recognizes group nodes rendered as decor and computes group health rollup', () => {
    const view = makeView()
    const nodes = toFlowNodes(view, 'edit')
    const grp = nodes.find((n) => n.id === 'e-grp')
    expect(grp?.type).toBe('decor')
    expect(isGroupNode(grp)).toBe(true)

    const health = computeGroupHealth(view.elements)
    expect(health['e-grp']).toMatchObject({ up: 1, down: 1 })
  })

  it('assigns parallel offsets to redundant links between the same nodes', () => {
    const edges = toFlowEdges(makeView())
    const trunk1 = edges.find((e) => e.id === 'l2')
    const trunk2 = edges.find((e) => e.id === 'l3')
    expect(trunk1?.data?.parallelCount).toBe(2)
    expect(trunk2?.data?.parallelCount).toBe(2)
    expect(trunk1?.data?.parallelIndex).not.toBe(trunk2?.data?.parallelIndex)
  })

  it('computes hierarchical, hierarchical-lr, deoverlap, radial, force and grid auto-layouts with zero overlaps', () => {
    const view = makeView()
    const nodes = toFlowNodes(view, 'edit')
    const edges: Edge<LinkEdgeData>[] = toFlowEdges(view)
    for (const kind of ['hierarchical', 'hierarchical-lr', 'deoverlap', 'radial', 'force', 'grid'] as const) {
      const moved = computeAutoLayout(nodes, edges, kind)
      expect(moved).toHaveLength(4) // 3 devices + 1 network cloud (excludes group)
      for (const p of moved) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
      }
      expect(hasNodeOverlap(nodes, moved)).toBe(false)
    }

    // Strict top-down hierarchy: Internet < Router < Switch < PC
    const h = computeAutoLayout(nodes, edges, 'hierarchical')
    const byId = new Map(h.map((p) => [p.id, p]))
    expect(byId.get('e-net')!.y).toBeLessThan(byId.get('e-rtr')!.y)
    expect(byId.get('e-rtr')!.y).toBeLessThan(byId.get('e-sw')!.y)
    expect(byId.get('e-sw')!.y).toBeLessThan(byId.get('e-pc')!.y)

    // Strict left-right hierarchy in horizontal mode
    const lr = computeAutoLayout(nodes, edges, 'hierarchical-lr')
    const byIdLR = new Map(lr.map((p) => [p.id, p]))
    expect(byIdLR.get('e-net')!.x).toBeLessThan(byIdLR.get('e-rtr')!.x)
    expect(byIdLR.get('e-rtr')!.x).toBeLessThan(byIdLR.get('e-sw')!.x)
    expect(byIdLR.get('e-sw')!.x).toBeLessThan(byIdLR.get('e-pc')!.x)
  })

  it('prevents icon overlap on dense 24-node topologies with Proxmox guests and disconnected nodes', () => {
    const elements: MapElement[] = [
      { id: 'net', tenant_id: 't1', map_id: 'm1', device_id: null, kind: 'network', label: 'WAN', x: 0, y: 0, width: 150, height: 86, config: {}, created_at: '' },
      { id: 'rtr', tenant_id: 't1', map_id: 'm1', device_id: 'd-rtr', kind: 'device', label: 'Mk Router', x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: makeDevice('d-rtr', 'Mk Router', 'up', 'MikroTik') },
      { id: 'sw1', tenant_id: 't1', map_id: 'm1', device_id: 'd-sw1', kind: 'device', label: 'SW-1', x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: makeDevice('d-sw1', 'SW-1', 'up', 'Cisco') },
      { id: 'pve', tenant_id: 't1', map_id: 'm1', device_id: 'd-pve', kind: 'device', label: 'Proxmox-01', x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: makeDevice('d-pve', 'Proxmox-01', 'up', 'Proxmox') },
    ]
    const links: MapView['links'] = [
      { id: 'l-wan', tenant_id: 't1', map_id: 'm1', source_element_id: 'net', target_element_id: 'rtr', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: '', created_at: '' },
      { id: 'l-sw', tenant_id: 't1', map_id: 'm1', source_element_id: 'rtr', target_element_id: 'sw1', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: '', created_at: '' },
      { id: 'l-pve', tenant_id: 't1', map_id: 'm1', source_element_id: 'sw1', target_element_id: 'pve', physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: '', created_at: '' },
    ]
    // 10 PCs stacked on (0,0) attached to sw1
    for (let i = 1; i <= 10; i++) {
      elements.push({
        id: `pc-${i}`, tenant_id: 't1', map_id: 'm1', device_id: `d-pc-${i}`, kind: 'device', label: `PC-${i}`,
        x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: makeDevice(`d-pc-${i}`, `PC-${i}`, 'up', 'Dell'),
      })
      links.push({
        id: `l-pc-${i}`, tenant_id: 't1', map_id: 'm1', source_element_id: 'sw1', target_element_id: `pc-${i}`,
        physical_link_id: null, source_interface_id: null, target_interface_id: null, source_handle: 'bottom', target_handle: 'top', label: '', created_at: '',
      })
    }
    // 6 VMs linked only via parent_device_id to Proxmox
    for (let i = 1; i <= 6; i++) {
      const vm = makeDevice(`d-vm-${i}`, `vm-10${i}`, 'up', 'Proxmox')
      vm.parent_device_id = 'd-pve'
      elements.push({
        id: `vm-${i}`, tenant_id: 't1', map_id: 'm1', device_id: vm.id, kind: 'device', label: vm.name,
        x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: vm,
      })
    }
    // 4 disconnected printers
    for (let i = 1; i <= 4; i++) {
      elements.push({
        id: `prn-${i}`, tenant_id: 't1', map_id: 'm1', device_id: `d-prn-${i}`, kind: 'device', label: `HP-${i}`,
        x: 0, y: 0, width: 144, height: 92, config: {}, created_at: '', device: makeDevice(`d-prn-${i}`, `HP-${i}`, 'up', 'HP'),
      })
    }

    const view: MapView = {
      map: { id: 'm1', tenant_id: 't1', site_id: 's1', name: 'Dense', parent_map_id: null, background: {}, created_at: '', updated_at: '' },
      elements,
      links,
      child_maps: [],
    }
    const nodes = toFlowNodes(view, 'operation')
    const edges = toFlowEdges(view)

    for (const kind of ['hierarchical', 'hierarchical-lr', 'star', 'subnets', 'ring', 'deoverlap', 'radial', 'force', 'grid'] as const) {
      const pos = computeAutoLayout(nodes, edges, kind)
      expect(pos).toHaveLength(24)
      expect(hasNodeOverlap(nodes, pos)).toBe(false)
    }

    // Verify disconnected printers sit below the WAN/Router core row, and VMs sit below Proxmox
    const h = new Map(computeAutoLayout(nodes, edges, 'hierarchical').map((p) => [p.id, p]))
    expect(h.get('pve')!.y).toBeLessThan(h.get('vm-1')!.y)
    expect(h.get('net')!.y).toBeLessThan(h.get('prn-1')!.y)
    expect(h.get('rtr')!.y).toBeLessThan(h.get('prn-1')!.y)
  })

  it('traces shortest path from leaf device to nearest router/gateway', () => {
    const view = makeView()
    const nodes = toFlowNodes(view, 'operation')
    const edges = toFlowEdges(view)
    const traced = tracePathToGateway(nodes, edges, 'e-pc')
    expect(traced.nodeIds.has('e-pc')).toBe(true)
    expect(traced.nodeIds.has('e-sw')).toBe(true)
    expect(traced.nodeIds.has('e-rtr')).toBe(true)
    expect(traced.edgeIds.has('l4')).toBe(true)
  })

  it('exports standalone SVG containing devices and network clouds', () => {
    const view = makeView()
    const svg = buildMapExportSVG(toFlowNodes(view, 'operation'), toFlowEdges(view), 'Local')
    expect(svg).toContain('<svg')
    expect(svg).toContain('Mk Router')
    expect(svg).toContain('Internet')
  })
})

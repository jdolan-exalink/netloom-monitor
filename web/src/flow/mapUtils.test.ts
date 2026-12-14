import { describe, expect, it } from 'vitest'
import type { Device, MapElement, MapView } from '../api/types'
import {
  alignPositions,
  applyDeviceStatus,
  applyMetricMessage,
  applySecurityBatch,
  computeEdgeLabelPositions,
  computeOptimalHandles,
  linkUtilization,
  normalizeLineAngle,
  sampleSvgPathAtT,
  toFlowEdges,
  toFlowNodes,
  validateConnection,
} from './mapUtils'

const device: Device = {
  id: 'device-1',
  tenant_id: 'tenant-1',
  site_id: 'site-1',
  name: 'Router',
  hostname: 'r1',
  vendor: 'MikroTik',
  model: 'CCR',
  os: 'RouterOS',
  primary_ip: '192.0.2.1',
  mac: '',
  status: 'up',
  security_status: 'clear',
  source: 'manual',
  approved: true,
  last_seen_at: null,
  created_at: '2026-12-09T00:00:00Z',
}

function element(overrides: Partial<MapElement>): MapElement {
  return {
    id: 'element-1',
    tenant_id: 'tenant-1',
    map_id: 'map-1',
    device_id: device.id,
    kind: 'device',
    label: '',
    x: 10,
    y: 20,
    width: 180,
    height: 80,
    config: {},
    created_at: '2026-12-09T00:00:00Z',
    device,
    metrics: { cpu_percent: 10 },
    security: { last_24h: 0, incidents: 0 },
    ...overrides,
  }
}

function view(): MapView {
  return {
    map: {
      id: 'map-1',
      tenant_id: 'tenant-1',
      site_id: 'site-1',
      name: 'Map',
      parent_map_id: null,
      background: { variant: 'dots' },
      created_at: '2026-12-09T00:00:00Z',
      updated_at: '2026-12-09T00:00:00Z',
    },
    elements: [
      element({ id: 'el-1' }),
      element({ id: 'el-2', device_id: 'device-2', device: { ...device, id: 'device-2', name: 'Switch' }, x: 300 }),
      element({ id: 'el-portal', kind: 'portal', device_id: null, device: undefined, config: { target_map_id: 'map-2' } }),
    ],
    links: [
      {
        id: 'link-1',
        tenant_id: 'tenant-1',
        map_id: 'map-1',
        source_element_id: 'el-1',
        target_element_id: 'el-2',
        physical_link_id: 'phys-1',
        source_interface_id: 'if-1',
        target_interface_id: 'if-2',
        source_handle: 'right',
        target_handle: 'left',
        label: 'LAN',
        created_at: '2026-12-09T00:00:00Z',
        metrics: { rx_bps: 1000, tx_bps: 500, utilization: 10, capacity_bps: 1_000_000, status: 'up', source: 'simulated' },
      },
    ],
    child_maps: [],
  }
}

describe('map utilities', () => {
  it('builds nodes and edges from a map view', () => {
    const nodes = toFlowNodes(view(), 'edit')
    const edges = toFlowEdges(view())
    expect(nodes).toHaveLength(3)
    expect(nodes[0].type).toBe('device')
    expect(nodes[2].type).toBe('portal')
    expect(edges).toHaveLength(1)
    expect(edges[0].source).toBe('el-1')
    expect(edges[0].targetHandle).toBe('left')
  })

  it('updates device metrics and link metrics from a realtime sample', () => {
    const nodes = toFlowNodes(view(), 'edit')
    const edges = toFlowEdges(view())
    const result = applyMetricMessage(nodes, edges, {
      device_id: 'device-1',
      metric: 'cpu_percent',
      value: 77,
      unit: 'percent',
      source: 'simulated',
    })
    const updated = result.nodes[0].data as { metrics: Record<string, number>; metricsSource?: string }
    expect(updated.metrics.cpu_percent).toBe(77)
    expect(updated.metricsSource).toBe('simulated')

    const link = applyMetricMessage(nodes, edges, {
      device_id: 'device-1',
      interface_id: 'if-1',
      metric: 'rx_bps',
      value: 42_000,
      unit: 'bps',
      source: 'simulated',
    })
    const edgeData = link.edges[0].data
    expect(edgeData?.metrics.rx_bps).toBe(42_000)
    expect(edgeData?.metrics.status).toBe('up')
  })

  it('updates status and security counters', () => {
    const nodes = toFlowNodes(view(), 'operation')
    const down = applyDeviceStatus(nodes, { device_id: 'device-1', status: 'down' })
    expect((down[0].data as { device: Device }).device.status).toBe('down')
    const secured = applySecurityBatch(down, 'device-1', 3)
    expect((secured[0].data as { security: { last_24h: number } }).security.last_24h).toBe(3)
  })

  it('rejects invalid connections', () => {
    const nodes = toFlowNodes(view(), 'edit')
    expect(validateConnection(nodes[0], nodes[1])).toBeNull()
    expect(validateConnection(nodes[0], nodes[0])).toContain('consigo mismo')
    expect(validateConnection(nodes[0], nodes[2])).toContain('Solo se pueden conectar')
  })

  it('aligns selected nodes', () => {
    const nodes = toFlowNodes(view(), 'edit')
    const positions = alignPositions(nodes, new Set(['el-1', 'el-2']), 'left')
    expect(positions).toHaveLength(2)
    expect(positions[0].x).toBe(10)
    expect(positions[1].x).toBe(10)
  })

  it('computes utilization from capacity when needed', () => {
    expect(linkUtilization({ rx_bps: 500, tx_bps: 100, utilization: 0, capacity_bps: 1000, status: 'up', source: '' })).toBe(50)
  })

  it('normalizes link angles to stay readable right-side up', () => {
    expect(normalizeLineAngle(180)).toBe(0)
    expect(normalizeLineAngle(135)).toBe(-45)
    expect(normalizeLineAngle(-135)).toBe(45)
    expect(normalizeLineAngle(1.5)).toBe(0)
    expect(normalizeLineAngle(89)).toBe(90)
  })

  it('samples polyline and smoothstep paths with tangent angle', () => {
    const sample = sampleSvgPathAtT('M 0 0 L 100 0 L 100 100', 0.75)
    expect(sample).not.toBeNull()
    expect(sample!.x).toBeCloseTo(100, 1)
    expect(sample!.y).toBeCloseTo(50, 1)
    expect(sample!.angle).toBe(90)

    // Tiny vertical step jog in the middle of a long horizontal line must stay horizontal (0°).
    const jog = sampleSvgPathAtT('M 0 100 L 250 100 L 250 104 L 500 104', 0.5)
    expect(jog).not.toBeNull()
    expect(jog!.angle).toBe(0)
  })

  it('staggers labelT on converging edges so bandwidth gauges do not stack', () => {
    const base = view()
    base.elements = [
      element({ id: 'hub', x: 0, y: 0 }),
      element({ id: 'n1', device_id: 'd2', device: { ...device, id: 'd2', name: 'N1' }, x: 300, y: 0 }),
      element({ id: 'n2', device_id: 'd3', device: { ...device, id: 'd3', name: 'N2' }, x: 300, y: 20 }),
    ]
    base.links = [
      { ...base.links[0], id: 'l1', source_element_id: 'hub', target_element_id: 'n1' },
      { ...base.links[0], id: 'l2', source_element_id: 'hub', target_element_id: 'n2' },
    ]
    const nodes = toFlowNodes(base, 'operation')
    const edges = toFlowEdges(base)
    const ts = computeEdgeLabelPositions(nodes, edges)
    expect(ts.l1).toBe(0.5)
    expect(ts.l2).not.toBe(0.5)
  })

  it('anchors fan-out leaf links near each leaf device instead of crowding the switch bus', () => {
    const base = view()
    base.elements = [
      element({ id: 'sw', x: 500, y: 120 }),
      element({ id: 'ap1', device_id: 'd2', device: { ...device, id: 'd2', name: 'AP1' }, x: 0, y: 0 }),
      element({ id: 'ap2', device_id: 'd3', device: { ...device, id: 'd3', name: 'AP2' }, x: 0, y: 90 }),
      element({ id: 'ap3', device_id: 'd4', device: { ...device, id: 'd4', name: 'AP3' }, x: 0, y: 180 }),
      element({ id: 'ap4', device_id: 'd5', device: { ...device, id: 'd5', name: 'AP4' }, x: 0, y: 270 }),
    ]
    base.links = [
      { ...base.links[0], id: 'l1', source_element_id: 'sw', target_element_id: 'ap1' },
      { ...base.links[0], id: 'l2', source_element_id: 'sw', target_element_id: 'ap2' },
      { ...base.links[0], id: 'l3', source_element_id: 'sw', target_element_id: 'ap3' },
      { ...base.links[0], id: 'l4', source_element_id: 'sw', target_element_id: 'ap4' },
    ]
    const nodes = toFlowNodes(base, 'operation')
    const edges = toFlowEdges(base)
    const ts = computeEdgeLabelPositions(nodes, edges)
    // Target is each leaf AP while source is the hub switch -> anchors should sit near the target (>= 0.65).
    expect(ts.l1).toBeGreaterThanOrEqual(0.65)
    expect(ts.l2).toBeGreaterThanOrEqual(0.65)
    expect(ts.l3).toBeGreaterThanOrEqual(0.65)
    expect(ts.l4).toBeGreaterThanOrEqual(0.65)
  })

  it('auto-orients 4-way connectors to the facing side of neighboring devices', () => {
    const mk = (x: number, y: number) => ({ position: { x, y }, style: { width: 132, height: 64 } })
    expect(computeOptimalHandles(mk(0, 0), mk(300, 10))).toEqual({ sourceHandle: 'right', targetHandle: 'left' })
    expect(computeOptimalHandles(mk(300, 0), mk(0, -10))).toEqual({ sourceHandle: 'left', targetHandle: 'right' })
    expect(computeOptimalHandles(mk(200, 0), mk(210, 180))).toEqual({ sourceHandle: 'bottom', targetHandle: 'top' })
    expect(computeOptimalHandles(mk(200, 180), mk(190, 0))).toEqual({ sourceHandle: 'top', targetHandle: 'bottom' })
    // Wide-card fan-out in a row below still stays bottom→top rather than side-exiting.
    expect(computeOptimalHandles(mk(500, 200), mk(160, 380))).toEqual({ sourceHandle: 'bottom', targetHandle: 'top' })
  })
})

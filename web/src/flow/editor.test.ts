import { describe, expect, it } from 'vitest'
import type { MapElement, MapLink } from '../api/types'
import {
  boundsOf,
  copySelection,
  defaultElementRequest,
  distributePositions,
  groupMemberMoves,
  memberElementIds,
  planPaste,
  rewriteGroupIds,
  safeImageSrc,
  svgDataUrl,
  toFlowNodes,
  type MapNode,
} from './mapUtils'

function element(overrides: Partial<MapElement>): MapElement {
  return {
    id: 'el-1',
    tenant_id: 'tenant-1',
    map_id: 'map-1',
    device_id: null,
    kind: 'note',
    label: 'Nota',
    x: 0,
    y: 0,
    width: 180,
    height: 80,
    config: {},
    created_at: '2026-12-09T00:00:00Z',
    ...overrides,
  }
}

function link(overrides: Partial<MapLink>): MapLink {
  return {
    id: 'link-1',
    tenant_id: 'tenant-1',
    map_id: 'map-1',
    source_element_id: 'a',
    target_element_id: 'b',
    physical_link_id: null,
    source_interface_id: null,
    target_interface_id: null,
    source_handle: 'right',
    target_handle: 'left',
    label: 'LAN',
    created_at: '2026-12-09T00:00:00Z',
    ...overrides,
  }
}

function node(id: string, x: number, y: number, extra: Partial<MapElement> = {}): MapNode {
  const item = element({ id, x, y, ...extra })
  return {
    id,
    type: 'note',
    position: { x, y },
    style: { width: item.width, height: item.height },
    data: { element: item },
  } as MapNode
}

describe('distributePositions', () => {
  const nodes = [node('a', 0, 0), node('b', 100, 40), node('c', 500, 80)]

  it('needs at least three selected nodes', () => {
    expect(distributePositions(nodes, new Set(['a', 'b']), 'horizontal')).toEqual([])
  })

  it('spreads horizontally with equal gaps and keeps the outer nodes', () => {
    const positions = distributePositions(nodes, new Set(['a', 'b', 'c']), 'horizontal')
    expect(positions).toHaveLength(3)
    const byId = new Map(positions.map((item) => [item.id, item]))
    expect(byId.get('a')?.x).toBe(0)
    expect(byId.get('c')?.x).toBe(500)
    // span 680, widths 540, two gaps of 70 → b at 250
    expect(byId.get('b')?.x).toBe(250)
    expect(byId.get('b')?.y).toBe(40)
  })

  it('spreads vertically', () => {
    const positions = distributePositions(nodes, new Set(['a', 'b', 'c']), 'vertical')
    const byId = new Map(positions.map((item) => [item.id, item]))
    expect(byId.get('a')?.y).toBe(0)
    expect(byId.get('c')?.y).toBe(80)
    // span 160, heights 240 → gaps are negative: positions stay monotonic
    expect(byId.get('b')?.y).toBeGreaterThan(0)
    expect(byId.get('b')?.y).toBeLessThan(80)
    expect(byId.get('b')?.x).toBe(100)
  })
})

describe('copy and paste', () => {
  const elements = [
    element({ id: 'a', kind: 'device', device_id: 'device-1' }),
    element({ id: 'b', kind: 'device', device_id: 'device-2' }),
    element({ id: 'c', kind: 'text', label: 'Texto' }),
    element({ id: 'g', kind: 'group', label: 'Grupo' }),
  ]
  const links = [
    link({ id: 'l1', source_element_id: 'a', target_element_id: 'b' }),
    link({ id: 'l2', source_element_id: 'a', target_element_id: 'c' }),
  ]

  it('copies only the links with both ends selected', () => {
    const payload = copySelection(elements, links, new Set(['a', 'b']))
    expect(payload?.elements.map((item) => item.id)).toEqual(['a', 'b'])
    expect(payload?.links.map((item) => item.id)).toEqual(['l1'])
    expect(copySelection(elements, links, new Set())).toBeNull()
  })

  it('offsets pasted elements and keeps group members linked to their group', () => {
    const payload = copySelection(elements, links, new Set(['a', 'b', 'c', 'g']))
    const plan = planPaste(payload!, { x: 40, y: 20 }, new Map())
    expect(plan.elements).toHaveLength(4)
    // Groups are created first so members can be remapped to the new id.
    expect(plan.elements[0].kind).toBe('group')
    expect(plan.elements.find((item) => item.key === 'c')?.x).toBe(40)
    expect(plan.elements.find((item) => item.key === 'c')?.y).toBe(20)
    expect(plan.links).toHaveLength(2)
    expect(plan.links.map((item) => item.source_key)).toEqual(['a', 'a'])
  })

  it('reuses the element already on the map for duplicate devices', () => {
    const payload = copySelection(elements, links, new Set(['a', 'b']))
    const plan = planPaste(payload!, { x: 10, y: 10 }, new Map([['device-1', 'existing-a']]))
    expect(plan.elements.map((item) => item.key)).toEqual(['b'])
    expect(plan.preexisting).toEqual([{ key: 'a', element_id: 'existing-a' }])
    // The link survives because both ends resolve: b is created, a already exists.
    expect(plan.links).toHaveLength(1)
    expect(plan.links[0].source_key).toBe('existing-a')
    expect(plan.links[0].target_key).toBe('b')
  })

  it('rewrites group ids only for groups that were copied', () => {
    expect(rewriteGroupIds({ group_id: 'g' }, { g: 'new-g' })).toEqual({ group_id: 'new-g' })
    expect(rewriteGroupIds({ group_id: 'other' }, { g: 'new-g' })).toEqual({ group_id: 'other' })
    expect(rewriteGroupIds({ text: 'x' }, {})).toEqual({ text: 'x' })
  })
})

describe('groups', () => {
  const nodes = [
    node('g', 0, 0, { kind: 'group', width: 400, height: 300 }),
    node('m1', 20, 20, { config: { group_id: 'g' } }),
    node('m2', 200, 40, { config: { group_id: 'g' } }),
    node('free', 900, 900),
  ]

  it('computes selection bounds', () => {
    const bounds = boundsOf(nodes, new Set(['m1', 'm2']))
    expect(bounds).toEqual({ x: 20, y: 20, width: 360, height: 100 })
    expect(boundsOf(nodes, new Set())).toBeNull()
  })

  it('moves only the members of the dragged group', () => {
    const moves = groupMemberMoves(nodes, 'g', 15, -5)
    expect(moves).toEqual([
      { id: 'm1', x: 35, y: 15 },
      { id: 'm2', x: 215, y: 35 },
    ])
    expect(groupMemberMoves(nodes, 'g', 0, 0)).toEqual([])
    expect(memberElementIds(
      [
        element({ id: 'm1', config: { group_id: 'g' } }),
        element({ id: 'm2' }),
      ],
      'g',
    )).toEqual(['m1'])
  })
})

describe('image safety', () => {
  it('accepts http(s) and base64 image data URLs', () => {
    expect(safeImageSrc('https://example.com/map.png')).toBe('https://example.com/map.png')
    expect(safeImageSrc('http://example.com/a.svg')).toBe('http://example.com/a.svg')
    expect(safeImageSrc('data:image/png;base64,iVBORw0KGgo=')).toMatch(/^data:image\/png/)
    expect(safeImageSrc('  https://example.com/x  ')).toBe('https://example.com/x')
  })

  it('rejects anything that could execute or leak', () => {
    expect(safeImageSrc('javascript:alert(1)')).toBeNull()
    expect(safeImageSrc('data:text/html;base64,PHNjcmlwdD4=')).toBeNull()
    expect(safeImageSrc('//evil.example/x.png')).toBeNull()
    expect(safeImageSrc('file:///etc/passwd')).toBeNull()
    expect(safeImageSrc('')).toBeNull()
    expect(safeImageSrc(null)).toBeNull()
  })

  it('accepts plain SVG and rejects active content', () => {
    const ok = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>')
    expect(ok?.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(svgDataUrl('<svg onload="alert(1)"></svg>')).toBeNull()
    expect(svgDataUrl('<svg><script>alert(1)</script></svg>')).toBeNull()
    expect(svgDataUrl('<svg><foreignObject><body/></foreignObject></svg>')).toBeNull()
    expect(svgDataUrl('<div>not svg</div>')).toBeNull()
    expect(svgDataUrl('<svg><rect/></svg')).toBeNull()
  })
})

describe('decorative elements', () => {
  it('creates one request per kind with sane defaults', () => {
    for (const kind of ['text', 'shape', 'image', 'group'] as const) {
      const body = defaultElementRequest(kind, { x: 10, y: 20 })
      expect(body.kind).toBe(kind)
      expect(body.x).toBe(10)
      expect(body.y).toBe(20)
      expect(Number(body.width)).toBeGreaterThan(0)
      expect(Number(body.height)).toBeGreaterThan(0)
      expect(body.config).toBeTypeOf('object')
    }
  })

  it('renders decor nodes behind groups and keeps device nodes intact', () => {
    const view = {
      map: {
        id: 'map-1',
        tenant_id: 'tenant-1',
        site_id: null,
        name: 'Map',
        parent_map_id: null,
        background: { variant: 'dots' },
        created_at: '2026-12-09T00:00:00Z',
        updated_at: '2026-12-09T00:00:00Z',
      },
      elements: [
        element({ id: 'g', kind: 'group' }),
        element({ id: 't', kind: 'text' }),
        element({ id: 'n', kind: 'note' }),
      ],
      links: [],
      child_maps: [],
    }
    const nodes = toFlowNodes(view, 'edit')
    expect(nodes.map((item) => item.type)).toEqual(['decor', 'decor', 'note'])
    expect(nodes[0].zIndex).toBe(-1)
    expect(nodes[1].zIndex).toBeUndefined()
  })
})

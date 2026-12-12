import type { Edge, Node } from '@xyflow/react'
import type { Device, LinkMetrics, MapElement, MapElementMonitors, MapHealth, MapLink, MapPreview, MapView } from '../api/types'
import type { ClusterNodeData } from './topologyEngine'
import { tr } from '../i18n/registry'

export type MapMode = 'edit' | 'operation'
export type CardDensity = 'dude' | 'compact' | 'standard' | 'detailed'

export interface MapLayers {
  traffic: boolean
  latency: boolean
  services: boolean
  problemsOnly: boolean
  groups: boolean
  labels: boolean
}

export const DEFAULT_MAP_LAYERS: MapLayers = {
  traffic: true,
  latency: true,
  services: true,
  problemsOnly: false,
  groups: true,
  labels: true,
}

/** Element kinds rendered by the decorative node (PRD §4.1). */
export type DecorKind = 'text' | 'shape' | 'image' | 'group'
/** Every non-device element kind creatable from the editor toolbar. */
export type AddableElementKind = DecorKind | 'note' | 'portal' | 'network'

export interface DeviceNodeData extends Record<string, unknown> {
  element: MapElement
  device: Device
  metrics: Record<string, number>
  metricsSource?: string
  security: { last_24h: number; incidents: number }
  monitors?: MapElementMonitors
  mode: MapMode
  density?: CardDensity
  dimmed?: boolean
  highlighted?: boolean
  showServices?: boolean
  showLatency?: boolean
  /** UniFi-style branch collapse pill metadata. */
  leafCount?: number
  clusteredCount?: number
  onToggleCluster?: (parentId: string) => void
  /** X-Ray overlay (subnet color or heatmap color) & Blast Radius highlighting. */
  xrayColor?: string
  xrayBadge?: string
  blastImpacted?: boolean
  blastOrigin?: boolean
}

export interface PortalNodeData extends Record<string, unknown> {
  element: MapElement
  mode: MapMode
  health?: MapHealth
  preview?: MapPreview
}

export interface NoteNodeData extends Record<string, unknown> {
  element: MapElement
  mode?: MapMode
}

export interface NetworkNodeData extends Record<string, unknown> {
  element: MapElement
  mode: MapMode
}

export interface DecorNodeData extends Record<string, unknown> {
  element: MapElement
  mode: MapMode
  groupHealth?: MapHealth
  collapsed?: boolean
  onToggleCollapse?: (groupId: string) => void
}

export interface LinkEdgeData extends Record<string, unknown> {
  link: MapLink
  metrics: LinkMetrics
  parallelIndex?: number
  parallelCount?: number
  showTraffic?: boolean
  showLabel?: boolean
  highlighted?: boolean
  /** Fraction along the edge [0.22..0.78] chosen to avoid colliding with sibling labels. */
  labelT?: number
  /** Map-level routing style used when the individual link has no explicit override. */
  defaultRouting?: 'bezier' | 'smoothstep' | 'straight'
  showPorts?: boolean
  blastImpacted?: boolean
  dimmed?: boolean
  sourceName?: string
  targetName?: string
  onLabelHover?: (edgeId: string | null, coords?: { x: number; y: number }) => void
}

export type MapNode = Node<
  DeviceNodeData | PortalNodeData | NoteNodeData | NetworkNodeData | DecorNodeData | ClusterNodeData
>

const DECOR_KINDS: ReadonlySet<string> = new Set(['text', 'shape', 'image', 'group'])

export function isDecorKind(kind: string): kind is DecorKind {
  return DECOR_KINDS.has(kind)
}

/** True when a React Flow node represents a soft group container. */
export function isGroupNode(node: Pick<Node, 'type' | 'data'> | undefined | null): boolean {
  if (!node) return false
  const element = (node.data as { element?: MapElement } | undefined)?.element
  return element?.kind === 'group' || node.type === 'group'
}

export function computeGroupHealth(elements: MapElement[]): Record<string, MapHealth> {
  const out: Record<string, MapHealth> = {}
  for (const el of elements) {
    if (el.kind === 'group') {
      out[el.id] = { up: 0, down: 0, degraded: 0, maintenance: 0, unreachable: 0, unknown: 0 }
    }
  }
  for (const el of elements) {
    if (el.kind !== 'device' || !el.device) continue
    const gid = el.config?.group_id
    if (typeof gid !== 'string' || !out[gid]) continue
    const h = out[gid]
    switch (el.device.status) {
      case 'up':
        h.up++
        break
      case 'down':
        h.down++
        break
      case 'degraded':
        h.degraded++
        break
      case 'maintenance':
        h.maintenance++
        break
      case 'unreachable':
        h.unreachable++
        break
      default:
        h.unknown++
        break
    }
  }
  return out
}

export function toFlowNodes(view: MapView, mode: MapMode, density: CardDensity = 'compact'): MapNode[] {
  const groupHealth = computeGroupHealth(view.elements)
  return view.elements.map((element) => {
    const style = { width: element.width, height: element.height }
    if (element.kind === 'device' && element.device) {
      const data: DeviceNodeData = {
        element,
        device: element.device,
        metrics: element.metrics ?? {},
        metricsSource: undefined,
        security: element.security ?? { last_24h: 0, incidents: 0 },
        monitors: element.monitors,
        mode,
        density,
      }
      return { id: element.id, type: 'device', position: { x: element.x, y: element.y }, data, style }
    }
    if (element.kind === 'portal') {
      const data: PortalNodeData = {
        element,
        mode,
        health: element.portal_health,
        preview: element.portal_preview,
      }
      return {
        id: element.id,
        type: 'portal',
        position: { x: element.x, y: element.y },
        data,
        style: { width: Math.max(176, element.width), height: Math.max(114, element.height) },
      }
    }
    if (element.kind === 'network') {
      const data: NetworkNodeData = { element, mode }
      return { id: element.id, type: 'network', position: { x: element.x, y: element.y }, data, style }
    }
    if (isDecorKind(element.kind)) {
      const data: DecorNodeData = {
        element,
        mode,
        groupHealth: element.kind === 'group' ? groupHealth[element.id] : undefined,
      }
      const node: MapNode = {
        id: element.id,
        type: 'decor',
        position: { x: element.x, y: element.y },
        data,
        style,
      }
      // Groups sit behind every other element so devices stay readable.
      if (element.kind === 'group') node.zIndex = -1
      return node
    }
    const data: NoteNodeData = { element, mode }
    return { id: element.id, type: 'note', position: { x: element.x, y: element.y }, data, style }
  })
}

export function toFlowEdges(view: MapView): Edge<LinkEdgeData>[] {
  // Group parallel links between the same unordered pair of elements so each
  // gets a distinct curve offset instead of overlapping identically.
  const pairBuckets = new Map<string, string[]>()
  for (const link of view.links) {
    const [a, b] =
      link.source_element_id < link.target_element_id
        ? [link.source_element_id, link.target_element_id]
        : [link.target_element_id, link.source_element_id]
    const key = `${a}|${b}`
    const list = pairBuckets.get(key) ?? []
    list.push(link.id)
    pairBuckets.set(key, list)
  }

  return view.links.map((link) => {
    const [a, b] =
      link.source_element_id < link.target_element_id
        ? [link.source_element_id, link.target_element_id]
        : [link.target_element_id, link.source_element_id]
    const bucket = pairBuckets.get(`${a}|${b}`) ?? [link.id]
    const parallelIndex = bucket.indexOf(link.id)
    const parallelCount = bucket.length
    return {
      id: link.id,
      source: link.source_element_id,
      target: link.target_element_id,
      sourceHandle: link.source_handle || undefined,
      targetHandle: link.target_handle || undefined,
      type: 'link',
      data: {
        link,
        metrics: link.metrics ?? defaultMetrics(),
        parallelIndex,
        parallelCount,
      },
    }
  })
}

export function defaultMetrics(): LinkMetrics {
  return {
    rx_bps: 0,
    tx_bps: 0,
    utilization: 0,
    capacity_bps: 0,
    status: 'unknown',
    source: '',
  }
}

/** Keeps rotated inline link labels right-side up in (-90°, 90°]. */
export function normalizeLineAngle(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180
  if (a > 90) a -= 180
  else if (a <= -90) a += 180
  // Snap nearly horizontal/vertical segments cleanly for crisp typography.
  if (Math.abs(a) < 3) return 0
  if (Math.abs(Math.abs(a) - 90) < 3) return a < 0 ? -90 : 90
  return Math.round(a * 10) / 10
}

export interface PathSample {
  x: number
  y: number
  angle: number
  length: number
}

/**
 * Samples an SVG path built with M, L, Q (such as React Flow smoothstep,
 * straight, or quadratic parallel links) at fraction t ∈ [0,1] of total arc
 * length, returning the exact point and normalized tangent angle.
 */
export function sampleSvgPathAtT(d: string, t: number): PathSample | null {
  const tokens = d.match(/[MLQCmlqc]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi)
  if (!tokens || tokens.length < 3) return null

  const pts: Array<{ x: number; y: number }> = []
  let i = 0
  let cmd = ''
  let cx = 0
  let cy = 0

  const nextNum = () => {
    const v = Number(tokens[i++])
    return Number.isFinite(v) ? v : 0
  }

  while (i < tokens.length) {
    const tok = tokens[i]
    if (/^[MLQCmlqc]$/.test(tok)) {
      cmd = tok
      i++
    }
    if (cmd === 'M' || cmd === 'L') {
      cx = nextNum()
      cy = nextNum()
      pts.push({ x: cx, y: cy })
      if (cmd === 'M') cmd = 'L'
    } else if (cmd === 'Q') {
      const qx = nextNum()
      const qy = nextNum()
      const ex = nextNum()
      const ey = nextNum()
      const sx = cx
      const sy = cy
      const steps = 12
      for (let s = 1; s <= steps; s++) {
        const u = s / steps
        const inv = 1 - u
        pts.push({
          x: inv * inv * sx + 2 * inv * u * qx + u * u * ex,
          y: inv * inv * sy + 2 * inv * u * qy + u * u * ey,
        })
      }
      cx = ex
      cy = ey
    } else if (cmd === 'C') {
      const c1x = nextNum()
      const c1y = nextNum()
      const c2x = nextNum()
      const c2y = nextNum()
      const ex = nextNum()
      const ey = nextNum()
      const sx = cx
      const sy = cy
      const steps = 14
      for (let s = 1; s <= steps; s++) {
        const u = s / steps
        const inv = 1 - u
        pts.push({
          x: inv * inv * inv * sx + 3 * inv * inv * u * c1x + 3 * inv * u * u * c2x + u * u * u * ex,
          y: inv * inv * inv * sy + 3 * inv * inv * u * c1y + 3 * inv * u * u * c2y + u * u * u * ey,
        })
      }
      cx = ex
      cy = ey
    } else {
      i++
    }
  }

  if (pts.length < 2) return null

  const segLens: number[] = []
  let total = 0
  for (let k = 0; k < pts.length - 1; k++) {
    const len = Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y)
    segLens.push(len)
    total += len
  }
  if (total < 1e-3) {
    return { x: pts[0].x, y: pts[0].y, angle: 0, length: 0 }
  }

  const targetDist = Math.min(Math.max(t, 0.15), 0.85) * total
  let acc = 0
  for (let k = 0; k < segLens.length; k++) {
    const segLen = segLens[k]
    if (acc + segLen >= targetDist || k === segLens.length - 1) {
      const local = segLen > 1e-3 ? (targetDist - acc) / segLen : 0
      const a = pts[k]
      const b = pts[k + 1]
      const x = a.x + (b.x - a.x) * local
      const y = a.y + (b.y - a.y) * local
      const angle = normalizeLineAngle((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI)
      return { x, y, angle, length: total }
    }
    acc += segLen
  }
  return null
}

const LABEL_T_CANDIDATES = [0.5, 0.37, 0.63, 0.28, 0.72, 0.43, 0.57]

/**
 * Picks a per-edge anchor fraction t ∈ [0.28..0.72] so bandwidth pills on
 * star-topology hubs, crossing links, and parallel links spread apart instead
 * of stacking on top of each other.
 */
export function computeEdgeLabelPositions(
  nodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
): Record<string, number> {
  const centers = new Map<string, { x: number; y: number }>()
  for (const n of nodes) {
    const w = typeof n.style?.width === 'number' ? n.style.width : 156
    const h = typeof n.style?.height === 'number' ? n.style.height : 64
    centers.set(n.id, { x: n.position.x + w / 2, y: n.position.y + h / 2 })
  }

  const placed: Array<{ x: number; y: number }> = []
  const result: Record<string, number> = {}
  const minClearance = 64

  for (const edge of edges) {
    const s = centers.get(edge.source)
    const d = centers.get(edge.target)
    if (!s || !d) {
      result[edge.id] = 0.5
      continue
    }
    const pCount = edge.data?.parallelCount ?? 1
    const pIdx = edge.data?.parallelIndex ?? 0
    const dx = d.x - s.x
    const dy = d.y - s.y
    const len = Math.max(Math.hypot(dx, dy), 1)
    const nx = -dy / len
    const ny = dx / len
    const curveOffset = pCount > 1 ? (pIdx - (pCount - 1) / 2) * 44 : 0
    const ctrlX = (s.x + d.x) / 2 + nx * curveOffset
    const ctrlY = (s.y + d.y) / 2 + ny * curveOffset

    const evalPoint = (t: number) => {
      if (pCount > 1) {
        const inv = 1 - t
        return {
          x: inv * inv * s.x + 2 * inv * t * ctrlX + t * t * d.x,
          y: inv * inv * s.y + 2 * inv * t * ctrlY + t * t * d.y,
        }
      }
      return { x: s.x + dx * t, y: s.y + dy * t }
    }

    let bestT = 0.5
    let bestScore = -Infinity
    let bestPt = evalPoint(0.5)

    for (const candT of LABEL_T_CANDIDATES) {
      const pt = evalPoint(candT)
      let minDist = Infinity
      for (const other of placed) {
        const dist = Math.hypot(pt.x - other.x, pt.y - other.y)
        if (dist < minDist) minDist = dist
      }
      // Prefer keeping a comfortable distance from endpoint nodes too.
      const endDist = Math.min(Math.hypot(pt.x - s.x, pt.y - s.y), Math.hypot(pt.x - d.x, pt.y - d.y))
      const endPenalty = endDist < 54 ? (54 - endDist) * 1.4 : 0
      // Mild preference for staying closer to midpoint when already clear.
      const centerBonus = minDist >= minClearance ? 40 - Math.abs(candT - 0.5) * 30 : 0
      const score = Math.min(minDist, minClearance * 1.5) - endPenalty + centerBonus
      if (score > bestScore) {
        bestScore = score
        bestT = candT
        bestPt = pt
      }
      if (minDist >= minClearance && endDist >= 54 && candT === 0.5) {
        break
      }
    }

    result[edge.id] = bestT
    placed.push(bestPt)
  }

  return result
}

export interface MetricMessage {
  device_id: string
  interface_id?: string
  metric: string
  value: number
  unit: string
  source: string
  simulated?: boolean
  recorded_at?: string
}

const DEVICE_METRICS = new Set(['cpu_percent', 'mem_percent', 'latency_ms', 'uptime_seconds', 'temperature_c'])

export function applyMetricMessage(nodes: MapNode[], edges: Edge<LinkEdgeData>[], message: MetricMessage): {
  nodes: MapNode[]
  edges: Edge<LinkEdgeData>[]
} {
  const nextNodes = nodes.map((node) => {
    const data = node.data
    if (node.type !== 'device') return node
    const deviceData = data as DeviceNodeData
    if (deviceData.device.id !== message.device_id) return node
    if (!DEVICE_METRICS.has(message.metric)) return node
    return {
      ...node,
      data: {
        ...deviceData,
        metrics: { ...deviceData.metrics, [message.metric]: message.value },
        metricsSource: message.source,
      },
    }
  })
  const nextEdges = edges.map((edge) => {
    const data = edge.data
    if (!data) return edge
    const sourceInterface = data.link.source_interface_id
    const targetInterface = data.link.target_interface_id
    const matchesSource = sourceInterface && sourceInterface === message.interface_id
    const matchesTarget = targetInterface && targetInterface === message.interface_id
    if (!matchesSource && !matchesTarget) return edge
    const metrics = { ...data.metrics }
    if (message.metric === 'rx_bps') metrics.rx_bps = message.value
    else if (message.metric === 'tx_bps') metrics.tx_bps = message.value
    else if (message.metric === 'utilization') metrics.utilization = message.value
    else return edge
    metrics.source = message.source
    metrics.status = 'up'
    metrics.recorded_at = message.recorded_at
    return { ...edge, data: { ...data, metrics } }
  })
  return { nodes: nextNodes, edges: nextEdges }
}

export function applyDeviceStatus(
  nodes: MapNode[],
  message: { device_id: string; status?: string; security_status?: string; approved?: boolean },
): MapNode[] {
  return nodes.map((node) => {
    if (node.type !== 'device') return node
    const data = node.data as DeviceNodeData
    if (data.device.id !== message.device_id) return node
    return {
      ...node,
      data: {
        ...data,
        device: {
          ...data.device,
          status: (message.status as Device['status']) ?? data.device.status,
          security_status: (message.security_status as Device['security_status']) ?? data.device.security_status,
          approved: message.approved ?? data.device.approved,
        },
      },
    }
  })
}

export function applySecurityBatch(nodes: MapNode[], deviceId: string, accepted: number): MapNode[] {
  return nodes.map((node) => {
    if (node.type !== 'device') return node
    const data = node.data as DeviceNodeData
    if (data.device.id !== deviceId) return node
    return {
      ...node,
      data: {
        ...data,
        security: { ...data.security, last_24h: data.security.last_24h + accepted },
        device: { ...data.device, security_status: 'watch' },
      },
    }
  })
}

export function validateConnection(source: MapNode | undefined, target: MapNode | undefined): string | null {
  if (!source || !target) return tr('Selección inválida')
  const connectable = (type?: string) => type === 'device' || type === 'network'
  if (!connectable(source.type) || !connectable(target.type)) {
    return tr('Solo se pueden conectar dispositivos o redes')
  }
  if (source.id === target.id) return tr('No se puede conectar un elemento consigo mismo')
  if (source.type === 'device' && target.type === 'device') {
    const sourceDevice = (source.data as DeviceNodeData).device
    const targetDevice = (target.data as DeviceNodeData).device
    if (sourceDevice.id === targetDevice.id) return tr('Los dos extremos pertenecen al mismo dispositivo')
  }
  return null
}

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'center-h' | 'center-v'

export function alignPositions(
  nodes: MapNode[],
  selected: Set<string>,
  mode: AlignMode,
): Array<{ id: string; x: number; y: number }> {
  const chosen = nodes.filter((node) => selected.has(node.id))
  if (chosen.length < 2) return []
  const width = (node: MapNode) => Number(node.style?.width ?? 180)
  const height = (node: MapNode) => Number(node.style?.height ?? 80)
  const left = Math.min(...chosen.map((n) => n.position.x))
  const right = Math.max(...chosen.map((n) => n.position.x + width(n)))
  const top = Math.min(...chosen.map((n) => n.position.y))
  const bottom = Math.max(...chosen.map((n) => n.position.y + height(n)))
  return chosen.map((node) => {
    const x = node.position.x
    const y = node.position.y
    switch (mode) {
      case 'left':
        return { id: node.id, x: left, y }
      case 'right':
        return { id: node.id, x: right - width(node), y }
      case 'top':
        return { id: node.id, x, y: top }
      case 'bottom':
        return { id: node.id, x, y: bottom - height(node) }
      case 'center-h':
        return { id: node.id, x: (left + right) / 2 - width(node) / 2, y }
      case 'center-v':
        return { id: node.id, x, y: (top + bottom) / 2 - height(node) / 2 }
    }
  })
}

export function linkUtilization(metrics: LinkMetrics | undefined): number {
  if (!metrics) return 0
  if (metrics.utilization > 0) return metrics.utilization
  if (metrics.capacity_bps > 0) {
    return (Math.max(metrics.rx_bps, metrics.tx_bps) / metrics.capacity_bps) * 100
  }
  return 0
}

/* ------------------------------------------------------------------ editor */

export type DistributeAxis = 'horizontal' | 'vertical'

function nodeExtent(node: MapNode): { width: number; height: number } {
  return {
    width: Number(node.style?.width ?? 180),
    height: Number(node.style?.height ?? 80),
  }
}

// distributePositions spreads three or more selected nodes so the outermost
// two stay put and the gaps between neighbours are equal (PRD §4.1).
export function distributePositions(
  nodes: MapNode[],
  selected: Set<string>,
  axis: DistributeAxis,
): Array<{ id: string; x: number; y: number }> {
  const chosen = nodes.filter((node) => selected.has(node.id))
  if (chosen.length < 3) return []
  if (axis === 'horizontal') {
    const sorted = [...chosen].sort((a, b) => a.position.x - b.position.x)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const span = last.position.x + nodeExtent(last).width - first.position.x
    const total = sorted.reduce((sum, node) => sum + nodeExtent(node).width, 0)
    const gap = (span - total) / (sorted.length - 1)
    let cursor = first.position.x
    return sorted.map((node) => {
      const item = { id: node.id, x: cursor, y: node.position.y }
      cursor += nodeExtent(node).width + gap
      return item
    })
  }
  const sorted = [...chosen].sort((a, b) => a.position.y - b.position.y)
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  const span = last.position.y + nodeExtent(last).height - first.position.y
  const total = sorted.reduce((sum, node) => sum + nodeExtent(node).height, 0)
  const gap = (span - total) / (sorted.length - 1)
  let cursor = first.position.y
  return sorted.map((node) => {
    const item = { id: node.id, x: node.position.x, y: cursor }
    cursor += nodeExtent(node).height + gap
    return item
  })
}

export interface ClipboardPayload {
  elements: MapElement[]
  links: MapLink[]
}

// copySelection snapshots the selected elements together with the links that
// have both ends inside the selection, so a paste can rebuild them.
export function copySelection(
  elements: MapElement[],
  links: MapLink[],
  selected: Set<string>,
): ClipboardPayload | null {
  const chosen = elements.filter((element) => selected.has(element.id))
  if (chosen.length === 0) return null
  const ids = new Set(chosen.map((element) => element.id))
  return {
    elements: chosen,
    links: links.filter((link) => ids.has(link.source_element_id) && ids.has(link.target_element_id)),
  }
}

export interface PasteElementRequest {
  key: string
  kind: string
  device_id: string | null
  label: string
  x: number
  y: number
  width: number
  height: number
  config: Record<string, unknown>
}

export interface PasteLinkRequest {
  source_key: string
  target_key: string
  source_interface_id: string | null
  target_interface_id: string | null
  source_handle: string
  target_handle: string
  label: string
}

// planPaste turns a clipboard payload into creation requests. Device elements
// whose device already lives on the target map are not recreated: the schema
// keeps one element per device per map, so a duplicate would only fail with a
// conflict. Their element ids are reported in `preexisting` so links can still
// be rebuilt against the element that is already on the map.
export function planPaste(
  payload: ClipboardPayload,
  offset: { x: number; y: number },
  existingDeviceElements: Map<string, string>,
): {
  elements: PasteElementRequest[]
  links: PasteLinkRequest[]
  preexisting: Array<{ key: string; element_id: string }>
} {
  const resolved = new Map<string, string>()
  const elements: PasteElementRequest[] = []
  const preexisting: Array<{ key: string; element_id: string }> = []
  for (const element of payload.elements) {
    if (element.kind === 'device' && element.device_id) {
      const onMap = existingDeviceElements.get(element.device_id)
      if (onMap) {
        preexisting.push({ key: element.id, element_id: onMap })
        continue
      }
    }
    elements.push({
      key: element.id,
      kind: element.kind,
      device_id: element.device_id,
      label: element.label,
      x: element.x + offset.x,
      y: element.y + offset.y,
      width: element.width,
      height: element.height,
      config: { ...element.config },
    })
  }
  // Groups are created first so member configs can be remapped to the new ids.
  elements.sort((a, b) => Number(b.kind === 'group') - Number(a.kind === 'group'))
  for (const item of preexisting) resolved.set(item.key, item.element_id)
  const links: PasteLinkRequest[] = []
  for (const link of payload.links) {
    const source = resolved.get(link.source_element_id) ?? link.source_element_id
    const target = resolved.get(link.target_element_id) ?? link.target_element_id
    // Only links whose two ends are part of the paste (new or already on the
    // map) can be recreated; a link to a dropped element is skipped.
    const sourceKnown = resolved.has(link.source_element_id) || elements.some((item) => item.key === link.source_element_id)
    const targetKnown = resolved.has(link.target_element_id) || elements.some((item) => item.key === link.target_element_id)
    if (!sourceKnown || !targetKnown) continue
    links.push({
      source_key: source,
      target_key: target,
      source_interface_id: link.source_interface_id,
      target_interface_id: link.target_interface_id,
      source_handle: link.source_handle,
      target_handle: link.target_handle,
      label: link.label,
    })
  }
  return { elements, links, preexisting }
}

// rewriteGroupIds points copied members at their copied group instead of the
// original one. Ids that were not copied are left untouched.
export function rewriteGroupIds(
  config: Record<string, unknown>,
  idMap: Record<string, string>,
): Record<string, unknown> {
  const groupId = config.group_id
  if (typeof groupId !== 'string') return config
  const mapped = idMap[groupId]
  return mapped ? { ...config, group_id: mapped } : config
}

export function boundsOf(nodes: MapNode[], ids: Set<string>): { x: number; y: number; width: number; height: number } | null {
  const chosen = nodes.filter((node) => ids.has(node.id))
  if (chosen.length === 0) return null
  const left = Math.min(...chosen.map((node) => node.position.x))
  const top = Math.min(...chosen.map((node) => node.position.y))
  const right = Math.max(...chosen.map((node) => node.position.x + nodeExtent(node).width))
  const bottom = Math.max(...chosen.map((node) => node.position.y + nodeExtent(node).height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function groupMemberMoves(
  nodes: MapNode[],
  groupId: string,
  dx: number,
  dy: number,
): Array<{ id: string; x: number; y: number }> {
  if (dx === 0 && dy === 0) return []
  return nodes
    .filter((node) => node.id !== groupId && (node.data as { element?: MapElement }).element?.config?.group_id === groupId)
    .map((node) => ({ id: node.id, x: node.position.x + dx, y: node.position.y + dy }))
}

export function memberElementIds(elements: MapElement[], groupId: string): string[] {
  return elements.filter((element) => element.config.group_id === groupId).map((element) => element.id)
}

/* ----------------------------------------------------------------- images */

const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);base64,[a-z0-9+/=]+$/i

// safeImageSrc decides what an image element is allowed to load. Anything that
// is not http(s) or a base64 image data URL is rejected before it reaches the
// DOM; inline SVG is only ever rendered through <img>, which does not execute
// scripts or follow external references.
export function safeImageSrc(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (value === '') return null
  if (/^https?:\/\/[^\s'"<>]+$/i.test(value)) return value
  if (IMAGE_DATA_URL.test(value)) return value
  return null
}

const UNSAFE_SVG = /<\s*(script|foreignobject|iframe|embed|object|link|meta|image)\b|on[a-z]+\s*=|javascript:/i

// svgDataUrl validates pasted SVG markup and returns it as a data URL that an
// <img> element can render safely, or null when the markup is rejected.
export function svgDataUrl(svg: string): string | null {
  const value = svg.trim()
  if (!/^<\s*svg[\s>]/i.test(value)) return null
  if (!/<\/\s*svg\s*>$/i.test(value)) return null
  if (UNSAFE_SVG.test(value)) return null
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  try {
    return `data:image/svg+xml;base64,${btoa(binary)}`
  } catch {
    return null
  }
}

/* --------------------------------------------------------------- defaults */

export const ELEMENT_LABELS: Record<string, string> = {
  device: 'Dispositivo',
  note: 'Nota',
  text: 'Texto',
  shape: 'Figura',
  image: 'Imagen',
  group: 'Grupo',
  portal: 'Submapa',
  network: 'Red / Nube',
}

export function configText(config: Record<string, unknown>, key: string, fallback = ''): string {
  const value = config[key]
  return typeof value === 'string' ? value : fallback
}

export function configNumber(config: Record<string, unknown>, key: string, fallback: number): number {
  const value = config[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

// defaultElementRequest builds the body sent to POST /maps/{id}/elements for
// each creatable non-device element kind; every value can be edited afterwards
// in the inspector.
export function defaultElementRequest(kind: AddableElementKind, at: { x: number; y: number }): Record<string, unknown> {
  switch (kind) {
    case 'text':
      return {
        kind,
        label: 'Texto',
        x: at.x,
        y: at.y,
        width: 240,
        height: 60,
        config: { text: 'Texto', color: '#e6edf3', fontSize: 16, align: 'left' },
      }
    case 'note':
      return {
        kind,
        label: 'Nota',
        x: at.x,
        y: at.y,
        width: 220,
        height: 110,
        config: { text: 'Nota operativa' },
      }
    case 'network':
      return {
        kind,
        label: 'Internet',
        x: at.x,
        y: at.y,
        width: 150,
        height: 68,
        config: { subnet: '0.0.0.0/0' },
      }
    case 'portal':
      return {
        kind,
        label: 'Submapa',
        x: at.x,
        y: at.y,
        width: 180,
        height: 76,
        config: {},
      }
    case 'shape':
      return {
        kind,
        label: 'Figura',
        x: at.x,
        y: at.y,
        width: 220,
        height: 140,
        config: {
          shape: 'rounded',
          fill: 'rgba(61, 214, 196, 0.10)',
          stroke: 'rgba(61, 214, 196, 0.55)',
          strokeWidth: 1.5,
        },
      }
    case 'image':
      return {
        kind,
        label: 'Imagen',
        x: at.x,
        y: at.y,
        width: 240,
        height: 160,
        config: { src: '', svg: '' },
      }
    case 'group':
      return {
        kind,
        label: 'Grupo',
        x: at.x,
        y: at.y,
        width: 320,
        height: 220,
        config: {},
      }
  }
}

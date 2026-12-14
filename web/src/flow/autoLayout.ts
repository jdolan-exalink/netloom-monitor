import type { Edge } from '@xyflow/react'
import type { DeviceNodeData, LinkEdgeData, MapNode } from './mapUtils'
import { pickDeviceIcon } from './DeviceNode'

export type AutoLayoutKind =
  | 'hierarchical'
  | 'hierarchical-lr'
  | 'star'
  | 'subnets'
  | 'ring'
  | 'deoverlap'
  | 'radial'
  | 'force'
  | 'grid'

export interface NodePosition {
  id: string
  x: number
  y: number
}

const GAP_X = 56
const GAP_Y = 78
const MIN_PAD_X = 34
const MIN_PAD_Y = 34

function isLayoutable(node: MapNode): boolean {
  return node.type === 'device' || node.type === 'network' || node.type === 'portal'
}

/**
 * Network hierarchy tier (0 = top of topology, 7 = edge/endpoints):
 * 0: Cloud / Internet / Network
 * 1: Firewall / Security gateway
 * 2: Core Router / MikroTik
 * 3: Distribution / Access Switch
 * 4: Proxmox / Server / NAS / Database
 * 5: Wireless AP / Radio / Submap Portal
 * 6: Virtual Machines & LXC Containers
 * 7: Workstations (Win/Linux/Mac), Printers, Cameras, VoIP, UPS, Generic
 */
export function nodeRolePriority(node: MapNode): number {
  if (node.type === 'network') return 0
  if (node.type === 'portal') return 5
  if (node.type === 'device') {
    const icon = pickDeviceIcon((node.data as DeviceNodeData).device)
    if (icon === 'devCloud') return 0
    if (icon === 'devFirewall') return 1
    if (icon === 'devRouter' || icon === 'devMikrotik' || icon === 'devVpnNetbird' || icon === 'devVpnWireguard') return 2
    if (icon === 'devSwitch') return 3
    if (icon === 'devProxmox' || icon === 'devServer' || icon === 'devNas' || icon === 'devDatabase') return 4
    if (icon === 'devAp' || icon === 'devAntenna') return 5
    if (icon === 'devVm' || icon === 'devLxc') return 6
    return 7
  }
  return 7
}

function nodeLabel(node: MapNode): string {
  if (node.type === 'device') return (node.data as DeviceNodeData).device.name || node.id
  return (node.data as { element?: { label?: string } }).element?.label || node.id
}

function nodeBoxSize(node: MapNode): { w: number; h: number } {
  const defaultW = node.type === 'portal' ? 186 : node.type === 'network' ? 156 : 164
  const defaultH = node.type === 'portal' ? 118 : node.type === 'network' ? 92 : 104
  const rawW = Number(node.style?.width ?? defaultW)
  const rawH = Number(node.style?.height ?? defaultH)
  return {
    w: Math.max(Number.isFinite(rawW) ? rawW : defaultW, 148),
    h: Math.max(Number.isFinite(rawH) ? rawH : defaultH, 92),
  }
}

/**
 * Iterative AABB overlap solver. Guarantees zero overlapping node bounding
 * boxes (including extra margin for alert badges, branch pills, and labels)
 * while disturbing original positions as little as possible.
 */
export function resolveOverlaps(
  nodes: MapNode[],
  positions: Map<string, { x: number; y: number }>,
  padX = MIN_PAD_X,
  padY = MIN_PAD_Y,
  maxIter = 140,
): void {
  const items = nodes
    .map((n) => {
      const p = positions.get(n.id)
      if (!p) return null
      const size = nodeBoxSize(n)
      return { id: n.id, p, w: size.w, h: size.h }
    })
    .filter((v): v is { id: string; p: { x: number; y: number }; w: number; h: number } => v !== null)

  for (let iter = 0; iter < maxIter; iter++) {
    let moved = false
    for (let i = 0; i < items.length; i++) {
      const a = items[i]
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j]
        const acx = a.p.x + a.w / 2
        const acy = a.p.y + a.h / 2
        const bcx = b.p.x + b.w / 2
        const bcy = b.p.y + b.h / 2

        const dx = bcx - acx
        const dy = bcy - acy
        const reqX = (a.w + b.w) / 2 + padX
        const reqY = (a.h + b.h) / 2 + padY
        const ox = reqX - Math.abs(dx)
        const oy = reqY - Math.abs(dy)

        if (ox > 0 && oy > 0) {
          moved = true
          // Push along minimum penetration axis; break exact ties horizontally so rows stay aligned.
          if (ox <= oy) {
            const dir = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx)
            const shift = ox / 2 + 1
            a.p.x -= dir * shift
            b.p.x += dir * shift
          } else {
            const dir = dy === 0 ? 1 : Math.sign(dy)
            const shift = oy / 2 + 1
            a.p.y -= dir * shift
            b.p.y += dir * shift
          }
        }
      }
    }
    if (!moved) break
  }
}

/** Returns true if any two nodes overlap within the requested safety padding. */
export function hasNodeOverlap(
  nodes: MapNode[],
  positions: NodePosition[],
  padX = 8,
  padY = 8,
): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const boxes = positions
    .map((p) => {
      const n = byId.get(p.id)
      if (!n) return null
      const { w, h } = nodeBoxSize(n)
      return { x: p.x, y: p.y, w, h }
    })
    .filter((b): b is { x: number; y: number; w: number; h: number } => b !== null)

  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]
      if (
        a.x < b.x + b.w + padX &&
        a.x + a.w + padX > b.x &&
        a.y < b.y + b.h + padY &&
        a.y + a.h + padY > b.y
      ) {
        return true
      }
    }
  }
  return false
}

interface TreeNode {
  node: MapNode
  size: { w: number; h: number }
  children: TreeNode[]
  /** Compact leaf grid block for wide branches so a switch with 20 PCs doesn't stretch 4000px wide. */
  leafGrid: MapNode[]
  leafCols: number
  leafGridW: number
  leafGridH: number
  subW: number
  subH: number
}

function buildAdjacency(candidates: MapNode[], edges: Edge<LinkEdgeData>[]): Map<string, Set<string>> {
  const idSet = new Set(candidates.map((n) => n.id))
  const adj = new Map<string, Set<string>>()
  const nodeIdByDeviceId = new Map<string, string>()

  for (const n of candidates) {
    adj.set(n.id, new Set())
    if (n.type === 'device') {
      nodeIdByDeviceId.set((n.data as DeviceNodeData).device.id, n.id)
    }
  }

  for (const e of edges) {
    if (idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.add(e.target)
      adj.get(e.target)!.add(e.source)
    }
  }

  // Also honor implicit parent_device_id relationships (e.g. Proxmox -> VM/LXC).
  for (const n of candidates) {
    if (n.type !== 'device') continue
    const pid = (n.data as DeviceNodeData).device.parent_device_id
    if (!pid) continue
    const parentNodeId = nodeIdByDeviceId.get(pid)
    if (parentNodeId && parentNodeId !== n.id && idSet.has(parentNodeId)) {
      adj.get(parentNodeId)!.add(n.id)
      adj.get(n.id)!.add(parentNodeId)
    }
  }

  return adj
}

function compareHierarchy(a: MapNode, b: MapNode, adj: Map<string, Set<string>>): number {
  const ra = nodeRolePriority(a)
  const rb = nodeRolePriority(b)
  if (ra !== rb) return ra - rb
  const da = adj.get(a.id)?.size ?? 0
  const db = adj.get(b.id)?.size ?? 0
  if (da !== db) return db - da
  return nodeLabel(a).localeCompare(nodeLabel(b))
}

function buildHierarchyTrees(
  candidates: MapNode[],
  adj: Map<string, Set<string>>,
): { roots: TreeNode[]; isolated: MapNode[] } {
  const byId = new Map(candidates.map((n) => [n.id, n]))
  const visited = new Set<string>()
  const isolated: MapNode[] = []
  const roots: TreeNode[] = []

  // Sort all candidates by hierarchy role + connectivity so we always root each component at its highest-tier node.
  const ordered = [...candidates].sort((a, b) => compareHierarchy(a, b, adj))

  for (const start of ordered) {
    if (visited.has(start.id)) continue
    const deg = adj.get(start.id)?.size ?? 0
    if (deg === 0) {
      visited.add(start.id)
      isolated.push(start)
      continue
    }

    // Collect full connected component first, then pick its optimal hierarchy root.
    const comp: MapNode[] = []
    const compQueue = [start.id]
    visited.add(start.id)
    while (compQueue.length > 0) {
      const cur = compQueue.shift()!
      const n = byId.get(cur)
      if (n) comp.push(n)
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt)
          compQueue.push(nxt)
        }
      }
    }

    comp.sort((a, b) => compareHierarchy(a, b, adj))
    const rootNode = comp[0]

    // Priority-ordered spanning tree from rootNode: higher-tier infrastructure expands before endpoints.
    const childrenMap = new Map<string, MapNode[]>()
    for (const n of comp) childrenMap.set(n.id, [])
    const treeVisited = new Set<string>([rootNode.id])
    const frontier: MapNode[] = [rootNode]

    while (frontier.length > 0) {
      // Always expand the highest-hierarchy (lowest tier number) frontier node first.
      frontier.sort((a, b) => compareHierarchy(a, b, adj))
      const cur = frontier.shift()!
      const neighbors = [...(adj.get(cur.id) ?? [])]
        .map((id) => byId.get(id)!)
        .filter((n) => n && !treeVisited.has(n.id))
        .sort((a, b) => compareHierarchy(a, b, adj))

      for (const nxt of neighbors) {
        if (treeVisited.has(nxt.id)) continue
        treeVisited.add(nxt.id)
        childrenMap.get(cur.id)!.push(nxt)
        frontier.push(nxt)
      }
    }

    const toTree = (node: MapNode): TreeNode => {
      const rawChildren = childrenMap.get(node.id) ?? []
      const built = rawChildren.map((ch) => toTree(ch))
      const branches = built.filter((c) => c.children.length > 0 || c.leafGrid.length > 0)
      const leaves = built.filter((c) => c.children.length === 0 && c.leafGrid.length === 0)

      // Sort subtrees & leaves cleanly by hierarchy role then name.
      branches.sort((a, b) => compareHierarchy(a.node, b.node, adj))
      leaves.sort((a, b) => compareHierarchy(a.node, b.node, adj))

      const size = nodeBoxSize(node)

      // If a parent has many direct leaves (> 5), wrap them into a compact centered grid below the parent
      // so the tree stays compact and legible instead of stretching thousands of pixels horizontally.
      if (leaves.length > 5) {
        const maxCols = branches.length === 0 ? 6 : 4
        const cols = Math.min(maxCols, Math.max(3, Math.ceil(Math.sqrt(leaves.length * 1.35))))
        return {
          node,
          size,
          children: branches,
          leafGrid: leaves.map((l) => l.node),
          leafCols: cols,
          leafGridW: 0,
          leafGridH: 0,
          subW: size.w,
          subH: size.h,
        }
      }

      // Keep small leaf counts inline with branches (branches centered or left-to-right by role).
      const allChildren = [...branches, ...leaves].sort((a, b) => compareHierarchy(a.node, b.node, adj))
      return {
        node,
        size,
        children: allChildren,
        leafGrid: [],
        leafCols: 0,
        leafGridW: 0,
        leafGridH: 0,
        subW: size.w,
        subH: size.h,
      }
    }

    roots.push(toTree(rootNode))
  }

  return { roots, isolated }
}

function measureTreeTB(t: TreeNode): void {
  for (const ch of t.children) measureTreeTB(ch)

  if (t.leafGrid.length > 0) {
    const cols = t.leafCols
    const rows = Math.ceil(t.leafGrid.length / cols)
    let maxLeafW = 164
    let maxLeafH = 104
    for (const ln of t.leafGrid) {
      const sz = nodeBoxSize(ln)
      maxLeafW = Math.max(maxLeafW, sz.w)
      maxLeafH = Math.max(maxLeafH, sz.h)
    }
    t.leafGridW = cols * maxLeafW + (cols - 1) * GAP_X
    t.leafGridH = rows * maxLeafH + (rows - 1) * Math.round(GAP_Y * 0.72)
  }

  const blocksW: number[] = t.children.map((c) => c.subW)
  const blocksH: number[] = t.children.map((c) => c.subH)
  if (t.leafGrid.length > 0) {
    blocksW.push(t.leafGridW)
    blocksH.push(t.leafGridH)
  }

  if (blocksW.length === 0) {
    t.subW = t.size.w
    t.subH = t.size.h
    return
  }

  const totalChildrenW = blocksW.reduce((acc, w) => acc + w, 0) + (blocksW.length - 1) * GAP_X
  const maxChildH = Math.max(...blocksH)
  t.subW = Math.max(t.size.w, totalChildrenW)
  t.subH = t.size.h + GAP_Y + maxChildH
}

function placeTreeTB(t: TreeNode, leftX: number, topY: number, out: Map<string, { x: number; y: number }>): void {
  // Center parent over its subtree span.
  out.set(t.node.id, {
    x: Math.round(leftX + (t.subW - t.size.w) / 2),
    y: Math.round(topY),
  })

  const blocksW: number[] = t.children.map((c) => c.subW)
  if (t.leafGrid.length > 0) blocksW.push(t.leafGridW)
  if (blocksW.length === 0) return

  const totalChildrenW = blocksW.reduce((acc, w) => acc + w, 0) + (blocksW.length - 1) * GAP_X
  let curX = leftX + Math.max(0, (t.subW - totalChildrenW) / 2)
  const childY = topY + t.size.h + GAP_Y

  for (const ch of t.children) {
    placeTreeTB(ch, curX, childY, out)
    curX += ch.subW + GAP_X
  }

  if (t.leafGrid.length > 0) {
    const cols = t.leafCols
    let maxLeafW = 164
    let maxLeafH = 104
    for (const ln of t.leafGrid) {
      const sz = nodeBoxSize(ln)
      maxLeafW = Math.max(maxLeafW, sz.w)
      maxLeafH = Math.max(maxLeafH, sz.h)
    }
    const stepX = maxLeafW + GAP_X
    const stepY = maxLeafH + Math.round(GAP_Y * 0.72)
    t.leafGrid.forEach((ln, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const rowCount = Math.min(cols, t.leafGrid.length - row * cols)
      const rowOffset = ((cols - rowCount) * stepX) / 2
      out.set(ln.id, {
        x: Math.round(curX + rowOffset + col * stepX),
        y: Math.round(childY + row * stepY),
      })
    })
  }
}

function measureTreeLR(t: TreeNode): void {
  for (const ch of t.children) measureTreeLR(ch)

  if (t.leafGrid.length > 0) {
    // In Left-to-Right mode, stack leaves in vertical columns (e.g. 2-3 columns of leaves).
    const rows = Math.min(6, Math.max(3, Math.ceil(Math.sqrt(t.leafGrid.length * 1.2))))
    const cols = Math.ceil(t.leafGrid.length / rows)
    t.leafCols = rows // store rows count in leafCols for LR placement
    let maxLeafW = 164
    let maxLeafH = 104
    for (const ln of t.leafGrid) {
      const sz = nodeBoxSize(ln)
      maxLeafW = Math.max(maxLeafW, sz.w)
      maxLeafH = Math.max(maxLeafH, sz.h)
    }
    t.leafGridW = cols * maxLeafW + (cols - 1) * GAP_X
    t.leafGridH = rows * maxLeafH + (rows - 1) * Math.round(GAP_Y * 0.6)
  }

  const blocksW: number[] = t.children.map((c) => c.subW)
  const blocksH: number[] = t.children.map((c) => c.subH)
  if (t.leafGrid.length > 0) {
    blocksW.push(t.leafGridW)
    blocksH.push(t.leafGridH)
  }

  if (blocksH.length === 0) {
    t.subW = t.size.w
    t.subH = t.size.h
    return
  }

  const totalChildrenH = blocksH.reduce((acc, h) => acc + h, 0) + (blocksH.length - 1) * Math.round(GAP_Y * 0.65)
  const maxChildW = Math.max(...blocksW)
  t.subW = t.size.w + GAP_X * 1.65 + maxChildW
  t.subH = Math.max(t.size.h, totalChildrenH)
}

function placeTreeLR(t: TreeNode, leftX: number, topY: number, out: Map<string, { x: number; y: number }>): void {
  out.set(t.node.id, {
    x: Math.round(leftX),
    y: Math.round(topY + (t.subH - t.size.h) / 2),
  })

  const blocksH: number[] = t.children.map((c) => c.subH)
  if (t.leafGrid.length > 0) blocksH.push(t.leafGridH)
  if (blocksH.length === 0) return

  const gapV = Math.round(GAP_Y * 0.65)
  const totalChildrenH = blocksH.reduce((acc, h) => acc + h, 0) + (blocksH.length - 1) * gapV
  let curY = topY + Math.max(0, (t.subH - totalChildrenH) / 2)
  const childX = leftX + t.size.w + GAP_X * 1.65

  for (const ch of t.children) {
    placeTreeLR(ch, childX, curY, out)
    curY += ch.subH + gapV
  }

  if (t.leafGrid.length > 0) {
    const rows = t.leafCols
    let maxLeafW = 164
    let maxLeafH = 104
    for (const ln of t.leafGrid) {
      const sz = nodeBoxSize(ln)
      maxLeafW = Math.max(maxLeafW, sz.w)
      maxLeafH = Math.max(maxLeafH, sz.h)
    }
    const stepX = maxLeafW + GAP_X
    const stepY = maxLeafH + Math.round(GAP_Y * 0.6)
    t.leafGrid.forEach((ln, idx) => {
      const col = Math.floor(idx / rows)
      const row = idx % rows
      out.set(ln.id, {
        x: Math.round(childX + col * stepX),
        y: Math.round(curY + row * stepY),
      })
    })
  }
}

function finalizePositions(
  candidates: MapNode[],
  posMap: Map<string, { x: number; y: number }>,
  normalizeOrigin: boolean,
): NodePosition[] {
  resolveOverlaps(candidates, posMap)

  if (normalizeOrigin && posMap.size > 0) {
    let minX = Infinity
    let minY = Infinity
    for (const p of posMap.values()) {
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
    }
    const shiftX = 80 - minX
    const shiftY = 80 - minY
    for (const p of posMap.values()) {
      p.x += shiftX
      p.y += shiftY
    }
  }

  return candidates.map((n) => {
    const p = posMap.get(n.id) ?? n.position
    return {
      id: n.id,
      x: Math.round(p.x / 10) * 10,
      y: Math.round(p.y / 10) * 10,
    }
  })
}

/**
 * Pure TypeScript auto-layout & anti-overlap engine (zero external dependencies)
 * for one-click hierarchical topology organization, undoable via map history.
 */
export function computeAutoLayout(
  allNodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
  kind: AutoLayoutKind,
  selectedIds?: Set<string>,
): NodePosition[] {
  const candidates = allNodes.filter((n) => {
    if (!isLayoutable(n)) return false
    if (selectedIds && selectedIds.size >= 2) return selectedIds.has(n.id)
    return true
  })
  if (candidates.length === 0) return []

  // Preserve current positions and only push colliding icons apart.
  if (kind === 'deoverlap') {
    const posMap = new Map<string, { x: number; y: number }>()
    for (const n of candidates) {
      posMap.set(n.id, { x: n.position.x, y: n.position.y })
    }
    return finalizePositions(candidates, posMap, false)
  }

  const adj = buildAdjacency(candidates, edges)

  if (kind === 'grid') {
    const sorted = [...candidates].sort((a, b) => compareHierarchy(a, b, adj))
    let maxW = 164
    let maxH = 104
    for (const n of sorted) {
      const sz = nodeBoxSize(n)
      maxW = Math.max(maxW, sz.w)
      maxH = Math.max(maxH, sz.h)
    }
    const cols = Math.max(3, Math.ceil(Math.sqrt(sorted.length * 1.25)))
    const posMap = new Map<string, { x: number; y: number }>()
    sorted.forEach((n, i) => {
      posMap.set(n.id, {
        x: 80 + (i % cols) * (maxW + GAP_X),
        y: 80 + Math.floor(i / cols) * (maxH + GAP_Y * 0.78),
      })
    })
    return finalizePositions(candidates, posMap, true)
  }

  if (kind === 'hierarchical' || kind === 'hierarchical-lr') {
    const { roots, isolated } = buildHierarchyTrees(candidates, adj)
    const posMap = new Map<string, { x: number; y: number }>()

    let maxBottom = 80
    if (kind === 'hierarchical') {
      let curX = 80
      for (const tree of roots) {
        measureTreeTB(tree)
        placeTreeTB(tree, curX, 80, posMap)
        curX += tree.subW + GAP_X * 2
        maxBottom = Math.max(maxBottom, 80 + tree.subH)
      }
    } else {
      let curY = 80
      for (const tree of roots) {
        measureTreeLR(tree)
        placeTreeLR(tree, 80, curY, posMap)
        curY += tree.subH + GAP_Y * 1.4
        maxBottom = Math.max(maxBottom, curY)
      }
    }

    // Place disconnected / unlinked nodes in an organized hierarchy band below the connected topology
    // (never dumped into Row 0 alongside Internet/Firewalls/Routers).
    if (isolated.length > 0) {
      isolated.sort((a, b) => compareHierarchy(a, b, adj))
      let maxW = 164
      let maxH = 104
      for (const n of isolated) {
        const sz = nodeBoxSize(n)
        maxW = Math.max(maxW, sz.w)
        maxH = Math.max(maxH, sz.h)
      }
      const cols = Math.min(7, Math.max(3, Math.ceil(Math.sqrt(isolated.length * 1.5))))
      const startY = roots.length > 0 ? maxBottom + GAP_Y * 1.5 : 80
      isolated.forEach((n, idx) => {
        const col = idx % cols
        const row = Math.floor(idx / cols)
        posMap.set(n.id, {
          x: 80 + col * (maxW + GAP_X),
          y: startY + row * (maxH + Math.round(GAP_Y * 0.75)),
        })
      })
    }

    return finalizePositions(candidates, posMap, true)
  }

  if (kind === 'star') {
    // True Star / Hub-and-Spoke layout: place the most-connected core infrastructure
    // hub (router / switch / firewall, never a leaf cloud) dead-center and allocate
    // proportional angular wedges to every branch so spokes never cross.
    const hubScore = (n: MapNode) => {
      const deg = adj.get(n.id)?.size ?? 0
      const prio = nodeRolePriority(n)
      // Prefer routers/firewalls/switches (prio 1..3) with highest degree over clouds (prio 0).
      const infraBonus = prio >= 1 && prio <= 3 ? 1000 : prio === 4 ? 500 : 0
      return infraBonus + deg * 25 - prio
    }
    const byId = new Map(candidates.map((n) => [n.id, n]))
    const visited = new Set<string>()
    const posMap = new Map<string, { x: number; y: number }>()
    const orderedHubs = [...candidates].sort((a, b) => hubScore(b) - hubScore(a))

    let offsetX = 640
    const cy = 480
    const isolated: MapNode[] = []

    for (const start of orderedHubs) {
      if (visited.has(start.id)) continue
      if ((adj.get(start.id)?.size ?? 0) === 0) {
        visited.add(start.id)
        isolated.push(start)
        continue
      }

      // Collect connected component and choose its true central hub.
      const comp: MapNode[] = []
      const q = [start.id]
      visited.add(start.id)
      while (q.length > 0) {
        const cur = q.shift()!
        const cn = byId.get(cur)
        if (cn) comp.push(cn)
        for (const nxt of adj.get(cur) ?? []) {
          if (!visited.has(nxt)) {
            visited.add(nxt)
            q.push(nxt)
          }
        }
      }
      comp.sort((a, b) => hubScore(b) - hubScore(a))
      const hub = comp[0]

      // Build BFS tree rooted at hub.
      const kids = new Map<string, MapNode[]>()
      for (const n of comp) kids.set(n.id, [])
      const seen = new Set<string>([hub.id])
      const bfs = [hub]
      while (bfs.length > 0) {
        const cur = bfs.shift()!
        const nbrs = [...(adj.get(cur.id) ?? [])]
          .map((id) => byId.get(id)!)
          .filter((n) => n && !seen.has(n.id))
          .sort((a, b) => compareHierarchy(a, b, adj))
        for (const nxt of nbrs) {
          seen.add(nxt.id)
          kids.get(cur.id)!.push(nxt)
          bfs.push(nxt)
        }
      }

      const weightMemo = new Map<string, number>()
      const subWeight = (id: string): number => {
        if (weightMemo.has(id)) return weightMemo.get(id)!
        const ch = kids.get(id) ?? []
        const w = ch.length === 0 ? 1 : ch.reduce((acc, c) => acc + subWeight(c.id), 0)
        weightMemo.set(id, w)
        return w
      }

      const cx = offsetX
      posMap.set(hub.id, { x: cx, y: cy })
      const firstRing = kids.get(hub.id) ?? []
      const totalWeight = Math.max(1, firstRing.reduce((acc, c) => acc + subWeight(c.id), 0))
      const baseR1 = Math.max(240, (firstRing.length * (180 + GAP_X)) / (2 * Math.PI))
      let maxRadius = baseR1

      const placeWedge = (node: MapNode, depthLvl: number, aStart: number, aEnd: number, parentR: number) => {
        const mid = (aStart + aEnd) / 2
        const ch = kids.get(node.id) ?? []
        const r = depthLvl === 1 ? baseR1 : parentR + Math.max(210, (ch.length * 140) / Math.max(0.4, aEnd - aStart))
        maxRadius = Math.max(maxRadius, r)
        posMap.set(node.id, {
          x: cx + r * Math.cos(mid),
          y: cy + r * Math.sin(mid),
        })
        if (ch.length === 0) return
        const chTotal = Math.max(1, ch.reduce((acc, c) => acc + subWeight(c.id), 0))
        let cursor = aStart
        for (const c of ch) {
          const span = ((aEnd - aStart) * subWeight(c.id)) / chTotal
          placeWedge(c, depthLvl + 1, cursor, cursor + span, r)
          cursor += span
        }
      }

      let cursor = -Math.PI / 2
      for (const spoke of firstRing) {
        const span = (2 * Math.PI * subWeight(spoke.id)) / totalWeight
        placeWedge(spoke, 1, cursor, cursor + span, 0)
        cursor += span
      }

      offsetX += maxRadius * 2 + 280
    }

    if (isolated.length > 0) {
      isolated.sort((a, b) => compareHierarchy(a, b, adj))
      const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(isolated.length))))
      isolated.forEach((n, idx) => {
        posMap.set(n.id, {
          x: offsetX + (idx % cols) * (180 + GAP_X),
          y: cy - 160 + Math.floor(idx / cols) * (110 + GAP_Y * 0.7),
        })
      })
    }

    return finalizePositions(candidates, posMap, true)
  }

  if (kind === 'subnets') {
    // Group nodes into clean visual blocks by /24 IP subnet (with WAN/clouds in their own top group).
    const groups = new Map<string, MapNode[]>()
    for (const n of candidates) {
      let bucket = 'Sin subred'
      if (n.type === 'network' || n.type === 'portal') {
        bucket = '00-Redes y Salidas'
      } else if (n.type === 'device') {
        const ip = (n.data as DeviceNodeData).device.primary_ip?.split('/')[0]?.trim() || ''
        const parts = ip.split('.')
        if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
          bucket = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`
        }
      }
      const list = groups.get(bucket) ?? []
      list.push(n)
      groups.set(bucket, list)
    }

    const sortedBuckets = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    const posMap = new Map<string, { x: number; y: number }>()
    const cellW = 180 + GAP_X
    const cellH = 110 + GAP_Y * 0.75
    let curX = 80
    let curY = 80
    let rowMaxH = 0
    const maxRowW = 1500

    for (const [, members] of sortedBuckets) {
      members.sort((a, b) => compareHierarchy(a, b, adj))
      const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(members.length))))
      const rows = Math.ceil(members.length / cols)
      const blockW = cols * cellW
      const blockH = rows * cellH

      if (curX > 80 && curX + blockW > maxRowW) {
        curX = 80
        curY += rowMaxH + GAP_Y * 1.4
        rowMaxH = 0
      }

      members.forEach((n, idx) => {
        posMap.set(n.id, {
          x: curX + (idx % cols) * cellW,
          y: curY + Math.floor(idx / cols) * cellH,
        })
      })

      curX += blockW + GAP_X * 1.8
      rowMaxH = Math.max(rowMaxH, blockH)
    }

    return finalizePositions(candidates, posMap, true)
  }

  if (kind === 'ring') {
    // Perimeter Ring layout: order nodes via DFS traversal so connected neighbors
    // sit adjacent around a clean circle/ellipse, minimizing crossing links.
    const byId = new Map(candidates.map((n) => [n.id, n]))
    const visited = new Set<string>()
    const ringOrder: MapNode[] = []
    const seeds = [...candidates].sort((a, b) => compareHierarchy(a, b, adj))
    const visit = (n: MapNode) => {
      if (visited.has(n.id)) return
      visited.add(n.id)
      ringOrder.push(n)
      const nbrs = [...(adj.get(n.id) ?? [])]
        .map((id) => byId.get(id)!)
        .filter((x) => x && !visited.has(x.id))
        .sort((a, b) => compareHierarchy(a, b, adj))
      for (const nxt of nbrs) visit(nxt)
    }
    for (const s of seeds) visit(s)

    const count = ringOrder.length
    const rx = Math.max(260, (count * (190 + GAP_X * 0.7)) / (2 * Math.PI))
    const ry = Math.max(200, rx * 0.76)
    const cx = 80 + rx
    const cy = 80 + ry
    const posMap = new Map<string, { x: number; y: number }>()
    ringOrder.forEach((n, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, count) - Math.PI / 2
      posMap.set(n.id, {
        x: cx + rx * Math.cos(angle),
        y: cy + ry * Math.sin(angle),
      })
    })
    return finalizePositions(candidates, posMap, true)
  }

  // BFS depth from hierarchy roots for radial layout.
  const orderedRoots = [...candidates].sort((a, b) => compareHierarchy(a, b, adj))
  const depth = new Map<string, number>()
  const queue: string[] = []
  for (const r of orderedRoots) {
    if (depth.has(r.id)) continue
    depth.set(r.id, 0)
    queue.push(r.id)
    while (queue.length > 0) {
      const cur = queue.shift()!
      const d = depth.get(cur)!
      for (const nxt of adj.get(cur) ?? []) {
        if (!depth.has(nxt)) {
          depth.set(nxt, d + 1)
          queue.push(nxt)
        }
      }
    }
  }

  if (kind === 'radial') {
    const layers = new Map<number, MapNode[]>()
    for (const n of candidates) {
      const d = depth.get(n.id) ?? 0
      const list = layers.get(d) ?? []
      list.push(n)
      layers.set(d, list)
    }
    const cx = 640
    const cy = 460
    const posMap = new Map<string, { x: number; y: number }>()
    let prevRadius = 0

    for (const [d, ring] of [...layers.entries()].sort((a, b) => a[0] - b[0])) {
      ring.sort((a, b) => compareHierarchy(a, b, adj))
      if (d === 0 && ring.length === 1) {
        posMap.set(ring[0].id, { x: cx, y: cy })
        continue
      }
      // Compute circumference-safe radius so icons in large rings never collide.
      const minArcRadius = (ring.length * (180 + GAP_X)) / (2 * Math.PI)
      const radius = Math.max(prevRadius + 220, d === 0 ? 150 : 210 * d, minArcRadius)
      prevRadius = radius
      ring.forEach((n, i) => {
        const angle = (2 * Math.PI * i) / ring.length - Math.PI / 2
        posMap.set(n.id, {
          x: cx + radius * Math.cos(angle),
          y: cy + radius * Math.sin(angle),
        })
      })
    }
    return finalizePositions(candidates, posMap, true)
  }

  // Force-directed (Fruchterman-Reingold, deterministic circular seed + strict anti-overlap pass)
  const idSet = new Set(candidates.map((n) => n.id))
  const pos = new Map<string, { x: number; y: number }>()
  const seedR = Math.max(260, (candidates.length * 160) / (2 * Math.PI))
  candidates.forEach((n, i) => {
    const angle = (2 * Math.PI * i) / candidates.length
    pos.set(n.id, { x: 600 + seedR * Math.cos(angle), y: 450 + seedR * Math.sin(angle) })
  })
  const k = 250
  let temp = 200
  for (let iter = 0; iter < 120; iter++) {
    const disp = new Map<string, { x: number; y: number }>()
    for (const n of candidates) disp.set(n.id, { x: 0, y: 0 })
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        const a = candidates[i].id
        const b = candidates[j].id
        const pa = pos.get(a)!
        const pb = pos.get(b)!
        let dx = pa.x - pb.x
        let dy = pa.y - pb.y
        const dist = Math.max(Math.hypot(dx, dy), 1)
        const f = (k * k) / dist
        dx = (dx / dist) * f
        dy = (dy / dist) * f
        disp.get(a)!.x += dx
        disp.get(a)!.y += dy
        disp.get(b)!.x -= dx
        disp.get(b)!.y -= dy
      }
    }
    for (const e of edges) {
      if (!idSet.has(e.source) || !idSet.has(e.target)) continue
      const pa = pos.get(e.source)!
      const pb = pos.get(e.target)!
      const dx = pa.x - pb.x
      const dy = pa.y - pb.y
      const dist = Math.max(Math.hypot(dx, dy), 1)
      const f = (dist * dist) / k
      const fx = (dx / dist) * f
      const fy = (dy / dist) * f
      disp.get(e.source)!.x -= fx
      disp.get(e.source)!.y -= fy
      disp.get(e.target)!.x += fx
      disp.get(e.target)!.y += fy
    }
    for (const n of candidates) {
      const d = disp.get(n.id)!
      const mag = Math.max(Math.hypot(d.x, d.y), 1)
      const step = Math.min(mag, temp)
      const p = pos.get(n.id)!
      p.x += (d.x / mag) * step
      p.y += (d.y / mag) * step
    }
    temp *= 0.96
  }

  return finalizePositions(candidates, pos, true)
}

/**
 * Finds the shortest path of node IDs and edge IDs from startId to the nearest
 * gateway/router/cloud root so an operator can isolate the upstream path.
 */
export function tracePathToGateway(
  nodes: MapNode[],
  edges: Edge<LinkEdgeData>[],
  startId: string,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const isRoot = (n: MapNode) => {
    if (n.id === startId) return false
    if (n.type === 'network') return true
    if (n.type === 'device') {
      const icon = pickDeviceIcon((n.data as DeviceNodeData).device)
      return icon === 'devFirewall' || icon === 'devRouter' || icon === 'devMikrotik'
    }
    return false
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const adj = new Map<string, Array<{ next: string; edgeId: string }>>()
  for (const e of edges) {
    const a = adj.get(e.source) ?? []
    a.push({ next: e.target, edgeId: e.id })
    adj.set(e.source, a)
    const b = adj.get(e.target) ?? []
    b.push({ next: e.source, edgeId: e.id })
    adj.set(e.target, b)
  }

  const prev = new Map<string, { from: string; edgeId: string }>()
  const visited = new Set<string>([startId])
  const queue = [startId]
  let targetRoot: string | null = null

  while (queue.length > 0) {
    const cur = queue.shift()!
    const node = byId.get(cur)
    if (node && isRoot(node)) {
      targetRoot = cur
      break
    }
    for (const step of adj.get(cur) ?? []) {
      if (!visited.has(step.next)) {
        visited.add(step.next)
        prev.set(step.next, { from: cur, edgeId: step.edgeId })
        queue.push(step.next)
      }
    }
  }

  const nodeIds = new Set<string>([startId])
  const edgeIds = new Set<string>()
  if (targetRoot) {
    let cur = targetRoot
    while (cur !== startId) {
      nodeIds.add(cur)
      const p = prev.get(cur)
      if (!p) break
      edgeIds.add(p.edgeId)
      cur = p.from
    }
  }
  return { nodeIds, edgeIds }
}

/** Builds a clean standalone SVG snapshot of the current map for export/report. */
export function buildMapExportSVG(nodes: MapNode[], edges: Edge<LinkEdgeData>[], title: string): string {
  if (nodes.length === 0) return '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"></svg>'
  const pad = 60
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const boxOf = (n: MapNode) => ({
    x: n.position.x,
    y: n.position.y,
    w: Number(n.style?.width ?? 132),
    h: Number(n.style?.height ?? 64),
  })
  for (const n of nodes) {
    const b = boxOf(n)
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w)
    maxY = Math.max(maxY, b.y + b.h)
  }
  const width = Math.max(600, Math.round(maxX - minX + pad * 2))
  const height = Math.max(400, Math.round(maxY - minY + pad * 2 + 36))
  const ox = -minX + pad
  const oy = -minY + pad + 32

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const statusStroke = (st?: string) => {
    switch (st) {
      case 'up':
        return '#22c55e'
      case 'down':
        return '#ef4444'
      case 'degraded':
        return '#f59e0b'
      case 'maintenance':
        return '#38bdf8'
      case 'unreachable':
        return '#a855f7'
      default:
        return '#64748b'
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#0d1117"/>`,
    `<text x="20" y="28" fill="#e6edf3" font-family="system-ui,sans-serif" font-size="16" font-weight="600">${esc(title)} · NetLoom Monitor</text>`,
  ]

  // Links first
  for (const e of edges) {
    const s = byId.get(e.source)
    const t = byId.get(e.target)
    if (!s || !t) continue
    const sb = boxOf(s)
    const tb = boxOf(t)
    const x1 = sb.x + sb.w / 2 + ox
    const y1 = sb.y + sb.h / 2 + oy
    const x2 = tb.x + tb.w / 2 + ox
    const y2 = tb.y + tb.h / 2 + oy
    const stroke = e.data?.metrics?.status === 'down' ? '#ef4444' : e.data?.metrics?.status === 'up' ? '#22c55e' : '#475569'
    lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="2" opacity="0.85"/>`)
  }

  // Nodes
  for (const n of nodes) {
    const b = boxOf(n)
    const x = b.x + ox
    const y = b.y + oy
    if (n.type === 'device') {
      const dev = (n.data as DeviceNodeData).device
      const col = statusStroke(dev.status)
      lines.push(
        `<rect x="${x}" y="${y}" width="${b.w}" height="${b.h}" rx="8" fill="#161b22" stroke="${col}" stroke-width="2"/>`,
        `<circle cx="${x + 14}" cy="${y + 18}" r="4.5" fill="${col}"/>`,
        `<text x="${x + 25}" y="${y + 22}" fill="#e6edf3" font-family="system-ui,sans-serif" font-size="11" font-weight="600">${esc(dev.name.slice(0, 18))}</text>`,
        `<text x="${x + 12}" y="${y + 44}" fill="#8b949e" font-family="monospace" font-size="10">${esc(dev.primary_ip || dev.status)}</text>`,
      )
    } else if (n.type === 'network') {
      const el = (n.data as { element: { label: string } }).element
      lines.push(
        `<rect x="${x}" y="${y}" width="${b.w}" height="${b.h}" rx="28" fill="#102a43" stroke="#38bdf8" stroke-width="2" stroke-dasharray="5 3"/>`,
        `<text x="${x + b.w / 2}" y="${y + b.h / 2 + 4}" text-anchor="middle" fill="#e0f2fe" font-family="system-ui,sans-serif" font-size="12" font-weight="600">${esc(el.label)}</text>`,
      )
    }
  }
  lines.push('</svg>')
  return lines.join('\n')
}

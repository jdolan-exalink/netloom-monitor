import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
  type Viewport,
} from '@xyflow/react'
import { api } from '../api/client'
import type { DiagnosticResult, MapElement, MapSnapshotResponse, MapSummary, MapView } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { AddDeviceDialog } from '../components/AddDeviceDialog'
import { PageHeader } from '../components/AppShell'
import { ElementInspector } from '../components/ElementInspector'
import { Icon } from '../components/Icons'
import { EmptyState } from '../components/Indicators'
import { LinkBinderDialog } from '../components/LinkBinderDialog'
import { LinkInspector } from '../components/LinkInspector'
import { DiagnosticModal, MapContextMenu, type ContextMenuItem } from '../components/MapContextMenu'
import { MapSettingsDialog } from '../components/MapSettingsDialog'
import { MapTimeMachine } from '../components/MapTimeMachine'
import { MapToolsDrawer, type MapBookmark } from '../components/MapToolsDrawer'
import { DeviceHoverCard } from '../components/DeviceHoverCard'
import { DeviceInspector } from '../components/DeviceInspector'
import { LinkHoverCard } from '../components/LinkHoverCard'
import { buildMapExportSVG, computeAutoLayout, tracePathToGateway, type AutoLayoutKind } from '../flow/autoLayout'
import {
  buildClusteredGraph,
  computeBlastRadius,
  computeHeatScore,
  computeSpotlight,
  extractSubnets,
  heatColor,
  subnetColor,
  subnetOfIP,
  type ClusterNodeData,
  type XRayMode,
} from '../flow/topologyEngine'
import { GeoMapCanvas } from '../flow/GeoMapCanvas'
import { MapCanvas } from '../flow/MapCanvas'
import {
  alignPositions,
  applyDeviceStatus,
  applyMetricMessage,
  applySecurityBatch,
  boundsOf,
  computeEdgeLabelPositions,
  copySelection,
  DEFAULT_MAP_LAYERS,
  defaultElementRequest,
  distributePositions,
  groupMemberMoves,
  isGroupNode,
  planPaste,
  rewriteGroupIds,
  toFlowEdges,
  toFlowNodes,
  validateConnection,
  type AddableElementKind,
  type AlignMode,
  type CardDensity,
  type ClipboardPayload,
  type DeviceNodeData,
  type DistributeAxis,
  type LinkEdgeData,
  type MapLayers,
  type MapMode,
  type MapNode,
  type MetricMessage,
} from '../flow/mapUtils'
import { useRealtime } from '../realtime/RealtimeContext'
import type { RealtimeMessage } from '../api/types'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'

const clientId = `web-${Math.random().toString(36).slice(2, 10)}`
const PREFS_KEY = 'monitorloom.mapprefs'

type Positions = Record<string, { x: number; y: number }>

function snapshotPositions(nodes: MapNode[]): Positions {
  const out: Positions = {}
  for (const node of nodes) out[node.id] = { x: node.position.x, y: node.position.y }
  return out
}

function viewportKey(mapId: string) {
  return `monitorloom.viewport.${mapId}`
}

function readViewport(mapId: string): Viewport | undefined {
  try {
    const raw = localStorage.getItem(viewportKey(mapId))
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Viewport
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number' || typeof parsed.zoom !== 'number') {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

interface CanvasPrefs {
  showGrid: boolean
  snapEnabled: boolean
}

function readPrefs(): CanvasPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CanvasPrefs>
      return { showGrid: parsed.showGrid !== false, snapEnabled: parsed.snapEnabled !== false }
    }
  } catch {
    // Fall through to the defaults.
  }
  return { showGrid: true, snapEnabled: true }
}

function groupIdOf(node: MapNode): string | null {
  const element = (node.data as { element?: MapElement }).element
  const id = element?.config?.group_id
  return typeof id === 'string' ? id : null
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  const tag = element.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable === true
}

export function MapPage() {
  return (
    <ReactFlowProvider>
      <MapPageInner />
    </ReactFlowProvider>
  )
}

function MapPageInner() {
  const { mapId = '' } = useParams()
  const navigate = useNavigate()
  const { subscribe, status: realtimeStatus } = useRealtime()
  const { canWrite } = useAuth()

  const [view, setView] = useState<MapView | null>(null)
  const [nodes, setNodes, onNodesChange] = useNodesState<MapNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge<LinkEdgeData>>([])
  const [mode, setMode] = useState<MapMode>('operation')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [inspectorId, setInspectorId] = useState<string | null>(null)
  const [selectedLink, setSelectedLink] = useState<string | null>(null)
  const [pendingLink, setPendingLink] = useState<{
    source: MapElement
    target: MapElement
    sourceHandle?: string
    targetHandle?: string
  } | null>(null)
  const [linkDraft, setLinkDraft] = useState<{ active: boolean; sourceId: string | null }>({
    active: false,
    sourceId: null,
  })
  const [showAddDevice, setShowAddDevice] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [liveTick, setLiveTick] = useState(0)
  const [historyTick, setHistoryTick] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const [prefs, setPrefs] = useState<CanvasPrefs>(readPrefs)
  const [clipboard, setClipboard] = useState<ClipboardPayload | null>(null)
  // P2/P3 NOC Pro state: layers, density, search, context menu, diagnostics, GIS & Wallboard.
  const [layers, setLayers] = useState<MapLayers>(DEFAULT_MAP_LAYERS)
  const [density, setDensity] = useState<CardDensity>('dude')
  const [statusFilter, setStatusFilter] = useState<'all' | 'up' | 'degraded' | 'down'>('all')
  const [edgeStyle, setEdgeStyle] = useState<'bezier' | 'smoothstep' | 'straight'>(() => {
    const saved = localStorage.getItem('monitorloom.edgestyle')
    return saved === 'smoothstep' || saved === 'straight' ? saved : 'bezier'
  })
  const [hoveredDevice, setHoveredDevice] = useState<{ nodeId: string; x: number; y: number } | null>(null)
  const [hoveredLink, setHoveredLink] = useState<{ edgeId: string; x: number; y: number } | null>(null)
  const [viewKind, setViewKind] = useState<'logical' | 'geo'>('logical')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [highlightedNodes, setHighlightedNodes] = useState<Set<string>>(new Set())
  const [highlightedEdges, setHighlightedEdges] = useState<Set<string>>(new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; title?: string; items: ContextMenuItem[] } | null>(null)
  const [diagState, setDiagState] = useState<{ title: string; loading: boolean; result: DiagnosticResult | null; error: string } | null>(null)
  const [wallboard, setWallboard] = useState(false)
  const [soundAlerts, setSoundAlerts] = useState(false)
  const [allMaps, setAllMaps] = useState<MapSummary[]>([])
  // Fase A + B: UniFi clustering, Spotlight, Blast Radius, X-Ray, Ports, Time Machine & NOC Drawer.
  const [clusterThreshold, setClusterThreshold] = useState<number>(() => {
    const raw = localStorage.getItem('monitorloom.cluster.threshold')
    const n = raw != null ? Number(raw) : 10
    return Number.isFinite(n) && n >= 0 ? n : 10
  })
  const [expandedParents, setExpandedParents] = useState<Set<string>>(new Set())
  const [collapsedParents, setCollapsedParents] = useState<Set<string>>(new Set())
  const clusteredCountsRef = useRef<Record<string, number>>({})
  const [spotlightNodeId, setSpotlightNodeId] = useState<string | null>(null)
  const [blastNodeId, setBlastNodeId] = useState<string | null>(null)
  const [xrayMode, setXrayMode] = useState<XRayMode>('none')
  const [activeSubnet, setActiveSubnet] = useState<string>('')
  const [showPorts, setShowPorts] = useState(false)
  const [timeMachineOpen, setTimeMachineOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<MapSnapshotResponse | null>(null)
  const [toolsDrawerOpen, setToolsDrawerOpen] = useState(false)
  const [bookmarks, setBookmarks] = useState<MapBookmark[]>([])
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const t = useT()

  const flowRef = useRef<ReactFlowInstance<MapNode, Edge<LinkEdgeData>> | null>(null)
  const nodesRef = useRef<MapNode[]>([])
  const edgesRef = useRef<Edge<LinkEdgeData>[]>([])
  const viewRef = useRef<MapView | null>(null)
  const modeRef = useRef<MapMode>(mode)
  const selectedRef = useRef<Set<string>>(new Set())
  const mapPageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const usedNativeFs = useRef(false)
  const history = useRef<Positions[]>([])
  const future = useRef<Positions[]>([])
  const skipReload = useRef(false)
  const groupDrag = useRef<{ id: string; x: number; y: number; members: Array<{ id: string; x: number; y: number }> } | null>(null)

  nodesRef.current = nodes
  edgesRef.current = edges
  viewRef.current = view
  modeRef.current = mode
  selectedRef.current = selectedIds

  const loadMap = useCallback(
    async (silent = false) => {
      if (!mapId) return
      if (!silent) setLoading(true)
      try {
        const data = await api.map(mapId)
        skipReload.current = true
        setView(data)
        setNodes(toFlowNodes(data, modeRef.current, density))
        setEdges(toFlowEdges(data))
        setError('')
      } catch (err) {
        // tr() reads the active translator at call time; adding t to this
        // callback's deps would refetch the map on every language switch.
        setError(err instanceof Error ? err.message : tr('No se pudo cargar el mapa'))
      } finally {
        setLoading(false)
        window.setTimeout(() => {
          skipReload.current = false
        }, 0)
      }
    },
    [mapId, setEdges, setNodes],
  )

  useEffect(() => {
    void loadMap()
  }, [loadMap])

  // Load map hierarchy list (for quick nested map navigation) and per-map bookmarks.
  useEffect(() => {
    api.maps().then((r) => setAllMaps(r.items)).catch(() => undefined)
    try {
      const raw = localStorage.getItem(`monitorloom.bookmarks.${mapId}`)
      setBookmarks(raw ? (JSON.parse(raw) as MapBookmark[]) : [])
    } catch {
      setBookmarks([])
    }
    setSpotlightNodeId(null)
    setBlastNodeId(null)
    setSnapshot(null)
    setTimeMachineOpen(false)
    setExpandedParents(new Set())
    try {
      const rawCollapsed = localStorage.getItem(`monitorloom.collapsed.${mapId}`)
      const ids = rawCollapsed ? (JSON.parse(rawCollapsed) as string[]) : []
      setCollapsedParents(new Set(Array.isArray(ids) ? ids : []))
    } catch {
      setCollapsedParents(new Set())
    }
  }, [mapId])

  const saveBookmark = useCallback(
    (name: string) => {
      const vp = flowRef.current?.getViewport()
      if (!vp) return
      const next = [...bookmarks, { id: `${Date.now()}`, name, viewport: vp }]
      setBookmarks(next)
      localStorage.setItem(`monitorloom.bookmarks.${mapId}`, JSON.stringify(next))
    },
    [bookmarks, mapId],
  )

  const deleteBookmark = useCallback(
    (id: string) => {
      const next = bookmarks.filter((b) => b.id !== id)
      setBookmarks(next)
      localStorage.setItem(`monitorloom.bookmarks.${mapId}`, JSON.stringify(next))
    },
    [bookmarks, mapId],
  )

  const applyBookmark = useCallback((bm: MapBookmark) => {
    void flowRef.current?.setViewport(bm.viewport, { duration: 350 })
  }, [])

  const extractToSubmap = useCallback(
    async (ids: string[], defaultName = '') => {
      if (ids.length === 0 || !mapId) return
      const name = window.prompt(t('Nombre del nuevo submapa anidado:'), defaultName || t('Nuevo submapa'))
      if (!name || !name.trim()) return
      setSaveState('saving')
      try {
        await api.extractSubmap(mapId, name.trim(), ids)
        setSaveState('saved')
        setSelectedIds(new Set())
        setInspectorId(null)
        await loadMap(true)
        api.maps().then((r) => setAllMaps(r.items)).catch(() => undefined)
      } catch (err) {
        setSaveState('error')
        setError(err instanceof Error ? err.message : t('No se pudo crear el submapa'))
      }
    },
    [loadMap, mapId, t],
  )

  const fitSelection = useCallback(() => {
    const ids = [...selectedRef.current]
    if (ids.length === 0) return
    void flowRef.current?.fitView({
      nodes: ids.map((id) => ({ id })),
      padding: 0.25,
      duration: 300,
    })
  }, [])

  const persistCollapsedParents = useCallback(
    (next: Set<string>) => {
      try {
        localStorage.setItem(`monitorloom.collapsed.${mapId}`, JSON.stringify([...next]))
      } catch {
        // Ignore storage quota errors.
      }
    },
    [mapId],
  )

  const handleExpandCluster = useCallback(
    (parentId: string) => {
      setExpandedParents((prev) => new Set(prev).add(parentId))
      setCollapsedParents((prev) => {
        const next = new Set(prev)
        next.delete(parentId)
        persistCollapsedParents(next)
        return next
      })
    },
    [persistCollapsedParents],
  )

  const handleToggleBranchCluster = useCallback(
    (parentId: string) => {
      const currentlyClustered = (clusteredCountsRef.current[parentId] ?? 0) > 0
      if (currentlyClustered) {
        handleExpandCluster(parentId)
        return
      }
      setExpandedParents((prev) => {
        const next = new Set(prev)
        next.delete(parentId)
        return next
      })
      setCollapsedParents((prev) => {
        const next = new Set(prev)
        next.add(parentId)
        persistCollapsedParents(next)
        return next
      })
    },
    [handleExpandCluster, persistCollapsedParents],
  )

  const focusDeviceById = useCallback(
    (deviceId: string) => {
      const node = nodesRef.current.find((n) => n.type === 'device' && (n.data as DeviceNodeData).device.id === deviceId)
      if (!node) return
      const w = Number(node.style?.width ?? 144)
      const h = Number(node.style?.height ?? 92)
      void flowRef.current?.setCenter(node.position.x + w / 2, node.position.y + h / 2, { zoom: 1.35, duration: 420 })
      setHighlightedNodes(new Set([node.id]))
      setHighlightedEdges(new Set())
      window.setTimeout(() => setHighlightedNodes(new Set()), 3500)
    },
    [],
  )

  useEffect(() => {
    // Rebuild node data when switching between edit and operation mode without
    // touching positions, so the viewport and layout are preserved.
    if (!viewRef.current) return
    setNodes((current) =>
      current.map((node) => ({
        ...node,
        data: { ...node.data, mode },
      })),
    )
  }, [mode, setNodes])

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  }, [prefs])

  const pushHistory = useCallback(() => {
    history.current.push(snapshotPositions(nodesRef.current))
    if (history.current.length > 60) history.current.shift()
    future.current = []
    setHistoryTick((tick) => tick + 1)
  }, [])

  const setLocalPositions = useCallback(
    (positions: Positions) => {
      setNodes((current) =>
        current.map((node) => {
          const position = positions[node.id]
          return position ? { ...node, position: { x: position.x, y: position.y } } : node
        }),
      )
    },
    [setNodes],
  )

  const applyPositions = useCallback(
    (positions: Positions) => {
      setLocalPositions(positions)
      const updates = Object.entries(positions).map(([id, position]) => ({ id, x: position.x, y: position.y }))
      if (updates.length > 0) {
        setSaveState('saving')
        void api
          .saveLayout(mapId, updates, clientId)
          .then(() => setSaveState('saved'))
          .catch((err: Error) => {
            setSaveState('error')
            setError(err.message)
          })
      }
    },
    [mapId, setLocalPositions],
  )

  const undo = useCallback(() => {
    const previous = history.current.pop()
    if (!previous) return
    future.current.push(snapshotPositions(nodesRef.current))
    applyPositions(previous)
    setHistoryTick((tick) => tick + 1)
  }, [applyPositions])

  const redo = useCallback(() => {
    const next = future.current.pop()
    if (!next) return
    history.current.push(snapshotPositions(nodesRef.current))
    applyPositions(next)
    setHistoryTick((tick) => tick + 1)
  }, [applyPositions])

  const onNodeDragStart = useCallback(
    (node: Node) => {
      if (modeRef.current !== 'edit') return
      // Snapshot before the movement so undo restores the pre-drag layout.
      pushHistory()
      if (!isGroupNode(node)) {
        groupDrag.current = null
        return
      }
      groupDrag.current = {
        id: node.id,
        x: node.position.x,
        y: node.position.y,
        members: nodesRef.current
          .filter((item) => item.id !== node.id && groupIdOf(item) === node.id)
          .map((item) => ({ id: item.id, x: item.position.x, y: item.position.y })),
      }
    },
    [pushHistory],
  )

  const saveDragged = useCallback(
    (node: Node) => {
      if (mode !== 'edit') return
      const updates: Array<{ id: string; x: number; y: number }> = [
        { id: node.id, x: node.position.x, y: node.position.y },
      ]
      if (isGroupNode(node) && groupDrag.current?.id === node.id) {
        const dx = node.position.x - groupDrag.current.x
        const dy = node.position.y - groupDrag.current.y
        for (const member of groupDrag.current.members) {
          updates.push({ id: member.id, x: member.x + dx, y: member.y + dy })
        }
      }
      groupDrag.current = null
      const positions: Positions = {}
      for (const update of updates) positions[update.id] = { x: update.x, y: update.y }
      setLocalPositions(positions)
      setSaveState('saving')
      api
        .saveLayout(mapId, updates, clientId)
        .then(() => setSaveState('saved'))
        .catch((err: Error) => {
          setSaveState('error')
          setError(err.message)
        })
    },
    [mapId, mode, setLocalPositions],
  )

  // Dragging a group moves its members with it. The extra position changes are
  // appended to the same batch so React Flow applies them atomically.
  const handleNodesChange = useCallback(
    (changes: NodeChange<MapNode>[]) => {
      if (mode !== 'edit') {
        onNodesChange(changes)
        return
      }
      const touched = new Set(changes.filter((change) => change.type === 'position').map((change) => change.id))
      const extra: NodeChange<MapNode>[] = []
      for (const change of changes) {
        if (change.type === 'dimensions' && change.resizing === false && change.dimensions) {
          const { width, height } = change.dimensions
          if (width > 10 && height > 10) {
            void api
              .patchElement(mapId, change.id, { width: Math.round(width), height: Math.round(height) })
              .catch(() => undefined)
          }
          continue
        }
        if (change.type !== 'position' || !change.position) continue
        const node = nodesRef.current.find((item) => item.id === change.id)
        if (!node || !isGroupNode(node)) continue
        const dx = change.position.x - node.position.x
        const dy = change.position.y - node.position.y
        if (dx === 0 && dy === 0) continue
        for (const move of groupMemberMoves(nodesRef.current, change.id, dx, dy)) {
          if (touched.has(move.id)) continue
          extra.push({ type: 'position', id: move.id, position: { x: move.x, y: move.y }, dragging: change.dragging })
        }
      }
      onNodesChange(extra.length > 0 ? [...changes, ...extra] : changes)
    },
    [mapId, mode, onNodesChange],
  )

  const align = useCallback(
    (direction: AlignMode) => {
      if (mode !== 'edit') return
      const positions = alignPositions(nodesRef.current, selectedRef.current, direction)
      if (positions.length === 0) return
      pushHistory()
      const map: Positions = {}
      for (const item of positions) map[item.id] = { x: item.x, y: item.y }
      applyPositions(map)
    },
    [applyPositions, mode, pushHistory],
  )

  const distribute = useCallback(
    (axis: DistributeAxis) => {
      if (mode !== 'edit') return
      const positions = distributePositions(nodesRef.current, selectedRef.current, axis)
      if (positions.length === 0) return
      pushHistory()
      const map: Positions = {}
      for (const item of positions) map[item.id] = { x: item.x, y: item.y }
      applyPositions(map)
    },
    [applyPositions, mode, pushHistory],
  )

  const toggleGroupCollapse = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const runAutoLayout = useCallback(
    (kind: AutoLayoutKind) => {
      const moves = computeAutoLayout(nodesRef.current, edgesRef.current, kind, selectedRef.current)
      if (moves.length === 0) return
      pushHistory()
      const map: Positions = {}
      for (const item of moves) map[item.id] = { x: item.x, y: item.y }
      applyPositions(map)
      window.setTimeout(() => void flowRef.current?.fitView({ padding: 0.2, duration: 300 }), 80)
    },
    [applyPositions, pushHistory],
  )

  const exportSVG = useCallback(() => {
    const svg = buildMapExportSVG(nodesRef.current, edgesRef.current, viewRef.current?.map.name || 'Mapa')
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(viewRef.current?.map.name || 'mapa').replace(/[^a-z0-9-_]+/gi, '_')}.svg`
    a.click()
    URL.revokeObjectURL(url)
  }, [])

  const exportPNG = useCallback(() => {
    const svg = buildMapExportSVG(nodesRef.current, edgesRef.current, viewRef.current?.map.name || 'Mapa')
    const img = new Image()
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(img, 0, 0)
        const a = document.createElement('a')
        a.href = canvas.toDataURL('image/png')
        a.download = `${(viewRef.current?.map.name || 'mapa').replace(/[^a-z0-9-_]+/gi, '_')}.png`
        a.click()
      }
      URL.revokeObjectURL(url)
    }
    img.src = url
  }, [])

  const runDiagnostic = useCallback(
    async (deviceId: string, deviceName: string, kind: 'ping' | 'traceroute' | 'snmp') => {
      const label =
        kind === 'ping' ? `Ping · ${deviceName}` : kind === 'traceroute' ? `Traceroute · ${deviceName}` : `SNMP Walk · ${deviceName}`
      setDiagState({ title: label, loading: true, result: null, error: '' })
      try {
        const res =
          kind === 'ping'
            ? await api.deviceToolPing(deviceId)
            : kind === 'traceroute'
              ? await api.deviceToolTraceroute(deviceId)
              : await api.deviceToolSNMP(deviceId, { community: 'public', sync_interfaces: true })
        setDiagState({ title: label, loading: false, result: res, error: '' })
        if (kind === 'snmp' && res.interfaces_synced) void loadMap(true)
      } catch (err) {
        setDiagState({
          title: label,
          loading: false,
          result: null,
          error: err instanceof Error ? err.message : t('No se pudo ejecutar la herramienta'),
        })
      }
    },
    [loadMap, t],
  )

  const focusNode = useCallback((nodeId: string) => {
    const node = nodesRef.current.find((n) => n.id === nodeId)
    if (!node) return
    const w = Number(node.style?.width ?? 132)
    const h = Number(node.style?.height ?? 64)
    void flowRef.current?.setCenter(node.position.x + w / 2, node.position.y + h / 2, { zoom: 1.25, duration: 400 })
    setHighlightedNodes(new Set([nodeId]))
    setHighlightedEdges(new Set())
    window.setTimeout(() => setHighlightedNodes(new Set()), 3500)
  }, [])

  // Wallboard / Kiosk auto-rotation between maps every 30s.
  useEffect(() => {
    if (!wallboard) return
    api.maps().then((r) => setAllMaps(r.items)).catch(() => undefined)
  }, [wallboard])

  useEffect(() => {
    if (!wallboard || allMaps.length < 2) return
    const timer = window.setInterval(() => {
      const idx = allMaps.findIndex((m) => m.id === mapId)
      const next = allMaps[(idx + 1) % allMaps.length]
      if (next) navigate(`/maps/${next.id}`)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [allMaps, mapId, navigate, wallboard])

  const fit = useCallback(() => {
    void flowRef.current?.fitView({ padding: 0.2, duration: 300 })
  }, [])

  const toggleFullscreen = useCallback(async () => {
    if (fullscreen) {
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen()
        } catch {
          // Ignore browser restriction; CSS maximize exit below still applies.
        }
      }
      usedNativeFs.current = false
      setFullscreen(false)
      window.setTimeout(() => void flowRef.current?.fitView({ padding: 0.16, duration: 240 }), 120)
      return
    }
    setFullscreen(true)
    const target = mapPageRef.current ?? canvasRef.current
    if (target && typeof target.requestFullscreen === 'function') {
      try {
        await target.requestFullscreen()
        usedNativeFs.current = true
      } catch {
        // Fallback: CSS .map-page.is-maximized already fills 100vw x 100vh.
        usedNativeFs.current = false
      }
    }
    window.setTimeout(() => void flowRef.current?.fitView({ padding: 0.16, duration: 240 }), 120)
  }, [fullscreen])

  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) {
        usedNativeFs.current = true
        setFullscreen(true)
      } else if (usedNativeFs.current) {
        usedNativeFs.current = false
        setFullscreen(false)
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  /* ------------------------------------------------------- element editing */

  const addDecor = useCallback(
    async (kind: AddableElementKind) => {
      if (mode !== 'edit' || !mapId) return
      const rect = canvasRef.current?.getBoundingClientRect()
      const center = flowRef.current?.screenToFlowPosition
        ? flowRef.current.screenToFlowPosition({
            x: (rect?.left ?? 0) + (rect?.width ?? 600) / 2,
            y: (rect?.top ?? 0) + (rect?.height ?? 400) / 2,
          })
        : { x: 0, y: 0 }
      setSaveState('saving')
      try {
        const body = defaultElementRequest(kind, { x: Math.round(center.x - 120), y: Math.round(center.y - 60) })
        const created = await api.addElement(mapId, body)
        setSaveState('saved')
        await loadMap(true)
        setNodes((current) => current.map((node) => ({ ...node, selected: node.id === created.id })))
      } catch (err) {
        setSaveState('error')
        setError(err instanceof Error ? err.message : t('No se pudo agregar el elemento'))
      }
    },
    [loadMap, mapId, mode, setNodes, t],
  )

  const copySelectionNow = useCallback((): ClipboardPayload | null => {
    const payload = copySelection(
      viewRef.current?.elements ?? [],
      viewRef.current?.links ?? [],
      selectedRef.current,
    )
    if (!payload) {
      setError(t('Seleccioná al menos un elemento para copiar.'))
      return null
    }
    setClipboard(payload)
    setError('')
    return payload
  }, [t])

  const pasteNow = useCallback(
    async (offset: { x: number; y: number }, payload: ClipboardPayload | null) => {
      if (!payload || !mapId) return
      const existing = new Map<string, string>()
      for (const element of viewRef.current?.elements ?? []) {
        if (element.kind === 'device' && element.device_id) existing.set(element.device_id, element.id)
      }
      const plan = planPaste(payload, offset, existing)
      if (plan.elements.length === 0 && plan.links.length === 0) {
        setError(t('No hay elementos pegables en el portapapeles del mapa.'))
        return
      }
      setSaveState('saving')
      setError('')
      try {
        const idMap: Record<string, string> = {}
        for (const item of plan.elements) {
          const created = await api.addElement(mapId, {
            kind: item.kind,
            device_id: item.device_id ?? undefined,
            label: item.label,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
            config: rewriteGroupIds(item.config, idMap),
          })
          idMap[item.key] = created.id
        }
        for (const link of plan.links) {
          const source = idMap[link.source_key] ?? link.source_key
          const target = idMap[link.target_key] ?? link.target_key
          await api
            .createLink(mapId, {
              source_element_id: source,
              target_element_id: target,
              source_interface_id: link.source_interface_id ?? undefined,
              target_interface_id: link.target_interface_id ?? undefined,
              source_handle: link.source_handle,
              target_handle: link.target_handle,
              label: link.label,
            })
            .catch(() => undefined)
        }
        setSaveState('saved')
        await loadMap(true)
      } catch (err) {
        setSaveState('error')
        setError(err instanceof Error ? err.message : t('No se pudo pegar la selección'))
      }
    },
    [loadMap, mapId, t],
  )

  const duplicateSelection = useCallback(async () => {
    const payload = copySelectionNow()
    if (!payload) return
    await pasteNow({ x: 32, y: 32 }, payload)
  }, [copySelectionNow, pasteNow])

  const deleteSelection = useCallback(async () => {
    const ids = [...selectedRef.current]
    if (ids.length === 0 || mode !== 'edit') return
    const elements = viewRef.current?.elements ?? []
    const chosen = elements.filter((element) => ids.includes(element.id))
    if (chosen.length === 0) return
    const hasDevices = chosen.some((element) => element.kind === 'device')
    const message = hasDevices
      ? t('¿Eliminar {n} elemento(s) del mapa? Los dispositivos permanecen en el inventario.', { n: chosen.length })
      : t('¿Eliminar {n} elemento(s) del mapa?', { n: chosen.length })
    if (!window.confirm(message)) return
    setSaveState('saving')
    const results = await Promise.allSettled(chosen.map((element) => api.deleteElement(mapId, element.id)))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed && failed.status === 'rejected') {
      setSaveState('error')
      setError(failed.reason instanceof Error ? failed.reason.message : t('No se pudieron eliminar los elementos'))
      return
    }
    setSaveState('saved')
    setSelectedIds(new Set())
    setInspectorId(null)
    await loadMap(true)
  }, [loadMap, mapId, mode, t])

  const groupSelection = useCallback(async () => {
    if (mode !== 'edit' || selectedRef.current.size < 2) return
    const bounds = boundsOf(nodesRef.current, selectedRef.current)
    if (!bounds) return
    const members = (viewRef.current?.elements ?? []).filter((element) => selectedRef.current.has(element.id))
    setSaveState('saving')
    try {
      const group = await api.addElement(mapId, {
        kind: 'group',
        label: 'Grupo',
        x: bounds.x - 24,
        y: bounds.y - 40,
        width: bounds.width + 48,
        height: bounds.height + 64,
        config: {},
      })
      for (const member of members) {
        await api.patchElement(mapId, member.id, {
          config: { ...member.config, group_id: group.id },
        })
      }
      setSaveState('saved')
      await loadMap(true)
    } catch (err) {
      setSaveState('error')
      setError(err instanceof Error ? err.message : t('No se pudo crear el grupo'))
    }
  }, [loadMap, mapId, mode, t])

  const ungroupSelection = useCallback(async () => {
    if (mode !== 'edit') return
    const groupId = [...selectedRef.current].find((id) => {
      const node = nodesRef.current.find((item) => item.id === id)
      return isGroupNode(node)
    })
    if (!groupId) return
    const members = (viewRef.current?.elements ?? []).filter(
      (element) => element.config.group_id === groupId && element.id !== groupId,
    )
    setSaveState('saving')
    try {
      for (const member of members) {
        const config = { ...member.config }
        delete config.group_id
        await api.patchElement(mapId, member.id, { config })
      }
      await api.deleteElement(mapId, groupId)
      setSaveState('saved')
      setSelectedIds(new Set())
      await loadMap(true)
    } catch (err) {
      setSaveState('error')
      setError(err instanceof Error ? err.message : t('No se pudo desagrupar'))
    }
  }, [loadMap, mapId, mode, t])

  /* ------------------------------------------------------------ shortcuts */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (modifier && key === 'k') {
        event.preventDefault()
        setSearchOpen((v) => !v)
        window.setTimeout(() => searchInputRef.current?.focus(), 20)
        return
      }
      if (key === 'escape') {
        setSearchOpen(false)
        setContextMenu(null)
        setHighlightedNodes(new Set())
        setHighlightedEdges(new Set())
        setSpotlightNodeId(null)
        setBlastNodeId(null)
        setLinkDraft({ active: false, sourceId: null })
        setFullscreen(false)
      }
      if (!isTypingTarget(event.target) && !modifier) {
        if (key === '+' || key === '=') {
          event.preventDefault()
          void flowRef.current?.zoomIn({ duration: 160 })
          return
        }
        if (key === '-') {
          event.preventDefault()
          void flowRef.current?.zoomOut({ duration: 160 })
          return
        }
        if (key === '0') {
          event.preventDefault()
          void flowRef.current?.zoomTo(1, { duration: 200 })
          return
        }
        if (key === 'f') {
          event.preventDefault()
          fit()
          return
        }
        if (/^[1-9]$/.test(key)) {
          const bm = bookmarks[Number(key) - 1]
          if (bm) {
            event.preventDefault()
            applyBookmark(bm)
            return
          }
        }
      }
      if (canWrite && !isTypingTarget(event.target) && modifier && key === 'z' && !event.shiftKey) {
        if (history.current.length > 0) {
          event.preventDefault()
          undo()
          return
        }
      }
      if (canWrite && !isTypingTarget(event.target) && modifier && (key === 'y' || (key === 'z' && event.shiftKey))) {
        if (future.current.length > 0) {
          event.preventDefault()
          redo()
          return
        }
      }
      if (modeRef.current !== 'edit' || isTypingTarget(event.target)) return
      if (modifier && key === 'c') {
        event.preventDefault()
        copySelectionNow()
        return
      }
      if (modifier && key === 'v') {
        event.preventDefault()
        void pasteNow({ x: 32, y: 32 }, clipboard)
        return
      }
      if (modifier && key === 'd') {
        event.preventDefault()
        void duplicateSelection()
        return
      }
      if (modifier && key === 'z' && !event.shiftKey) {
        event.preventDefault()
        undo()
        return
      }
      if (modifier && (key === 'y' || (key === 'z' && event.shiftKey))) {
        event.preventDefault()
        redo()
        return
      }
      if (key === 'escape') {
        setSelectedIds(new Set())
        setSelectedLink(null)
        setInspectorId(null)
        return
      }
      if (key === 'delete' || key === 'backspace') {
        event.preventDefault()
        void deleteSelection()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [applyBookmark, bookmarks, canWrite, clipboard, copySelectionNow, deleteSelection, duplicateSelection, fit, pasteNow, redo, undo])

  // Realtime updates: metrics, device state, security and cross-client map edits.
  useEffect(() => {
    if (!mapId) return
    return subscribe(mapId, (message: RealtimeMessage) => {
      if (message.type === 'metric.sample') {
        const payload = message.data as MetricMessage
        const result = applyMetricMessage(nodesRef.current, edgesRef.current, payload)
        setNodes(result.nodes)
        setEdges(result.edges)
        setLiveTick((tick) => tick + 1)
        return
      }
      if (message.type === 'device.status') {
        const payload = message.data as { device_id: string; status?: string }
        setNodes((current) => applyDeviceStatus(current, payload))
        if (soundAlerts && payload.status === 'down') playAlertBeep()
        setLiveTick((tick) => tick + 1)
        return
      }
      if (message.type === 'security.event') {
        const payload = message.data as { device_id: string; id?: string }
        if (payload?.device_id) {
          setNodes((current) => applySecurityBatch(current, payload.device_id, 1))
          setLiveTick((tick) => tick + 1)
        }
        return
      }
      if (message.type === 'security.batch') {
        const payload = message.data as { device_id: string; accepted?: number }
        if (payload?.device_id && (payload.accepted ?? 0) > 0) {
          setNodes((current) => applySecurityBatch(current, payload.device_id, payload.accepted ?? 0))
          setLiveTick((tick) => tick + 1)
        }
        return
      }
      if (message.type === 'map.updated') {
        const payload = message.data as { map_id?: string; origin?: string; deleted?: boolean }
        if (payload?.map_id === mapId && payload.origin !== clientId && !skipReload.current) {
          void loadMap(true)
        }
      }
    })
  }, [loadMap, mapId, setEdges, setNodes, subscribe])

  const inspectorElement = useMemo(
    () => view?.elements.find((element) => element.id === inspectorId) ?? null,
    [inspectorId, view],
  )
  const linkElement = useMemo(
    () => view?.links.find((link) => link.id === selectedLink) ?? null,
    [selectedLink, view],
  )

  // Exactly one non-device element selected → its property panel.
  const propertyElement = useMemo(() => {
    if (inspectorId || selectedIds.size !== 1) return null
    const id = [...selectedIds][0]
    const element = view?.elements.find((item) => item.id === id)
    if (!element || element.kind === 'device') return null
    return element
  }, [inspectorId, selectedIds, view])

  const selectedGroupId = useMemo(() => {
    if (selectedIds.size !== 1) return null
    const id = [...selectedIds][0]
    const node = nodes.find((item) => item.id === id)
    return isGroupNode(node) ? id : null
  }, [nodes, selectedIds])

  const existingDeviceIds = useMemo(
    () => new Set((view?.elements ?? []).filter((element) => element.device_id).map((element) => element.device_id as string)),
    [view],
  )

  const selectedConnectableIds = useMemo(() => {
    const out: string[] = []
    for (const id of selectedIds) {
      const n = nodes.find((item) => item.id === id)
      if (n && (n.type === 'device' || n.type === 'network' || n.type === 'portal')) {
        out.push(id)
      }
    }
    return out
  }, [nodes, selectedIds])

  const openLinkBetween = useCallback(
    (sourceId: string, targetId: string) => {
      const curView = viewRef.current
      if (!curView) return
      const sourceEl = curView.elements.find((e) => e.id === sourceId)
      const targetEl = curView.elements.find((e) => e.id === targetId)
      const sourceNode = nodesRef.current.find((n) => n.id === sourceId)
      const targetNode = nodesRef.current.find((n) => n.id === targetId)
      const problem = validateConnection(sourceNode, targetNode)
      if (problem) {
        setError(problem)
        return
      }
      if (!sourceEl || !targetEl) return
      // Choose cleanest handles automatically from relative coordinates.
      const dx = (targetNode?.position.x ?? targetEl.x) - (sourceNode?.position.x ?? sourceEl.x)
      const dy = (targetNode?.position.y ?? targetEl.y) - (sourceNode?.position.y ?? sourceEl.y)
      let sourceHandle = 'bottom'
      let targetHandle = 'top'
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        sourceHandle = dx >= 0 ? 'right' : 'left'
        targetHandle = dx >= 0 ? 'left' : 'right'
      } else if (dy < 0) {
        sourceHandle = 'top'
        targetHandle = 'bottom'
      }
      setError('')
      setLinkDraft({ active: false, sourceId: null })
      setPendingLink({ source: sourceEl, target: targetEl, sourceHandle, targetHandle })
    },
    [],
  )

  function onConnect(connection: Connection) {
    if (!view) return
    const source = view.elements.find((element) => element.id === connection.source)
    const target = view.elements.find((element) => element.id === connection.target)
    const problem = validateConnection(
      nodes.find((node) => node.id === connection.source),
      nodes.find((node) => node.id === connection.target),
    )
    if (problem) {
      setError(problem)
      return
    }
    if (!source || !target) return
    setError('')
    setPendingLink({
      source,
      target,
      sourceHandle: connection.sourceHandle || undefined,
      targetHandle: connection.targetHandle || undefined,
    })
  }

  async function confirmLink(payload: {
    source_interface_id: string
    target_interface_id: string
    source_handle: string
    target_handle: string
    label: string
    config: Record<string, unknown>
    detectedUplink?: {
      deviceId: string
      switchDeviceId: string
      switchName: string
      switchInterfaceId: string
      switchPortName: string
      proxmoxIface: string
      mac?: string
      vlan?: number
      source?: string
    }
  }) {
    if (!pendingLink) return
    const { detectedUplink, ...linkBody } = payload
    await api.createLink(mapId, {
      source_element_id: pendingLink.source.id,
      target_element_id: pendingLink.target.id,
      ...linkBody,
    })
    if (detectedUplink) {
      // Persist the switch port uplink metadata on the endpoint device so the switch port
      // is displayed on the device card, hover tooltip, and inspector.
      await api
        .bindProxmoxUplink(detectedUplink.deviceId, {
          proxmox_iface: detectedUplink.proxmoxIface,
          switch_device_id: detectedUplink.switchDeviceId,
          switch_interface_id: detectedUplink.switchInterfaceId,
          switch_port_name: detectedUplink.switchPortName,
          mac: detectedUplink.mac,
          vlan: detectedUplink.vlan,
          source: detectedUplink.source,
        })
        .catch(() => undefined)
    }
    setPendingLink(null)
    await loadMap(true)
  }

  function onNodeDoubleClick(node: Node) {
    if (node.type === 'portal' && view) {
      const element = view.elements.find((item) => item.id === node.id)
      const target = element?.config.target_map_id
      if (typeof target === 'string' && target) navigate(`/maps/${target}`)
      return
    }
    if (node.type === 'cluster') {
      const clusterData = node.data as ClusterNodeData
      if (clusterData?.parentId) handleExpandCluster(clusterData.parentId)
      return
    }
    if (node.type === 'device') {
      const data = node.data as DeviceNodeData
      const hasBranch = (data.leafCount ?? 0) >= 1 || (data.clusteredCount ?? 0) > 0
      if (hasBranch) {
        handleToggleBranchCluster(node.id)
        return
      }
      setInspectorId(node.id)
    }
  }

  const openNodeContextMenu = useCallback(
    (node: Node, coords: { x: number; y: number }) => {
      if (node.type === 'device') {
        const devData = node.data as DeviceNodeData
        const d = devData.device
        const ip = d.primary_ip || d.hostname
        const branchLeafCount = devData.leafCount ?? 0
        const branchClusteredCount = devData.clusteredCount ?? 0
        const items: ContextMenuItem[] = [
          { id: 'inspect', label: t('Ver inspector / telemetría'), onClick: () => setInspectorId(node.id) },
        ]
        if (canWrite) {
          items.push({
            id: 'start-link',
            label: t('Conectar enlace desde aquí…'),
            onClick: () => {
              setInspectorId(null)
              setLinkDraft({ active: true, sourceId: node.id })
            },
          })
        }
        if (branchLeafCount >= 1 || branchClusteredCount > 0) {
          items.push({
            id: 'toggle-branch',
            label:
              branchClusteredCount > 0
                ? t('Expandir rama (+{n} equipos)', { n: branchClusteredCount })
                : t('Compactar rama ({n} equipos)', { n: branchLeafCount }),
            onClick: () => handleToggleBranchCluster(node.id),
          })
        }
        items.push(
          { id: 'ping', label: t('Ping en vivo'), dividerBefore: true, onClick: () => void runDiagnostic(d.id, d.name, 'ping') },
          { id: 'trace', label: t('Traceroute'), onClick: () => void runDiagnostic(d.id, d.name, 'traceroute') },
          { id: 'snmp', label: t('SNMP Walk + Sincronizar interfaces'), onClick: () => void runDiagnostic(d.id, d.name, 'snmp') },
          {
            id: 'path',
            label: t('Resaltar ruta al Gateway'),
            dividerBefore: true,
            onClick: () => {
              const traced = tracePathToGateway(nodesRef.current, edgesRef.current, node.id)
              setHighlightedNodes(traced.nodeIds)
              setHighlightedEdges(traced.edgeIds)
            },
          },
          {
            id: 'spotlight',
            label: spotlightNodeId === node.id ? t('Salir de Spotlight') : t('Enfocar rama (Spotlight)'),
            onClick: () => {
              setBlastNodeId(null)
              setSpotlightNodeId((cur) => (cur === node.id ? null : node.id))
            },
          },
          {
            id: 'blast',
            label: blastNodeId === node.id ? t('Cerrar simulación de falla') : t('Simular falla (Blast Radius)'),
            onClick: () => {
              setSpotlightNodeId(null)
              setBlastNodeId((cur) => (cur === node.id ? null : node.id))
            },
          },
        )
        if (canWrite) {
          items.push({
            id: 'extract-submap',
            label:
              selectedRef.current.size >= 2 && selectedRef.current.has(node.id)
                ? t('Mover {n} seleccionados a submapa…', { n: selectedRef.current.size })
                : t('Mover equipo a submapa nuevo…'),
            dividerBefore: true,
            onClick: () => {
              const ids =
                selectedRef.current.size >= 2 && selectedRef.current.has(node.id)
                  ? [...selectedRef.current]
                  : [node.id]
              void extractToSubmap(ids, d.name)
            },
          })
        }
        if (ip) {
          items.push({
            id: 'web',
            label: t('Abrir administración web (HTTPS)'),
            dividerBefore: true,
            onClick: () => window.open(`https://${ip}`, '_blank', 'noopener,noreferrer'),
          })
          items.push({ id: 'ssh', label: `SSH (${ip})`, onClick: () => { window.location.href = `ssh://${ip}` } })
          if (d.vendor === 'MikroTik') {
            items.push({ id: 'winbox', label: `WinBox (${ip})`, onClick: () => { window.location.href = `winbox://${ip}` } })
          }
          if (d.vendor?.toLowerCase().includes('proxmox') || d.config?.icon === 'devProxmox') {
            items.push({
              id: 'proxmox-ui',
              label: `Proxmox VE (:8006)`,
              onClick: () => window.open(`https://${ip}:8006`, '_blank', 'noopener,noreferrer'),
            })
          }
        }
        if (canWrite) {
          if (d.status === 'maintenance') {
            items.push({
              id: 'maint-clear',
              label: t('Finalizar mantenimiento'),
              dividerBefore: true,
              onClick: () => void api.deviceMaintenance(d.id, { clear: true }).then(() => void loadMap(true)),
            })
          } else {
            items.push({
              id: 'maint-1h',
              label: t('Poner en mantenimiento (1 hora)'),
              dividerBefore: true,
              onClick: () => void api.deviceMaintenance(d.id, { duration_minutes: 60 }).then(() => void loadMap(true)),
            })
            items.push({
              id: 'maint-4h',
              label: t('Poner en mantenimiento (4 horas)'),
              onClick: () => void api.deviceMaintenance(d.id, { duration_minutes: 240 }).then(() => void loadMap(true)),
            })
          }
        }
        setContextMenu({ x: coords.x, y: coords.y, title: `${d.name}${ip ? ` · ${ip}` : ''}`, items })
        return
      }
      const el = (node.data as { element?: MapElement }).element
      const genericItems: ContextMenuItem[] = [
        {
          id: 'select',
          label: t('Propiedades'),
          onClick: () => setSelectedIds(new Set([node.id])),
        },
      ]
      if (canWrite && el?.kind === 'group') {
        genericItems.push({
          id: 'group-to-submap',
          label: t('Convertir grupo en submapa…'),
          dividerBefore: true,
          onClick: () => void extractToSubmap([node.id], el.label || t('Submapa')),
        })
      }
      setContextMenu({
        x: coords.x,
        y: coords.y,
        title: el?.label || node.type,
        items: genericItems,
      })
    },
    [blastNodeId, canWrite, extractToSubmap, handleToggleBranchCluster, loadMap, runDiagnostic, spotlightNodeId, t],
  )

  const openEdgeContextMenu = useCallback(
    (edge: Edge<LinkEdgeData>, coords: { x: number; y: number }) => {
      const items: ContextMenuItem[] = [
        {
          id: 'inspect-link',
          label: t('Inspeccionar / editar enlace'),
          onClick: () => {
            setInspectorId(null)
            setSelectedLink(edge.id)
          },
        },
      ]
      if (mode === 'edit') {
        items.push({
          id: 'del-link',
          label: t('Eliminar enlace'),
          danger: true,
          dividerBefore: true,
          onClick: async () => {
            if (!window.confirm(t('¿Eliminar este enlace del mapa? No se modifica el inventario.'))) return
            await api.deleteLink(mapId, edge.id)
            setSelectedLink(null)
            void loadMap(true)
          },
        })
      }
      setContextMenu({ x: coords.x, y: coords.y, title: edge.data?.link.label || t('Enlace'), items })
    },
    [loadMap, mapId, mode, t],
  )

  const openPaneContextMenu = useCallback(
    (coords: { x: number; y: number }) => {
      const items: ContextMenuItem[] = [
        { id: 'fit', label: t('Ajustar vista'), onClick: fit },
        {
          id: 'clear-hi',
          label: t('Limpiar resaltados'),
          onClick: () => {
            setHighlightedNodes(new Set())
            setHighlightedEdges(new Set())
          },
        },
      ]
      if (canWrite) {
        items.push(
          {
            id: 'layout-h',
            label: t('Ordenar por jerarquía (sin superponer)'),
            dividerBefore: true,
            onClick: () => runAutoLayout('hierarchical'),
          },
          {
            id: 'layout-lr',
            label: t('Ordenar horizontal (Izq → Der)'),
            onClick: () => runAutoLayout('hierarchical-lr'),
          },
          {
            id: 'layout-deoverlap',
            label: t('Separar solo íconos pisados'),
            onClick: () => runAutoLayout('deoverlap'),
          },
        )
      }
      if (mode === 'edit') {
        items.push(
          { id: 'add-dev', label: t('Agregar dispositivo…'), dividerBefore: true, onClick: () => setShowAddDevice(true) },
          { id: 'add-net', label: t('Agregar Red / Nube'), onClick: () => void addDecor('network') },
          { id: 'add-portal', label: t('Agregar Submapa (portal)'), onClick: () => void addDecor('portal') },
          { id: 'add-note', label: t('Agregar Nota'), onClick: () => void addDecor('note') },
        )
      }
      setContextMenu({ x: coords.x, y: coords.y, items })
    },
    [addDecor, canWrite, fit, mode, runAutoLayout, t],
  )

  const subnets = useMemo(() => extractSubnets(nodes), [nodes])

  const spotlight = useMemo(
    () => (spotlightNodeId ? computeSpotlight(nodes, edges, spotlightNodeId) : null),
    [edges, nodes, spotlightNodeId],
  )

  const blast = useMemo(
    () => (blastNodeId ? computeBlastRadius(nodes, edges, blastNodeId) : null),
    [blastNodeId, edges, nodes],
  )

  const handleClusterMemberSelect = useCallback(
    (nodeId: string) => {
      // Find which parent owns this leaf, expand it, then open the inspector and focus it.
      const edge = edgesRef.current.find((e) => e.source === nodeId || e.target === nodeId)
      if (edge) {
        const parentId = edge.source === nodeId ? edge.target : edge.source
        handleExpandCluster(parentId)
      }
      setInspectorId(nodeId)
      window.setTimeout(() => focusNode(nodeId), 60)
    },
    [focusNode, handleExpandCluster],
  )

  const styledNodes = useMemo(() => {
    const hasHighlight = highlightedNodes.size > 0
    return nodes
      .filter((node) => {
        if (!layers.groups && isGroupNode(node)) return false
        const gid = groupIdOf(node)
        if (gid && collapsedGroups.has(gid) && !isGroupNode(node)) return false
        return true
      })
      .map((node) => {
        if (node.type === 'device') {
          const baseData = node.data as DeviceNodeData
          const snapDev = snapshot?.devices[baseData.device.id]
          const effectiveDevice = snapDev ? { ...baseData.device, status: snapDev.status } : baseData.device
          const effectiveMetrics = snapDev ? { ...baseData.metrics, ...snapDev.metrics } : baseData.metrics

          const isProblem =
            effectiveDevice.status === 'down' ||
            effectiveDevice.status === 'degraded' ||
            effectiveDevice.status === 'unreachable' ||
            (baseData.monitors?.down ?? 0) > 0
          const matchesStatusFilter =
            statusFilter === 'all' ||
            (statusFilter === 'up' && effectiveDevice.status === 'up') ||
            (statusFilter === 'down' && effectiveDevice.status === 'down') ||
            (statusFilter === 'degraded' &&
              (effectiveDevice.status === 'degraded' || effectiveDevice.status === 'unreachable'))
          const devSubnet = subnetOfIP(effectiveDevice.primary_ip)
          const matchesSubnet = xrayMode !== 'subnet' || !activeSubnet || devSubnet === activeSubnet
          const matchesSpotlight = !spotlight || spotlight.focusedNodes.has(node.id)
          const matchesBlast = !blast || blast.impactedNodes.has(node.id)
          const dimmed =
            (layers.problemsOnly && !isProblem) ||
            !matchesStatusFilter ||
            !matchesSubnet ||
            !matchesSpotlight ||
            (blast !== null && !matchesBlast) ||
            (hasHighlight && !highlightedNodes.has(node.id))

          let xrayColor: string | undefined
          let xrayBadge: string | undefined
          if (xrayMode === 'subnet' && devSubnet) {
            xrayColor = subnetColor(devSubnet)
            xrayBadge = devSubnet.replace('.0/24', '')
          } else if (xrayMode === 'heatmap') {
            const score = computeHeatScore(effectiveMetrics, effectiveDevice.status)
            xrayColor = heatColor(score)
            xrayBadge =
              effectiveDevice.status === 'down'
                ? 'DOWN'
                : effectiveMetrics.cpu_percent !== undefined
                  ? `CPU ${effectiveMetrics.cpu_percent.toFixed(0)}%`
                  : effectiveMetrics.latency_ms !== undefined
                    ? `${effectiveMetrics.latency_ms.toFixed(0)}ms`
                    : `${Math.round(score * 100)}%`
          }

          const curW = Number(node.style?.width ?? 144)
          const curH = Number(node.style?.height ?? 92)
          const height =
            density === 'dude'
              ? Math.max(92, curH)
              : density === 'detailed'
                ? 92
                : density === 'standard'
                  ? 76
                  : curH
          const width =
            density === 'dude'
              ? Math.max(144, curW)
              : density === 'detailed'
                ? Math.max(164, curW)
                : curW
          const nextStyle = curW === width && curH === height ? node.style : { ...node.style, width, height }
          return {
            ...node,
            style: nextStyle,
            data: {
              ...baseData,
              device: effectiveDevice,
              metrics: effectiveMetrics,
              density,
              dimmed,
              highlighted:
                highlightedNodes.has(node.id) ||
                (spotlight !== null && node.id === spotlightNodeId) ||
                (linkDraft.active && linkDraft.sourceId === node.id),
              showServices: layers.services,
              showLatency: layers.latency,
              xrayColor,
              xrayBadge,
              blastImpacted: blast?.impactedNodes.has(node.id) ?? false,
              blastOrigin: blast?.failedNodeId === node.id,
            },
          }
        }
        if (node.type === 'network') {
          const curW = Number(node.style?.width ?? 140)
          const curH = Number(node.style?.height ?? 86)
          const nextW = Math.max(140, curW)
          const nextH = Math.max(86, curH)
          if (curW === nextW && curH === nextH) return node
          return {
            ...node,
            style: { ...node.style, width: nextW, height: nextH },
          }
        }
        if (isGroupNode(node)) {
          const collapsed = collapsedGroups.has(node.id)
          return {
            ...node,
            style: collapsed ? { ...node.style, height: 42 } : node.style,
            data: {
              ...node.data,
              collapsed,
              onToggleCollapse: toggleGroupCollapse,
            },
          }
        }
        return node
      })
  }, [
    activeSubnet,
    blast,
    collapsedGroups,
    density,
    highlightedNodes,
    layers.groups,
    layers.latency,
    layers.problemsOnly,
    layers.services,
    linkDraft.active,
    linkDraft.sourceId,
    nodes,
    snapshot,
    spotlight,
    spotlightNodeId,
    statusFilter,
    toggleGroupCollapse,
    xrayMode,
  ])

  const handleLinkHover = useCallback((edgeId: string | null, coords?: { x: number; y: number }) => {
    if (!edgeId || !coords) {
      setHoveredLink(null)
      return
    }
    setHoveredDevice(null)
    setHoveredLink({ edgeId, x: coords.x, y: coords.y })
  }, [])

  const { displayNodes, displayEdges } = useMemo(() => {
    const visibleIds = new Set(styledNodes.map((n) => n.id))
    const visibleEdges = edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target))

    // In edit mode disable auto-clustering (threshold 0) while preserving manual per-device collapses
    // so double-clicking a Proxmox host / switch compacts & expands its branch in any mode.
    const clustered = buildClusteredGraph(styledNodes, visibleEdges, {
      threshold: mode === 'operation' ? clusterThreshold : 0,
      expandedParents,
      collapsedParents,
      keepProblemsOut: true,
      onExpand: handleExpandCluster,
      onToggleParent: handleToggleBranchCluster,
      onSelectMember: handleClusterMemberSelect,
    })
    clusteredCountsRef.current = clustered.clusteredCounts

    const labelTs = computeEdgeLabelPositions(clustered.nodes, clustered.edges)
    const nodeNames = new Map<string, string>()
    for (const n of clustered.nodes) {
      if (n.type === 'device') {
        nodeNames.set(n.id, (n.data as DeviceNodeData).device.name)
      } else {
        const lbl = (n.data as { element?: MapElement }).element?.label
        if (lbl) nodeNames.set(n.id, lbl)
      }
    }

    const finalEdges = clustered.edges.map((e) => {
      const base = e.data as LinkEdgeData
      const snapLink = snapshot?.links[e.id]
      const metrics = snapLink
        ? {
            ...base.metrics,
            rx_bps: snapLink.rx_bps,
            tx_bps: snapLink.tx_bps,
            utilization: snapLink.utilization,
            status: snapLink.status,
          }
        : base.metrics
      const dimmed =
        (spotlight !== null && !spotlight.focusedEdges.has(e.id)) ||
        (blast !== null && !blast.impactedEdges.has(e.id))
      return {
        ...e,
        data: {
          ...base,
          metrics,
          showTraffic: base.metrics?.source === 'cluster' ? false : layers.traffic,
          showLabel: layers.labels,
          showPorts,
          highlighted: highlightedEdges.has(e.id) || (spotlight !== null && spotlight.focusedEdges.has(e.id)),
          blastImpacted: blast?.impactedEdges.has(e.id) ?? false,
          dimmed,
          labelT: labelTs[e.id] ?? 0.5,
          defaultRouting: edgeStyle,
          sourceName: base.sourceName ?? nodeNames.get(e.source),
          targetName: base.targetName ?? nodeNames.get(e.target),
          onLabelHover: handleLinkHover,
        },
      }
    })

    return { displayNodes: clustered.nodes, displayEdges: finalEdges }
  }, [
    blast,
    clusterThreshold,
    collapsedParents,
    edgeStyle,
    edges,
    expandedParents,
    handleClusterMemberSelect,
    handleExpandCluster,
    handleLinkHover,
    handleToggleBranchCluster,
    highlightedEdges,
    layers.labels,
    layers.traffic,
    mode,
    showPorts,
    snapshot,
    spotlight,
    styledNodes,
  ])

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return nodes
      .filter((n) => {
        if (n.type === 'device') {
          const d = (n.data as DeviceNodeData).device
          return (
            d.name.toLowerCase().includes(q) ||
            (d.primary_ip || '').toLowerCase().includes(q) ||
            (d.mac || '').toLowerCase().includes(q) ||
            (d.vendor || '').toLowerCase().includes(q)
          )
        }
        const label = (n.data as { element?: MapElement }).element?.label || ''
        return label.toLowerCase().includes(q)
      })
      .slice(0, 10)
  }, [nodes, searchQuery])

  const canUndo = history.current.length > 0
  const canRedo = future.current.length > 0
  const counts = useMemo(() => {
    const devs = (view?.elements ?? []).filter((e) => e.kind === 'device' && e.device)
    return {
      devices: devs.length,
      up: devs.filter((e) => e.device?.status === 'up').length,
      down: devs.filter((e) => e.device?.status === 'down').length,
      degraded: devs.filter((e) => e.device?.status === 'degraded' || e.device?.status === 'unreachable').length,
      links: view?.links.length ?? 0,
      children: view?.child_maps.length ?? 0,
    }
  }, [view])
  const historyFlag = historyTick
  const selectionCount = selectedIds.size
  const background = (view?.map.background ?? {}) as { variant?: string; color?: string; image?: string }
  const backgroundVariant = background.variant ?? 'dots'
  const backgroundImage = background.image ? safeBackgroundImage(background.image) : null

  const linkSourceElement = useMemo(
    () => (linkElement ? view?.elements.find((e) => e.id === linkElement.source_element_id) : undefined),
    [linkElement, view],
  )
  const linkTargetElement = useMemo(
    () => (linkElement ? view?.elements.find((e) => e.id === linkElement.target_element_id) : undefined),
    [linkElement, view],
  )

  if (loading && !view) {
    return <div className="loading-block">{t('Cargando mapa…')}</div>
  }

  if (!view) {
    return (
      <div className="stack">
        <PageHeader title={t('Mapa')} subtitle={t('No se pudo abrir el mapa solicitado.')} />
        {error ? <div className="form-error">{error}</div> : null}
        <EmptyState title={t('Mapa no disponible')}>
          <Link to="/maps">{t('Volver a la lista de mapas')}</Link>
        </EmptyState>
      </div>
    )
  }

  return (
    <div ref={mapPageRef} className={`map-page ${wallboard ? 'is-wallboard' : ''} ${fullscreen ? 'is-maximized' : ''}`}>
      <div className="map-toolbar">
        <div className="map-breadcrumb">
          <Link to="/maps" className="crumb-link">
            {t('Mapas')}
          </Link>
          <span aria-hidden="true">/</span>
          {view.parent_map ? (
            <>
              <Link to={`/maps/${view.parent_map.id}`} className="crumb-link">
                {view.parent_map.name}
              </Link>
              <span aria-hidden="true">/</span>
            </>
          ) : null}
          <strong>{view.map.name}</strong>
          {allMaps.length > 1 ? (
            <select
              className="toolbar-select compact"
              value={view.map.id}
              onChange={(e) => {
                if (e.target.value && e.target.value !== view.map.id) navigate(`/maps/${e.target.value}`)
              }}
              aria-label={t('Cambiar de mapa o submapa')}
              title={t('Saltar a otro mapa o submapa')}
            >
              {allMaps.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.parent_map_id ? `↳ ${m.name}` : m.name} ({m.device_count})
                </option>
              ))}
            </select>
          ) : null}
          <span className="map-counts">
            {t('{d} equipos · {l} enlaces', { d: counts.devices, l: counts.links })}
            {counts.down > 0 ? <span className="rollup-pill down">{counts.down} ↓</span> : null}
            {counts.degraded > 0 ? <span className="rollup-pill degraded">{counts.degraded} !</span> : null}
            {counts.children > 0 ? ` · ${t('{n} submapas', { n: counts.children })}` : ''}
          </span>
        </div>

        <div className="map-actions">
          <div className="segmented" role="group" aria-label={t('Modo de mapa')}>
            <button
              className={mode === 'operation' ? 'active' : ''}
              onClick={() => setMode('operation')}
              title={t('Modo operación: sin edición')}
            >
              <Icon name="operation" size={15} /> {t('Operación')}
            </button>
            {canWrite ? (
              <button className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')} title={t('Modo edición')}>
                <Icon name="edit" size={15} /> {t('Edición')}
              </button>
            ) : null}
          </div>

          <div className="segmented" role="group" aria-label={t('Tipo de vista')}>
            <button className={viewKind === 'logical' ? 'active' : ''} onClick={() => setViewKind('logical')}>
              {t('Topología')}
            </button>
            <button className={viewKind === 'geo' ? 'active' : ''} onClick={() => setViewKind('geo')}>
              {t('Geo / GIS')}
            </button>
          </div>

          {canWrite && viewKind === 'logical' ? (
            <div className="tool-group">
              {selectedConnectableIds.length === 2 ? (
                <button
                  type="button"
                  className="button primary small"
                  onClick={() => openLinkBetween(selectedConnectableIds[0], selectedConnectableIds[1])}
                  title={t('Crear enlace entre los 2 equipos seleccionados (Ctrl+Clic)')}
                >
                  <Icon name="link" size={14} /> {t('Enlazar (2)')}
                </button>
              ) : (
                <button
                  type="button"
                  className={`button ${linkDraft.active ? 'primary' : 'ghost'} small`}
                  onClick={() => {
                    setInspectorId(null)
                    setLinkDraft((cur) => (cur.active ? { active: false, sourceId: null } : { active: true, sourceId: null }))
                  }}
                  title={t('Crear enlace eligiendo primero origen y luego destino (o seleccioná 2 equipos con Ctrl+Clic)')}
                >
                  <Icon name="link" size={14} /> {linkDraft.active ? t('Cancelar enlace') : t('+ Enlace')}
                </button>
              )}
              <button
                type="button"
                className="button ghost small"
                onClick={() => runAutoLayout('hierarchical')}
                title={t('Ordena automáticamente el mapa por jerarquía de red sin que se pisen los íconos (Ctrl+Z para deshacer)')}
              >
                ⇅ {t('Ordenar jerarquía')}
              </button>
              <select
                className="toolbar-select"
                value=""
                aria-label={t('Más modos de ordenamiento')}
                onChange={(e) => {
                  const kind = e.target.value as AutoLayoutKind
                  if (kind) runAutoLayout(kind)
                  e.target.value = ''
                }}
              >
                <option value="">{t('Ordenar…')}</option>
                <option value="hierarchical">{t('Jerárquico (Arriba → Abajo)')}</option>
                <option value="hierarchical-lr">{t('Jerárquico (Izq → Der)')}</option>
                <option value="deoverlap">{t('Solo separar íconos pisados')}</option>
                <option value="radial">{t('Radial (desde Core)')}</option>
                <option value="force">{t('Fuerza orgánica')}</option>
                <option value="grid">{t('Grilla por jerarquía')}</option>
              </select>
              {mode !== 'edit' && canUndo ? (
                <button className="icon-button" onClick={undo} title={t('Deshacer ordenamiento (Ctrl+Z)')}>
                  <Icon name="undo" size={16} />
                </button>
              ) : null}
            </div>
          ) : null}

          {mode === 'edit' && viewKind === 'logical' ? (
            <>
              <div className="tool-group" key={historyFlag}>
                <button className="icon-button" onClick={undo} disabled={!canUndo} title={t('Deshacer (Ctrl+Z)')}>
                  <Icon name="undo" size={16} />
                </button>
                <button className="icon-button" onClick={redo} disabled={!canRedo} title={t('Rehacer (Ctrl+Shift+Z)')}>
                  <Icon name="redo" size={16} />
                </button>
              </div>
              <div className="tool-group">
                <button className="icon-button" onClick={() => align('left')} disabled={selectionCount < 2} title={t('Alinear a la izquierda')}>⇤</button>
                <button className="icon-button" onClick={() => align('right')} disabled={selectionCount < 2} title={t('Alinear a la derecha')}>⇥</button>
                <button className="icon-button" onClick={() => align('top')} disabled={selectionCount < 2} title={t('Alinear arriba')}>⇧</button>
                <button className="icon-button" onClick={() => align('bottom')} disabled={selectionCount < 2} title={t('Alinear abajo')}>⇩</button>
                <button className="icon-button" onClick={() => align('center-h')} disabled={selectionCount < 2} title={t('Centrar horizontalmente')}>↔</button>
                <button className="icon-button" onClick={() => align('center-v')} disabled={selectionCount < 2} title={t('Centrar verticalmente')}>↕</button>
                <button className="icon-button" onClick={() => distribute('horizontal')} disabled={selectionCount < 3} title={t('Distribuir horizontalmente')}>⇹</button>
                <button className="icon-button" onClick={() => distribute('vertical')} disabled={selectionCount < 3} title={t('Distribuir verticalmente')}>⇳</button>
              </div>
              <div className="tool-group">
                <button className="button ghost small" onClick={copySelectionNow} disabled={selectionCount === 0} title={t('Copiar (Ctrl+C)')}>
                  {t('Copiar')}
                </button>
                <button className="button ghost small" onClick={() => void pasteNow({ x: 32, y: 32 }, clipboard)} disabled={!clipboard} title={t('Pegar (Ctrl+V)')}>
                  {t('Pegar')}
                </button>
                <button className="button ghost small" onClick={() => void duplicateSelection()} disabled={selectionCount === 0} title={t('Duplicar (Ctrl+D)')}>
                  {t('Duplicar')}
                </button>
                <button className="button danger small" onClick={() => void deleteSelection()} disabled={selectionCount === 0} title={t('Eliminar (Supr)')}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
              <div className="tool-group">
                <button
                  className="button ghost small"
                  onClick={() => void groupSelection()}
                  disabled={selectionCount < 2 || Boolean(selectedGroupId)}
                  title={t('Agrupar la selección')}
                >
                  {t('Agrupar')}
                </button>
                <button
                  className="button ghost small"
                  onClick={() => void ungroupSelection()}
                  disabled={!selectedGroupId}
                  title={t('Desagrupar')}
                >
                  {t('Desagrupar')}
                </button>
                <button
                  className="button ghost small"
                  onClick={() => void extractToSubmap([...selectedRef.current])}
                  disabled={selectionCount === 0}
                  title={t('Mueve la selección a un submapa hijo y deja un Portal vivo conectado')}
                >
                  ↗ {t('A submapa')}
                </button>
              </div>
              <div className="tool-group">
                <select
                  className="toolbar-select"
                  value=""
                  aria-label={t('Agregar elemento')}
                  onChange={(event) => {
                    const kind = event.target.value as AddableElementKind
                    if (kind) void addDecor(kind)
                    event.target.value = ''
                  }}
                >
                  <option value="">{t('Agregar…')}</option>
                  <option value="network">{t('Red / Nube')}</option>
                  <option value="portal">{t('Submapa (portal)')}</option>
                  <option value="note">{t('Nota')}</option>
                  <option value="text">{t('Texto')}</option>
                  <option value="shape">{t('Figura')}</option>
                  <option value="image">{t('Imagen')}</option>
                </select>
                <button className="button primary small" onClick={() => setShowAddDevice(true)}>
                  <Icon name="plus" size={15} /> {t('Dispositivo')}
                </button>
              </div>
            </>
          ) : null}

          <div className="tool-group">
            <button
              className={`button ghost small ${searchOpen ? 'active' : ''}`}
              onClick={() => {
                setSearchOpen((v) => !v)
                window.setTimeout(() => searchInputRef.current?.focus(), 20)
              }}
              title={t('Buscar equipo (Ctrl+K)')}
            >
              {t('Buscar')}
            </button>
            <select
              className="toolbar-select"
              value=""
              aria-label={t('Exportar mapa')}
              onChange={(e) => {
                if (e.target.value === 'svg') exportSVG()
                else if (e.target.value === 'png') exportPNG()
                e.target.value = ''
              }}
            >
              <option value="">{t('Exportar…')}</option>
              <option value="svg">SVG</option>
              <option value="png">PNG</option>
            </select>
            <button
              className={`button ghost small ${wallboard ? 'active' : ''}`}
              onClick={() => {
                setWallboard((v) => !v)
                if (!wallboard) setMode('operation')
              }}
              title={t('Modo TV / Wallboard con rotación automática')}
            >
              {wallboard ? t('Salir TV') : 'TV'}
            </button>
            <button className="icon-button" onClick={fit} title={t('Ajustar vista')}>
              <Icon name="fit" size={16} />
            </button>
            <button
              className={`icon-button ${fullscreen ? 'active' : ''}`}
              onClick={() => void toggleFullscreen()}
              title={fullscreen ? t('Salir de pantalla completa (Esc)') : t('Maximizar mapa')}
              aria-label={fullscreen ? t('Salir de pantalla completa') : t('Maximizar mapa')}
            >
              <Icon name={fullscreen ? 'collapse' : 'expand'} size={16} />
            </button>
            <button className="icon-button" onClick={() => setShowSettings(true)} title={t('Configuración del mapa')}>
              <Icon name="settings" size={16} />
            </button>
          </div>

          <div className={`save-state save-${saveState}`}>
            {mode === 'edit'
              ? saveState === 'saving'
                ? t('Guardando…')
                : saveState === 'error'
                  ? t('Error al guardar')
                  : saveState === 'saved'
                    ? t('Guardado')
                    : t('Autoguardado')
              : realtimeStatus === 'open'
                ? t('Tiempo real')
                : t('Sin tiempo real')}
          </div>
        </div>
      </div>

      {/* Clickable KPI Status Filter Bar (MonitorLoom NOC aesthetic) */}
      {!wallboard && viewKind === 'logical' ? (
        <div className="map-kpi-bar" role="group" aria-label={t('Resumen de estado')}>
          <button
            type="button"
            className={`map-kpi-card ${statusFilter === 'all' ? 'active' : ''}`}
            onClick={() => {
              setStatusFilter('all')
              setLayers((p) => ({ ...p, problemsOnly: false }))
            }}
          >
            <span className="map-kpi-icon">
              <Icon name="devices" size={18} />
            </span>
            <div className="map-kpi-info">
              <small>{t('Dispositivos')}</small>
              <strong>{counts.devices}</strong>
            </div>
            <span className="map-kpi-sub">{counts.links} {t('enlaces')}</span>
          </button>

          <button
            type="button"
            className={`map-kpi-card kpi-up ${statusFilter === 'up' ? 'active' : ''}`}
            onClick={() => {
              setStatusFilter((cur) => (cur === 'up' ? 'all' : 'up'))
              setLayers((p) => ({ ...p, problemsOnly: false }))
            }}
          >
            <span className="map-kpi-icon">✓</span>
            <div className="map-kpi-info">
              <small>{t('Operativos')}</small>
              <strong>{counts.up}</strong>
            </div>
            <span className="map-kpi-sub">{t('Estables')}</span>
          </button>

          <button
            type="button"
            className={`map-kpi-card kpi-degraded ${statusFilter === 'degraded' ? 'active' : ''}`}
            onClick={() => {
              setStatusFilter((cur) => (cur === 'degraded' ? 'all' : 'degraded'))
              setLayers((p) => ({ ...p, problemsOnly: false }))
            }}
          >
            <span className="map-kpi-icon">!</span>
            <div className="map-kpi-info">
              <small>{t('Degradados')}</small>
              <strong>{counts.degraded}</strong>
            </div>
            <span className="map-kpi-sub">{t('Revisar')}</span>
          </button>

          <button
            type="button"
            className={`map-kpi-card kpi-down ${statusFilter === 'down' ? 'active' : ''}`}
            onClick={() => {
              setStatusFilter((cur) => (cur === 'down' ? 'all' : 'down'))
              setLayers((p) => ({ ...p, problemsOnly: false }))
            }}
          >
            <span className="map-kpi-icon">×</span>
            <div className="map-kpi-info">
              <small>{t('Caídos')}</small>
              <strong>{counts.down}</strong>
            </div>
            <span className="map-kpi-sub">{t('Incidentes')}</span>
          </button>
        </div>
      ) : null}

      {/* NOC Layers, Density & Quick-Filter strip */}
      {viewKind === 'logical' ? (
        <div className="map-noc-strip">
          <div className="noc-layers">
            <span className="noc-strip-label">{t('Capas')}:</span>
            {(
              [
                ['traffic', t('Tráfico')],
                ['latency', t('Latencia')],
                ['services', t('Servicios')],
                ['labels', t('Etiquetas')],
                ['groups', t('Grupos')],
                ['problemsOnly', t('Solo problemas')],
              ] as Array<[keyof MapLayers, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`layer-chip ${layers[key] ? 'active' : ''}`}
                onClick={() => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`layer-chip ${showPorts ? 'active' : ''}`}
              onClick={() => setShowPorts((v) => !v)}
              title={t('Mostrar nombres de puertos en los extremos de cada enlace')}
            >
              {t('Puertos')}
            </button>
          </div>
          <div className="noc-right-controls">
            <span className="noc-strip-label">{t('Agrupar')}:</span>
            <select
              className="toolbar-select compact"
              value={clusterThreshold}
              onChange={(e) => {
                const n = Number(e.target.value)
                setClusterThreshold(n)
                localStorage.setItem('monitorloom.cluster.threshold', String(n))
                setExpandedParents(new Set())
                setCollapsedParents(new Set())
              }}
              aria-label={t('Compactar hojas automáticamente')}
              title={t('Compacta ramas con más de N equipos hoja en una burbuja +N (estilo UniFi)')}
            >
              <option value={0}>{t('Off')}</option>
              <option value={5}>&gt; 5</option>
              <option value={8}>&gt; 8</option>
              <option value={10}>&gt; 10</option>
              <option value={15}>&gt; 15</option>
            </select>
            <span className="noc-strip-label">{t('Rayos X')}:</span>
            <select
              className="toolbar-select compact"
              value={xrayMode}
              onChange={(e) => {
                setXrayMode(e.target.value as XRayMode)
                setActiveSubnet('')
              }}
              aria-label={t('Modo Rayos X')}
            >
              <option value="none">{t('Normal')}</option>
              <option value="subnet">{t('Subredes')}</option>
              <option value="heatmap">{t('Heatmap')}</option>
            </select>
            <span className="noc-strip-label">{t('Enlaces')}:</span>
            <select
              className="toolbar-select compact"
              value={edgeStyle}
              onChange={(e) => {
                const next = e.target.value as 'bezier' | 'smoothstep' | 'straight'
                setEdgeStyle(next)
                localStorage.setItem('monitorloom.edgestyle', next)
              }}
              aria-label={t('Estilo de enlaces')}
            >
              <option value="bezier">{t('Curvos')}</option>
              <option value="smoothstep">{t('Ortogonal')}</option>
              <option value="straight">{t('Rectos')}</option>
            </select>
            <span className="noc-strip-label">{t('Tarjeta')}:</span>
            <select
              className="toolbar-select compact"
              value={density}
              onChange={(e) => setDensity(e.target.value as CardDensity)}
              aria-label={t('Densidad de tarjetas')}
            >
              <option value="dude">{t('Hardware NOC')}</option>
              <option value="compact">{t('Compacta')}</option>
              <option value="standard">{t('Estándar (IP/RTT)')}</option>
              <option value="detailed">{t('NOC (CPU/RAM/Srv)')}</option>
            </select>
            <button
              type="button"
              className={`layer-chip ${timeMachineOpen ? 'active' : ''}`}
              onClick={() => {
                if (timeMachineOpen) {
                  setTimeMachineOpen(false)
                  setSnapshot(null)
                } else {
                  setTimeMachineOpen(true)
                }
              }}
              title={t('Reproducir estados y métricas históricas reales (últimas 24h)')}
            >
              ⏱ {t('Time Machine')}
            </button>
            <button
              type="button"
              className={`layer-chip ${toolsDrawerOpen ? 'active' : ''}`}
              onClick={() => setToolsDrawerOpen((v) => !v)}
              title={t('Feed en vivo, Vistas guardadas y Auto-enlaces MNDP/LLDP')}
            >
              ☰ NOC
            </button>
            <button
              type="button"
              className={`layer-chip ${soundAlerts ? 'active' : ''}`}
              onClick={() => setSoundAlerts((v) => !v)}
              title={t('Sonido de alerta cuando cae un equipo')}
            >
              {soundAlerts ? t('Audio ON') : t('Audio OFF')}
            </button>
            {highlightedNodes.size > 0 || highlightedEdges.size > 0 || spotlightNodeId || blastNodeId ? (
              <button
                type="button"
                className="layer-chip active"
                onClick={() => {
                  setHighlightedNodes(new Set())
                  setHighlightedEdges(new Set())
                  setSpotlightNodeId(null)
                  setBlastNodeId(null)
                }}
              >
                {t('Limpiar filtro')} ×
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* X-Ray Subnet filter bar */}
      {viewKind === 'logical' && xrayMode === 'subnet' && subnets.length > 0 ? (
        <div className="map-xray-strip">
          <span className="noc-strip-label">{t('Subredes')}:</span>
          <button
            type="button"
            className={`layer-chip ${activeSubnet === '' ? 'active' : ''}`}
            onClick={() => setActiveSubnet('')}
          >
            {t('Todas')}
          </button>
          {subnets.map((s) => (
            <button
              key={s.subnet}
              type="button"
              className={`layer-chip ${activeSubnet === s.subnet ? 'active' : ''}`}
              style={{ borderColor: s.color }}
              onClick={() => setActiveSubnet((cur) => (cur === s.subnet ? '' : s.subnet))}
            >
              <i className="dot" style={{ background: s.color, marginRight: 5 }} />
              <span className="mono">{s.subnet}</span> ({s.count})
            </button>
          ))}
        </div>
      ) : null}

      {/* Blast Radius impact banner */}
      {blast ? (
        <div className="map-blast-banner">
          <span>
            ⚠ <strong>{t('Simulación de falla (Blast Radius)')}:</strong>{' '}
            {t('{d} equipos y {s} servicios monitoreados perderían conectividad si este nodo se apaga.', {
              d: blast.impactedNodes.size,
              s: blast.impactedServices,
            })}
          </span>
          <button type="button" className="button ghost tiny" onClick={() => setBlastNodeId(null)}>
            {t('Salir de simulación')}
          </button>
        </div>
      ) : null}

      {linkDraft.active ? (
        <div className="banner" style={{ background: 'rgba(20, 184, 166, 0.16)', borderColor: 'var(--accent)', color: 'var(--text)' }}>
          <span>
            <Icon name="link" size={14} />{' '}
            {linkDraft.sourceId
              ? t('Modo enlace (2/2): hacé clic en el equipo DESTINO para conectarlo con {src} · Esc para cancelar', {
                  src:
                    view.elements.find((e) => e.id === linkDraft.sourceId)?.device?.name ||
                    view.elements.find((e) => e.id === linkDraft.sourceId)?.label ||
                    t('Origen'),
                })
              : t('Modo enlace (1/2): hacé clic en el primer equipo (ORIGEN) · también podés seleccionar 2 equipos con Ctrl+Clic')}
          </span>
          <button
            type="button"
            className="button ghost tiny"
            onClick={() => setLinkDraft({ active: false, sourceId: null })}
          >
            {t('Cancelar')}
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="form-error dismissible">
          <span>{error}</span>
          <button className="icon-button" onClick={() => setError('')} aria-label={t('Cerrar aviso')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}

      <div
        className={`map-canvas ${fullscreen ? 'is-fullscreen' : ''} ${inspectorElement || propertyElement || (selectedLink && linkElement) ? 'with-inspector' : ''}`}
        ref={canvasRef}
        style={background.color ? { backgroundColor: background.color } : undefined}
      >
        {backgroundImage && viewKind === 'logical' ? (
          <div className="map-bg-layer" style={{ backgroundImage: `url("${backgroundImage}")` }} aria-hidden="true" />
        ) : null}

        {searchOpen ? (
          <div className="map-search-overlay">
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('Buscar equipo por nombre, IP, MAC o fabricante… (Esc para cerrar)')}
            />
            {searchResults.length > 0 ? (
              <div className="map-search-results">
                {searchResults.map((node) => {
                  const dev = node.type === 'device' ? (node.data as DeviceNodeData).device : null
                  const label = dev ? dev.name : (node.data as { element?: MapElement }).element?.label || node.id
                  return (
                    <button
                      key={node.id}
                      type="button"
                      className="map-search-item"
                      onClick={() => {
                        focusNode(node.id)
                        setSearchOpen(false)
                      }}
                    >
                      {dev ? <span className={`dot status-${dev.status}`} /> : null}
                      <strong>{label}</strong>
                      {dev?.primary_ip ? <span className="mono muted">{dev.primary_ip}</span> : null}
                    </button>
                  )
                })}
              </div>
            ) : searchQuery.trim() ? (
              <div className="map-search-empty">{t('Sin coincidencias en este mapa')}</div>
            ) : null}
          </div>
        ) : null}

        {viewKind === 'geo' ? (
          <GeoMapCanvas
            elements={view.elements}
            links={view.links}
            editable={mode === 'edit'}
            onSelectDevice={(elId) => setInspectorId(elId)}
            onPlaceDevice={async (devId, lat, lng) => {
              await api.patchDevice(devId, { lat, lng })
              await loadMap(true)
            }}
          />
        ) : (
          <MapCanvas
            key={view.map.id}
            nodes={displayNodes}
            edges={displayEdges}
            mode={mode}
            background={backgroundVariant}
            showGrid={prefs.showGrid}
            snapEnabled={prefs.snapEnabled}
            defaultViewport={readViewport(mapId)}
            onInit={(instance) => {
              flowRef.current = instance
            }}
            onNodesChange={handleNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStart={(node) => {
              setHoveredDevice(null)
              setHoveredLink(null)
              onNodeDragStart(node)
            }}
            onNodeDragStop={saveDragged}
            onConnect={onConnect}
            onNodeClick={(node) => {
              setHoveredDevice(null)
              setHoveredLink(null)
              setContextMenu(null)
              setSelectedLink(null)
              if (linkDraft.active && (node.type === 'device' || node.type === 'network' || node.type === 'portal')) {
                if (!linkDraft.sourceId) {
                  setLinkDraft({ active: true, sourceId: node.id })
                } else if (linkDraft.sourceId === node.id) {
                  setLinkDraft({ active: true, sourceId: null })
                } else {
                  openLinkBetween(linkDraft.sourceId, node.id)
                }
                return
              }
              if (node.type === 'device') setInspectorId(node.id)
              else setInspectorId(null)
            }}
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeContextMenu={(node, coords) => {
              setHoveredDevice(null)
              setHoveredLink(null)
              openNodeContextMenu(node, coords)
            }}
            onEdgeContextMenu={(edge, coords) => {
              setHoveredDevice(null)
              setHoveredLink(null)
              openEdgeContextMenu(edge, coords)
            }}
            onPaneContextMenu={(coords) => {
              setHoveredDevice(null)
              setHoveredLink(null)
              openPaneContextMenu(coords)
            }}
            onNodeMouseEnter={(node, coords) => {
              if (node.type === 'device') {
                setHoveredLink(null)
                setHoveredDevice({ nodeId: node.id, x: coords.x, y: coords.y })
              }
            }}
            onNodeMouseMove={(node, coords) => {
              if (node.type === 'device') {
                setHoveredLink(null)
                setHoveredDevice({ nodeId: node.id, x: coords.x, y: coords.y })
              }
            }}
            onNodeMouseLeave={(node) => {
              setHoveredDevice((cur) => (cur && cur.nodeId === node.id ? null : cur))
            }}
            onEdgeMouseEnter={(edge, coords) => handleLinkHover(edge.id, coords)}
            onEdgeMouseMove={(edge, coords) => handleLinkHover(edge.id, coords)}
            onEdgeMouseLeave={(edge) => {
              setHoveredLink((cur) => (cur && cur.edgeId === edge.id ? null : cur))
            }}
            onMoveStart={() => {
              setHoveredDevice(null)
              setHoveredLink(null)
            }}
            onMoveEnd={(viewport) => localStorage.setItem(viewportKey(mapId), JSON.stringify(viewport))}
            onSelectionChange={(selected) => {
              const nextIds = selected.map((node) => node.id)
              setSelectedIds((prev) => {
                if (prev.size === nextIds.length && nextIds.every((id) => prev.has(id))) {
                  return prev
                }
                return new Set(nextIds)
              })
              if (selected.length === 1 && selected[0].type !== 'device') setInspectorId(null)
            }}
            onEdgeClick={(edge) => {
              setHoveredLink(null)
              setContextMenu(null)
              setInspectorId(null)
              setSelectedLink(edge.id)
            }}
            hasSelection={selectionCount > 0}
            onFitSelection={fitSelection}
          />
        )}

        {toolsDrawerOpen && viewKind === 'logical' ? (
          <MapToolsDrawer
            mapId={mapId}
            canWrite={canWrite}
            liveTick={liveTick}
            bookmarks={bookmarks}
            onSaveBookmark={saveBookmark}
            onApplyBookmark={applyBookmark}
            onDeleteBookmark={deleteBookmark}
            onFocusDeviceId={focusDeviceById}
            onLinkCreated={() => void loadMap(true)}
            onClose={() => setToolsDrawerOpen(false)}
          />
        ) : null}

        {timeMachineOpen && viewKind === 'logical' ? (
          <MapTimeMachine
            mapId={mapId}
            snapshot={snapshot}
            onSnapshot={setSnapshot}
            onClose={() => {
              setTimeMachineOpen(false)
              setSnapshot(null)
            }}
            onFocusDevice={focusDeviceById}
          />
        ) : null}

        {viewKind === 'logical' ? (
          <div className="map-mode-pill" aria-hidden="true">
            <span className={`map-mode-badge ${mode === 'edit' ? 'is-edit' : ''}`}>
              <i />
              {mode === 'edit' ? t('Edición activa') : t('Operación')}
            </span>
            <span className="map-mode-hint">
              {mode === 'edit'
                ? t('Arrastrá equipos · Conectá puertos · Clic derecho menú')
                : t('Arrastrá el fondo · Rueda para zoom · Clic en equipo')}
            </span>
          </div>
        ) : null}

        {viewKind === 'logical' ? (
          <div className="map-legend-bar" aria-label={t('Leyenda de estados')}>
            <span><i className="dot status-up" /> {t('Operativo')}</span>
            <span><i className="dot status-degraded" /> {t('Degradado')}</span>
            <span><i className="dot status-down" /> {t('Caído')}</span>
            <span><i className="dot status-unknown" /> {t('Sin datos')}</span>
            <span><i className="dot status-unreachable" /> {t('Inalcanzable')}</span>
            <span><i className="dot status-vpn" /> VPN</span>
          </div>
        ) : null}

        {view.child_maps.length > 0 ? (
          <div className="submap-strip">
            <span className="submap-label">{t('Submapas')}</span>
            {view.child_maps.map((child) => (
              <Link key={child.id} to={`/maps/${child.id}`} className="submap-chip">
                <Icon name="maps" size={14} />
                {child.name}
                <span>{child.device_count}</span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      {hoveredDevice && !contextMenu ? (() => {
        const node = displayNodes.find((n) => n.id === hoveredDevice.nodeId && n.type === 'device')
        if (!node) return null
        return (
          <DeviceHoverCard
            nodeId={node.id}
            data={node.data as DeviceNodeData}
            edges={displayEdges}
            x={hoveredDevice.x}
            y={hoveredDevice.y}
          />
        )
      })() : null}

      {hoveredLink && !hoveredDevice && !contextMenu ? (() => {
        const edge = displayEdges.find((e) => e.id === hoveredLink.edgeId)
        if (!edge?.data) return null
        return <LinkHoverCard data={edge.data} x={hoveredLink.x} y={hoveredLink.y} />
      })() : null}

      {contextMenu ? (
        <MapContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.title}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      ) : null}

      {diagState ? (
        <DiagnosticModal
          title={diagState.title}
          loading={diagState.loading}
          result={diagState.result}
          error={diagState.error}
          onClose={() => setDiagState(null)}
        />
      ) : null}

      {inspectorElement ? (
        <DeviceInspector
          element={inspectorElement}
          mode={mode}
          liveTick={liveTick}
          onClose={() => setInspectorId(null)}
          onDeleted={() => {
            setInspectorId(null)
            void loadMap(true)
          }}
          onChanged={() => void loadMap(true)}
        />
      ) : null}

      {selectedLink && linkElement ? (
        <LinkInspector
          key={linkElement.id}
          mapId={mapId}
          link={linkElement}
          sourceElement={linkSourceElement}
          targetElement={linkTargetElement}
          mode={mode}
          onClose={() => setSelectedLink(null)}
          onChanged={() => void loadMap(true)}
          onDeleted={() => {
            setSelectedLink(null)
            void loadMap(true)
          }}
        />
      ) : null}

      {propertyElement ? (
        <ElementInspector
          key={propertyElement.id}
          element={propertyElement}
          mode={mode}
          onClose={() => setSelectedIds(new Set())}
          onDeleted={() => {
            setSelectedIds(new Set())
            void loadMap(true)
          }}
          onChanged={() => void loadMap(true)}
        />
      ) : null}

      {pendingLink ? (
        <LinkBinderDialog
          source={pendingLink.source}
          target={pendingLink.target}
          sourceHandle={pendingLink.sourceHandle}
          targetHandle={pendingLink.targetHandle}
          onClose={() => setPendingLink(null)}
          onConfirm={confirmLink}
        />
      ) : null}

      {showAddDevice ? (
        <AddDeviceDialog
          mapId={mapId}
          existingDeviceIds={existingDeviceIds}
          onClose={() => setShowAddDevice(false)}
          onAdded={() => {
            setShowAddDevice(false)
            void loadMap(true)
          }}
        />
      ) : null}

      {showSettings ? (
        <MapSettingsDialog
          map={view.map}
          showGrid={prefs.showGrid}
          snapEnabled={prefs.snapEnabled}
          onClose={() => setShowSettings(false)}
          onSettingsChange={(patch) => setPrefs((current) => ({ ...current, ...patch }))}
          onSaved={() => {
            setShowSettings(false)
            void loadMap(true)
          }}
          onDeleted={() => {
            setShowSettings(false)
            navigate('/maps')
          }}
        />
      ) : null}
    </div>
  )
}

function playAlertBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 880
    gain.gain.value = 0.08
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.18)
  } catch {
    // Ignore autoplay restriction.
  }
}

// safeBackgroundImage applies the same allow-list as image nodes so a stored
// background can never run a javascript: URL through CSS.
function safeBackgroundImage(value: string): string | null {
  const trimmed = value.trim()
  if (/^https?:\/\/[^\s'"<>]+$/i.test(trimmed)) return trimmed
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(trimmed)) return trimmed
  return null
}

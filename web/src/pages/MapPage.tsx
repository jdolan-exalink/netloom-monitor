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
import type { DiagnosticResult, InternetProbeSample, MapElement, MapSnapshotResponse, MapSummary, MapView, SuggestedLink, VPNService, WanLiveSample, WiFiController } from '../api/types'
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
import { MapVpnDrawer, VpnKpiCard, VpnNetworkHoverCard, matchVpnServicesToMapDevices } from '../components/MapVpnDrawer'
import { MapWifiDrawer, matchWifiToMapDevices } from '../components/MapWifiDrawer'
import { MapWanWidget, WanKpiCard, WanNetworkHoverCard } from '../components/MapWanWidget'
import { isVpnNetworkElement } from '../flow/NetworkNode'
import { DeviceHoverCard } from '../components/DeviceHoverCard'
import { DeviceInspector } from '../components/DeviceInspector'
import { LinkHoverCard } from '../components/LinkHoverCard'
import { PopupCloseButton } from '../components/PopupCloseButton'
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
  computeOptimalHandles,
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

function vpnGatewayDeviceIdsForServices(
  services: VPNService[],
  mapDevices: NonNullable<MapElement['device']>[],
): string[] {
  const ids = new Set<string>()
  for (const svc of services) {
    if (svc.device_id) {
      ids.add(svc.device_id)
      continue
    }
    const re =
      svc.kind === 'netbird'
        ? /\bnetbird\b/i
        : svc.kind === 'netloom'
          ? /\bnetloom\b/i
          : svc.kind === 'opnsense_wg'
            ? /\bopnsense\b/i
            : null
    if (!re) continue
    for (const d of mapDevices) {
      if (re.test(`${d.name} ${d.hostname ?? ''}`)) ids.add(d.id)
    }
  }
  return [...ids]
}

export function MapPage({ overrideMapId }: { overrideMapId?: string } = {}) {
  return (
    <ReactFlowProvider>
      <MapPageInner overrideMapId={overrideMapId} />
    </ReactFlowProvider>
  )
}

function MapPageInner({ overrideMapId }: { overrideMapId?: string }) {
  const params = useParams()
  const mapId = overrideMapId || params.mapId || ''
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
  const [hoveredVpnNode, setHoveredVpnNode] = useState<{ nodeId: string; x: number; y: number } | null>(null)
  const [hoveredWanNode, setHoveredWanNode] = useState<{ nodeId: string; x: number; y: number } | null>(null)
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
  const [vpnServices, setVpnServices] = useState<VPNService[]>([])
  const [vpnDrawerOpen, setVpnDrawerOpen] = useState(false)
  const [selectedVpnId, setSelectedVpnId] = useState<string | null>(null)
  const [wifiControllers, setWifiControllers] = useState<WiFiController[]>([])
  const [wifiDrawerOpen, setWifiDrawerOpen] = useState(false)
  const [wifiDrawerAp, setWifiDrawerAp] = useState<{ apMac?: string; apName?: string } | null>(null)
  const [selectedWanId, setSelectedWanId] = useState<string | null>(null)
  const [wanModalOpen, setWanModalOpen] = useState(false)
  const [wanModalAdd, setWanModalAdd] = useState(false)
  const [openMenu, setOpenMenu] = useState<'view' | 'more' | null>(null)
  const menuAreaRef = useRef<HTMLDivElement | null>(null)
  const [wanLiveByIface, setWanLiveByIface] = useState<Record<string, WanLiveSample>>({})
  const [internetProbe, setInternetProbe] = useState<InternetProbeSample | null>(null)
  const [wanLiveTick, setWanLiveTick] = useState(0)
  const [canvasTool, setCanvasTool] = useState<'select' | 'pan'>('select')
  const [spacePan, setSpacePan] = useState(false)
  const [propertyId, setPropertyId] = useState<string | null>(null)
  const [editDirty, setEditDirty] = useState(false)
  const [exitEditConfirmOpen, setExitEditConfirmOpen] = useState(false)
  const editDirtyRef = useRef(false)
  const editBaselineRef = useRef<Positions | null>(null)
  const editSizesBaselineRef = useRef<Record<string, { x: number; y: number; width: number; height: number }>>({})
  const editResizedIdsRef = useRef<Set<string>>(new Set())
  const [autoDiscoverOpen, setAutoDiscoverOpen] = useState(false)
  const [autoDiscoverScanning, setAutoDiscoverScanning] = useState(false)
  const [autoDiscoverItems, setAutoDiscoverItems] = useState<SuggestedLink[]>([])
  const [autoDiscoverScanned, setAutoDiscoverScanned] = useState<number | null>(null)
  const [autoDiscoverBusy, setAutoDiscoverBusy] = useState(false)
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
  editDirtyRef.current = editDirty

  const loadMap = useCallback(
    async (silent = false) => {
      if (!mapId) return
      if (!silent) setLoading(true)
      try {
        const data = await api.map(mapId)
        skipReload.current = true
        setView(data)
        const freshNodes = toFlowNodes(data, modeRef.current, density)
        if (silent && modeRef.current === 'edit' && editDirtyRef.current && nodesRef.current.length > 0) {
          const prevPos = new Map(nodesRef.current.map((n) => [n.id, n.position]))
          setNodes(
            freshNodes.map((n) => {
              const staged = prevPos.get(n.id)
              return staged ? { ...n, position: staged } : n
            }),
          )
        } else {
          setNodes(freshNodes)
        }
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

  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      if (menuAreaRef.current && !menuAreaRef.current.contains(e.target as globalThis.Node)) {
        setOpenMenu(null)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  useEffect(() => {
    if (!exitEditConfirmOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExitEditConfirmOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [exitEditConfirmOpen])

  const loadVpns = useCallback(async () => {
    try {
      const { items } = await api.vpnServices()
      setVpnServices(items ?? [])
    } catch {
      // Keep the map usable if VPN listing fails or role cannot read it.
    }
  }, [])

  const loadWifi = useCallback(async () => {
    try {
      const { items } = await api.wifiControllers()
      setWifiControllers(items ?? [])
    } catch {
      // Keep the map usable if WiFi listing fails.
    }
  }, [])

  useEffect(() => {
    void loadVpns()
    void loadWifi()
  }, [loadVpns, loadWifi])

  useEffect(
    () =>
      subscribe('', (message) => {
        if (message.type === 'vpn.service') void loadVpns()
        if (message.type === 'wifi.updated') void loadWifi()
      }),
    [subscribe, loadVpns, loadWifi],
  )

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
      if (modeRef.current === 'edit') {
        setEditDirty(true)
        setSaveState('idle')
        return
      }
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

  const enterEditMode = useCallback(() => {
    editBaselineRef.current = snapshotPositions(nodesRef.current)
    const sizeSnap: Record<string, { x: number; y: number; width: number; height: number }> = {}
    for (const n of nodesRef.current) {
      const w = Number(n.measured?.width ?? n.style?.width ?? 0)
      const h = Number(n.measured?.height ?? n.style?.height ?? 0)
      sizeSnap[n.id] = { x: n.position.x, y: n.position.y, width: w, height: h }
    }
    editSizesBaselineRef.current = sizeSnap
    editResizedIdsRef.current = new Set()
    setExitEditConfirmOpen(false)
    setEditDirty(false)
    setCanvasTool('select')
    setMode('edit')
  }, [])

  const commitEditMode = useCallback(async () => {
    const current = snapshotPositions(nodesRef.current)
    const base = editBaselineRef.current
    const updates: Array<{ id: string; x: number; y: number }> = []
    for (const [id, pos] of Object.entries(current)) {
      const prev = base?.[id]
      if (!prev || Math.round(prev.x) !== Math.round(pos.x) || Math.round(prev.y) !== Math.round(pos.y)) {
        updates.push({ id, x: pos.x, y: pos.y })
      }
    }
    if (updates.length > 0) {
      setSaveState('saving')
      try {
        await api.saveLayout(mapId, updates, clientId)
        setSaveState('saved')
      } catch (err) {
        setSaveState('error')
        setError(err instanceof Error ? err.message : t('No se pudo guardar el diseño'))
        return
      }
    } else {
      setSaveState('saved')
    }
    editBaselineRef.current = null
    editSizesBaselineRef.current = {}
    editResizedIdsRef.current = new Set()
    setExitEditConfirmOpen(false)
    setEditDirty(false)
    setLinkDraft({ active: false, sourceId: null })
    setMode('operation')
  }, [mapId, t])

  const cancelEditMode = useCallback(() => {
    if (editBaselineRef.current) {
      setLocalPositions(editBaselineRef.current)
    }
    const resizedIds = [...editResizedIdsRef.current]
    const sizeBase = editSizesBaselineRef.current
    if (resizedIds.length > 0) {
      setNodes((current) =>
        current.map((node) => {
          const orig = sizeBase[node.id]
          if (!orig || !editResizedIdsRef.current.has(node.id)) return node
          return {
            ...node,
            position: { x: orig.x, y: orig.y },
            style: { ...node.style, width: orig.width, height: orig.height },
          }
        }),
      )
      for (const id of resizedIds) {
        const orig = sizeBase[id]
        if (orig && orig.width > 10 && orig.height > 10) {
          void api
            .patchElement(mapId, id, {
              x: Math.round(orig.x),
              y: Math.round(orig.y),
              width: Math.round(orig.width),
              height: Math.round(orig.height),
            })
            .catch(() => undefined)
        }
      }
    }
    editBaselineRef.current = null
    editSizesBaselineRef.current = {}
    editResizedIdsRef.current = new Set()
    setExitEditConfirmOpen(false)
    setEditDirty(false)
    setSelectedIds(new Set())
    setInspectorId(null)
    setPropertyId(null)
    setSelectedLink(null)
    setLinkDraft({ active: false, sourceId: null })
    setSaveState('idle')
    setMode('operation')
  }, [mapId, setLocalPositions, setNodes])

  const requestExitEditMode = useCallback(() => {
    if (modeRef.current !== 'edit') {
      setMode('operation')
      return
    }
    if (editDirtyRef.current) {
      setExitEditConfirmOpen(true)
      return
    }
    cancelEditMode()
  }, [cancelEditMode])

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
    (node: Node, draggedNodes: Node[] = []) => {
      if (mode !== 'edit') return
      const movedMap = new Map<string, { id: string; x: number; y: number }>()
      const batch = draggedNodes.length > 0 ? draggedNodes : [node]
      for (const n of batch) {
        movedMap.set(n.id, { id: n.id, x: n.position.x, y: n.position.y })
      }
      if (!movedMap.has(node.id)) {
        movedMap.set(node.id, { id: node.id, x: node.position.x, y: node.position.y })
      }
      if (isGroupNode(node) && groupDrag.current?.id === node.id) {
        const dx = node.position.x - groupDrag.current.x
        const dy = node.position.y - groupDrag.current.y
        for (const member of groupDrag.current.members) {
          movedMap.set(member.id, { id: member.id, x: member.x + dx, y: member.y + dy })
        }
      }
      groupDrag.current = null
      const updates = Array.from(movedMap.values())
      const positions: Positions = {}
      for (const update of updates) positions[update.id] = { x: update.x, y: update.y }
      setLocalPositions(positions)
      setEditDirty(true)
      setSaveState('idle')
    },
    [mode, setLocalPositions],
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
            const posChange = changes.find(
              (c): c is Extract<NodeChange<MapNode>, { type: 'position' }> =>
                c.type === 'position' && c.id === change.id && Boolean(c.position),
            )
            const curNode = nodesRef.current.find((item) => item.id === change.id)
            const pos = posChange?.position ?? curNode?.position
            const patch: Record<string, unknown> = {
              width: Math.round(width),
              height: Math.round(height),
            }
            if (pos) {
              patch.x = Math.round(pos.x)
              patch.y = Math.round(pos.y)
            }
            editResizedIdsRef.current.add(change.id)
            setEditDirty(true)
            void api.patchElement(mapId, change.id, patch).catch(() => undefined)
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
    async (kind: AddableElementKind, shapePreset?: string) => {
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
        const body = defaultElementRequest(kind, { x: Math.round(center.x - 130), y: Math.round(center.y - 80) })
        if (kind === 'shape' && shapePreset) {
          const shapeLabels: Record<string, string> = {
            rounded: t('Cuadro'),
            rect: t('Recuadro'),
            zone: t('Zona / Sector'),
            ellipse: t('Círculo'),
            cloud: t('Nube'),
            star: t('Estrella'),
            diamond: t('Rombo'),
            hexagon: t('Hexágono'),
          }
          body.label = shapeLabels[shapePreset] ?? body.label
          if (shapePreset === 'zone') {
            body.width = 360
            body.height = 220
          }
          body.config = {
            ...((body.config as Record<string, unknown> | undefined) ?? {}),
            shape: shapePreset,
            fillOpacity: shapePreset === 'zone' ? 0.12 : 0.18,
            borderStyle: shapePreset === 'zone' ? 'dashed' : 'solid',
          }
        }
        const created = await api.addElement(mapId, body)
        setSaveState('saved')
        await loadMap(true)
        setNodes((current) => current.map((node) => ({ ...node, selected: node.id === created.id })))
        setPropertyId(created.id)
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
      if (!modifier && event.code === 'Space') {
        event.preventDefault()
        setSpacePan(true)
        return
      }
      if (!modifier && key === 'v') {
        event.preventDefault()
        setCanvasTool('select')
        return
      }
      if (!modifier && key === 'h') {
        event.preventDefault()
        setCanvasTool('pan')
        return
      }
      if (modifier && key === 's') {
        event.preventDefault()
        void commitEditMode()
        return
      }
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
        setPropertyId(null)
        return
      }
      if (key === 'delete' || key === 'backspace') {
        event.preventDefault()
        void deleteSelection()
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePan(false)
    }
    const onBlur = () => setSpacePan(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [applyBookmark, bookmarks, canWrite, clipboard, commitEditMode, copySelectionNow, deleteSelection, duplicateSelection, fit, pasteNow, redo, undo])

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

  // Explicit popup editor for non-device elements (opened on create, double-click, or "Editar").
  const propertyElement = useMemo(() => {
    if (!propertyId || inspectorId || vpnDrawerOpen) return null
    const element = view?.elements.find((item) => item.id === propertyId)
    if (!element || element.kind === 'device') return null
    return element
  }, [inspectorId, propertyId, view, vpnDrawerOpen])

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
      if (mode === 'edit') {
        setPropertyId(node.id)
        return
      }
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
      if (mode === 'edit') {
        setInspectorId(node.id)
        return
      }
      const data = node.data as DeviceNodeData
      const hasBranch = (data.leafCount ?? 0) >= 1 || (data.clusteredCount ?? 0) > 0
      if (hasBranch) {
        handleToggleBranchCluster(node.id)
        return
      }
      setInspectorId(node.id)
      return
    }
    setPropertyId(node.id)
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
            label: t('Auto-ajuste: Árbol'),
            dividerBefore: true,
            onClick: () => runAutoLayout('hierarchical'),
          },
          {
            id: 'layout-star',
            label: t('Auto-ajuste: Estrella'),
            onClick: () => runAutoLayout('star'),
          },
          {
            id: 'layout-grid',
            label: t('Auto-ajuste: Grilla limpia'),
            onClick: () => runAutoLayout('grid'),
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

  const mapDevices = useMemo(
    () =>
      (view?.elements ?? [])
        .filter((e): e is MapElement & { device: NonNullable<MapElement['device']> } => e.kind === 'device' && Boolean(e.device))
        .map((e) => e.device),
    [view],
  )

  const vpnBindings = useMemo(
    () => matchVpnServicesToMapDevices(vpnServices, mapDevices),
    [vpnServices, mapDevices],
  )

  const wifiByDeviceId = useMemo(
    () => matchWifiToMapDevices(wifiControllers, mapDevices),
    [wifiControllers, mapDevices],
  )

  const totalWifiClients = useMemo(
    () => wifiControllers.reduce((acc, c) => acc + (c.clients_online || 0), 0),
    [wifiControllers],
  )

  const openWifiForDevice = useCallback(
    (deviceId: string) => {
      const summary = wifiByDeviceId.get(deviceId)
      setInspectorId(null)
      setSelectedLink(null)
      setVpnDrawerOpen(false)
      setWifiDrawerAp(summary ? { apMac: summary.apMac, apName: summary.apName } : null)
      setWifiDrawerOpen(true)
    },
    [wifiByDeviceId],
  )

  const vpnByDeviceId = useMemo(() => {
    const out = new Map<string, NonNullable<DeviceNodeData['vpn']>>()
    for (const binding of vpnBindings) {
      if (!binding.device) continue
      const existing = out.get(binding.device.id)
      const hasErr = binding.service.last_status === 'error'
      if (existing) {
        existing.services.push(binding.service)
        existing.online += binding.service.peers_online
        existing.total += binding.service.peers_total
        existing.hasError = existing.hasError || hasErr
      } else {
        out.set(binding.device.id, {
          services: [binding.service],
          online: binding.service.peers_online,
          total: binding.service.peers_total,
          hasError: hasErr,
        })
      }
    }
    return out
  }, [vpnBindings])

  // Live VPN throughput (bps) per VPN service: prefers real-time map edge
  // telemetry on the VPN's linked/auto-matched gateway device(s) (e.g.
  // netbird-server + netbird-router), falling back to backend poller rates.
  const vpnBandwidthById = useMemo(() => {
    const devElementIds = new Map<string, string>()
    for (const n of nodes) {
      if (n.type === 'device') {
        devElementIds.set((n.data as DeviceNodeData).device.id, n.id)
      }
    }
    const edgeRateForDevice = (deviceId: string): { rx: number; tx: number; has: boolean } => {
      const elId = devElementIds.get(deviceId)
      if (!elId) return { rx: 0, tx: 0, has: false }
      let rx = 0
      let tx = 0
      let has = false
      for (const e of edges) {
        if (e.source !== elId && e.target !== elId) continue
        const m = (e.data as LinkEdgeData | undefined)?.metrics
        if (!m || m.status === 'down') continue
        if (m.rx_bps > 0 || m.tx_bps > 0 || m.recorded_at) {
          rx += m.rx_bps || 0
          tx += m.tx_bps || 0
          has = true
        }
      }
      return { rx, tx, has }
    }

    const out = new Map<string, { rxBps: number; txBps: number; hasBandwidth: boolean }>()
    for (const svc of vpnServices) {
      let rxBps = 0
      let txBps = 0
      let hasBandwidth = false

      // 1) Live real-time interface rate on linked or matching gateway device(s).
      const candidateDevices = svc.device_id
        ? mapDevices.filter((d) => d.id === svc.device_id)
        : svc.kind === 'netbird'
          ? mapDevices.filter((d) => /\bnetbird\b/i.test(`${d.name} ${d.hostname ?? ''}`))
          : svc.kind === 'netloom'
            ? mapDevices.filter((d) => /\bnetloom\b/i.test(`${d.name} ${d.hostname ?? ''}`))
            : svc.kind === 'opnsense_wg'
              ? mapDevices.filter((d) => /\bopnsense\b/i.test(`${d.name} ${d.hostname ?? ''}`))
              : []

      for (const d of candidateDevices) {
        const rate = edgeRateForDevice(d.id)
        if (rate.has) {
          rxBps += rate.rx
          txBps += rate.tx
          hasBandwidth = true
        }
      }

      // 2) Fallback to backend-computed VPN counter or host interface rate.
      if (!hasBandwidth && svc.capabilities) {
        const capRx = Number(svc.capabilities.rx_bps)
        const capTx = Number(svc.capabilities.tx_bps)
        if (Boolean(svc.capabilities.has_bandwidth) || capRx > 0 || capTx > 0) {
          rxBps = Number.isFinite(capRx) ? capRx : 0
          txBps = Number.isFinite(capTx) ? capTx : 0
          hasBandwidth = true
        }
      }

      out.set(svc.id, { rxBps, txBps, hasBandwidth })
    }
    return out
  }, [edges, mapDevices, nodes, vpnServices])

  const routerElements = useMemo(
    () =>
      (view?.elements ?? [])
        .filter((e): e is MapElement & { device: NonNullable<MapElement['device']> } => e.kind === 'device' && Boolean(e.device))
        .map((element) => ({ element, device: element.device })),
    [view],
  )

  // Auto-discover every WAN / ISP exit on the map (every non-VPN network cloud
  // linked to a router/device, e.g. Mk Router [ether6-WAN] → Internet, plus any
  // additional ISP clouds added for Multi-WAN).
  const { wanList, wanByElementId } = useMemo(() => {
    const devNodeById = new Map<string, DeviceNodeData>()
    const netNodes: Array<{ id: string; element: MapElement }> = []
    for (const n of nodes) {
      if (n.type === 'device') {
        devNodeById.set(n.id, n.data as DeviceNodeData)
      } else if (n.type === 'network') {
        const el = (n.data as { element?: MapElement }).element
        if (el && !isVpnNetworkElement(el)) netNodes.push({ id: n.id, element: el })
      }
    }

    const list: import('../flow/mapUtils').NetworkNodeWanData[] = []
    const byEl = new Map<string, import('../flow/mapUtils').NetworkNodeWanData>()
    let idx = 0

    for (const net of netNodes) {
      for (const edge of edges) {
        const isTarget = edge.target === net.id
        const isSource = edge.source === net.id
        if (!isTarget && !isSource) continue
        const peerId = isTarget ? edge.source : edge.target
        const routerData = devNodeById.get(peerId)
        if (!routerData) continue

        idx++
        const edgeData = edge.data as LinkEdgeData | undefined
        const link = edgeData?.link
        const metrics = edgeData?.metrics
        const elCfg = (net.element.config ?? {}) as Record<string, unknown>
        const linkCfg = (link?.config ?? {}) as Record<string, unknown>

        const explicitProvider =
          (typeof elCfg.isp_provider === 'string' && elCfg.isp_provider.trim()) ||
          (typeof linkCfg.isp_provider === 'string' && linkCfg.isp_provider.trim()) ||
          ''
        const provider = explicitProvider || net.element.label || link?.label || `ISP ${idx}`
        const rawRole =
          (typeof elCfg.wan_role === 'string' && elCfg.wan_role) ||
          (typeof linkCfg.wan_role === 'string' && linkCfg.wan_role) ||
          (idx === 1 ? 'primary' : 'backup')
        const role: 'primary' | 'secondary' | 'backup' =
          rawRole === 'backup' || rawRole === 'secondary' ? rawRole : 'primary'

        const ifaceId = isTarget ? (link?.source_interface_id ?? null) : (link?.target_interface_id ?? null)
        const ifaceName =
          (isTarget ? link?.source_interface_name : link?.target_interface_name) || ''
        const cfgCapMbps = Number(elCfg.wan_capacity_mbps)
        const capacityBps =
          (Number.isFinite(cfgCapMbps) && cfgCapMbps > 0 ? cfgCapMbps * 1_000_000 : 0) ||
          metrics?.capacity_bps ||
          Number(linkCfg.capacity_bps) ||
          1_000_000_000

        const live = !snapshot && ifaceId ? wanLiveByIface[ifaceId] : undefined
        const rxBps = live?.has_rate ? live.rx_bps : (metrics?.rx_bps ?? 0)
        const txBps = live?.has_rate ? live.tx_bps : (metrics?.tx_bps ?? 0)
        const utilization =
          !live?.has_rate && metrics?.utilization !== undefined && capacityBps === metrics.capacity_bps
            ? metrics.utilization
            : capacityBps > 0
              ? Math.min(100, (Math.max(rxBps, txBps) / capacityBps) * 100)
              : 0
        const rawStatus =
          live && (live.status === 'up' || live.status === 'down')
            ? live.status
            : (metrics?.status ?? 'unknown')
        const status: 'up' | 'down' | 'unknown' =
          rawStatus === 'up' || rawStatus === 'down' ? rawStatus : 'unknown'

        const entry: import('../flow/mapUtils').NetworkNodeWanData = {
          provider,
          role,
          index: idx,
          status,
          routerName: routerData.device.name,
          routerElementId: peerId,
          routerDeviceId: routerData.device.id,
          interfaceId: ifaceId,
          interfaceName: ifaceName,
          rxBps,
          txBps,
          utilization,
          capacityBps,
          recordedAt: live?.has_rate ? live.sampled_at : metrics?.recorded_at,
          linkId: edge.id,
          elementId: net.id,
          routerIsSource: isTarget,
        }
        list.push(entry)
        if (!byEl.has(net.id)) byEl.set(net.id, entry)
      }
    }
    return { wanList: list, wanByElementId: byEl }
  }, [edges, nodes, snapshot, wanLiveByIface])

  // Collect every bound interface across ALL map links (WAN + inter-device links)
  // so a single 1-second live SNMP poll drives every link meter on the topology.
  const allLinkIfaceIdsKey = useMemo(() => {
    const ids = new Set<string>()
    for (const edge of edges) {
      const link = (edge.data as LinkEdgeData | undefined)?.link
      if (!link) continue
      if (link.source_interface_id) ids.add(link.source_interface_id)
      if (link.target_interface_id) ids.add(link.target_interface_id)
    }
    return Array.from(ids).sort().join(',')
  }, [edges])

  // Real-time 1-second SNMP polling loop for ALL bound links (WAN + inter-device).
  // Pauses automatically in Time Machine or when the browser tab is hidden.
  useEffect(() => {
    if (!mapId || !allLinkIfaceIdsKey || snapshot) return
    const ifaceIds = allLinkIfaceIdsKey.split(',').filter(Boolean)
    if (ifaceIds.length === 0) return

    let cancelled = false
    let timerId: number | null = null

    const schedule = (delayMs: number) => {
      if (cancelled) return
      timerId = window.setTimeout(() => {
        void pollOnce()
      }, delayMs)
    }

    const pollOnce = async () => {
      if (cancelled) return
      if (document.hidden) {
        schedule(1000)
        return
      }
      const started = performance.now()
      try {
        const res = await api.mapLinksLive(mapId, ifaceIds)
        if (!cancelled) {
          if (res.internet_probe) {
            setInternetProbe(res.internet_probe)
          }
          if (Array.isArray(res.items) && res.items.length > 0) {
            setWanLiveByIface((prev) => {
              const next = { ...prev }
              let changed = false
              for (const item of res.items) {
                if (!item.interface_id) continue
                if (item.has_rate || item.status === 'up' || item.status === 'down') {
                  next[item.interface_id] = item
                  changed = true
                }
              }
              return changed ? next : prev
            })
            setWanLiveTick((n) => n + 1)
          }
        }
      } catch {
        // Ignore transient timeouts; next 1-second cycle retries cleanly.
      }
      const elapsed = performance.now() - started
      schedule(Math.max(200, 1000 - elapsed))
    }

    const onVisibility = () => {
      if (!document.hidden && !cancelled) {
        if (timerId !== null) window.clearTimeout(timerId)
        void pollOnce()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    void pollOnce()

    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [mapId, allLinkIfaceIdsKey, snapshot])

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
              vpn: vpnByDeviceId.get(baseData.device.id),
              wifi: wifiByDeviceId.get(baseData.device.id),
              onOpenWifi: openWifiForDevice,
            },
          }
        }
        if (node.type === 'network') {
          const el = (node.data as { element?: MapElement }).element
          const isVpnExit = el ? isVpnNetworkElement(el) : false
          let vpnData: import('../flow/mapUtils').NetworkNodeVpnData | undefined
          if (isVpnExit && vpnServices.length > 0) {
            const explicitId = typeof el?.config?.vpn_service_id === 'string' ? el.config.vpn_service_id.trim() : ''
            const matched = explicitId
              ? vpnServices.filter((s) => s.id === explicitId)
              : vpnServices
            if (matched.length > 0) {
              const primary = matched.find((s) => s.last_status === 'ok') ?? matched[0]
              let rxBps = 0
              let txBps = 0
              let hasBandwidth = false
              for (const svc of matched) {
                const rate = vpnBandwidthById.get(svc.id)
                if (rate?.hasBandwidth) {
                  rxBps += rate.rxBps
                  txBps += rate.txBps
                  hasBandwidth = true
                }
              }
              vpnData = {
                services: matched,
                primary,
                online: matched.reduce((sum, s) => sum + s.peers_online, 0),
                total: matched.reduce((sum, s) => sum + s.peers_total, 0),
                hasError: matched.some((s) => s.last_status === 'error'),
                rxBytes: matched.reduce((sum, s) => sum + s.rx_bytes, 0),
                txBytes: matched.reduce((sum, s) => sum + s.tx_bytes, 0),
                hasTraffic: matched.some((s) => Boolean(s.capabilities?.per_user_traffic)),
                rxBps,
                txBps,
                hasBandwidth,
              }
            }
          }
          const wanData = !isVpnExit ? wanByElementId.get(node.id) : undefined
          const curW = Number(node.style?.width ?? 140)
          const curH = Number(node.style?.height ?? 86)
          const hasRich = Boolean(vpnData || wanData)
          const nextW = Math.max(hasRich ? 176 : 140, curW)
          const nextH = Math.max(hasRich ? 102 : 86, curH)
          return {
            ...node,
            style: curW === nextW && curH === nextH ? node.style : { ...node.style, width: nextW, height: nextH },
            data: { ...node.data, vpn: vpnData, wan: wanData },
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
    vpnBandwidthById,
    vpnByDeviceId,
    vpnServices,
    wifiByDeviceId,
    openWifiForDevice,
    wanByElementId,
    xrayMode,
  ])

  const runLinkAutoDiscover = useCallback(async () => {
    if (!mapId) return
    setAutoDiscoverOpen(true)
    setAutoDiscoverScanning(true)
    setError('')
    try {
      const res = await api.suggestMapLinks(mapId)
      setAutoDiscoverItems(res.items ?? [])
      setAutoDiscoverScanned(res.scanned)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron auto-descubrir enlaces'))
    } finally {
      setAutoDiscoverScanning(false)
    }
  }, [mapId, t])

  const applySuggestedLinks = useCallback(
    async (items: SuggestedLink[]) => {
      if (!mapId || items.length === 0) return
      setAutoDiscoverBusy(true)
      try {
        for (const s of items) {
          await api.createLink(mapId, {
            source_element_id: s.source_element_id,
            target_element_id: s.target_element_id,
            label: s.source_interface || s.protocol.toUpperCase(),
            config: { media_type: 'ethernet', line: 'solid', routing: 'bezier' },
          })
        }
        const createdKeys = new Set(items.map((s) => `${s.source_element_id}|${s.target_element_id}`))
        setAutoDiscoverItems((prev) => prev.filter((s) => !createdKeys.has(`${s.source_element_id}|${s.target_element_id}`)))
        await loadMap(true)
      } catch (err) {
        setError(err instanceof Error ? err.message : t('No se pudieron crear los enlaces descubiertos'))
      } finally {
        setAutoDiscoverBusy(false)
      }
    },
    [loadMap, mapId, t],
  )

  const handleLinkClick = useCallback((edgeId: string) => {
    setHoveredLink(null)
    setContextMenu(null)
    setInspectorId(null)
    setPropertyId(null)
    setSelectedLink(edgeId)
  }, [])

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
    const nodeById = new Map<string, MapNode>()
    const nodeNames = new Map<string, string>()
    const vpnExitByNodeId = new Map<string, import('../flow/mapUtils').NetworkNodeVpnData>()
    for (const n of clustered.nodes) {
      nodeById.set(n.id, n)
      if (n.type === 'device') {
        nodeNames.set(n.id, (n.data as DeviceNodeData).device.name)
      } else {
        const lbl = (n.data as { element?: MapElement }).element?.label
        if (lbl) nodeNames.set(n.id, lbl)
        if (n.type === 'network') {
          const vpnData = (n.data as { vpn?: import('../flow/mapUtils').NetworkNodeVpnData }).vpn
          if (vpnData) vpnExitByNodeId.set(n.id, vpnData)
        }
      }
    }

    const finalEdges = clustered.edges.map((e) => {
      const base = e.data as LinkEdgeData
      const snapLink = snapshot?.links[e.id]
      let metrics = snapLink
        ? {
            ...base.metrics,
            rx_bps: snapLink.rx_bps,
            tx_bps: snapLink.tx_bps,
            utilization: snapLink.utilization,
            status: snapLink.status,
          }
        : base.metrics

      // Apply 1-second live SNMP telemetry to every bound map link (WAN + inter-device).
      if (!snapLink && base.metrics?.source !== 'cluster') {
        const srcLive = base.link.source_interface_id ? wanLiveByIface[base.link.source_interface_id] : undefined
        const tgtLive = base.link.target_interface_id ? wanLiveByIface[base.link.target_interface_id] : undefined
        const live = srcLive?.has_rate ? srcLive : tgtLive?.has_rate ? tgtLive : (srcLive ?? tgtLive)
        if (live && (live.has_rate || live.status === 'up' || live.status === 'down')) {
          const cap =
            metrics?.capacity_bps ||
            Number((base.link.config as Record<string, unknown> | undefined)?.capacity_bps) ||
            1_000_000_000
          const rx = live.has_rate ? live.rx_bps : (metrics?.rx_bps ?? 0)
          const tx = live.has_rate ? live.tx_bps : (metrics?.tx_bps ?? 0)
          const st = live.status === 'up' || live.status === 'down' ? live.status : (metrics?.status ?? 'unknown')
          metrics = {
            ...metrics,
            status: st,
            rx_bps: rx,
            tx_bps: tx,
            capacity_bps: cap,
            utilization: cap > 0 ? Math.min(100, (Math.max(rx, tx) / cap) * 100) : 0,
            recorded_at: live.has_rate ? live.sampled_at : metrics?.recorded_at,
            source: live.has_rate ? live.source : (metrics?.source ?? 'snmp'),
          }
        }
      }

      // If this edge feeds a live VPN exit node and its own bound interface is
      // stale/down/empty (e.g. legacy VPNw interface from The Dude), drive the
      // link's live status and bandwidth meter from the active VPN telemetry.
      const vpnExit = !snapLink ? (vpnExitByNodeId.get(e.target) ?? vpnExitByNodeId.get(e.source)) : undefined
      if (vpnExit) {
        const ownUpWithFlow = metrics?.status === 'up' && ((metrics.rx_bps ?? 0) > 0 || (metrics.tx_bps ?? 0) > 0)
        if (!ownUpWithFlow) {
          const cap = Number((base.link.config as Record<string, unknown> | undefined)?.capacity_bps) || 100_000_000
          const peak = Math.max(vpnExit.rxBps, vpnExit.txBps)
          metrics = {
            ...metrics,
            status: vpnExit.hasError ? 'down' : 'up',
            rx_bps: vpnExit.rxBps,
            tx_bps: vpnExit.txBps,
            utilization: cap > 0 ? Math.min(100, (peak / cap) * 100) : 0,
            recorded_at: vpnExit.primary.last_checked_at ?? new Date().toISOString(),
            source: 'vpn',
          }
        }
      }
      const dimmed =
        (spotlight !== null && !spotlight.focusedEdges.has(e.id)) ||
        (blast !== null && !blast.impactedEdges.has(e.id))

      // Automatically snap each link's 4-way connectors (top/right/bottom/left)
      // to the facing sides of the two connected devices unless manually pinned.
      const linkCfg = (base.link.config ?? {}) as Record<string, unknown>
      const srcNode = nodeById.get(e.source)
      const tgtNode = nodeById.get(e.target)
      let sourceHandle = e.sourceHandle
      let targetHandle = e.targetHandle
      if (!linkCfg.manual_handles && srcNode && tgtNode) {
        const auto = computeOptimalHandles(srcNode, tgtNode)
        sourceHandle = auto.sourceHandle
        targetHandle = auto.targetHandle
      }

      return {
        ...e,
        sourceHandle,
        targetHandle,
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
          onLabelClick: handleLinkClick,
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
    handleLinkClick,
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
    wanLiveByIface,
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
  const background = (view?.map.background ?? {}) as {
    variant?: string
    color?: string
    image?: string
    opacity?: number
    size?: 'contain' | 'cover' | 'auto'
  }
  const backgroundVariant = background.variant ?? 'dots'
  const backgroundImage = background.image ? safeBackgroundImage(background.image) : null
  const backgroundOpacity = typeof background.opacity === 'number' ? background.opacity : 0.35
  const backgroundSize = background.size ?? 'contain'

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

  const hasViewOverrides =
    viewKind === 'geo' ||
    xrayMode !== 'none' ||
    layers.problemsOnly ||
    showPorts ||
    !layers.traffic ||
    !layers.labels

  return (
    <div ref={mapPageRef} className={`map-page ${wallboard ? 'is-wallboard' : ''} ${fullscreen ? 'is-maximized' : ''}`}>
      {/* Slim modern single-row header */}
      <div className="map-toolbar map-toolbar-modern">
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
          <span className={`map-status-chip save-${saveState}`}>
            <i
              className={`dot ${
                mode === 'edit'
                  ? saveState === 'error'
                    ? 'status-down'
                    : saveState === 'saving'
                      ? 'status-degraded'
                      : 'status-up'
                  : realtimeStatus === 'open'
                    ? 'status-up'
                    : 'status-unknown'
              }`}
            />
            {mode === 'edit'
              ? saveState === 'saving'
                ? t('Guardando…')
                : saveState === 'error'
                  ? t('Error')
                  : editDirty
                    ? t('Sin guardar')
                    : t('Edición')
              : realtimeStatus === 'open'
                ? t('En vivo')
                : t('Reconectando')}
          </span>
        </div>

        <div className="map-header-center">
          <div className="segmented" role="group" aria-label={t('Modo de mapa')}>
            <button
              type="button"
              className={mode === 'operation' ? 'active' : ''}
              onClick={requestExitEditMode}
              title={t('Modo operación: sin edición')}
            >
              <Icon name="operation" size={14} /> {t('Operación')}
            </button>
            {canWrite ? (
              <button
                type="button"
                className={mode === 'edit' ? 'active' : ''}
                onClick={enterEditMode}
                title={t('Modo edición')}
              >
                <Icon name="edit" size={14} /> {t('Edición')}
              </button>
            ) : null}
          </div>

          {mode === 'edit' && viewKind === 'logical' ? (
            <div className="map-edit-commit-group">
              <button
                type="button"
                className="button primary small"
                onClick={() => void commitEditMode()}
                title={t('Guardar cambios del diseño y volver a Operación (Ctrl+S)')}
              >
                <Icon name="check" size={14} /> {editDirty ? `${t('Guardar')} *` : t('Guardar')}
              </button>
              <button
                type="button"
                className="button ghost small"
                onClick={cancelEditMode}
                title={t('Descartar cambios de posición y salir de Edición')}
              >
                {t('Cancelar')}
              </button>
            </div>
          ) : null}
        </div>

        <div className="map-actions" ref={menuAreaRef}>
          {highlightedNodes.size > 0 || highlightedEdges.size > 0 || spotlightNodeId || blastNodeId || statusFilter !== 'all' ? (
            <button
              type="button"
              className="layer-chip active"
              onClick={() => {
                setHighlightedNodes(new Set())
                setHighlightedEdges(new Set())
                setSpotlightNodeId(null)
                setBlastNodeId(null)
                setStatusFilter('all')
                setLayers((p) => ({ ...p, problemsOnly: false }))
              }}
            >
              {t('Limpiar filtro')} ×
            </button>
          ) : null}

          <button
            type="button"
            className={`button ghost small ${searchOpen ? 'active' : ''}`}
            onClick={() => {
              setOpenMenu(null)
              setSearchOpen((v) => !v)
              window.setTimeout(() => searchInputRef.current?.focus(), 20)
            }}
            title={t('Buscar equipo (Ctrl+K)')}
          >
            🔍 {t('Buscar')}
          </button>

          {/* Floating View & Layers popover */}
          <div className="map-popover-anchor">
            <button
              type="button"
              className={`button ghost small ${openMenu === 'view' || hasViewOverrides ? 'active' : ''}`}
              onClick={() => setOpenMenu((cur) => (cur === 'view' ? null : 'view'))}
              aria-expanded={openMenu === 'view'}
              title={t('Capas, estilo de tarjetas, enlaces, Rayos X y vista geográfica')}
            >
              ⚙ {t('Vista')} ▾
            </button>
            {openMenu === 'view' ? (
              <div className="map-popover" role="menu">
                <div className="popover-head-row">
                  <span className="map-popover-label">{t('Vista y capas')}</span>
                  <PopupCloseButton size="sm" onClick={() => setOpenMenu(null)} />
                </div>
                <div className="map-popover-section">
                  <span className="map-popover-label">{t('Tipo de mapa')}</span>
                  <div className="segmented" role="group">
                    <button
                      type="button"
                      className={viewKind === 'logical' ? 'active' : ''}
                      onClick={() => setViewKind('logical')}
                    >
                      {t('Topología')}
                    </button>
                    <button
                      type="button"
                      className={viewKind === 'geo' ? 'active' : ''}
                      onClick={() => setViewKind('geo')}
                    >
                      {t('Geo / GIS')}
                    </button>
                  </div>
                </div>

                {viewKind === 'logical' ? (
                  <>
                    <div className="map-popover-section">
                      <span className="map-popover-label">{t('Capas visibles')}</span>
                      <div className="map-popover-chips">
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
                        >
                          {t('Puertos')}
                        </button>
                      </div>
                    </div>

                    <div className="map-popover-grid">
                      <label className="map-popover-field">
                        <span>{t('Enlaces')}</span>
                        <select
                          className="toolbar-select compact"
                          value={edgeStyle}
                          onChange={(e) => {
                            const next = e.target.value as 'bezier' | 'smoothstep' | 'straight'
                            setEdgeStyle(next)
                            localStorage.setItem('monitorloom.edgestyle', next)
                          }}
                        >
                          <option value="bezier">{t('Curvos')}</option>
                          <option value="smoothstep">{t('Ortogonal')}</option>
                          <option value="straight">{t('Rectos')}</option>
                        </select>
                      </label>

                      <label className="map-popover-field">
                        <span>{t('Tarjeta')}</span>
                        <select
                          className="toolbar-select compact"
                          value={density}
                          onChange={(e) => setDensity(e.target.value as CardDensity)}
                        >
                          <option value="dude">{t('Hardware NOC')}</option>
                          <option value="compact">{t('Compacta')}</option>
                          <option value="standard">{t('Estándar (IP/RTT)')}</option>
                          <option value="detailed">{t('NOC (CPU/RAM/Srv)')}</option>
                        </select>
                      </label>

                      <label className="map-popover-field">
                        <span>{t('Rayos X')}</span>
                        <select
                          className="toolbar-select compact"
                          value={xrayMode}
                          onChange={(e) => {
                            setXrayMode(e.target.value as XRayMode)
                            setActiveSubnet('')
                          }}
                        >
                          <option value="none">{t('Normal')}</option>
                          <option value="subnet">{t('Subredes')}</option>
                          <option value="heatmap">{t('Heatmap')}</option>
                        </select>
                      </label>

                      <label className="map-popover-field">
                        <span>{t('Agrupar hojas')}</span>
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
                        >
                          <option value={0}>{t('Off')}</option>
                          <option value={5}>&gt; 5</option>
                          <option value={8}>&gt; 8</option>
                          <option value={10}>&gt; 10</option>
                          <option value={15}>&gt; 15</option>
                        </select>
                      </label>
                    </div>

                    <div className="map-popover-footer">
                      <button
                        type="button"
                        className={`layer-chip ${soundAlerts ? 'active' : ''}`}
                        onClick={() => setSoundAlerts((v) => !v)}
                      >
                        {soundAlerts ? `🔊 ${t('Audio ON')}` : `🔇 ${t('Audio OFF')}`}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Floating More actions popover */}
          <div className="map-popover-anchor">
            <button
              type="button"
              className={`button ghost small ${openMenu === 'more' || timeMachineOpen || toolsDrawerOpen || wallboard ? 'active' : ''}`}
              onClick={() => setOpenMenu((cur) => (cur === 'more' ? null : 'more'))}
              aria-expanded={openMenu === 'more'}
              title={t('Time Machine, Panel NOC, Exportar, Modo TV y Configuración')}
            >
              ⋯ {t('Más')}
            </button>
            {openMenu === 'more' ? (
              <div className="map-popover map-popover-narrow" role="menu">
                <div className="popover-head-row" style={{ padding: '4px 6px 6px' }}>
                  <span className="map-popover-label">{t('Más herramientas')}</span>
                  <PopupCloseButton size="sm" onClick={() => setOpenMenu(null)} />
                </div>
                <button
                  type="button"
                  className={`map-popover-item ${timeMachineOpen ? 'active' : ''}`}
                  onClick={() => {
                    if (timeMachineOpen) {
                      setTimeMachineOpen(false)
                      setSnapshot(null)
                    } else {
                      setTimeMachineOpen(true)
                    }
                    setOpenMenu(null)
                  }}
                >
                  <span>⏱ {t('Time Machine (24h)')}</span>
                  {timeMachineOpen ? <span className="badge status-up">ON</span> : null}
                </button>
                <button
                  type="button"
                  className={`map-popover-item ${toolsDrawerOpen ? 'active' : ''}`}
                  onClick={() => {
                    setToolsDrawerOpen((v) => !v)
                    setOpenMenu(null)
                  }}
                >
                  <span>☰ {t('Panel NOC y vistas')}</span>
                  {toolsDrawerOpen ? <span className="badge status-up">ON</span> : null}
                </button>
                <button
                  type="button"
                  className={`map-popover-item ${wallboard ? 'active' : ''}`}
                  onClick={() => {
                    setWallboard((v) => !v)
                    if (!wallboard) setMode('operation')
                    setOpenMenu(null)
                  }}
                >
                  <span>📺 {wallboard ? t('Salir Modo TV') : t('Modo TV / Wallboard')}</span>
                </button>
                <div className="map-popover-divider" />
                <button
                  type="button"
                  className="map-popover-item"
                  onClick={() => {
                    exportSVG()
                    setOpenMenu(null)
                  }}
                >
                  <span>⬇ {t('Exportar SVG')}</span>
                </button>
                <button
                  type="button"
                  className="map-popover-item"
                  onClick={() => {
                    exportPNG()
                    setOpenMenu(null)
                  }}
                >
                  <span>⬇ {t('Exportar PNG')}</span>
                </button>
                <div className="map-popover-divider" />
                <button
                  type="button"
                  className="map-popover-item"
                  onClick={() => {
                    setShowSettings(true)
                    setOpenMenu(null)
                  }}
                >
                  <span>⚙ {t('Configuración y fondo del mapa')}</span>
                </button>
              </div>
            ) : null}
          </div>

          {wifiControllers.length > 0 ? (
            <button
              type="button"
              className="button ghost tiny map-wifi-toolbar-btn"
              onClick={() => {
                setInspectorId(null)
                setSelectedLink(null)
                setVpnDrawerOpen(false)
                setWifiDrawerAp(null)
                setWifiDrawerOpen(true)
              }}
              title={t('Ver todos los clientes WiFi conectados (UniFi / Omada)')}
            >
              <Icon name="wifi" size={14} />
              <span className="mono">{totalWifiClients}</span>
              <span>WiFi</span>
            </button>
          ) : null}

          <button type="button" className="icon-button" onClick={fit} title={t('Ajustar vista')}>
            <Icon name="fit" size={16} />
          </button>
          <button
            type="button"
            className={`icon-button ${fullscreen ? 'active' : ''}`}
            onClick={() => void toggleFullscreen()}
            title={fullscreen ? t('Salir de pantalla completa (Esc)') : t('Maximizar mapa')}
            aria-label={fullscreen ? t('Salir de pantalla completa') : t('Maximizar mapa')}
          >
            <Icon name={fullscreen ? 'collapse' : 'expand'} size={16} />
          </button>
        </div>
      </div>

      {/* Unified 6-Card Live KPI Bar: WAN Live + VPN Live (left) + Status Filters (right) */}
      {!wallboard && viewKind === 'logical' ? (
        <div className="map-kpi-bar map-kpi-bar-6" role="group" aria-label={t('Resumen de estado y conectividad')}>
          <WanKpiCard
            wans={wanList}
            selectedWanId={selectedWanId}
            onSelectWan={setSelectedWanId}
            onOpenModal={(linkId) => {
              if (linkId) setSelectedWanId(linkId)
              setWanModalAdd(false)
              setWanModalOpen(true)
            }}
            onAddWan={
              canWrite && routerElements.length > 0
                ? () => {
                    setWanModalAdd(true)
                    setWanModalOpen(true)
                  }
                : undefined
            }
            canWrite={canWrite}
            liveTick={liveTick + wanLiveTick}
            internetProbe={internetProbe}
          />

          <VpnKpiCard
            services={vpnServices}
            selectedServiceId={selectedVpnId}
            onSelectService={setSelectedVpnId}
            bandwidthById={vpnBandwidthById}
            onOpenModal={(serviceId) => {
              if (serviceId) setSelectedVpnId(serviceId)
              if (vpnServices.length === 0) {
                navigate('/settings?section=vpns&new=netbird')
                return
              }
              setInspectorId(null)
              setSelectedLink(null)
              setVpnDrawerOpen(true)
            }}
          />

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
          <div
            className="map-bg-layer"
            style={{
              backgroundImage: `url("${backgroundImage}")`,
              opacity: backgroundOpacity,
              backgroundSize,
            }}
            aria-hidden="true"
          />
        ) : null}

        {searchOpen ? (
          <div className="map-search-overlay">
            <div className="map-search-input-row">
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('Buscar equipo por nombre, IP, MAC o fabricante… (Esc para cerrar)')}
              />
              <PopupCloseButton onClick={() => setSearchOpen(false)} label={t('Cerrar búsqueda')} />
            </div>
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
            interactionTool={spacePan ? 'pan' : canvasTool}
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
              setHoveredVpnNode(null)
              setHoveredWanNode(null)
              setHoveredLink(null)
              onNodeDragStart(node)
            }}
            onNodeDragStop={saveDragged}
            onConnect={onConnect}
            onNodeClick={(node) => {
              setHoveredDevice(null)
              setHoveredVpnNode(null)
              setHoveredWanNode(null)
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
              if (node.type === 'device') {
                setVpnDrawerOpen(false)
                if (mode === 'edit' && selectedRef.current.size > 1) return
                setInspectorId(node.id)
              } else if (
                node.type === 'network' &&
                mode === 'operation' &&
                (node.data as { vpn?: unknown })?.vpn
              ) {
                setInspectorId(null)
                setSelectedIds(new Set())
                setVpnDrawerOpen(true)
              } else if (
                node.type === 'network' &&
                mode === 'operation' &&
                (node.data as { wan?: import('../flow/mapUtils').NetworkNodeWanData })?.wan
              ) {
                const wan = (node.data as { wan: import('../flow/mapUtils').NetworkNodeWanData }).wan
                setInspectorId(null)
                setSelectedIds(new Set())
                setSelectedWanId(wan.linkId)
                setWanModalOpen(true)
              } else {
                setInspectorId(null)
              }
            }}
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeContextMenu={(node, coords) => {
              setHoveredDevice(null)
              setHoveredVpnNode(null)
              setHoveredWanNode(null)
              setHoveredLink(null)
              openNodeContextMenu(node, coords)
            }}
            onEdgeContextMenu={(edge, coords) => {
              setHoveredDevice(null)
              setHoveredVpnNode(null)
              setHoveredWanNode(null)
              setHoveredLink(null)
              openEdgeContextMenu(edge, coords)
            }}
            onPaneContextMenu={(coords) => {
              setHoveredDevice(null)
              setHoveredVpnNode(null)
              setHoveredWanNode(null)
              setHoveredLink(null)
              openPaneContextMenu(coords)
            }}
            onNodeMouseEnter={(node, coords) => {
              if (node.type === 'device') {
                setHoveredLink(null)
                setHoveredVpnNode(null)
                setHoveredWanNode(null)
                setHoveredDevice({ nodeId: node.id, x: coords.x, y: coords.y })
              } else if (node.type === 'network' && (node.data as { vpn?: unknown })?.vpn) {
                setHoveredLink(null)
                setHoveredDevice(null)
                setHoveredWanNode(null)
                setHoveredVpnNode({ nodeId: node.id, x: coords.x, y: coords.y })
              } else if (node.type === 'network' && (node.data as { wan?: unknown })?.wan) {
                setHoveredLink(null)
                setHoveredDevice(null)
                setHoveredVpnNode(null)
                setHoveredWanNode({ nodeId: node.id, x: coords.x, y: coords.y })
              }
            }}
            onNodeMouseMove={(node, coords) => {
              if (node.type === 'device') {
                setHoveredLink(null)
                setHoveredVpnNode(null)
                setHoveredWanNode(null)
                setHoveredDevice({ nodeId: node.id, x: coords.x, y: coords.y })
              } else if (node.type === 'network' && (node.data as { vpn?: unknown })?.vpn) {
                setHoveredLink(null)
                setHoveredDevice(null)
                setHoveredWanNode(null)
                setHoveredVpnNode({ nodeId: node.id, x: coords.x, y: coords.y })
              } else if (node.type === 'network' && (node.data as { wan?: unknown })?.wan) {
                setHoveredLink(null)
                setHoveredDevice(null)
                setHoveredVpnNode(null)
                setHoveredWanNode({ nodeId: node.id, x: coords.x, y: coords.y })
              }
            }}
            onNodeMouseLeave={(node) => {
              setHoveredDevice((cur) => (cur && cur.nodeId === node.id ? null : cur))
              setHoveredVpnNode((cur) => (cur && cur.nodeId === node.id ? null : cur))
              setHoveredWanNode((cur) => (cur && cur.nodeId === node.id ? null : cur))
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

        {/* WAN Detail Modal only — the WAN card now lives cleanly in the top KPI bar */}
        {viewKind === 'logical' ? (
          <MapWanWidget
            mapId={mapId}
            wans={wanList}
            selectedWanId={selectedWanId}
            modalOpen={wanModalOpen}
            modalOnly
            initialAdd={wanModalAdd}
            onOpenModal={(linkId) => {
              if (linkId) setSelectedWanId(linkId)
              setWanModalAdd(false)
              setWanModalOpen(true)
            }}
            onCloseModal={() => {
              setWanModalOpen(false)
              setWanModalAdd(false)
            }}
            onSelectWan={setSelectedWanId}
            onFocusNode={focusNode}
            routerElements={routerElements}
            canWrite={canWrite}
            liveTick={liveTick + wanLiveTick}
            liveByIface={wanLiveByIface}
            internetProbe={internetProbe}
            onMapChanged={() => loadMap(true)}
          />
        ) : null}

        {/* Figma-style Floating Contextual Selection Bar + Bottom Edit Dock */}
        {mode === 'edit' && viewKind === 'logical' ? (
          <div className="map-dock-stack">
            {selectionCount > 0 ? (
              <div className="map-selection-bar" role="toolbar" aria-label={t('Acciones de selección')}>
                <span className="badge status-up mono" style={{ fontSize: 11 }}>
                  {selectionCount} {t('selec.')}
                </span>
                {selectionCount === 1 ? (
                  <button
                    type="button"
                    className="button ghost small"
                    onClick={() => {
                      const onlyId = [...selectedRef.current][0]
                      const el = view.elements.find((item) => item.id === onlyId)
                      if (!el) return
                      if (el.kind === 'device') setInspectorId(el.id)
                      else setPropertyId(el.id)
                    }}
                    title={t('Editar propiedades del elemento seleccionado')}
                  >
                    <Icon name="edit" size={13} /> {t('Editar')}
                  </button>
                ) : null}
                {selectedConnectableIds.length === 2 ? (
                  <button
                    type="button"
                    className="button primary small"
                    onClick={() => openLinkBetween(selectedConnectableIds[0], selectedConnectableIds[1])}
                    title={t('Crear enlace entre los 2 equipos seleccionados')}
                  >
                    <Icon name="link" size={13} /> {t('Enlazar (2)')}
                  </button>
                ) : null}
                {selectionCount >= 2 || selectedGroupId ? (
                  <select
                    className="toolbar-select compact"
                    value=""
                    aria-label={t('Alinear o agrupar selección')}
                    onChange={(e) => {
                      const v = e.target.value
                      if (v === 'dist-h') distribute('horizontal')
                      else if (v === 'dist-v') distribute('vertical')
                      else if (v === 'group') void groupSelection()
                      else if (v === 'ungroup') void ungroupSelection()
                      else if (v) align(v as AlignMode)
                      e.target.value = ''
                    }}
                  >
                    <option value="">{t('Alinear…')}</option>
                    <option value="left" disabled={selectionCount < 2}>{t('Izquierda')}</option>
                    <option value="center-h" disabled={selectionCount < 2}>{t('Centro horizontal')}</option>
                    <option value="right" disabled={selectionCount < 2}>{t('Derecha')}</option>
                    <option value="top" disabled={selectionCount < 2}>{t('Arriba')}</option>
                    <option value="center-v" disabled={selectionCount < 2}>{t('Centro vertical')}</option>
                    <option value="bottom" disabled={selectionCount < 2}>{t('Abajo')}</option>
                    <option value="dist-h" disabled={selectionCount < 3}>{t('Distribuir horizontal')}</option>
                    <option value="dist-v" disabled={selectionCount < 3}>{t('Distribuir vertical')}</option>
                    <option value="group" disabled={selectionCount < 2 || Boolean(selectedGroupId)}>{t('Agrupar selección')}</option>
                    <option value="ungroup" disabled={!selectedGroupId}>{t('Desagrupar')}</option>
                  </select>
                ) : null}
                <button
                  type="button"
                  className="button ghost small"
                  onClick={() => void duplicateSelection()}
                  title={t('Duplicar (Ctrl+D)')}
                >
                  {t('Duplicar')}
                </button>
                <button
                  type="button"
                  className="button danger small"
                  onClick={() => void deleteSelection()}
                  title={t('Eliminar (Supr)')}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ) : null}

            <div className="map-edit-dock" role="toolbar" aria-label={t('Herramientas de edición')}>
              <div className="segmented" role="group" aria-label={t('Herramienta de puntero')}>
                <button
                  type="button"
                  className={canvasTool === 'select' && !spacePan ? 'active' : ''}
                  onClick={() => setCanvasTool('select')}
                  title={t('Modo Puntero (V): seleccionar y mover varios equipos en grupo')}
                >
                  ↖ {t('Puntero')}
                </button>
                <button
                  type="button"
                  className={canvasTool === 'pan' || spacePan ? 'active' : ''}
                  onClick={() => setCanvasTool('pan')}
                  title={t('Modo Mano (H o Espacio): mover el mapa')}
                >
                  ✋ {t('Mano')}
                </button>
              </div>

              <span className="dock-sep" aria-hidden="true" />

              <button
                type="button"
                className="button ghost small"
                onClick={() => setShowAddDevice(true)}
                title={t('Agregar un equipo al mapa')}
              >
                <Icon name="plus" size={14} /> {t('Equipo')}
              </button>

              <button
                type="button"
                className={`button ${linkDraft.active ? 'primary' : 'ghost'} small`}
                onClick={() => {
                  setInspectorId(null)
                  setPropertyId(null)
                  setLinkDraft((cur) => (cur.active ? { active: false, sourceId: null } : { active: true, sourceId: null }))
                }}
                title={t('Crear enlace eligiendo origen y destino')}
              >
                <Icon name="link" size={14} /> {linkDraft.active ? t('Cancelar') : t('+ Enlace')}
              </button>

              <select
                className="toolbar-select compact"
                value=""
                aria-label={t('Agregar figura o fondo')}
                onChange={(event) => {
                  const val = event.target.value
                  event.target.value = ''
                  if (!val) return
                  if (val === 'bg-image') {
                    setShowSettings(true)
                    return
                  }
                  if (val.startsWith('shape:')) {
                    void addDecor('shape', val.slice(6))
                    return
                  }
                  void addDecor(val as AddableElementKind)
                }}
              >
                <option value="">{t('+ Figura / Fondo…')}</option>
                <optgroup label={t('Figuras de fondo (estilo Dude)')}>
                  <option value="shape:zone">{t('Zona / Marco con título')}</option>
                  <option value="shape:rounded">{t('Cuadro redondeado')}</option>
                  <option value="shape:rect">{t('Cuadro recto')}</option>
                  <option value="shape:ellipse">{t('Círculo / Óvalo')}</option>
                  <option value="shape:cloud">{t('Nube')}</option>
                  <option value="shape:star">{t('Estrella')}</option>
                  <option value="shape:diamond">{t('Rombo')}</option>
                  <option value="shape:hexagon">{t('Hexágono')}</option>
                </optgroup>
                <optgroup label={t('Imágenes y mapas')}>
                  <option value="image">{t('Imagen / Plano flotante')}</option>
                  <option value="bg-image">{t('Imagen de fondo del mapa…')}</option>
                </optgroup>
                <optgroup label={t('Elementos de topología')}>
                  <option value="network">{t('Red / Nube activa (WAN/VPN)')}</option>
                  <option value="portal">{t('Submapa (portal)')}</option>
                  <option value="note">{t('Nota')}</option>
                  <option value="text">{t('Texto')}</option>
                </optgroup>
              </select>

              <span className="dock-sep" aria-hidden="true" />

              <select
                className="toolbar-select compact"
                value=""
                aria-label={t('Auto-ajuste de topología')}
                onChange={(e) => {
                  const kind = e.target.value as AutoLayoutKind
                  if (kind) runAutoLayout(kind)
                  e.target.value = ''
                }}
              >
                <option value="">{t('Auto-ajuste…')}</option>
                <option value="hierarchical">{t('Árbol (Jerarquía)')}</option>
                <option value="star">{t('Estrella (Hub central)')}</option>
                <option value="grid">{t('Grilla limpia')}</option>
                <option value="deoverlap">{t('Solo separar pisados')}</option>
              </select>

              <button
                type="button"
                className="button ghost small"
                onClick={() => void runLinkAutoDiscover()}
                title={t('Auto-descubrir enlaces por LLDP / CDP / MNDP / ARP / Proxmox')}
              >
                🔍 {t('Auto-descubrir')}
              </button>

              <span className="dock-sep" aria-hidden="true" />

              <div className="tool-group" key={historyFlag}>
                <button type="button" className="icon-button" onClick={undo} disabled={!canUndo} title={t('Deshacer (Ctrl+Z)')}>
                  <Icon name="undo" size={15} />
                </button>
                <button type="button" className="icon-button" onClick={redo} disabled={!canRedo} title={t('Rehacer (Ctrl+Shift+Z)')}>
                  <Icon name="redo" size={15} />
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {viewKind === 'logical' && mode === 'operation' ? (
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

      {hoveredWanNode && !contextMenu ? (() => {
        const node = displayNodes.find((n) => n.id === hoveredWanNode.nodeId && n.type === 'network')
        const wanData = (node?.data as { wan?: import('../flow/mapUtils').NetworkNodeWanData } | undefined)?.wan
        if (!wanData) return null
        return (
          <WanNetworkHoverCard
            wan={wanData}
            x={hoveredWanNode.x}
            y={hoveredWanNode.y}
            onClose={() => setHoveredWanNode(null)}
          />
        )
      })() : null}

      {hoveredVpnNode && !contextMenu ? (() => {
        const node = displayNodes.find((n) => n.id === hoveredVpnNode.nodeId && n.type === 'network')
        const vpnData = (node?.data as { vpn?: import('../flow/mapUtils').NetworkNodeVpnData } | undefined)?.vpn
        if (!vpnData) return null
        const gwIds = vpnGatewayDeviceIdsForServices(vpnData.services, mapDevices)
        return (
          <VpnNetworkHoverCard
            vpn={vpnData}
            gatewayDeviceIds={gwIds}
            x={hoveredVpnNode.x}
            y={hoveredVpnNode.y}
            onClose={() => setHoveredVpnNode(null)}
          />
        )
      })() : null}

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
            onClose={() => setHoveredDevice(null)}
          />
        )
      })() : null}

      {hoveredLink && !hoveredDevice && !hoveredVpnNode && !contextMenu ? (() => {
        const edge = displayEdges.find((e) => e.id === hoveredLink.edgeId)
        if (!edge?.data) return null
        const srcNode = displayNodes.find((n) => n.id === edge.source)
        const tgtNode = displayNodes.find((n) => n.id === edge.target)
        const sourceDeviceId = srcNode?.type === 'device' ? (srcNode.data as DeviceNodeData).device.id : undefined
        const targetDeviceId = tgtNode?.type === 'device' ? (tgtNode.data as DeviceNodeData).device.id : undefined
        const vpnExitData =
          (tgtNode?.type === 'network' ? (tgtNode.data as { vpn?: import('../flow/mapUtils').NetworkNodeVpnData }).vpn : undefined) ??
          (srcNode?.type === 'network' ? (srcNode.data as { vpn?: import('../flow/mapUtils').NetworkNodeVpnData }).vpn : undefined)
        const vpnGwIds = vpnExitData ? vpnGatewayDeviceIdsForServices(vpnExitData.services, mapDevices) : undefined
        return (
          <LinkHoverCard
            data={edge.data}
            sourceDeviceId={sourceDeviceId}
            targetDeviceId={targetDeviceId}
            vpnGatewayDeviceIds={vpnGwIds}
            x={hoveredLink.x}
            y={hoveredLink.y}
            onClose={() => setHoveredLink(null)}
          />
        )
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

      {vpnDrawerOpen && !inspectorElement ? (
        <MapVpnDrawer
          bindings={vpnBindings}
          bandwidthById={vpnBandwidthById}
          mapDevices={mapDevices}
          canWrite={canWrite}
          onClose={() => setVpnDrawerOpen(false)}
          onFocusDevice={(deviceId) => focusDeviceById(deviceId)}
          onReloadVpns={loadVpns}
        />
      ) : null}

      {wifiDrawerOpen ? (
        <MapWifiDrawer
          controllers={wifiControllers}
          initialApMac={wifiDrawerAp?.apMac ?? null}
          initialApName={wifiDrawerAp?.apName ?? null}
          onClose={() => setWifiDrawerOpen(false)}
          onRefresh={() => void loadWifi()}
        />
      ) : null}

      {inspectorElement ? (
        <DeviceInspector
          element={inspectorElement}
          mode={mode}
          liveTick={liveTick}
          wifiSummary={inspectorElement.device ? wifiByDeviceId.get(inspectorElement.device.id) : undefined}
          onOpenWifiModal={
            inspectorElement.device && wifiByDeviceId.has(inspectorElement.device.id)
              ? () => openWifiForDevice(inspectorElement.device!.id)
              : undefined
          }
          onClose={() => setInspectorId(null)}
          onDeleted={() => {
            setInspectorId(null)
            void loadMap(true)
          }}
          onChanged={() => void loadMap(true)}
        />
      ) : null}

      {selectedLink && linkElement ? (() => {
        const liveEdge = displayEdges.find((e) => e.id === linkElement.id)
        const liveLink = liveEdge?.data?.metrics
          ? { ...linkElement, metrics: liveEdge.data.metrics }
          : linkElement
        return (
          <LinkInspector
            key={linkElement.id}
            mapId={mapId}
            link={liveLink}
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
        )
      })() : null}

      {exitEditConfirmOpen ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('Cambios sin guardar')}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setExitEditConfirmOpen(false)
          }}
        >
          <div className="modal modal-confirm" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>{t('Cambios sin guardar')}</h2>
                <p>{t('Hiciste cambios en el diseño del mapa. ¿Querés guardarlos antes de volver al modo Operación?')}</p>
              </div>
              <PopupCloseButton onClick={() => setExitEditConfirmOpen(false)} label={t('Seguir editando')} />
            </div>
            <div className="modal-actions split">
              <button
                type="button"
                className="button danger"
                onClick={cancelEditMode}
              >
                {t('Descartar cambios')}
              </button>
              <div className="action-row">
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => setExitEditConfirmOpen(false)}
                >
                  {t('Seguir editando')}
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void commitEditMode()}
                >
                  <Icon name="check" size={14} /> {t('Guardar y salir')}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {autoDiscoverOpen ? (
        <div
          className="inspector-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('Auto-descubrir enlaces')}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAutoDiscoverOpen(false)
          }}
        >
          <aside className="inspector">
            <div className="inspector-head">
              <div>
                <div className="inspector-title">
                  <h2>🔍 {t('Auto-descubrir enlaces')}</h2>
                </div>
                <div className="inspector-sub">
                  <span>{t('Detecta vecinos reales por LLDP, CDP, MNDP, ARP y Proxmox')}</span>
                </div>
              </div>
              <PopupCloseButton onClick={() => setAutoDiscoverOpen(false)} />
            </div>
            <div className="inspector-body stack">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {autoDiscoverScanning
                    ? t('Escaneando vecinos SNMP / Proxmox en el mapa…')
                    : autoDiscoverScanned !== null
                      ? t('{n} equipos escaneados · {k} enlaces sugeridos', {
                          n: autoDiscoverScanned,
                          k: autoDiscoverItems.length,
                        })
                      : ''}
                </span>
                <div className="action-row">
                  <button
                    type="button"
                    className="button ghost small"
                    disabled={autoDiscoverScanning}
                    onClick={() => void runLinkAutoDiscover()}
                  >
                    {t('Re-escanear')}
                  </button>
                  {autoDiscoverItems.length > 0 ? (
                    <button
                      type="button"
                      className="button primary small"
                      disabled={autoDiscoverBusy}
                      onClick={() => void applySuggestedLinks(autoDiscoverItems)}
                    >
                      {autoDiscoverBusy ? t('Agregando…') : t('Agregar todos ({n})', { n: autoDiscoverItems.length })}
                    </button>
                  ) : null}
                </div>
              </div>
              {!autoDiscoverScanning && autoDiscoverItems.length === 0 ? (
                <EmptyState title={t('Sin enlaces nuevos detectados')}>
                  {t('Todos los vecinos LLDP/CDP/ARP/Proxmox visibles ya están conectados o los equipos no exponen tablas de vecinos.')}
                </EmptyState>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {autoDiscoverItems.map((s) => (
                    <div
                      key={`${s.source_element_id}|${s.target_element_id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '8px 10px',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        background: 'var(--bg-panel)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 12.5 }}>
                          {s.source_name} ↔ {s.target_name}
                        </strong>
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {s.protocol.toUpperCase()}
                          {s.source_interface ? ` · ${s.source_interface}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="button primary tiny"
                        disabled={autoDiscoverBusy}
                        onClick={() => void applySuggestedLinks([s])}
                      >
                        + {t('Agregar')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      ) : null}

      {propertyElement ? (
        <ElementInspector
          key={propertyElement.id}
          element={propertyElement}
          mode={mode}
          onClose={() => setPropertyId(null)}
          onDeleted={() => {
            setPropertyId(null)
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

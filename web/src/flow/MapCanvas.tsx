import { useCallback } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  ReactFlow,
  SelectionMode,
  type Connection,
  type Edge,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
  type ReactFlowInstance,
  type Viewport,
} from '@xyflow/react'
import { MapZoomHud } from '../components/MapZoomHud'
import { ClusterNode } from './ClusterNode'
import { DecorNode } from './DecorNode'
import { DeviceNode } from './DeviceNode'
import { LinkEdge } from './LinkEdge'
import { NetworkNode } from './NetworkNode'
import { NoteNode } from './NoteNode'
import { PortalNode } from './PortalNode'
import type { DeviceNodeData, LinkEdgeData, MapMode, MapNode } from './mapUtils'

const nodeTypes = {
  device: DeviceNode,
  portal: PortalNode,
  note: NoteNode,
  decor: DecorNode,
  network: NetworkNode,
  cluster: ClusterNode,
}
const edgeTypes = { link: LinkEdge }
const MULTI_SELECT_KEYS: string[] = ['Control', 'Meta', 'Shift']
const SNAP_GRID: [number, number] = [20, 20]
const FIT_VIEW_OPTIONS = { padding: 0.2 }
const PRO_OPTIONS = { hideAttribution: false }

interface MapCanvasProps {
  nodes: MapNode[]
  edges: Edge<LinkEdgeData>[]
  mode: MapMode
  /** Edit-mode canvas interaction tool: 'select' (box multi-select) or 'pan' (hand pan). */
  interactionTool?: 'select' | 'pan'
  background: string
  /** Grid overlay visibility, independent of the magnetic snap (PRD §4.1). */
  showGrid?: boolean
  /** Snap dragged elements to the grid while editing. */
  snapEnabled?: boolean
  defaultViewport?: Viewport
  onInit: (instance: ReactFlowInstance<MapNode, Edge<LinkEdgeData>>) => void
  onNodesChange: OnNodesChange<MapNode>
  onEdgesChange: OnEdgesChange<Edge<LinkEdgeData>>
  onNodeDragStop: (node: Node, draggedNodes: Node[]) => void
  onNodeDragStart?: (node: Node) => void
  onConnect: (connection: Connection) => void
  onNodeClick: (node: Node) => void
  onNodeDoubleClick: (node: Node) => void
  onMoveEnd: (viewport: Viewport) => void
  onSelectionChange: (nodes: Node[]) => void
  onEdgeClick: (edge: Edge<LinkEdgeData>) => void
  /** Right-click on a node: opens the contextual NOC menu. */
  onNodeContextMenu?: (node: Node, coords: { x: number; y: number }) => void
  /** Right-click on a link: opens the link context menu. */
  onEdgeContextMenu?: (edge: Edge<LinkEdgeData>, coords: { x: number; y: number }) => void
  /** Right-click on empty canvas: opens the canvas context menu. */
  onPaneContextMenu?: (coords: { x: number; y: number }) => void
  /** Hover over a node: drives the floating viewport tooltip card. */
  onNodeMouseEnter?: (node: Node, coords: { x: number; y: number }) => void
  onNodeMouseMove?: (node: Node, coords: { x: number; y: number }) => void
  onNodeMouseLeave?: (node: Node) => void
  onEdgeMouseEnter?: (edge: Edge<LinkEdgeData>, coords: { x: number; y: number }) => void
  onEdgeMouseMove?: (edge: Edge<LinkEdgeData>, coords: { x: number; y: number }) => void
  onEdgeMouseLeave?: (edge: Edge<LinkEdgeData>) => void
  onMoveStart?: () => void
  hasSelection?: boolean
  onFitSelection?: () => void
}

export function MapCanvas({
  nodes,
  edges,
  mode,
  interactionTool = 'pan',
  background,
  showGrid = true,
  snapEnabled = true,
  defaultViewport,
  onInit,
  onNodesChange,
  onEdgesChange,
  onNodeDragStop,
  onNodeDragStart,
  onConnect,
  onNodeClick,
  onNodeDoubleClick,
  onMoveEnd,
  onSelectionChange,
  onEdgeClick,
  onNodeContextMenu,
  onEdgeContextMenu,
  onPaneContextMenu,
  onNodeMouseEnter,
  onNodeMouseMove,
  onNodeMouseLeave,
  onEdgeMouseEnter,
  onEdgeMouseMove,
  onEdgeMouseLeave,
  onMoveStart,
  hasSelection,
  onFitSelection,
}: MapCanvasProps) {
  const variant =
    background === 'lines'
      ? BackgroundVariant.Lines
      : background === 'cross'
        ? BackgroundVariant.Cross
        : BackgroundVariant.Dots

  const minimapColor = useCallback((node: Node) => {
    if (node.type === 'cluster') return 'var(--accent)'
    if (node.type === 'portal') return 'var(--purple, #af9af6)'
    if (node.type === 'network') return 'var(--info)'
    if (node.type !== 'device') return 'var(--border-strong)'
    const data = node.data as DeviceNodeData
    switch (data.device.status) {
      case 'up':
        return 'var(--success)'
      case 'down':
        return 'var(--danger)'
      case 'degraded':
        return 'var(--warning)'
      case 'maintenance':
        return 'var(--info)'
      default:
        return 'var(--text-muted)'
    }
  }, [])

  const isSelectTool = mode === 'edit' && interactionTool === 'select'

  return (
    <ReactFlow<MapNode, Edge<LinkEdgeData>>
      className={isSelectTool ? 'map-flow-select' : 'map-flow-pan'}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onInit={onInit}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onNodeDragStop={(_, node, draggedNodes) => onNodeDragStop(node, draggedNodes)}
      onNodeDragStart={(_, node) => onNodeDragStart?.(node)}
      onConnect={onConnect}
      onNodeClick={(_, node) => onNodeClick(node)}
      onNodeDoubleClick={(_, node) => onNodeDoubleClick(node)}
      onMoveStart={() => onMoveStart?.()}
      onMoveEnd={(_, viewport) => onMoveEnd(viewport)}
      onSelectionChange={({ nodes: selected }) => onSelectionChange(selected)}
      onEdgeClick={(_, edge) => onEdgeClick(edge)}
      onNodeMouseEnter={(event, node) => onNodeMouseEnter?.(node, { x: event.clientX, y: event.clientY })}
      onNodeMouseMove={(event, node) => onNodeMouseMove?.(node, { x: event.clientX, y: event.clientY })}
      onNodeMouseLeave={(_, node) => onNodeMouseLeave?.(node)}
      onEdgeMouseEnter={(event, edge) => onEdgeMouseEnter?.(edge, { x: event.clientX, y: event.clientY })}
      onEdgeMouseMove={(event, edge) => onEdgeMouseMove?.(edge, { x: event.clientX, y: event.clientY })}
      onEdgeMouseLeave={(_, edge) => onEdgeMouseLeave?.(edge)}
      // Right-click opens the info panel instead of the browser menu.
      onNodeContextMenu={(event, node) => {
        event.preventDefault()
        onNodeContextMenu?.(node, { x: event.clientX, y: event.clientY })
      }}
      onEdgeContextMenu={(event, edge) => {
        event.preventDefault()
        onEdgeContextMenu?.(edge, { x: event.clientX, y: event.clientY })
      }}
      onPaneContextMenu={(event) => {
        event.preventDefault()
        onPaneContextMenu?.({ x: event.clientX, y: event.clientY })
      }}
      defaultViewport={defaultViewport}
      fitView={!defaultViewport}
      fitViewOptions={FIT_VIEW_OPTIONS}
      zoomOnDoubleClick={false}
      connectionMode={ConnectionMode.Loose}
      nodesDraggable={mode === 'edit'}
      nodesConnectable={mode === 'edit'}
      elementsSelectable
      elevateNodesOnSelect={false}
      selectionOnDrag={isSelectTool}
      selectionMode={SelectionMode.Partial}
      panOnDrag={isSelectTool ? [1, 2] : true}
      snapToGrid={mode === 'edit' && snapEnabled}
      snapGrid={SNAP_GRID}
      deleteKeyCode={null}
      multiSelectionKeyCode={MULTI_SELECT_KEYS}
      selectionKeyCode="Shift"
      minZoom={0.1}
      maxZoom={3}
      proOptions={PRO_OPTIONS}
    >
      {showGrid && background !== 'none' ? (
        <Background variant={variant} gap={24} size={1} color="var(--grid-color)" />
      ) : null}
      <MapZoomHud hasSelection={hasSelection} onFitSelection={onFitSelection} />
      <MiniMap nodeColor={minimapColor} maskColor="var(--minimap-mask)" pannable zoomable />
    </ReactFlow>
  )
}

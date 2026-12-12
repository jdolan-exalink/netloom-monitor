import { memo } from 'react'
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react'
import type { MapPreview } from '../api/types'
import type { PortalNodeData } from './mapUtils'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'

function useSafeT(): typeof tr {
  try {
    return useT()
  } catch (error) {
    if (error instanceof Error && error.message.includes('I18nProvider')) return tr
    throw error
  }
}

function MiniTopologyPreview({ preview }: { preview?: MapPreview }) {
  if (!preview || preview.nodes.length === 0) {
    return (
      <div className="portal-mini-empty" aria-hidden="true">
        <span>↗</span>
      </div>
    )
  }
  const xs = preview.nodes.map((n) => n.x)
  const ys = preview.nodes.map((n) => n.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(maxX - minX, 80)
  const spanY = Math.max(maxY - minY, 50)
  const W = 160
  const H = 54
  const pad = 10
  const pos = new Map<string, { x: number; y: number }>()
  for (const n of preview.nodes) {
    pos.set(n.id, {
      x: pad + ((n.x - minX) / spanX) * (W - pad * 2),
      y: pad + ((n.y - minY) / spanY) * (H - pad * 2),
    })
  }
  const colorOf = (status: string, kind: string) => {
    if (kind === 'network') return '#63aff7'
    if (kind === 'portal') return '#af9af6'
    if (status === 'up') return '#46cfa4'
    if (status === 'down') return '#fa788a'
    if (status === 'degraded') return '#f2ba61'
    if (status === 'unreachable') return '#af9af6'
    return '#8296ac'
  }
  return (
    <div className="portal-mini-preview" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%">
        {preview.links.map((l, idx) => {
          const a = pos.get(l.source)
          const b = pos.get(l.target)
          if (!a || !b) return null
          return <line key={idx} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(144,163,183,0.45)" strokeWidth={1.1} />
        })}
        {preview.nodes.map((n) => {
          const p = pos.get(n.id)!
          return <circle key={n.id} cx={p.x} cy={p.y} r={3} fill={colorOf(n.status, n.kind)} />
        })}
      </svg>
    </div>
  )
}

export const PortalNode = memo(function PortalNode({
  data,
  selected,
}: NodeProps<Node<PortalNodeData, 'portal'>>) {
  const t = useSafeT()
  const { element, mode, health, preview } = data
  const total = health ? health.up + health.down + health.degraded + health.maintenance + health.unreachable + health.unknown : 0
  const state = !health || total === 0 ? 'unknown' : health.down > 0 ? 'down' : health.degraded > 0 ? 'degraded' : 'up'

  return (
    <div className={`portal-node portal-live status-border-${state} ${selected ? 'selected' : ''}`}>
      {mode === 'edit' ? (
        <NodeResizer isVisible={selected} minWidth={160} minHeight={96} lineClassName="resizer-line" handleClassName="resizer-handle" />
      ) : null}
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />

      {health && health.down > 0 ? (
        <span className="device-alert-pill is-danger" title={t('{n} caídos en este submapa', { n: health.down })}>
          {health.down}
        </span>
      ) : null}

      <div className="portal-live-surface">
        <span className="device-status-bar" aria-hidden="true" />
        <div className="portal-live-head">
          <span className={`portal-badge status-${state}`}>↗</span>
          <strong title={element.label || t('Submapa')}>{element.label || t('Submapa')}</strong>
          {total > 0 ? <span className="portal-count mono">{total}</span> : null}
        </div>
        <MiniTopologyPreview preview={preview} />
        <div className="portal-live-foot">
          {total > 0 && health ? (
            <div className="rollup-pills">
              {health.up > 0 ? <span className="rollup-pill up">{health.up} OK</span> : null}
              {health.degraded + health.unreachable > 0 ? (
                <span className="rollup-pill degraded">{health.degraded + health.unreachable} !</span>
              ) : null}
              {health.down > 0 ? <span className="rollup-pill down">{health.down} ↓</span> : null}
            </div>
          ) : (
            <small>{t('Doble clic para entrar')}</small>
          )}
        </div>
      </div>
    </div>
  )
})

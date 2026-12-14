import { memo, type CSSProperties } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  useStore,
  type Edge,
  type EdgeProps,
} from '@xyflow/react'
import { sampleSvgPathAtT, type LinkEdgeData } from './mapUtils'
import { clamp, formatBpsCompact, formatPercent, utilizationColor } from '../utils/format'
import '../styles/map-links.css'

function truncateLabel(raw: string, max = 14): string {
  const s = raw.trim()
  if (s.length <= max) return s
  return `${s.slice(0, max - 1)}…`
}

const zoomSelector = (s: { transform: [number, number, number] }) => s.transform[2]

export const LinkEdge = memo(function LinkEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<Edge<LinkEdgeData>>) {
  const zoom = useStore(zoomSelector)
  const cfg = (data?.link.config ?? {}) as Record<string, unknown>
  const routing = typeof cfg.routing === 'string' && cfg.routing ? cfg.routing : (data?.defaultRouting ?? 'bezier')
  const lineStyle = typeof cfg.line === 'string' ? cfg.line : 'solid'

  const parallelCount = data?.parallelCount ?? 1
  const parallelIndex = data?.parallelIndex ?? 0
  const showTraffic = data?.showTraffic !== false
  const showLabel = data?.showLabel !== false
  const highlighted = data?.highlighted === true
  const blastImpacted = data?.blastImpacted === true
  const dimmed = data?.dimmed === true
  const showPorts = data?.showPorts === true || zoom > 1.32
  const labelT = data?.labelT ?? 0.5

  let path = ''
  let labelX = (sourceX + targetX) / 2
  let labelY = (sourceY + targetY) / 2
  let pathLen = Math.hypot(targetX - sourceX, targetY - sourceY)

  if (parallelCount > 1) {
    const offset = (parallelIndex - (parallelCount - 1) / 2) * 44
    const dx = targetX - sourceX
    const dy = targetY - sourceY
    const len = Math.max(Math.hypot(dx, dy), 1)
    const nx = -dy / len
    const ny = dx / len
    const cx = (sourceX + targetX) / 2 + nx * offset
    const cy = (sourceY + targetY) / 2 + ny * offset
    path = `M ${sourceX},${sourceY} Q ${cx},${cy} ${targetX},${targetY}`
    const t = labelT
    const inv = 1 - t
    labelX = inv * inv * sourceX + 2 * inv * t * cx + t * t * targetX
    labelY = inv * inv * sourceY + 2 * inv * t * cy + t * t * targetY
  } else if (routing === 'smoothstep') {
    ;[path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      targetX,
      targetY,
      sourcePosition,
      targetPosition,
      borderRadius: 12,
    })
    const sampled = sampleSvgPathAtT(path, labelT)
    if (sampled) {
      labelX = sampled.x
      labelY = sampled.y
      pathLen = sampled.length
    }
  } else if (routing === 'bezier') {
    ;[path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
    const sampled = sampleSvgPathAtT(path, labelT)
    if (sampled) {
      labelX = sampled.x
      labelY = sampled.y
      pathLen = sampled.length
    }
  } else {
    ;[path] = getStraightPath({ sourceX, sourceY, targetX, targetY })
    labelX = sourceX + (targetX - sourceX) * labelT
    labelY = sourceY + (targetY - sourceY) * labelT
  }

  const metrics = data?.metrics
  const rx = metrics?.rx_bps ?? 0
  const tx = metrics?.tx_bps ?? 0
  const utilization = metrics?.utilization ?? 0
  const status = metrics?.status ?? 'unknown'

  const down = status === 'down'
  const unknown = !metrics || status === 'unknown'
  const noData = unknown && rx === 0 && tx === 0 && !metrics?.recorded_at
  const hasTraffic = showTraffic && !noData && !down
  const hasActiveFlow = hasTraffic && (rx > 0 || tx > 0)

  const color = blastImpacted
    ? '#fa526c'
    : highlighted
      ? 'var(--accent)'
      : down
        ? 'var(--danger)'
        : unknown
          ? 'var(--text-faint)'
          : utilizationColor(utilization)
  const ratio = clamp(utilization, 0, 100) / 100
  const proportional = Math.round((1.8 + 2.8 * ratio) * 2) / 2
  const width = blastImpacted || highlighted ? 3.8 : unknown ? 1.8 : down ? Math.max(2.6, proportional) : proportional

  const flowing = !dimmed && showTraffic && status === 'up' && (rx > 0 || tx > 0)
  const flowDuration = `${(1.8 - ratio * 0.9).toFixed(2)}s`
  const backDuration = `${(2.6 - ratio * 0.9).toFixed(2)}s`

  const strokeStyle: CSSProperties = { stroke: color, strokeWidth: width, opacity: dimmed ? 0.14 : 0.76 }
  if (down || blastImpacted) strokeStyle.strokeDasharray = '6 6'
  else if (lineStyle === 'dotted') strokeStyle.strokeDasharray = '2 5'
  else if (lineStyle === 'dashed') strokeStyle.strokeDasharray = '8 5'

  const customName = (data?.link.label ?? '').trim()
  const isVeryShort = pathLen < 95
  // Macro zoom (<0.42) hides idle zero-traffic labels to keep dense maps uncluttered.
  const hideForMacro = zoom < 0.42 && !hasActiveFlow && !down && !highlighted && !blastImpacted
  const showCompactPill =
    !dimmed && !hideForMacro && showLabel && (down || hasTraffic || (Boolean(customName) && !isVeryShort))
  const isIdle = hasTraffic && !hasActiveFlow
  // Gentle inverse-zoom readability boost when zoomed out so labels never turn microscopic.
  const pillScale = zoom < 0.78 ? Math.min(1.3, 0.78 / Math.max(zoom, 0.45)) : 1

  const srcPort = data?.link.source_interface_name || ''
  const dstPort = data?.link.target_interface_name || ''
  const showPortBadges = !dimmed && showPorts && pathLen >= 110 && (Boolean(srcPort) || Boolean(dstPort))
  const srcPortPt = showPortBadges && srcPort ? sampleSvgPathAtT(path, 0.16) : null
  const dstPortPt = showPortBadges && dstPort ? sampleSvgPathAtT(path, 0.84) : null

  return (
    <>
      {lineStyle === 'double' ? (
        <BaseEdge id={`${id}-double`} path={path} style={{ stroke: color, strokeWidth: width + 4, opacity: 0.25 }} />
      ) : null}
      <BaseEdge id={id} path={path} className="link-edge" style={strokeStyle} interactionWidth={22} />
      {flowing ? (
        <>
          <BaseEdge
            id={`${id}-flow-rx`}
            path={path}
            className="link-edge link-flow-main"
            style={{ stroke: color, strokeWidth: Math.max(2.2, width), animationDuration: flowDuration }}
          />
          <BaseEdge
            id={`${id}-flow-tx`}
            path={path}
            className="link-edge link-flow-back"
            style={{ stroke: '#63aff7', strokeWidth: Math.max(1.8, width - 0.3), animationDuration: backDuration }}
          />
        </>
      ) : null}
      {selected || highlighted ? (
        <BaseEdge id={`${id}-glow`} path={path} style={{ stroke: color, strokeWidth: width + 5, opacity: 0.22 }} />
      ) : null}

      {showCompactPill || showPortBadges ? (
        <EdgeLabelRenderer>
          {srcPortPt ? (
            <span
              className="link-port-tag mono"
              style={{ transform: `translate(-50%, -50%) translate(${srcPortPt.x}px, ${srcPortPt.y}px)` }}
            >
              {srcPort}
            </span>
          ) : null}
          {dstPortPt ? (
            <span
              className="link-port-tag mono"
              style={{ transform: `translate(-50%, -50%) translate(${dstPortPt.x}px, ${dstPortPt.y}px)` }}
            >
              {dstPort}
            </span>
          ) : null}
          {showCompactPill ? (
            <div
              className={[
                'link-pill',
                selected ? 'selected' : '',
                highlighted ? 'is-highlighted' : '',
                down ? 'is-down' : '',
                !hasTraffic && !down ? 'is-subtle' : '',
                isIdle ? 'is-idle' : '',
                hasActiveFlow ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)${pillScale > 1.01 ? ` scale(${pillScale.toFixed(2)})` : ''}`,
                borderColor: selected || highlighted ? 'var(--accent)' : hasActiveFlow || down ? color : undefined,
                cursor: 'pointer',
              }}
              onClick={(e) => {
                e.stopPropagation()
                data?.onLabelClick?.(id)
              }}
              onMouseEnter={(e) => data?.onLabelHover?.(id, { x: e.clientX, y: e.clientY })}
              onMouseMove={(e) => data?.onLabelHover?.(id, { x: e.clientX, y: e.clientY })}
              onMouseLeave={() => data?.onLabelHover?.(null)}
            >
              {down ? (
                <span className="link-pill-down">{isVeryShort ? '✕' : 'DOWN'}</span>
              ) : hasTraffic ? (
                isVeryShort ? (
                  <span className="link-pill-rate mono">
                    <span className="link-pill-dot" style={{ background: color }} />
                    {formatBpsCompact(Math.max(rx, tx))}
                  </span>
                ) : (
                  <>
                    <span className="link-pill-dot" style={{ background: color }} />
                    <span className="link-pill-rate mono">
                      <span className="link-pill-rx">↓{formatBpsCompact(rx)}</span>
                      <span className="link-pill-sep">·</span>
                      <span className="link-pill-tx">↑{formatBpsCompact(tx)}</span>
                    </span>
                    {utilization >= 5 ? (
                      <span className="link-pill-util mono" style={{ color }}>
                        {formatPercent(utilization)}
                      </span>
                    ) : null}
                  </>
                )
              ) : (
                <span className="link-pill-name">{truncateLabel(customName, 14)}</span>
              )}
            </div>
          ) : null}
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
})

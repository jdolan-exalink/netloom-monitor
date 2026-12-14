import { memo } from 'react'
import { NodeResizer, type Node, type NodeProps } from '@xyflow/react'
import type { MapHealth } from '../api/types'
import { configNumber, configText, safeImageSrc, svgDataUrl, type DecorNodeData } from './mapUtils'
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

function rollupStatus(health?: MapHealth): 'down' | 'degraded' | 'up' | 'unknown' {
  if (!health) return 'unknown'
  if (health.down > 0) return 'down'
  if (health.degraded > 0 || health.unreachable > 0) return 'degraded'
  if (health.up > 0) return 'up'
  return 'unknown'
}

/** Renders scalable vector shapes (cloud, star, diamond, hexagon) for The Dude-style backgrounds. */
function VectorShapeBg({
  shape,
  fill,
  fillOpacity,
  stroke,
  strokeWidth,
  dashed,
}: {
  shape: string
  fill: string
  fillOpacity: number
  stroke: string
  strokeWidth: number
  dashed: boolean
}) {
  const dash = dashed ? '6 4' : undefined
  const common = {
    fill,
    fillOpacity,
    stroke,
    strokeWidth,
    strokeDasharray: dash,
    vectorEffect: 'non-scaling-stroke' as const,
    strokeLinejoin: 'round' as const,
  }
  return (
    <svg className="decor-shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {shape === 'cloud' ? (
        <path
          d="M 24 78 C 10 78 5 67 9 56 C 11 49 18 44 25 44 C 27 28 40 18 54 20 C 66 21 75 30 77 42 C 88 43 95 52 94 63 C 93 72 86 78 76 78 Z"
          {...common}
        />
      ) : shape === 'star' ? (
        <polygon
          points="50,4 62,35 96,38 70,60 78,94 50,76 22,94 30,60 4,38 38,35"
          {...common}
        />
      ) : shape === 'diamond' ? (
        <polygon points="50,4 96,50 50,96 4,50" {...common} />
      ) : shape === 'hexagon' ? (
        <polygon points="25,6 75,6 96,50 75,94 25,94 4,50" {...common} />
      ) : null}
    </svg>
  )
}

/** Converts hex or rgba() color into a guaranteed translucent rgba() so background shapes never hide devices. */
function toTranslucentFill(raw: string, alpha: number): string {
  const safeAlpha = Math.min(0.45, Math.max(0.04, alpha))
  const s = raw.trim()
  const hex = s.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const r = parseInt(hex[1].slice(0, 2), 16)
    const g = parseInt(hex[1].slice(2, 4), 16)
    const b = parseInt(hex[1].slice(4, 6), 16)
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`
  }
  const rgba = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i)
  if (rgba) {
    return `rgba(${rgba[1]}, ${rgba[2]}, ${rgba[3]}, ${safeAlpha})`
  }
  return `rgba(73, 212, 195, ${safeAlpha})`
}

export const DecorNode = memo(function DecorNode({ data, selected }: NodeProps<Node<DecorNodeData, 'decor'>>) {
  const t = useSafeT()
  const { element, mode, groupHealth, collapsed, onToggleCollapse } = data
  const config = element.config

  const resizer =
    mode === 'edit' ? (
      <NodeResizer isVisible={selected} minWidth={60} minHeight={36} lineClassName="resizer-line" handleClassName="resizer-handle" />
    ) : null

  if (element.kind === 'text') {
    const color = configText(config, 'color', '#edf4fa')
    const fontSize = configNumber(config, 'fontSize', 16)
    const align = configText(config, 'align', 'left')
    const text = configText(config, 'text', element.label)
    return (
      <div
        className={`decor-text ${selected ? 'selected' : ''}`}
        style={{ color, fontSize, textAlign: align as 'left' | 'center' | 'right' }}
      >
        {resizer}
        {text || t('Texto')}
      </div>
    )
  }

  if (element.kind === 'shape') {
    const shape = configText(config, 'shape', 'rounded')
    const fill = configText(config, 'fill', 'rgba(73, 212, 195, 0.14)')
    const stroke = configText(config, 'stroke', 'rgba(73, 212, 195, 0.6)')
    const strokeWidth = configNumber(config, 'strokeWidth', 1.5)
    const fillOpacity = Math.min(0.45, Math.max(0.04, configNumber(config, 'fillOpacity', 0.14)))
    const dashed = configText(config, 'borderStyle', 'solid') === 'dashed'
    const showLabel = config.show_label !== false
    const isVector = shape === 'cloud' || shape === 'star' || shape === 'diamond' || shape === 'hexagon'
    const translucentFill = toTranslucentFill(fill, fillOpacity)

    if (isVector) {
      return (
        <div className={`decor-shape decor-shape-vector shape-${shape} ${selected ? 'selected' : ''}`}>
          {resizer}
          <VectorShapeBg
            shape={shape}
            fill={translucentFill}
            fillOpacity={1}
            stroke={stroke}
            strokeWidth={strokeWidth}
            dashed={dashed}
          />
          {showLabel ? <span className="decor-shape-label">{element.label}</span> : null}
        </div>
      )
    }

    return (
      <div
        className={`decor-shape shape-${shape} ${selected ? 'selected' : ''}`}
        style={{
          background: translucentFill,
          borderColor: stroke,
          borderWidth: strokeWidth,
          borderStyle: dashed ? 'dashed' : 'solid',
        }}
      >
        {resizer}
        {showLabel ? (
          <span className={shape === 'zone' ? 'decor-zone-title' : undefined}>{element.label}</span>
        ) : null}
      </div>
    )
  }

  if (element.kind === 'image') {
    const raw = configText(config, 'src')
    const svg = configText(config, 'svg')
    const opacity = configNumber(config, 'opacity', 1)
    const src = safeImageSrc(raw) ?? (svg ? svgDataUrl(svg) : null)
    return (
      <div className={`decor-image ${selected ? 'selected' : ''}`} style={{ opacity }}>
        {resizer}
        {src ? (
          <img src={src} alt={element.label || t('Imagen del mapa')} draggable={false} />
        ) : (
          <span>{t('Sin imagen · doble clic para cargar imagen')}</span>
        )}
      </div>
    )
  }

  const state = rollupStatus(groupHealth)
  const total = groupHealth
    ? groupHealth.up + groupHealth.down + groupHealth.degraded + groupHealth.maintenance + groupHealth.unreachable + groupHealth.unknown
    : 0

  return (
    <div className={`decor-group group-status-${state} ${collapsed ? 'is-collapsed' : ''} ${selected ? 'selected' : ''}`}>
      {resizer}
      <div
        className="decor-group-head"
        onClick={
          onToggleCollapse
            ? (e) => {
                e.stopPropagation()
                onToggleCollapse(element.id)
              }
            : undefined
        }
        style={onToggleCollapse ? { cursor: 'pointer' } : undefined}
        title={onToggleCollapse ? (collapsed ? t('Expandir grupo') : t('Colapsar grupo')) : undefined}
      >
        {onToggleCollapse ? (
          <span className="decor-group-caret" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>
        ) : null}
        <span className="decor-group-label">{element.label || t('Grupo')}</span>
        {total > 0 && groupHealth ? (
          <span className="rollup-pills">
            {groupHealth.up > 0 ? <span className="rollup-pill up">{groupHealth.up}</span> : null}
            {groupHealth.degraded > 0 ? <span className="rollup-pill degraded">{groupHealth.degraded}</span> : null}
            {groupHealth.down > 0 ? <span className="rollup-pill down">{groupHealth.down}</span> : null}
          </span>
        ) : null}
        {total > 0 ? <span className="decor-group-count">{total} {t('equipos')}</span> : null}
      </div>
    </div>
  )
})

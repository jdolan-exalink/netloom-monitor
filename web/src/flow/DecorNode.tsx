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
    const fill = configText(config, 'fill', 'rgba(73, 212, 195, 0.10)')
    const stroke = configText(config, 'stroke', 'rgba(73, 212, 195, 0.55)')
    const strokeWidth = configNumber(config, 'strokeWidth', 1.5)
    const showLabel = config.show_label !== false
    return (
      <div
        className={`decor-shape shape-${shape} ${selected ? 'selected' : ''}`}
        style={{ background: fill, borderColor: stroke, borderWidth: strokeWidth }}
      >
        {resizer}
        {showLabel ? <span>{element.label}</span> : null}
      </div>
    )
  }

  if (element.kind === 'image') {
    const raw = configText(config, 'src')
    const svg = configText(config, 'svg')
    const src = safeImageSrc(raw) ?? (svg ? svgDataUrl(svg) : null)
    return (
      <div className={`decor-image ${selected ? 'selected' : ''}`}>
        {resizer}
        {src ? (
          <img src={src} alt={element.label || t('Imagen del mapa')} draggable={false} />
        ) : (
          <span>{t('Sin imagen · configurar en el inspector')}</span>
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

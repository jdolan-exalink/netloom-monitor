import { memo, useState } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { HardwareSvg } from '../components/HardwareSvg'
import { PopupCloseButton } from '../components/PopupCloseButton'
import type { ClusterNodeData } from './topologyEngine'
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

/**
 * UniFi-inspired cluster bubble representing N compacted leaf devices attached
 * to a hub/switch/router/AP. Displays the big "+N" count, category breakdown,
 * health rollup, and opens an inline searchable member drawer or expands all
 * nodes back onto the canvas in one click.
 */
export const ClusterNode = memo(function ClusterNode({
  data,
  selected,
}: NodeProps<Node<ClusterNodeData, 'cluster'>>) {
  const t = useSafeT()
  const { parentId, parentName, members, health, categories, onExpand, onSelectMember } = data
  const [listOpen, setListOpen] = useState(false)
  const [query, setQuery] = useState('')

  const count = members.length
  const state =
    health.down > 0 ? 'down' : health.degraded > 0 || health.unreachable > 0 ? 'degraded' : health.up > 0 ? 'up' : 'unknown'

  const q = query.trim().toLowerCase()
  const visible = q
    ? members.filter(
        (m) =>
          m.device.name.toLowerCase().includes(q) ||
          (m.device.primary_ip || '').toLowerCase().includes(q) ||
          (m.device.vendor || '').toLowerCase().includes(q),
      )
    : members

  return (
    <div className={`cluster-node status-border-${state} ${selected ? 'selected' : ''}`}>
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />

      {health.down > 0 ? (
        <span className="device-alert-pill is-danger" title={t('{n} equipos caídos en este grupo', { n: health.down })}>
          {health.down}
        </span>
      ) : null}

      <div
        className="cluster-surface"
        onClick={(e) => {
          e.stopPropagation()
          setListOpen((v) => !v)
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onExpand(parentId)
        }}
        title={t('Clic para ver lista · Doble clic para expandir en el mapa')}
      >
        <div className="cluster-top">
          <span className={`cluster-badge status-${state}`} aria-label={t('{n} equipos compactados', { n: count })}>
            {count}
          </span>
          <div className="cluster-head-text">
            <strong>{t('{n} compactados', { n: count })}</strong>
            <small title={parentName}>{parentName}</small>
          </div>
        </div>

        <div className="cluster-cats">
          {categories.map((cat) => (
            <span key={cat.icon} className="cluster-cat-chip" title={cat.label}>
              <HardwareSvg kind={cat.icon} width={22} height={12} />
              <b>{cat.count}</b>
            </span>
          ))}
        </div>

        <div className="cluster-foot">
          <span className="rollup-pills">
            {health.up > 0 ? <span className="rollup-pill up">{health.up} OK</span> : null}
            {health.degraded + health.unreachable > 0 ? (
              <span className="rollup-pill degraded">{health.degraded + health.unreachable} !</span>
            ) : null}
            {health.down > 0 ? <span className="rollup-pill down">{health.down} ↓</span> : null}
          </span>
          <button
            type="button"
            className="cluster-expand-btn"
            onClick={(e) => {
              e.stopPropagation()
              onExpand(parentId)
            }}
            title={t('Expandir todos los equipos en el mapa')}
          >
            {t('Expandir')}
          </button>
        </div>
      </div>

      {listOpen ? (
        <div
          className="cluster-popover nodrag nowheel"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="cluster-pop-head">
            <strong>{parentName} ({count})</strong>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button type="button" className="button ghost tiny" onClick={() => onExpand(parentId)}>
                {t('Expandir en mapa')}
              </button>
              <PopupCloseButton size="sm" onClick={() => setListOpen(false)} />
            </div>
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Filtrar por nombre o IP…')}
          />
          <div className="cluster-pop-list">
            {visible.map((m) => (
              <button
                key={m.nodeId}
                type="button"
                className="cluster-pop-item"
                onClick={() => {
                  setListOpen(false)
                  onSelectMember(m.nodeId)
                }}
              >
                <span className={`dot status-${m.device.status}`} />
                <span className="cluster-pop-name">{m.device.name}</span>
                <span className="mono muted">{m.device.primary_ip || '—'}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
})

import { memo } from 'react'
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react'
import type { NoteNodeData } from './mapUtils'

export const NoteNode = memo(function NoteNode({ data, selected }: NodeProps<Node<NoteNodeData, 'note'>>) {
  const { element, mode } = data
  const text = typeof element.config.text === 'string' ? element.config.text : element.label
  return (
    <div className={`note-node ${selected ? 'selected' : ''}`}>
      {mode === 'edit' ? (
        <NodeResizer isVisible={selected} minWidth={120} minHeight={52} lineClassName="resizer-line" handleClassName="resizer-handle" />
      ) : null}
      <Handle id="left" type="source" position={Position.Left} className="node-handle" />
      <Handle id="right" type="source" position={Position.Right} className="node-handle" />
      <Handle id="top" type="source" position={Position.Top} className="node-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="node-handle" />
      <span>{text || 'Nota'}</span>
    </div>
  )
})

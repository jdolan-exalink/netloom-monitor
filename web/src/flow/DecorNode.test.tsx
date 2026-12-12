import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Node, NodeProps } from '@xyflow/react'
import type { MapElement } from '../api/types'
import { DecorNode } from './DecorNode'
import type { DecorNodeData } from './mapUtils'

type DecorProps = NodeProps<Node<DecorNodeData, 'decor'>>

function props(kind: MapElement['kind'], config: Record<string, unknown>, label = ''): DecorProps {
  const element: MapElement = {
    id: 'el-1',
    tenant_id: 'tenant-1',
    map_id: 'map-1',
    device_id: null,
    kind,
    label,
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    config,
    created_at: '2026-12-09T00:00:00Z',
  }
  return {
    id: 'el-1',
    type: 'decor',
    position: { x: 0, y: 0 },
    positionAbsolute: { x: 0, y: 0 },
    data: { element, mode: 'edit' },
    width: 200,
    height: 120,
    draggable: true,
    selectable: true,
    deletable: true,
    selected: false,
    dragging: false,
    zIndex: 0,
  } as unknown as DecorProps
}

describe('DecorNode', () => {
  it('renders text with its style', () => {
    render(<DecorNode {...props('text', { text: 'Sucursal Norte', color: '#ff0000', fontSize: 22 })} />)
    const text = screen.getByText('Sucursal Norte')
    expect(text).toHaveStyle({ color: 'rgb(255, 0, 0)', fontSize: '22px' })
  })

  it('renders a shape with its label and shape class', () => {
    render(<DecorNode {...props('shape', { shape: 'ellipse' }, 'DMZ')} />)
    expect(screen.getByText('DMZ')).toBeInTheDocument()
    expect(document.querySelector('.shape-ellipse')).not.toBeNull()
  })

  it('hides the shape label when configured', () => {
    render(<DecorNode {...props('shape', { show_label: false }, 'Zona interna')} />)
    expect(screen.queryByText('Zona interna')).toBeNull()
  })

  it('renders an http image and refuses unsafe sources', () => {
    const { rerender } = render(<DecorNode {...props('image', { src: 'https://example.com/topo.png' })} />)
    expect(screen.getByRole('img')).toHaveAttribute('src', 'https://example.com/topo.png')

    rerender(<DecorNode {...props('image', { src: 'javascript:alert(1)' })} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText(/Sin imagen/)).toBeInTheDocument()
  })

  it('renders inline SVG only through a data URL', () => {
    render(
      <DecorNode
        {...props('image', { svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>' })}
      />,
    )
    const img = screen.getByRole('img')
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/)
  })

  it('renders a group container with its label', () => {
    render(<DecorNode {...props('group', {}, 'Núcleo')} />)
    expect(screen.getByText('Núcleo')).toBeInTheDocument()
    expect(document.querySelector('.decor-group')).not.toBeNull()
  })
})

import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MapElement } from '../api/types'
import { ElementInspector } from './ElementInspector'

function element(kind: MapElement['kind'], config: Record<string, unknown>, overrides: Partial<MapElement> = {}): MapElement {
  return {
    id: 'el-1',
    tenant_id: 'tenant-1',
    map_id: 'map-1',
    device_id: null,
    kind,
    label: 'Etiqueta',
    x: 10,
    y: 20,
    width: 240,
    height: 90,
    config,
    created_at: '2026-12-09T00:00:00Z',
    ...overrides,
  }
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => element('text', {}),
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ElementInspector', () => {
  it('sends a PATCH with the edited text and label', async () => {
    render(
      <ElementInspector
        element={element('text', { text: 'Original', color: '#ffffff' })}
        mode="edit"
        onClose={() => undefined}
        onDeleted={() => undefined}
        onChanged={() => undefined}
      />,
    )

    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Zona core' } })
    fireEvent.change(screen.getByLabelText('Texto'), { target: { value: 'Texto nuevo' } })
    fireEvent.click(screen.getByRole('button', { name: /Guardar/ }))

    await screen.findByText('Guardado')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/api/v1/maps/map-1/elements/el-1')
    expect(init.method).toBe('PATCH')
    const body = JSON.parse(init.body)
    expect(body.label).toBe('Zona core')
    expect(body.config.text).toBe('Texto nuevo')
    expect(body.config.color).toBe('#ffffff')
    expect(body.width).toBe(240)
  })

  it('rejects invalid geometry without calling the API', async () => {
    render(
      <ElementInspector
        element={element('shape', { shape: 'rect' })}
        mode="edit"
        onClose={() => undefined}
        onDeleted={() => undefined}
        onChanged={() => undefined}
      />,
    )

    fireEvent.change(screen.getByLabelText('Ancho'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /Guardar/ }))

    await screen.findByText(/mayores que cero/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an unsafe image source', async () => {
    render(
      <ElementInspector
        element={element('image', { src: 'javascript:alert(1)' })}
        mode="edit"
        onClose={() => undefined}
        onDeleted={() => undefined}
        onChanged={() => undefined}
      />,
    )

    await screen.findByText(/La URL debe ser http\(s\)/)
    fireEvent.click(screen.getByRole('button', { name: /Guardar/ }))
    await screen.findByText(/La URL debe ser http\(s\)/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows read-only controls in operation mode', () => {
    render(
      <ElementInspector
        element={element('note', { text: 'Nota' })}
        mode="operation"
        onClose={() => undefined}
        onDeleted={() => undefined}
        onChanged={() => undefined}
      />,
    )
    expect(screen.getByLabelText('Nombre')).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Guardar/ })).toBeNull()
  })
})

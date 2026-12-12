import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../i18n'
import { AppShell } from './AppShell'

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', tenant_id: 't1', email: 'admin@test', role: 'tenant_admin', display_name: 'Admin' },
    tenant: { id: 't1', name: 'UOM', slug: 'uom' },
    sites: [],
    loading: false,
    canWrite: true,
    canManage: true,
    logout: vi.fn(),
  }),
}))

vi.mock('../realtime/RealtimeContext', () => ({
  useRealtime: () => ({
    status: 'open',
    subscribe: () => () => undefined,
  }),
}))

function renderShell(initialRoute = '/maps/map-1') {
  return render(
    <I18nProvider>
      <MemoryRouter initialEntries={[initialRoute]}>
        <Routes>
          <Route
            element={
              <AppShell>
                <Outlet />
              </AppShell>
            }
          >
            <Route path="/" element={<div data-testid="page">DASHBOARD_PAGE</div>} />
            <Route path="/maps" element={<div data-testid="page">MAPS_LIST_PAGE</div>} />
            <Route path="/maps/:mapId" element={<div data-testid="page">MAP_VIEW_PAGE</div>} />
            <Route path="/devices" element={<div data-testid="page">DEVICES_PAGE</div>} />
            <Route path="/discovery" element={<div data-testid="page">DISCOVERY_PAGE</div>} />
            <Route path="/services" element={<div data-testid="page">SERVICES_PAGE</div>} />
            <Route path="/security" element={<div data-testid="page">SECURITY_PAGE</div>} />
            <Route path="/events" element={<div data-testid="page">EVENTS_PAGE</div>} />
            <Route path="/notifications" element={<div data-testid="page">NOTIFICATIONS_PAGE</div>} />
            <Route path="/agents" element={<div data-testid="page">AGENTS_PAGE</div>} />
            <Route path="/settings" element={<div data-testid="page">SETTINGS_PAGE</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  )
}

describe('AppShell sidebar navigation and collapse', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('navigates cleanly from a map view to every sidebar route', () => {
    renderShell('/maps/map-1')
    expect(screen.getByTestId('page')).toHaveTextContent('MAP_VIEW_PAGE')

    const checks: Array<[string, string]> = [
      ['Dispositivos', 'DEVICES_PAGE'],
      ['Dashboard', 'DASHBOARD_PAGE'],
      ['Mapas', 'MAPS_LIST_PAGE'],
      ['Descubrir', 'DISCOVERY_PAGE'],
      ['Servicios', 'SERVICES_PAGE'],
      ['Seguridad', 'SECURITY_PAGE'],
      ['Eventos', 'EVENTS_PAGE'],
      ['Notificaciones', 'NOTIFICATIONS_PAGE'],
      ['Agentes', 'AGENTS_PAGE'],
      ['Configuración', 'SETTINGS_PAGE'],
    ]

    for (const [label, expected] of checks) {
      fireEvent.click(screen.getByRole('link', { name: label }))
      expect(screen.getByTestId('page')).toHaveTextContent(expected)
    }
  })

  it('compacts and expands the sidebar and persists the preference', () => {
    const { container } = renderShell('/maps/map-1')
    const shell = container.querySelector('.app-shell')
    expect(shell).not.toHaveClass('sidebar-collapsed')

    const collapseBtn = screen.getByRole('button', { name: 'Compactar barra lateral' })
    fireEvent.click(collapseBtn)
    expect(shell).toHaveClass('sidebar-collapsed')
    expect(localStorage.getItem('monitorloom.sidebar.collapsed')).toBe('1')

    const expandBtn = screen.getByRole('button', { name: 'Expandir barra lateral' })
    fireEvent.click(expandBtn)
    expect(shell).not.toHaveClass('sidebar-collapsed')
    expect(localStorage.getItem('monitorloom.sidebar.collapsed')).toBe('0')
  })
})

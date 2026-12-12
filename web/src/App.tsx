import { useEffect, useState, type ReactNode } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { api } from './api/client'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { AppShell } from './components/AppShell'
import { RealtimeProvider } from './realtime/RealtimeContext'
import { AgentsPage } from './pages/AgentsPage'
import { DashboardPage } from './pages/DashboardPage'
import { DevicesPage } from './pages/DevicesPage'
import { DiscoveryPage } from './pages/DiscoveryPage'
import { EventsPage } from './pages/EventsPage'
import { LoginPage } from './pages/LoginPage'
import { MapPage } from './pages/MapPage'
import { MapsPage } from './pages/MapsPage'
import { NotificationsPage } from './pages/NotificationsPage'
import { SecurityPage } from './pages/SecurityPage'
import { ServicesPage } from './pages/ServicesPage'
import { SettingsPage } from './pages/SettingsPage'
import { useT } from './i18n'
import { SetupPage } from './pages/SetupPage'

function BootSplash() {
  return (
    <div className="boot-splash">
      <div className="brand-mark"><span /><span /><span /></div>
      <span>NetLoom Monitor</span>
    </div>
  )
}

/**
 * Sin token, consulta `GET /setup/status` una única vez por montaje y decide
 * entre el asistente de primer arranque (`/setup`) y el login. Con token deja
 * pasar el flujo normal. Si el estado no se puede leer, se conserva el
 * comportamiento histórico: login.
 */
function BootGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  const [target, setTarget] = useState<string | null>(null)

  useEffect(() => {
    if (user || loading) return
    let active = true
    api
      .setupStatus()
      .then((status) => {
        if (active) setTarget(status.initialized ? '/login' : '/setup')
      })
      .catch(() => {
        if (active) setTarget('/login')
      })
    return () => {
      active = false
    }
  }, [user, loading])

  if (loading) return <BootSplash />
  if (user) return <>{children}</>
  if (!target) return <BootSplash />
  // Ya está en el destino: evita un bucle de redirección (p. ej. /login).
  if (location.pathname === target) return <>{children}</>
  return <Navigate to={target} replace />
}

function ProtectedLayout() {
  return (
    <BootGate>
      <AppShell>
        <Outlet />
      </AppShell>
    </BootGate>
  )
}

function NotFound() {
  const t = useT()
  return (
    <div className="empty-state">
      <div className="empty-icon">◇</div>
      <h3>{t('Página no encontrada')}</h3>
      <p>{t('La ruta solicitada no existe.')}</p>
    </div>
  )
}

export function App() {
  return (
    <AuthProvider>
      <RealtimeProvider>
        <Routes>
          <Route path="/login" element={<BootGate><LoginPage /></BootGate>} />
          <Route path="/setup" element={<SetupPage />} />
          <Route element={<ProtectedLayout />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/maps" element={<MapsPage />} />
            <Route path="/maps/:mapId" element={<MapPage />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/discovery" element={<DiscoveryPage />} />
            <Route path="/services" element={<ServicesPage />} />
            <Route path="/security" element={<SecurityPage />} />
            <Route path="/events" element={<EventsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </RealtimeProvider>
    </AuthProvider>
  )
}

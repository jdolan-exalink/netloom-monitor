import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { api } from './api/client'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { AppShell } from './components/AppShell'
import { useT } from './i18n'
import { RealtimeProvider } from './realtime/RealtimeContext'
import { LoginPage } from './pages/LoginPage'
import { DashboardPage } from './pages/DashboardPage'

const AgentsPage = lazy(() => import('./pages/AgentsPage').then((m) => ({ default: m.AgentsPage })))
const DevicesPage = lazy(() => import('./pages/DevicesPage').then((m) => ({ default: m.DevicesPage })))
const DiscoveryPage = lazy(() => import('./pages/DiscoveryPage').then((m) => ({ default: m.DiscoveryPage })))
const EventsPage = lazy(() => import('./pages/EventsPage').then((m) => ({ default: m.EventsPage })))
const KioskPage = lazy(() => import('./pages/KioskPage').then((m) => ({ default: m.KioskPage })))
const MapPage = lazy(() => import('./pages/MapPage').then((m) => ({ default: m.MapPage })))
const MapsPage = lazy(() => import('./pages/MapsPage').then((m) => ({ default: m.MapsPage })))
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })),
)
const SecurityPage = lazy(() => import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage })))
const ServicesPage = lazy(() => import('./pages/ServicesPage').then((m) => ({ default: m.ServicesPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const SetupPage = lazy(() => import('./pages/SetupPage').then((m) => ({ default: m.SetupPage })))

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
        <Suspense fallback={<div className="loading-block">Cargando vista…</div>}>
          <Outlet />
        </Suspense>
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
        <Suspense fallback={<BootSplash />}>
          <Routes>
            <Route path="/login" element={<BootGate><LoginPage /></BootGate>} />
            <Route path="/setup" element={<SetupPage />} />
            <Route path="/kiosk" element={<BootGate><KioskPage /></BootGate>} />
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
        </Suspense>
      </RealtimeProvider>
    </AuthProvider>
  )
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { api, clearToken, getToken, setToken } from '../api/client'
import type { Site, Tenant, User } from '../api/types'
import { canManage as roleCanManage, canWrite as roleCanWrite } from '../utils/permissions'

interface AuthContextValue {
  user: User | null
  tenant: Tenant | null
  sites: Site[]
  loading: boolean
  /** The role may create or change inventory and maps (backend write group). */
  canWrite: boolean
  /** The role may manage users, credentials and audit (backend manage group). */
  canManage: boolean
  login: (email: string, password: string) => Promise<void>
  /** Recarga el usuario propio tras editarlo en Configuración → Mi cuenta. */
  refreshUser: () => Promise<void>
  /** Aplica una sesión ya emitida por el backend (login o primer arranque). */
  applySession: (token: string, session: { user: User; tenant: Tenant; sites: Site[] }) => void
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [tenant, setTenant] = useState<Tenant | null>(null)
  const [sites, setSites] = useState<Site[]>([])
  const [loading, setLoading] = useState(true)

  const logout = useCallback(() => {
    clearToken()
    setUser(null)
    setTenant(null)
    setSites([])
  }, [])

  useEffect(() => {
    const onUnauthorized = () => logout()
    window.addEventListener('monitorloom:unauthorized', onUnauthorized)
    return () => window.removeEventListener('monitorloom:unauthorized', onUnauthorized)
  }, [logout])

  useEffect(() => {
    let active = true
    if (!getToken()) {
      setLoading(false)
      return
    }
    api
      .me()
      .then((me) => {
        if (!active) return
        setUser(me.user)
        setTenant(me.tenant)
        setSites(me.sites)
      })
      .catch(() => {
        if (active) logout()
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [logout])

  const applySession = useCallback(
    (token: string, session: { user: User; tenant: Tenant; sites: Site[] }) => {
      setToken(token)
      setUser(session.user)
      setTenant(session.tenant)
      setSites(session.sites)
    },
    [],
  )

  const login = useCallback(async (email: string, password: string) => {
    const response = await api.login(email, password)
    applySession(response.token, {
      user: response.user,
      tenant: response.tenant,
      sites: response.sites,
    })
  }, [applySession])

  const refreshUser = useCallback(async () => {
    const me = await api.me()
    setUser(me.user)
    setTenant(me.tenant)
    setSites(me.sites)
  }, [])

  const value = useMemo(
    () => ({
      user,
      tenant,
      sites,
      loading,
      canWrite: roleCanWrite(user?.role),
      canManage: roleCanManage(user?.role),
      login,
      applySession,
      refreshUser,
      logout,
    }),
    [user, tenant, sites, loading, login, applySession, refreshUser, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}

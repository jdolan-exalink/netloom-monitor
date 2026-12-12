import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import type {
  AuditEntry,
  Credential,
  Dashboard,
  Device,
  SetupStatus,
  TunnelsResponse,
  UserSummary,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'
import { AccountSection } from './settings/AccountSection'
import { LockedSection } from './settings/common'
import { IntegrationsSection } from './settings/IntegrationsSection'
import { OrgSection } from './settings/OrgSection'
import { SecuritySection } from './settings/SecuritySection'
import { SummaryCards } from './settings/SummaryCards'
import { SystemSection } from './settings/SystemSection'
import { UsersSection } from './settings/UsersSection'

type SectionId = 'account' | 'org' | 'users' | 'integrations' | 'security' | 'system'

interface SectionDef {
  id: SectionId
  label: string
  icon: string
  desc: string
  /** Only tenant administrators reach this section. */
  manage?: boolean
}

const SECTIONS: SectionDef[] = [
  { id: 'account', label: 'Cuenta', icon: 'user', desc: 'Tu usuario, nombre y contraseña' },
  { id: 'org', label: 'Organización', icon: 'globe', desc: 'Tenant y sitios' },
  { id: 'users', label: 'Usuarios', icon: 'agents', desc: 'Altas, roles y accesos', manage: true },
  {
    id: 'integrations',
    label: 'Integraciones',
    icon: 'plug',
    desc: 'MikroTik, OPNsense y The Dude',
    manage: true,
  },
  { id: 'security', label: 'Seguridad', icon: 'shield', desc: 'Credenciales y auditoría', manage: true },
  { id: 'system', label: 'Sistema', icon: 'server', desc: 'Contratos, límites y procedencia' },
]

function isSectionId(value: string | null): value is SectionId {
  return Boolean(value) && SECTIONS.some((item) => item.id === value)
}

/**
 * Configuración: three summary cards on top (last connection, network data
 * and VPN tunnels), a side navigation and one section at a time. The active
 * section lives in the URL so it can be linked to directly and survives a
 * reload.
 */
export function SettingsPage() {
  const { tenant, user, sites, canManage, refreshUser } = useAuth()
  const t = useT()
  const [searchParams, setSearchParams] = useSearchParams()

  const rawSection = searchParams.get('section')
  const section: SectionId = isSectionId(rawSection) ? rawSection : 'account'

  const [users, setUsers] = useState<UserSummary[]>([])
  const [credentials, setCredentials] = useState<Credential[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [tunnels, setTunnels] = useState<TunnelsResponse | null>(null)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    try {
      const [setupStatus, network, tunnelList] = await Promise.all([
        api.setupStatus(),
        api.dashboard(),
        api.tunnels(),
        canManage
          ? api.users().then((response) => setUsers(response.items ?? []))
          : Promise.resolve(),
        canManage
          ? api.credentials().then((response) => setCredentials(response.items ?? []))
          : Promise.resolve(),
        canManage
          ? api.auditLog({ limit: 20 }).then((response) => setAudit(response.items ?? []))
          : Promise.resolve(),
        canManage ? api.devices().then((response) => setDevices(response.items ?? [])) : Promise.resolve(),
      ])
      setStatus(setupStatus)
      setDashboard(network)
      setTunnels(tunnelList)
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : tr('No se pudo cargar la configuración'))
    }
  }, [canManage])

  useEffect(() => {
    void load()
  }, [load])

  function select(id: SectionId) {
    setSearchParams({ section: id }, { replace: true })
  }

  const active = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0]
  const locked = Boolean(active.manage && !canManage)

  function badgeFor(id: SectionId) {
    if (!canManage) return null
    switch (id) {
      case 'users':
        return users.length > 0 ? <span className="badge">{users.length}</span> : null
      case 'security':
        return credentials.length > 0 ? <span className="badge">{credentials.length}</span> : null
      case 'integrations': {
        const configured = [status?.mikrotik_configured, status?.opnsense_configured].filter(Boolean).length
        return configured > 0 ? <span className="badge">{configured}/2</span> : null
      }
      default:
        return null
    }
  }

  function renderSection() {
    switch (section) {
      case 'account':
        return <AccountSection user={user} refreshUser={refreshUser} />
      case 'org':
        return <OrgSection tenant={tenant} sites={sites} />
      case 'users':
        return <UsersSection users={users} currentUserId={user?.id} reload={load} />
      case 'integrations':
        return <IntegrationsSection status={status} devices={devices} reload={load} />
      case 'security':
        return <SecuritySection credentials={credentials} audit={audit} sites={sites} reload={load} />
      case 'system':
        return <SystemSection />
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Configuración')}
        subtitle={t(
          'Tu cuenta, la organización, las integraciones y la seguridad del tenant, ordenadas por sección.',
        )}
      />

      <SummaryCards
        user={user}
        sites={sites.length}
        dashboard={dashboard}
        tunnels={tunnels}
        onOpenIntegrations={() => select('integrations')}
      />

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('Secciones de configuración')}>
          {SECTIONS.map((item) => {
            const isLocked = Boolean(item.manage && !canManage)
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${section === item.id ? ' active' : ''}${isLocked ? ' locked' : ''}`}
                aria-current={section === item.id ? 'page' : undefined}
                onClick={() => select(item.id)}
              >
                <Icon name={item.icon} size={16} />
                <span className="settings-nav-text">
                  <span className="settings-nav-label">
                    {t(item.label)}
                    {badgeFor(item.id)}
                  </span>
                  <span className="settings-nav-desc">{t(item.desc)}</span>
                </span>
                {isLocked ? <Icon name="shield" size={13} /> : null}
              </button>
            )
          })}
        </nav>

        <div className="settings-body" data-section={section}>
          {loadError ? <div className="form-error">{loadError}</div> : null}
          {locked ? <LockedSection /> : renderSection()}
        </div>
      </div>
    </div>
  )
}

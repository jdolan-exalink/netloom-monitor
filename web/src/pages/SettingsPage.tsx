import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import type {
  AuditEntry,
  Credential,
  Dashboard,
  Device,
  SetupStatus,
  TunnelsResponse,
  UserSummary,
  VPNService,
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
import { VpnsSection } from './settings/VpnsSection'
import { WifiSection } from './settings/WifiSection'

type SectionId = 'integrations' | 'vpns' | 'wifi' | 'users' | 'org' | 'security' | 'system' | 'account'

interface SectionDef {
  id: SectionId
  group: 'network' | 'access' | 'platform' | 'personal'
  label: string
  icon: string
  desc: string
  keywords: string
  /** Only tenant administrators reach this section. */
  manage?: boolean
}

const GROUP_LABELS: Record<SectionDef['group'], string> = {
  network: 'Conectividad y Red',
  access: 'Accesos y Organización',
  platform: 'Plataforma',
  personal: 'Personal',
}

const GROUP_ORDER: SectionDef['group'][] = ['network', 'access', 'platform', 'personal']

const SECTIONS: SectionDef[] = [
  {
    id: 'integrations',
    group: 'network',
    label: 'Integraciones',
    icon: 'plug',
    desc: 'MikroTik, OPNsense, The Dude e IPsec',
    keywords: 'mikrotik opnsense dude ipsec router firewall snmp importar tuneles',
    manage: true,
  },
  {
    id: 'vpns',
    group: 'network',
    label: 'VPNs',
    icon: 'shield',
    desc: 'NetBird, NetLoom 2.0 y WireGuard',
    keywords: 'vpn netbird wireguard netloom peers usuarios remotos',
  },
  {
    id: 'wifi',
    group: 'network',
    label: 'WiFi (UniFi / Omada)',
    icon: 'wifi',
    desc: 'APs y clientes WiFi conectados en vivo',
    keywords: 'wifi unifi omada ubiquiti tplink ap clientes wireless ssid',
  },
  {
    id: 'users',
    group: 'access',
    label: 'Usuarios y Roles',
    icon: 'agents',
    desc: 'Altas, permisos y accesos',
    keywords: 'usuarios roles permisos admin operador lectura',
    manage: true,
  },
  {
    id: 'org',
    group: 'access',
    label: 'Organización y Sitios',
    icon: 'globe',
    desc: 'Tenant, sedes y ubicación',
    keywords: 'organizacion tenant sitios sedes',
  },
  {
    id: 'security',
    group: 'access',
    label: 'Seguridad y Auditoría',
    icon: 'security',
    desc: 'Credenciales cifradas y log de cambios',
    keywords: 'seguridad credenciales boveda auditoria logs claves',
    manage: true,
  },
  {
    id: 'system',
    group: 'platform',
    label: 'Sistema y Backups',
    icon: 'server',
    desc: 'Salud PostgreSQL, retención y respaldo JSON',
    keywords: 'sistema salud db postgres retencion backup exportar reconciliar interfaces',
  },
  {
    id: 'account',
    group: 'personal',
    label: 'Mi cuenta',
    icon: 'user',
    desc: 'Perfil, contraseña e historial de acceso',
    keywords: 'cuenta perfil contraseña password sesion email',
  },
]

function isSectionId(value: string | null): value is SectionId {
  return Boolean(value) && SECTIONS.some((item) => item.id === value)
}

/**
 * Configuración: slim interactive status bar on top, categorized & searchable
 * navigation on the left, and clean focused section panels on the right.
 */
export function SettingsPage() {
  const { tenant, user, sites, canWrite, canManage, refreshUser } = useAuth()
  const t = useT()
  const [searchParams, setSearchParams] = useSearchParams()
  const [navFilter, setNavFilter] = useState('')

  const rawSection = searchParams.get('section')
  const defaultSection: SectionId = canManage ? 'integrations' : 'vpns'
  const section: SectionId = isSectionId(rawSection) ? rawSection : defaultSection

  const [users, setUsers] = useState<UserSummary[]>([])
  const [credentials, setCredentials] = useState<Credential[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [tunnels, setTunnels] = useState<TunnelsResponse | null>(null)
  const [vpns, setVpns] = useState<VPNService[]>([])
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    try {
      const [setupStatus, network, tunnelList, vpnList] = await Promise.all([
        api.setupStatus(),
        api.dashboard(),
        api.tunnels(),
        api.vpnServices(),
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
      setVpns(vpnList.items ?? [])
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

  const visibleSections = useMemo(() => {
    const q = navFilter.trim().toLowerCase()
    if (!q) return SECTIONS
    return SECTIONS.filter((item) =>
      `${t(item.label)} ${t(item.desc)} ${item.keywords}`.toLowerCase().includes(q),
    )
  }, [navFilter, t])

  function badgeFor(id: SectionId) {
    switch (id) {
      case 'users':
        return canManage && users.length > 0 ? <span className="badge mono">{users.length}</span> : null
      case 'security':
        return canManage && credentials.length > 0 ? <span className="badge mono">{credentials.length}</span> : null
      case 'integrations': {
        const configured = [status?.mikrotik_configured, status?.opnsense_configured].filter(Boolean).length
        return <span className={`badge mono${configured > 0 ? ' status-up' : ''}`}>{configured}/2</span>
      }
      case 'vpns':
        return vpns.length > 0 ? <span className="badge mono">{vpns.length}</span> : null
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
        return <IntegrationsSection status={status} devices={devices} tunnels={tunnels} reload={load} />
      case 'vpns':
        return <VpnsSection devices={devices} canWrite={canWrite} reload={load} />
      case 'wifi':
        return <WifiSection canWrite={canWrite} reload={load} />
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
        subtitle={t('Centro de administración: integraciones de red, VPNs, accesos, seguridad y mantenimiento.')}
        actions={
          <div className="action-row">
            <Link className="button ghost small" to="/notifications">
              <Icon name="notifications" size={14} /> {t('Alertas y Notificaciones')}
            </Link>
            <button className="button ghost small" type="button" onClick={() => void load()}>
              <Icon name="refresh" size={14} /> {t('Actualizar')}
            </button>
          </div>
        }
      />

      <SummaryCards
        sites={sites.length}
        dashboard={dashboard}
        status={status}
        tunnels={tunnels}
        vpns={vpns}
        credentialsCount={credentials.length}
        onSelectSection={(target) => select(target)}
      />

      <div className="settings-layout">
        <nav className="settings-nav settings-nav-grouped" aria-label={t('Secciones de configuración')}>
          <div className="settings-nav-search">
            <input
              type="search"
              value={navFilter}
              onChange={(e) => setNavFilter(e.target.value)}
              placeholder={t('Buscar ajuste (ej. VPN, backup, MikroTik)…')}
              aria-label={t('Buscar en configuración')}
            />
          </div>

          {GROUP_ORDER.map((group) => {
            const items = visibleSections.filter((s) => s.group === group)
            if (items.length === 0) return null
            return (
              <div key={group} className="settings-nav-group">
                <span className="settings-nav-group-title">{t(GROUP_LABELS[group])}</span>
                {items.map((item) => {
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
              </div>
            )
          })}

          {!navFilter.trim() ? (
            <div className="settings-nav-group">
              <span className="settings-nav-group-title">{t('Atajos relacionados')}</span>
              <Link className="settings-nav-item" to="/notifications">
                <Icon name="notifications" size={16} />
                <span className="settings-nav-text">
                  <span className="settings-nav-label">{t('Alertas y Canales')} ↗</span>
                  <span className="settings-nav-desc">{t('Telegram, SMTP, Webhooks y reglas')}</span>
                </span>
              </Link>
              <Link className="settings-nav-item" to="/discovery">
                <Icon name="search" size={16} />
                <span className="settings-nav-text">
                  <span className="settings-nav-label">{t('Descubrimiento de red')} ↗</span>
                  <span className="settings-nav-desc">{t('Escaneo de subredes y aprobaciones')}</span>
                </span>
              </Link>
            </div>
          ) : null}
        </nav>

        <div className="settings-body" data-section={section}>
          {loadError ? <div className="form-error">{loadError}</div> : null}
          {locked ? <LockedSection /> : renderSection()}
        </div>
      </div>
    </div>
  )
}

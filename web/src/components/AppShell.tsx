import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import type { User } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useRealtime } from '../realtime/RealtimeContext'
import { useI18n } from '../i18n'
import { roleLabel } from '../utils/roles'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'

const NAV = [
  { to: '/', label: 'Dashboard', icon: 'dashboard', end: true },
  { to: '/maps', label: 'Mapas', icon: 'maps' },
  { to: '/devices', label: 'Dispositivos', icon: 'devices' },
  { to: '/discovery', label: 'Descubrir', icon: 'wifi' },
  { to: '/services', label: 'Servicios', icon: 'services' },
  { to: '/security', label: 'Seguridad', icon: 'security' },
  { to: '/events', label: 'Eventos', icon: 'events' },
  { to: '/notifications', label: 'Notificaciones', icon: 'notifications' },
  { to: '/agents', label: 'Agentes', icon: 'agents' },
  { to: '/settings', label: 'Configuración', icon: 'settings' },
]

function useTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem('monitorloom.theme') ?? 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('monitorloom.theme', theme)
  }, [theme])
  return { theme, setTheme }
}

/**
 * The theme trigger is a disc split into the dark and light halves: the
 * palette you are switching to, at a glance. The menu repeats each palette as
 * swatches — the colours are the label, no words.
 */
const THEME_SWATCHES: Record<string, string[]> = {
  dark: ['#0b111b', '#101a27', '#49d4c3', '#63aff7'],
  midnight: ['#05070d', '#0b101d', '#6366f1', '#38bdf8'],
  emerald: ['#071210', '#0c1c19', '#10b981', '#34d399'],
  nord: ['#181e29', '#212938', '#88c0d0', '#a3be8c'],
  amber: ['#100e0c', '#191613', '#f59e0b', '#fbbf24'],
  light: ['#f2f6f9', '#ffffff', '#008d83', '#2e84c9'],
}

const THEME_NAMES: Record<string, string> = {
  dark: 'NetLoom Dark',
  midnight: 'OLED Midnight',
  emerald: 'Emerald NOC',
  nord: 'Nordic Slate',
  amber: 'Amber Ops',
  light: 'NetLoom Light',
}

function Swatch({ colors, large = false }: { colors: string[]; large?: boolean }) {
  return (
    <span className={`swatch-preview${large ? ' large' : ''}`} aria-hidden="true">
      {colors.map((color) => (
        <i key={color} style={{ background: color }} />
      ))}
    </span>
  )
}

function ThemePicker({ theme, onChange }: { theme: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  return (
    <div className="theme-picker">
      <button
        type="button"
        className="icon-button theme-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('Cambiar tema')}
        title={t('Cambiar tema')}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={`theme-disc theme-disc--${theme}`} aria-hidden="true" />
      </button>
      {open ? (
        <>
          <div className="popover-scrim" onClick={() => setOpen(false)} />
          <div className="theme-menu" role="menu" aria-label={t('Temas')}>
            <div className="popover-head-row">
              <span className="popover-title">{t('Tema')}</span>
              <PopupCloseButton size="sm" onClick={() => setOpen(false)} />
            </div>
            {Object.keys(THEME_SWATCHES).map((option) => (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={theme === option}
                aria-label={t(THEME_NAMES[option])}
                title={t(THEME_NAMES[option])}
                className={`theme-option${theme === option ? ' active' : ''}`}
                onClick={() => {
                  onChange(option)
                  setOpen(false)
                }}
              >
                <Swatch colors={THEME_SWATCHES[option]} large />
                <span className="theme-option-label">{t(THEME_NAMES[option])}</span>
                <span className="theme-option-check">
                  {theme === option ? <Icon name="check" size={14} /> : null}
                </span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

/** EN/ES: two-letter switch; it lives inside the user dropdown. */
function LangSwitch() {
  const { lang, setLang } = useI18n()
  return (
    <div className="lang-switch" role="group" aria-label="Idioma / Language">
      {(['es', 'en'] as const).map((option) => (
        <button
          key={option}
          type="button"
          className={lang === option ? 'active' : ''}
          aria-pressed={lang === option}
          onClick={() => setLang(option)}
        >
          {option.toUpperCase()}
        </button>
      ))}
    </div>
  )
}

/** Top-right identity: the signed-in user plus the shortcuts that belong to it. */
function UserMenu({ user, onLogout }: { user: User | null; onLogout: () => void }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const { t } = useI18n()

  function go(to: string) {
    setOpen(false)
    navigate(to)
  }

  return (
    <div className="user-menu">
      <button
        type="button"
        className="user-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="avatar">{(user?.display_name ?? user?.email ?? '?').slice(0, 1).toUpperCase()}</span>
        <div>
          <strong>{user?.email}</strong>
          <small>{user ? roleLabel(user.role) : ''}</small>
        </div>
        <span className="chip-caret" aria-hidden="true">
          <Icon name="chevronLeft" size={13} />
        </span>
      </button>
      {open ? (
        <>
          <div className="popover-scrim" onClick={() => setOpen(false)} />
          <div className="user-dropdown" role="menu">
            <div className="user-dropdown-head">
              <span className="avatar">{(user?.display_name ?? '?').slice(0, 1).toUpperCase()}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong>{user?.display_name || user?.email}</strong>
                <small>{user?.email}</small>
              </div>
              <PopupCloseButton size="sm" onClick={() => setOpen(false)} />
            </div>
            <div className="user-dropdown-sep" />
            <div className="user-dropdown-row">
              <span className="user-dropdown-label">{t('Idioma')}</span>
              <LangSwitch />
            </div>
            <div className="user-dropdown-sep" />
            <button type="button" role="menuitem" onClick={() => go('/settings?section=account')}>
              <Icon name="user" size={15} /> {t('Mi cuenta')}
            </button>
            <button type="button" role="menuitem" onClick={() => go('/settings')}>
              <Icon name="settings" size={15} /> {t('Configuración')}
            </button>
            <button type="button" role="menuitem" className="danger" onClick={onLogout}>
              <Icon name="logout" size={15} /> {t('Cerrar sesión')}
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, tenant, logout } = useAuth()
  const { status } = useRealtime()
  const { t } = useI18n()
  const { theme, setTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('monitorloom.sidebar.collapsed') === '1')
  const location = useLocation()

  useEffect(() => {
    setOpen(false)
  }, [location.pathname])

  function toggleCollapsed() {
    setCollapsed((cur) => {
      const next = !cur
      localStorage.setItem('monitorloom.sidebar.collapsed', next ? '1' : '0')
      return next
    })
  }

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <div className="brand-mark" aria-hidden="true" title="NetLoom Monitor">
            <span />
            <span />
            <span />
          </div>
          <div className="brand-text">
            <strong>
              Net<span>loom</span>
            </strong>
            <small>Monitor · v0.2.0</small>
          </div>
          <button
            type="button"
            className="icon-button sidebar-collapse-btn"
            onClick={toggleCollapsed}
            title={collapsed ? t('Expandir barra lateral') : t('Compactar barra lateral')}
            aria-label={collapsed ? t('Expandir barra lateral') : t('Compactar barra lateral')}
            aria-expanded={!collapsed}
          >
            <Icon name="chevronLeft" size={16} />
          </button>
          <button type="button" className="icon-button sidebar-close" onClick={() => setOpen(false)} aria-label={t('Cerrar menú')}>
            <Icon name="close" />
          </button>
        </div>
        <nav className="nav" aria-label={t('Navegación principal')}>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              title={t(item.label)}
              onClick={() => setOpen(false)}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <Icon name={item.icon} />
              <span className="nav-label">{t(item.label)}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div
            className={`realtime-pill realtime-${status}`}
            title={
              status === 'open'
                ? t('Tiempo real')
                : status === 'connecting'
                  ? t('Conectando')
                  : t('Sin conexión')
            }
          >
            <span className="dot" />
            <span className="realtime-label">
              {status === 'open'
                ? t('Tiempo real')
                : status === 'connecting'
                  ? t('Conectando')
                  : t('Sin conexión')}
            </span>
          </div>
          <div className="tenant-pill" title={tenant?.name ?? ''}>
            <span className="avatar">{(tenant?.name ?? 'M').slice(0, 1)}</span>
            <div className="tenant-text">
              <strong>{tenant?.name ?? t('Tenant')}</strong>
              <small>{user?.role}</small>
            </div>
          </div>
        </div>
      </aside>

      {open ? <div className="scrim" onClick={() => setOpen(false)} /> : null}

      <div className="app-main">
        <header className="topbar">
          <button className="icon-button menu-button" onClick={() => setOpen(true)} aria-label={t('Abrir menú')}>
            <Icon name="menu" />
          </button>
          <div className="topbar-title">
            <span className="topbar-product">
              Net<span style={{ color: 'var(--accent)' }}>loom</span> Monitor
            </span>
            <span className="phase-badge">{tenant?.name ?? 'NOC'}</span>
          </div>
          <div className="topbar-actions">
            <Link
              to="/kiosk"
              className="icon-button"
              title={t('Modo TV / Kiosco NOC')}
              aria-label={t('Modo TV / Kiosco NOC')}
            >
              <Icon name="tv" size={17} />
            </Link>
            <ThemePicker theme={theme} onChange={setTheme} />
            <UserMenu user={user} onLogout={logout} />
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string
  subtitle?: string
  actions?: ReactNode
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  )
}

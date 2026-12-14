import type { Dashboard, SetupStatus, TunnelsResponse, VPNService } from '../../api/types'
import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'

interface Props {
  sites: number
  dashboard: Dashboard | null
  status: SetupStatus | null
  tunnels: TunnelsResponse | null
  vpns: VPNService[]
  credentialsCount: number
  onSelectSection: (section: 'integrations' | 'vpns' | 'security' | 'system') => void
}

/**
 * Slim 1-row operational status bar at the top of Configuración: replaces the
 * oversized 3-card block with 4 compact, clickable status tiles that jump
 * straight to each relevant settings section.
 */
export function SummaryCards({
  sites,
  dashboard,
  status,
  tunnels,
  vpns,
  credentialsCount,
  onSelectSection,
}: Props) {
  const t = useT()
  const byStatus = dashboard?.devices_by_status ?? {}
  const up = byStatus.up ?? 0
  const down = byStatus.down ?? 0
  const totalDevs = dashboard?.devices_total ?? 0
  const intCount = [status?.mikrotik_configured, status?.opnsense_configured].filter(Boolean).length
  const vpnOnline = vpns.reduce((sum, s) => sum + s.peers_online, 0)
  const vpnTotal = vpns.reduce((sum, s) => sum + s.peers_total, 0)
  const activeTunnels = (tunnels?.items ?? []).filter((tunnel) => tunnel.active).length

  return (
    <div className="settings-status-strip">
      <button
        type="button"
        className="settings-stat-tile"
        onClick={() => onSelectSection('system')}
      >
        <span className="settings-stat-icon">
          <Icon name="globe" size={16} />
        </span>
        <div className="settings-stat-body">
          <small>{t('Red y Plataforma')}</small>
          <strong className="mono">
            {up}/{totalDevs} {t('up')}
          </strong>
          <span className="muted">
            {down > 0 ? `${down} ${t('caídos')} · ` : ''}
            {dashboard?.agents_online ?? 0}/{dashboard?.agents_total ?? 0} {t('agentes')} · {sites} {t('sitios')}
          </span>
        </div>
      </button>

      <button
        type="button"
        className="settings-stat-tile"
        onClick={() => onSelectSection('integrations')}
      >
        <span className="settings-stat-icon">
          <Icon name="plug" size={16} />
        </span>
        <div className="settings-stat-body">
          <small>{t('Integraciones')}</small>
          <strong className="mono">{intCount}/2 {t('activas')}</strong>
          <span className="muted">
            MikroTik {status?.mikrotik_configured ? '✓' : '·'} · OPNsense {status?.opnsense_configured ? '✓' : '·'}
            {tunnels?.configured ? ` · ${activeTunnels} IPsec` : ''}
          </span>
        </div>
      </button>

      <button
        type="button"
        className="settings-stat-tile is-vpn"
        onClick={() => onSelectSection('vpns')}
      >
        <span className="settings-stat-icon">
          <Icon name="shield" size={16} />
        </span>
        <div className="settings-stat-body">
          <small>{t('Servicios VPN')}</small>
          <strong className="mono">
            {vpns.length > 0 ? `${vpnOnline}/${vpnTotal} ${t('en línea')}` : t('Sin VPNs')}
          </strong>
          <span className="muted">
            {vpns.length > 0
              ? t('{n} servicios conectados', { n: vpns.length })
              : t('Conectar NetBird / WireGuard')}
          </span>
        </div>
      </button>

      <button
        type="button"
        className="settings-stat-tile"
        onClick={() => onSelectSection('security')}
      >
        <span className="settings-stat-icon">
          <Icon name="settings" size={16} />
        </span>
        <div className="settings-stat-body">
          <small>{t('Bóveda y Auditoría')}</small>
          <strong className="mono">{credentialsCount} {t('credenciales')}</strong>
          <span className="muted">{t('Cifrado AES-GCM · Log de cambios')}</span>
        </div>
      </button>
    </div>
  )
}

import type { Dashboard, TunnelsResponse, User } from '../../api/types'
import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'
import { formatDateTime, relativeTime } from '../../utils/format'

interface Props {
  user: User | null
  sites: number
  dashboard: Dashboard | null
  tunnels: TunnelsResponse | null
  onOpenIntegrations: () => void
}

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="summary-row">
      <span>{label}</span>
      <strong>
        {value}
        {hint ? <small className="muted"> {hint}</small> : null}
      </strong>
    </div>
  )
}

/**
 * The three cards that open Configuración: when you last connected, the
 * network at a glance and the state of the VPN tunnels (with their own
 * last connection).
 */
export function SummaryCards({ user, sites, dashboard, tunnels, onOpenIntegrations }: Props) {
  const t = useT()
  const byStatus = dashboard?.devices_by_status ?? {}
  const up = byStatus.up ?? 0
  const down = byStatus.down ?? 0
  const activeTunnels = tunnels?.items.filter((tunnel) => tunnel.active).length ?? 0
  const readyTunnels = tunnels?.items.filter((tunnel) => !tunnel.disabled).length ?? 0

  return (
    <div className="settings-cards">
      <section className="summary-card">
        <header>
          <Icon name="user" size={16} />
          <h3>{t('Última conexión')}</h3>
        </header>
        <div className="summary-rows">
          <Row
            label={t('Sesión actual')}
            value={formatDateTime(user?.last_login_at)}
            hint={relativeTime(user?.last_login_at)}
          />
          <Row
            label={t('Conexión anterior')}
            value={formatDateTime(user?.previous_login_at)}
            hint={user?.previous_login_at ? relativeTime(user.previous_login_at) : undefined}
          />
          <Row label={t('Identificador')} value={user?.email ?? '—'} />
        </div>
      </section>

      <section className="summary-card">
        <header>
          <Icon name="globe" size={16} />
          <h3>{t('Datos de red')}</h3>
        </header>
        <div className="summary-metrics">
          <div>
            <span>{t('Dispositivos')}</span>
            <strong>{dashboard?.devices_total ?? '—'}</strong>
            <small className="muted">
              {t('{up} operativos · {down} caídos', { up, down })}
            </small>
          </div>
          <div>
            <span>{t('Agentes')}</span>
            <strong>
              {dashboard?.agents_online ?? 0}/{dashboard?.agents_total ?? 0}
            </strong>
            <small className="muted">{t('en línea')}</small>
          </div>
          <div>
            <span>{t('Sitios')}</span>
            <strong>{sites}</strong>
            <small className="muted">{t('en el tenant')}</small>
          </div>
          <div>
            <span>{t('Mapas · Monitores')}</span>
            <strong>
              {dashboard?.maps ?? 0} · {dashboard?.monitors ?? 0}
            </strong>
            <small className="muted">{t('y {n} por aprobar', { n: dashboard?.pending_approval ?? 0 })}</small>
          </div>
        </div>
      </section>

      <section className="summary-card">
        <header>
          <Icon name="plug" size={16} />
          <h3>{t('Túneles VPN')}</h3>
          {tunnels?.configured ? (
            <span className={`badge ${activeTunnels > 0 ? '' : 'warning'}`}>
              {t('{a}/{b} activos', { a: activeTunnels, b: readyTunnels })}
            </span>
          ) : null}
        </header>

        {!tunnels ? (
          <p className="hint">{t('Cargando…')}</p>
        ) : !tunnels.configured ? (
          <div className="summary-empty">
            <p className="hint">
              {t(
                'Sin MikroTik guardado todavía: la configuración de los túneles IPsec sale del equipo que declares en Integraciones.',
              )}
            </p>
            <button className="button ghost small" type="button" onClick={onOpenIntegrations}>
              {t('Configurar MikroTik')}
            </button>
          </div>
        ) : tunnels.error ? (
          <div className="summary-alert">
            <Icon name="alert" size={15} />
            <span>{tunnels.error}</span>
          </div>
        ) : tunnels.items.length === 0 ? (
          <p className="hint">{t('El equipo no tiene peers IPsec configurados.')}</p>
        ) : (
          <div className="tunnel-list">
            {tunnels.items.slice(0, 5).map((tunnel) => (
              <div key={tunnel.id} className="tunnel-row">
                <span className={`dot ${tunnel.active ? 'status-up' : 'status-down'}`} />
                <span className="tunnel-name" title={tunnel.remote}>
                  {tunnel.name}
                </span>
                <strong className="mono muted">{tunnel.remote}</strong>
                <small className="muted">
                  {tunnel.disabled
                    ? t('Desactivado')
                    : tunnel.active
                      ? t('Activo {when}', { when: relativeTime(tunnel.connected_since ?? null) })
                      : t('Inactivo')}
                </small>
              </div>
            ))}
            {tunnels.items.length > 5 ? (
              <p className="hint">{t('+{n} túneles más en el equipo.', { n: tunnels.items.length - 5 })}</p>
            ) : null}
          </div>
        )}
      </section>
    </div>
  )
}

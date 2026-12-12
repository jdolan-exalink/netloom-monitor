import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { Dashboard } from '../api/types'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SeverityBadge } from '../components/Indicators'
import { useT } from '../i18n'
import {
  formatNumber,
  relativeTime,
  securityKindLabel,
  severityLabel,
  statusLabel,
} from '../utils/format'

export function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const t = useT()

  async function load() {
    try {
      setData(await api.dashboard())
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el dashboard'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    const timer = window.setInterval(load, 15000)
    return () => window.clearInterval(timer)
  }, [])

  const statusOrder = ['up', 'degraded', 'down', 'maintenance', 'unknown']
  const security = data?.security

  return (
    <div className="stack">
      <PageHeader
        title={t('Dashboard')}
        subtitle={t('Vista operativa del tenant. Los datos simulados están identificados como tales.')}
        actions={
          <button className="button ghost" onClick={load}>
            <Icon name="fit" size={15} /> {t('Actualizar')}
          </button>
        }
      />
      {error ? <div className="form-error">{error}</div> : null}
      {loading && !data ? <div className="loading-block">{t('Cargando resumen…')}</div> : null}
      {data ? (
        <>
          <div className="metric-grid">
            <MetricCard label={t('Dispositivos')} value={formatNumber(data.devices_total)} hint={t('{n} operativos', { n: data.devices_by_status.up ?? 0 })} icon="devices" />
            <MetricCard label={t('Mapas')} value={formatNumber(data.maps)} hint={t('topología editable')} icon="maps" />
            <MetricCard label={t('Monitores')} value={formatNumber(data.monitors)} hint={t('configurados')} icon="services" />
            <MetricCard label={t('Agentes')} value={`${data.agents_online}/${data.agents_total}`} hint={t('en línea')} icon="agents" />
            <MetricCard label={t('Eventos seguridad 24 h')} value={formatNumber(security?.total_24h ?? 0)} hint="scan · drop · block · incident" icon="security" tone="security" />
            <MetricCard label={t('Pendientes de aprobación')} value={formatNumber(data.pending_approval)} hint={t('inventario descubierto')} icon="check" tone={data.pending_approval > 0 ? 'warning' : undefined} />
          </div>

          <div className="dashboard-grid">
            <section className="panel">
              <div className="panel-head">
                <h2>{t('Disponibilidad')}</h2>
                <Link className="text-link" to="/devices">{t('Ver dispositivos')}</Link>
              </div>
              <div className="status-bars">
                {statusOrder.map((status) => {
                  const count = data.devices_by_status[status] ?? 0
                  const percent = data.devices_total > 0 ? (count / data.devices_total) * 100 : 0
                  return (
                    <div key={status} className="status-bar-row">
                      <span className={`dot status-${status}`} />
                      <span className="status-bar-label">{statusLabel(status)}</span>
                      <div className="status-bar-track">
                        <div className={`status-bar-fill status-${status}`} style={{ width: `${percent}%` }} />
                      </div>
                      <strong>{count}</strong>
                    </div>
                  )
                })}
              </div>
              <div className="panel-note">
                <Icon name="alert" size={14} />
                {t('La disponibilidad y la seguridad son indicadores independientes. Un firewall operativo puede tener incidentes.')}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{t('Seguridad 24 h')}</h2>
                <Link className="text-link" to="/security">{t('Abrir seguridad')}</Link>
              </div>
              {security ? (
                <>
                  <div className="security-tiles">
                    {(['incident', 'block', 'scan', 'drop'] as const).map((kind) => (
                      <div key={kind} className={`security-tile kind-${kind}`}>
                        <span>{securityKindLabel(kind)}</span>
                        <strong>{formatNumber(security.by_kind[kind] ?? 0)}</strong>
                      </div>
                    ))}
                  </div>
                  <div className="panel-note">
                    <Icon name="shield" size={14} />
                    {t('Un drop no prueba un ataque. GeoIP aproximada. Los incidentes se muestran por separado.')}
                  </div>
                  <div className="mini-list">
                    {(security.recent ?? []).slice(0, 5).map((event) => (
                      <Link key={event.id} className="mini-row" to={`/security?ip=${event.src_ip}`}>
                        <span className={`badge kind-${event.kind}`}>{securityKindLabel(event.kind)}</span>
                        <strong>{event.src_ip}</strong>
                        <span className="muted">{event.country}</span>
                        <span className="muted">{relativeTime(event.occurred_at)}</span>
                      </Link>
                    ))}
                  </div>
                </>
              ) : null}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{t('Top orígenes')}</h2>
                <span className="muted">{t('últimas 24 h')}</span>
              </div>
              {(security?.top_sources ?? []).length === 0 ? (
                <EmptyState title={t('Sin orígenes')}>{t('Todavía no hay eventos de seguridad.')}</EmptyState>
              ) : (
                <div className="source-list">
                  {(security?.top_sources ?? []).map((source, index) => (
                    <Link key={source.ip} className="source-row" to={`/security?ip=${source.ip}`}>
                      <span className="rank">{index + 1}</span>
                      <div>
                        <strong>{source.ip}</strong>
                        <small>{source.country || t('país desconocido')}</small>
                      </div>
                      <span className="source-count">{formatNumber(source.count)}</span>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{t('Eventos recientes')}</h2>
                <Link className="text-link" to="/events">{t('Ver todos')}</Link>
              </div>
              {(data.recent_events ?? []).length === 0 ? (
                <EmptyState title={t('Sin eventos')}>{t('El log operativo está vacío.')}</EmptyState>
              ) : (
                <div className="mini-list">
                  {(data.recent_events ?? []).map((event) => (
                    <div key={event.id} className="mini-row static">
                      <SeverityBadge severity={event.severity} />
                      <span className="truncate">{event.message}</span>
                      <span className="muted">{relativeTime(event.occurred_at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  )
}

function MetricCard({
  label,
  value,
  hint,
  icon,
  tone,
}: {
  label: string
  value: string
  hint: string
  icon: string
  tone?: 'security' | 'warning'
}) {
  return (
    <div className={`metric-card ${tone ? `tone-${tone}` : ''}`}>
      <div className="metric-icon"><Icon name={icon} size={20} /></div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{hint}</small>
      </div>
    </div>
  )
}

export { severityLabel }

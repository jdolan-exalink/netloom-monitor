import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import type { IPDetail, SecurityEvent, SecurityKind, SecuritySummary, SourceCount } from '../api/types'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SeverityBadge } from '../components/Indicators'
import { useT } from '../i18n'
import {
  formatDateTime,
  formatNumber,
  relativeTime,
  securityKindLabel,
  severityLabel,
} from '../utils/format'

const KINDS: Array<SecurityKind | ''> = ['', 'scan', 'drop', 'block', 'incident']

export function SecurityPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const t = useT()
  const ipParam = searchParams.get('ip') ?? ''
  const [summary, setSummary] = useState<SecuritySummary | null>(null)
  const [events, setEvents] = useState<SecurityEvent[]>([])
  const [kind, setKind] = useState<SecurityKind | ''>('')
  const [srcIP, setSrcIP] = useState(ipParam)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<IPDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const load = useCallback(async () => {
    try {
      const [summaryResponse, eventsResponse] = await Promise.all([
        api.securitySummary(),
        api.securityEvents({ kind: kind || undefined, src_ip: srcIP || undefined, limit: 200 }),
      ])
      setSummary(summaryResponse)
      setEvents(eventsResponse.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar seguridad'))
    } finally {
      setLoading(false)
    }
  }, [kind, srcIP])

  useEffect(() => {
    void load()
  }, [load])

  const openIP = useCallback(async (ip: string) => {
    setDetailLoading(true)
    setSearchParams({ ip })
    try {
      setDetail(await api.securityIP(ip))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el detalle de IP'))
    } finally {
      setDetailLoading(false)
    }
  }, [setSearchParams])

  useEffect(() => {
    if (ipParam) void openIP(ipParam)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const topSources: SourceCount[] = summary?.top_sources ?? []
  const total = summary?.total_24h ?? 0

  const grouped = useMemo(() => {
    const out: Record<string, SecurityEvent[]> = { scan: [], drop: [], block: [], incident: [] }
    for (const event of events) {
      if (!out[event.kind]) out[event.kind] = []
      out[event.kind].push(event)
    }
    return out
  }, [events])

  return (
    <div className="stack">
      <PageHeader
        title={t('Seguridad')}
        subtitle={t('Contexto de seguridad de AttackMap, filtrado por tenant y dispositivo. Solo lectura.')}
        actions={
          <button className="button ghost" onClick={() => void load()}>
            <Icon name="fit" size={15} /> {t('Actualizar')}
          </button>
        }
      />

      <div className="notice security-notice">
        <Icon name="shield" size={18} />
        <div>
          <strong>{t('Un drop no prueba un ataque.')}</strong> {t('Escaneos, paquetes descartados, bloqueos e incidentes confirmados se muestran por separado desde tus firewalls reales (MikroTik / OPNsense). La geolocalización es aproximada.')}
        </div>
      </div>

      {error ? <div className="form-error">{error}</div> : null}
      {loading && !summary ? <div className="loading-block">{t('Cargando seguridad…')}</div> : null}

      {summary ? (
        <>
          <div className="metric-grid">
            <div className="metric-card tone-security">
              <div className="metric-icon"><Icon name="security" size={20} /></div>
              <div>
                <span>{t('Eventos 24 h')}</span>
                <strong>{formatNumber(total)}</strong>
                <small>{t('todos los dispositivos')}</small>
              </div>
            </div>
            {(['incident', 'block', 'scan', 'drop'] as const).map((item) => (
              <div key={item} className={`metric-card kind-card kind-${item}`}>
                <div className="metric-icon"><Icon name={item === 'incident' ? 'alert' : 'shield'} size={20} /></div>
                <div>
                  <span>{securityKindLabel(item)}</span>
                  <strong>{formatNumber(summary.by_kind[item] ?? 0)}</strong>
                  <small>{t('últimas 24 h')}</small>
                </div>
              </div>
            ))}
          </div>

          <div className="security-layout">
            <section className="panel">
              <div className="panel-head">
                <h2>{t('Ranking de orígenes')}</h2>
                <span className="muted">{t('por cantidad de eventos')}</span>
              </div>
              {topSources.length === 0 ? (
                <EmptyState title={t('Sin orígenes')}>{t('No hay eventos de seguridad en las últimas 24 h.')}</EmptyState>
              ) : (
                <div className="source-list">
                  {topSources.map((source, index) => (
                    <button key={source.ip} className={`source-row ${ipParam === source.ip ? 'active' : ''}`} onClick={() => void openIP(source.ip)}>
                      <span className="rank">{index + 1}</span>
                      <div>
                        <strong>{source.ip}</strong>
                        <small>{source.country || t('país desconocido')}</small>
                      </div>
                      <span className="source-count">{formatNumber(source.count)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{t('Distribución')}</h2>
                <span className="muted">{t('por severidad')}</span>
              </div>
              <div className="status-bars">
                {Object.entries(summary.by_severity ?? {}).map(([severity, count]) => {
                  const percent = total > 0 ? (count / total) * 100 : 0
                  return (
                    <div key={severity} className="status-bar-row">
                      <span className={`dot severity-dot-${severity}`} />
                      <span className="status-bar-label">{severityLabel(severity)}</span>
                      <div className="status-bar-track">
                        <div className={`status-bar-fill severity-${severity}`} style={{ width: `${percent}%` }} />
                      </div>
                      <strong>{count}</strong>
                    </div>
                  )
                })}
              </div>
              <div className="kind-summary">
                {KINDS.filter((item): item is SecurityKind => Boolean(item)).map((item) => (
                  <div key={item} className="kind-summary-row">
                    <span className={`badge kind-${item}`}>{securityKindLabel(item)}</span>
                    <span className="muted">{t('{n} en la lista actual', { n: grouped[item]?.length ?? 0 })}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <h2>{t('Eventos')}</h2>
          <div className="inline-filters">
            <select value={kind} onChange={(event) => setKind(event.target.value as SecurityKind | '')}>
              <option value="">{t('Todos los tipos')}</option>
              {KINDS.filter((item): item is SecurityKind => Boolean(item)).map((item) => (
                <option key={item} value={item}>{securityKindLabel(item)}</option>
              ))}
            </select>
            <label className="search-field small">
              <Icon name="search" size={14} />
              <input
                value={srcIP}
                onChange={(event) => setSrcIP(event.target.value)}
                placeholder={t('Filtrar IP origen')}
              />
            </label>
          </div>
        </div>

        {events.length === 0 ? (
          <EmptyState title={t('Sin eventos')}>{t('No hay eventos con los filtros seleccionados.')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('Tipo')}</th>
                  <th>{t('Origen')}</th>
                  <th>{t('Destino')}</th>
                  <th>{t('Dispositivo')}</th>
                  <th>{t('Severidad')}</th>
                  <th>{t('Acción')}</th>
                  <th>{t('Fuente')}</th>
                  <th>{t('Cuándo')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id || event.source_event_id} className="clickable" onClick={() => void openIP(event.src_ip)}>
                    <td><span className={`badge kind-${event.kind}`}>{securityKindLabel(event.kind)}</span></td>
                    <td>
                      <strong className="mono">{event.src_ip}</strong>
                      <small>{event.country || '—'} · {event.asn || '—'}</small>
                    </td>
                    <td className="mono">{event.dst_ip}{event.dst_port ? `:${event.dst_port}` : ''}</td>
                    <td>{event.device_name || '—'}</td>
                    <td><SeverityBadge severity={event.severity} /></td>
                    <td>{event.action}</td>
                    <td>
                      <span className={`source-pill ${event.simulated ? 'source-simulated' : ''}`}>
                        {event.simulated ? t('SIMULADO') : event.source}
                      </span>
                    </td>
                    <td title={formatDateTime(event.occurred_at)}>{relativeTime(event.occurred_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detailLoading ? <div className="loading-block">{t('Cargando detalle de IP…')}</div> : null}
      {detail ? <IPDetailPanel detail={detail} onClose={() => { setDetail(null); setSearchParams({}) }} /> : null}
    </div>
  )
}

function IPDetailPanel({ detail, onClose }: { detail: IPDetail; onClose: () => void }) {
  const t = useT()
  return (
    <aside className="inspector ip-inspector" aria-label={t('Detalle de IP')}>
      <div className="inspector-head">
        <div>
          <div className="inspector-title">
            <Icon name="globe" size={18} />
            <h2 className="mono">{detail.ip}</h2>
          </div>
          <div className="inspector-sub">
            <span>{detail.country || t('país desconocido')}</span>
            <span>{detail.asn || t('ASN desconocido')}</span>
            <span>{t('{n} eventos', { n: detail.count })}</span>
          </div>
        </div>
        <button className="icon-button" onClick={onClose} aria-label={t('Cerrar detalle IP')}>
          <Icon name="close" />
        </button>
      </div>
      <div className="inspector-body">
        <div className="stat-grid">
          <div className="mini-stat"><span>{t('Primera vez')}</span><strong>{formatDateTime(detail.first_seen)}</strong></div>
          <div className="mini-stat"><span>{t('Última vez')}</span><strong>{formatDateTime(detail.last_seen)}</strong></div>
          <div className="mini-stat"><span>{t('Bloqueada')}</span><strong>{detail.blocked ? t('Sí') : t('No')}</strong></div>
          <div className="mini-stat"><span>{t('Puertos')}</span><strong>{detail.ports.join(', ') || '—'}</strong></div>
        </div>
        <div className="detail-list">
          <div><span>{t('Aliases de bloqueo')}</span><strong>{detail.block_aliases.join(', ') || '—'}</strong></div>
          <div><span>{t('Dispositivos')}</span><strong>{detail.devices.join(', ') || '—'}</strong></div>
          <div>
            <span>{t('Tipos')}</span>
            <strong>{Object.entries(detail.by_kind).map(([key, value]) => `${securityKindLabel(key)} ${value}`).join(' · ') || '—'}</strong>
          </div>
        </div>
        <p className="hint">{t('GeoIP aproximada. Un bloqueo no implica ataque confirmado; verificar el contexto del dispositivo.')}</p>
        <h3 className="section-title">{t('Eventos de esta IP')}</h3>
        <div className="event-list">
          {detail.events.map((event) => (
            <div key={event.id || event.source_event_id} className="event-row static">
              <div className="event-main">
                <span className={`badge kind-${event.kind}`}>{securityKindLabel(event.kind)}</span>
                <strong>{event.device_name || event.device_id.slice(0, 8)}</strong>
                <SeverityBadge severity={event.severity} />
                {event.simulated ? <span className="tag-simulated">{t('SIMULADO')}</span> : null}
              </div>
              <div className="event-meta">
                <span className="mono">:{event.dst_port ?? '—'}</span>
                <span>{relativeTime(event.occurred_at)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </aside>
  )
}

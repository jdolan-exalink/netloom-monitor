import { useCallback, useEffect, useState } from 'react'
import { api } from '../api/client'
import type { EventItem, SyslogMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SeverityBadge } from '../components/Indicators'
import { useT } from '../i18n'
import { useRealtime } from '../realtime/RealtimeContext'
import { formatDateTime, relativeTime, severityLabel } from '../utils/format'

type TabKey = 'events' | 'syslog'

export function EventsPage() {
  const t = useT()
  const { canWrite } = useAuth()
  const { subscribe } = useRealtime()
  const [tab, setTab] = useState<TabKey>('events')

  // Operational events state
  const [events, setEvents] = useState<EventItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Syslog & SNMP Traps state
  const [syslogItems, setSyslogItems] = useState<SyslogMessage[]>([])
  const [syslogLoading, setSyslogLoading] = useState(false)
  const [protoFilter, setProtoFilter] = useState<'' | 'syslog' | 'snmp_trap'>('')
  const [sevFilter, setSevFilter] = useState('')
  const [searchQ, setSearchQ] = useState('')
  const [showGuide, setShowGuide] = useState(false)
  const [testing, setTesting] = useState<'syslog' | 'snmp_trap' | null>(null)

  const serverHost = typeof window !== 'undefined' ? window.location.hostname : 'IP_MONITORLOOM'

  const loadEvents = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.events({ limit: 200 })
      setEvents(response.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el log de eventos'))
    } finally {
      setLoading(false)
    }
  }, [t])

  const loadSyslog = useCallback(async () => {
    setSyslogLoading(true)
    try {
      const res = await api.syslogMessages({
        protocol: protoFilter || undefined,
        severity: sevFilter || undefined,
        q: searchQ.trim() || undefined,
        limit: 200,
      })
      setSyslogItems(res.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar los mensajes Syslog / SNMP Traps'))
    } finally {
      setSyslogLoading(false)
    }
  }, [protoFilter, sevFilter, searchQ, t])

  useEffect(() => {
    void loadEvents()
  }, [loadEvents])

  useEffect(() => {
    if (tab === 'syslog') {
      void loadSyslog()
    }
  }, [tab, loadSyslog])

  // Real-time stream for incoming Syslog & SNMP Trap UDP packets
  useEffect(() => {
    return subscribe('', (ev) => {
      if (ev.type === 'syslog.message' && ev.data) {
        const msg = ev.data as unknown as SyslogMessage
        if (protoFilter && msg.protocol !== protoFilter) return
        if (sevFilter && msg.severity !== sevFilter) return
        setSyslogItems((prev) => [msg, ...prev].slice(0, 250))
      }
    })
  }, [subscribe, protoFilter, sevFilter])

  async function sendTest(protocol: 'syslog' | 'snmp_trap') {
    setTesting(protocol)
    setError('')
    try {
      await api.testSyslogMessage({
        protocol,
        severity: protocol === 'snmp_trap' ? 'warning' : 'info',
      })
      await loadSyslog()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al generar mensaje de prueba'))
    } finally {
      setTesting(null)
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Eventos y Syslog')}
        subtitle={t('Histórico operativo del tenant y receptor centralizado Syslog (UDP 5514) + SNMP Traps (UDP 5162).')}
        actions={
          <button
            className="button ghost"
            onClick={() => (tab === 'events' ? void loadEvents() : void loadSyslog())}
          >
            <Icon name="refresh" size={15} /> {t('Actualizar')}
          </button>
        }
      />

      <div className="ops-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'events'}
          className={`ops-tab ${tab === 'events' ? 'active' : ''}`}
          onClick={() => setTab('events')}
        >
          <Icon name="events" size={15} />
          {t('Eventos operativos')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'syslog'}
          className={`ops-tab ${tab === 'syslog' ? 'active' : ''}`}
          onClick={() => setTab('syslog')}
        >
          <Icon name="terminal" size={15} />
          {t('Syslog y SNMP Traps')}
        </button>
      </div>

      {error ? <div className="form-error">{error}</div> : null}

      {tab === 'events' ? (
        <>
          {loading ? <div className="loading-block">{t('Cargando eventos…')}</div> : null}
          {!loading && events.length === 0 ? (
            <EmptyState title={t('Sin eventos')}>{t('Todavía no hay actividad registrada.')}</EmptyState>
          ) : (
            <div className="timeline">
              {events.map((event) => (
                <div key={event.id} className="timeline-row">
                  <div className={`timeline-dot severity-${event.severity}`} />
                  <div className="timeline-body">
                    <div className="timeline-head">
                      <SeverityBadge severity={event.severity} />
                      <strong>{event.message}</strong>
                    </div>
                    <div className="timeline-meta">
                      <span className={`badge kind-${event.kind.split('.')[0]}`}>{event.kind}</span>
                      <span>{event.source}</span>
                      <span>{event.device_name || t('tenant')}</span>
                      <span title={formatDateTime(event.occurred_at)}>{relativeTime(event.occurred_at)}</span>
                      <span className="muted">{severityLabel(event.severity)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="stack">
          <div className="card stack">
            <div className="action-row" style={{ flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' }}>
              <div className="action-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <select
                  value={protoFilter}
                  onChange={(e) => setProtoFilter(e.target.value as '' | 'syslog' | 'snmp_trap')}
                  style={{ width: 'auto' }}
                >
                  <option value="">{t('Todos los protocolos')}</option>
                  <option value="syslog">Syslog (UDP 5514)</option>
                  <option value="snmp_trap">SNMP Traps (UDP 5162)</option>
                </select>
                <select
                  value={sevFilter}
                  onChange={(e) => setSevFilter(e.target.value)}
                  style={{ width: 'auto' }}
                >
                  <option value="">{t('Todas las severidades')}</option>
                  <option value="critical">{t('Crítica')}</option>
                  <option value="error">{t('Error')}</option>
                  <option value="warning">{t('Advertencia')}</option>
                  <option value="info">{t('Info')}</option>
                </select>
                <input
                  type="search"
                  placeholder={t('Filtrar por IP, tag o mensaje…')}
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  style={{ minWidth: 220 }}
                />
              </div>
              <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  className="button ghost small"
                  onClick={() => setShowGuide((v) => !v)}
                >
                  <Icon name="terminal" size={14} /> {showGuide ? t('Ocultar guía') : t('Cómo configurar equipos')}
                </button>
                {canWrite ? (
                  <>
                    <button
                      type="button"
                      className="button ghost small"
                      disabled={testing !== null}
                      onClick={() => void sendTest('syslog')}
                    >
                      {testing === 'syslog' ? '…' : t('Probar Syslog')}
                    </button>
                    <button
                      type="button"
                      className="button ghost small"
                      disabled={testing !== null}
                      onClick={() => void sendTest('snmp_trap')}
                    >
                      {testing === 'snmp_trap' ? '…' : t('Probar SNMP Trap')}
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            {showGuide ? (
              <div className="stack" style={{ gap: 6 }}>
                <p className="hint">
                  {t(
                    'MonitorLoom escucha en vivo en UDP 5514 (Syslog RFC3164/5424) y UDP 5162 (SNMP v1/v2c Traps), asociando automáticamente cada paquete al equipo por su IP y disparando alertas en severidad crítica/error.',
                  )}
                </p>
                <div className="code-snippet">
                  {`# MikroTik RouterOS 7 — Enviar Syslog a MonitorLoom:\n/system logging action add name=monitorloom target=remote remote=${serverHost} remote-port=5514\n/system logging add topics=critical,error,warning,interface,firewall action=monitorloom\n\n# MikroTik / Switches / UPS — Enviar SNMP Traps (puerto UDP 5162):\n/snmp set enabled=yes trap-target=${serverHost} trap-community=public trap-version=2`}
                </div>
              </div>
            ) : null}
          </div>

          {syslogLoading && syslogItems.length === 0 ? (
            <div className="loading-block">{t('Cargando Syslog y Traps…')}</div>
          ) : syslogItems.length === 0 ? (
            <EmptyState title={t('Sin paquetes recibidos todavía')}>
              {t('Enviá logs a UDP 5514 o SNMP Traps a UDP 5162, o usá los botones «Probar Syslog / SNMP Trap» para verificar el stream en tiempo real.')}
            </EmptyState>
          ) : (
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>{t('Hora')}</th>
                      <th>{t('Protocolo')}</th>
                      <th>{t('Severidad')}</th>
                      <th>{t('Origen / Equipo')}</th>
                      <th>{t('Tag')}</th>
                      <th>{t('Mensaje')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {syslogItems.map((m) => (
                      <tr key={m.id}>
                        <td className="mono" style={{ whiteSpace: 'nowrap' }} title={formatDateTime(m.received_at)}>
                          {relativeTime(m.received_at)}
                        </td>
                        <td>
                          <span className={`badge ${m.protocol === 'snmp_trap' ? 'status-degraded' : 'status-up'}`}>
                            {m.protocol === 'snmp_trap' ? 'SNMP TRAP' : 'SYSLOG'}
                          </span>
                        </td>
                        <td>
                          <SeverityBadge severity={m.severity === 'error' ? 'high' : m.severity} />
                        </td>
                        <td>
                          <strong>{m.device_name || m.source_ip}</strong>
                          {m.device_name ? <div className="muted mono" style={{ fontSize: 11 }}>{m.source_ip}</div> : null}
                        </td>
                        <td className="mono">{m.tag || m.facility}</td>
                        <td className="mono" style={{ fontSize: 12, wordBreak: 'break-word' }}>{m.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

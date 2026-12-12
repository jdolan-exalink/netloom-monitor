import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { EventItem } from '../api/types'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState, SeverityBadge } from '../components/Indicators'
import { useT } from '../i18n'
import { formatDateTime, relativeTime, severityLabel } from '../utils/format'

export function EventsPage() {
  const t = useT()
  const [events, setEvents] = useState<EventItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function load() {
    try {
      const response = await api.events({ limit: 200 })
      setEvents(response.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo cargar el log de eventos'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  return (
    <div className="stack">
      <PageHeader
        title={t('Eventos')}
        subtitle={t('Histórico operativo del tenant: inventario, mapas, agentes y cambios de estado.')}
        actions={
          <button className="button ghost" onClick={() => void load()}>
            <Icon name="fit" size={15} /> {t('Actualizar')}
          </button>
        }
      />
      {error ? <div className="form-error">{error}</div> : null}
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
    </div>
  )
}

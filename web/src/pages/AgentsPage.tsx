import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { Agent } from '../api/types'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState } from '../components/Indicators'
import { useT } from '../i18n'
import { relativeTime } from '../utils/format'

export function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const t = useT()

  async function load() {
    try {
      const response = await api.agents()
      setAgents(response.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar los agentes'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    const timer = window.setInterval(load, 15000)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div className="stack">
      <PageHeader
        title={t('Agentes')}
        subtitle={t('Agentes locales con conexión saliente al Core, protocolo versionado, ACK y spool durable.')}
        actions={
          <button className="button ghost" onClick={() => void load()}>
            <Icon name="fit" size={15} /> {t('Actualizar')}
          </button>
        }
      />
      <div className="notice">
        <Icon name="agents" size={18} />
        <div>
          <strong>{t('Drivers de hardware reales.')}</strong>{' '}
          {t('El agente Go incluido en')} <code>cmd/agent</code>{' '}
          {t(
            'opera con drivers reales RouterOS REST y SNMP/ICMP multi-vendor, con spool durable y ACK por lote. Sin datos simulados.',
          )}
        </div>
      </div>

      {error ? <div className="form-error">{error}</div> : null}
      {loading ? <div className="loading-block">{t('Cargando agentes…')}</div> : null}
      {!loading && agents.length === 0 ? (
        <EmptyState title={t('Sin agentes')}>{t('Enrolá un agente con el token configurado en el Core.')}</EmptyState>
      ) : (
        <div className="agent-grid">
          {agents.map((agent) => (
            <div key={agent.id} className="agent-card">
              <div className="agent-head">
                <div className="agent-icon"><Icon name="agents" size={20} /></div>
                <div>
                  <strong>{agent.name}</strong>
                  <small>{agent.id.slice(0, 8)}</small>
                </div>
                <span className={`badge agent-${agent.status}`}>{agent.status}</span>
              </div>
              <div className="detail-list compact">
                <div><span>{t('Versión')}</span><strong>{agent.version || '—'}</strong></div>
                <div><span>{t('Último contacto')}</span><strong>{relativeTime(agent.last_seen_at)}</strong></div>
                <div><span>{t('Sitio')}</span><strong className="mono">{agent.site_id.slice(0, 8)}</strong></div>
              </div>
            </div>
          ))}
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>{t('Enrolar un agente')}</h2>
        </div>
        <p className="muted">
          {t('El agente se enrola una vez con')} <code>AGENT_ENROLL_TOKEN</code>,{' '}
          {t(
            'recibe un secreto rotable y lo guarda con permisos 0600. Los lotes se escriben en disco antes de enviarse y se eliminan solo después del ACK.',
          )}
        </p>
        <pre className="code-block">{`AGENT_CORE_URL=http://localhost:8080 \\
AGENT_ENROLL_TOKEN=$AGENT_ENROLL_TOKEN \\
AGENT_NAME=agent-datacenter \\
go run ./cmd/agent`}</pre>
        <p className="hint">
          {t('El token de demostración está en')} <code>.env.example</code>;{' '}
          {t('nunca uses ese valor en un entorno compartido.')}
        </p>
      </section>
    </div>
  )
}

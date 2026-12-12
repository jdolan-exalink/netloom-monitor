import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'
import { SectionHead } from './common'

/**
 * System: the contracts this deployment honours, the known limits of the
 * environment and where the code came from. Read-only by design.
 */
export function SystemSection() {
  const t = useT()
  return (
    <>
      <SectionHead
        title={t('Sistema')}
        description={t(
          'Los contratos que expone esta instalación, los límites conocidos del entorno y la procedencia del código.',
        )}
      />
      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>{t('Contratos')}</h2>
          </div>
          <div className="detail-list">
            <div>
              <span>REST</span>
              <strong className="mono">/api/v1/*</strong>
            </div>
            <div>
              <span>{t('WebSocket navegador')}</span>
              <strong className="mono">/api/v1/ws?ticket=…</strong>
            </div>
            <div>
              <span>{t('WebSocket agente')}</span>
              <strong className="mono">/api/v1/agent/ws</strong>
            </div>
            <div>
              <span>{t('Ingesta AttackMap')}</span>
              <strong className="mono">POST /api/v1/security/ingest</strong>
            </div>
            <div>
              <span>{t('Salud')}</span>
              <strong className="mono">GET /healthz</strong>
            </div>
          </div>
          <p className="hint">
            {t('Los eventos WS incluyen')} <code>seq</code>
            {t('. El cliente vuelve a pedir el snapshot del mapa al reconectar.')}
          </p>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Seguridad del entorno')}</h2>
          </div>
          <ul className="bullet-list">
            <li>{t('El ticket WS es de un solo uso y expira en 45 segundos; el JWT no viaja en la URL.')}</li>
            <li>{t('El token del worker AttackMap es distinto de cualquier credencial de usuario.')}</li>
            <li>
              {t(
                'Monitoreo de solo lectura: la plataforma no ejecuta bloqueos ni comandos de escritura en equipos.',
              )}
            </li>
            <li>{t('Los secretos de agentes se almacenan hasheados y el estado local usa permisos 0600.')}</li>
            <li>{t('Credenciales de dispositivo cifradas (AES-256-GCM); la API solo devuelve metadatos.')}</li>
            <li>{t('Las integraciones sellan su configuración y solo el worker la lee con su propio token.')}</li>
          </ul>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Procedencia')}</h2>
          </div>
          <p className="muted">
            {t(
              'Este repositorio no copia código de My Mate ni de YAD. El editor se reconstruyó sobre React Flow 12 y las decisiones se registran en',
            )}{' '}
            <code>docs/adr/</code>,{t(' junto con')} <code>THIRD_PARTY_NOTICES.md</code> {t('y el inventario de procedencia.')}
          </p>
          <p className="hint">
            {t('Commits upstream fijados: My Mate 02f43ad · YAD 3bcc075. Sin fork ni repositorio remoto.')}
          </p>
          <ul className="check-list" style={{ marginTop: 12 }}>
            <li className="done">
              <Icon name="check" size={15} /> {t('ADR 0008: integraciones reales y de solo lectura')}
            </li>
            <li className="done">
              <Icon name="check" size={15} /> {t('ADR 0009: asistente de primera puesta en marcha')}
            </li>
          </ul>
        </section>
      </div>
    </>
  )
}

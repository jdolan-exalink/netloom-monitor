import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import type { AuditEntry, Credential, Site } from '../../api/types'
import { useT } from '../../i18n'
import { roleLabel } from '../../utils/roles'
import { SectionHead } from './common'

const CREDENTIAL_KINDS = [
  { value: 'snmp_community', label: 'Comunidad SNMPv2c' },
  { value: 'snmpv3_auth', label: 'SNMPv3 autenticación' },
  { value: 'snmpv3_priv', label: 'SNMPv3 privacidad' },
  { value: 'api_token', label: 'Token de API' },
  { value: 'password', label: 'Contraseña' },
]

function formatWhen(value: string) {
  return value.replace('T', ' ').slice(0, 16) + ' UTC'
}

interface Props {
  credentials: Credential[]
  audit: AuditEntry[]
  sites: Site[]
  reload: () => Promise<void>
}

/** Secrets vault plus the tenant audit trail. */
export function SecuritySection({ credentials, audit, sites, reload }: Props) {
  const t = useT()
  const [form, setForm] = useState({ name: '', kind: 'snmp_community', secret: '', site_id: '' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  async function createCredential(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      await api.createCredential({
        name: form.name,
        kind: form.kind,
        secret: form.secret,
        ...(form.site_id ? { site_id: form.site_id } : {}),
      })
      setForm({ name: '', kind: 'snmp_community', secret: '', site_id: '' })
      await reload()
      setMessage({ kind: 'ok', text: t('Credencial guardada.') })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo guardar la credencial') })
    } finally {
      setBusy(false)
    }
  }

  async function deleteCredential(cred: Credential) {
    setBusy(true)
    setMessage(null)
    try {
      await api.deleteCredential(cred.id)
      await reload()
      setMessage({ kind: 'ok', text: t('Credencial eliminada.') })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo eliminar la credencial') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SectionHead
        title={t('Seguridad')}
        description={t(
          'Los secretos del tenant cifrados con AES-256-GCM y la traza de acciones privilegiadas. Los secretos nunca se devuelven por la API.',
        )}
      />
      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>{t('Credenciales')}</h2>
            <span className="badge">{credentials.length}</span>
          </div>
          {credentials.length === 0 ? (
            <p className="hint">
              {t(
                'Sin credenciales guardadas. Las integraciones (MikroTik y OPNsense) guardan la suya propia desde la sección Integraciones.',
              )}
            </p>
          ) : (
            <div className="detail-list">
              {credentials.map((cred) => (
                <div key={cred.id}>
                  <span>
                    {cred.name} <small className="muted">· {cred.kind}</small>
                  </span>
                  <strong>
                    <span className="mono muted">{formatWhen(cred.created_at)}</span>
                    <button
                      className="button danger small"
                      style={{ marginLeft: 8 }}
                      disabled={busy}
                      onClick={() => void deleteCredential(cred)}
                    >
                      {t('Eliminar')}
                    </button>
                  </strong>
                </div>
              ))}
            </div>
          )}
          <form className="form-grid" onSubmit={createCredential} style={{ marginTop: 16 }}>
            <label className="field">
              <span>{t('Nombre *')}</span>
              <input
                required
                maxLength={120}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Tipo *')}</span>
              <select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
                {CREDENTIAL_KINDS.map((kind) => (
                  <option key={kind.value} value={kind.value}>
                    {t(kind.label)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('Secreto *')}</span>
              <input
                type="password"
                required
                autoComplete="new-password"
                value={form.secret}
                onChange={(event) => setForm({ ...form, secret: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Sitio')}</span>
              <select value={form.site_id} onChange={(event) => setForm({ ...form, site_id: event.target.value })}>
                <option value="">{t('Todo el tenant')}</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>&nbsp;</span>
              <div className="setup-actions">
                <button className="button primary" type="submit" disabled={busy}>
                  {busy ? t('Guardando…') : t('Guardar credencial')}
                </button>
              </div>
            </div>
          </form>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Auditoría')}</h2>
            <button className="button ghost small" onClick={() => void reload()} disabled={busy}>
              {t('Actualizar')}
            </button>
          </div>
          <div className="detail-list">
            {audit.map((entry) => (
              <div key={entry.id}>
                <span>
                  <strong className="mono">{entry.action}</strong>
                  <small className="muted">
                    {' '}
                    · {entry.target_type}
                    {entry.target_id ? ` ${entry.target_id.slice(0, 8)}` : ''}
                  </small>
                </span>
                <strong>
                  <span className="badge">{roleLabel(entry.actor_role)}</span>
                  <small className="muted">
                    {' '}
                    {entry.ip} · {formatWhen(entry.occurred_at)}
                  </small>
                </strong>
              </div>
            ))}
            {audit.length === 0 ? <p className="hint">{t('Sin entradas todavía.')}</p> : null}
          </div>
          <p className="hint">
            {t('Acciones privilegiadas y denegaciones de permiso. Los secretos nunca se registran.')}
          </p>
        </section>
      </div>

      {message ? (
        <div className={`integration-report ${message.kind === 'ok' ? 'ok' : 'error'}`}>
          <strong>{message.text}</strong>
        </div>
      ) : null}
    </>
  )
}

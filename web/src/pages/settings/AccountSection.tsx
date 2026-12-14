import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import type { User } from '../../api/types'
import { useT } from '../../i18n'
import { formatDateTime, relativeTime } from '../../utils/format'
import { roleLabel } from '../../utils/roles'
import { SectionHead } from './common'

interface Props {
  user: User | null
  refreshUser: () => Promise<void>
}

/**
 * Mi cuenta: the signed-in user changes their own identifier, display name
 * and password. Changing the identifier or the password always sends the
 * current password, which the API verifies before touching the row.
 */
export function AccountSection({ user, refreshUser }: Props) {
  const t = useT()
  const [account, setAccount] = useState({ email: '', display_name: '', current_password: '', password: '' })
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) return
    setAccount((current) => ({
      ...current,
      email: current.email || user.email,
      display_name: current.display_name || user.display_name,
    }))
  }, [user])

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      const identifier = account.email.trim()
      const body: { email?: string; display_name?: string; current_password?: string; password?: string } = {}
      if (identifier !== (user?.email ?? '')) body.email = identifier
      if (account.display_name.trim() !== (user?.display_name ?? '')) body.display_name = account.display_name.trim()
      if (account.password) body.password = account.password
      if (body.email || body.password) body.current_password = account.current_password
      if (Object.keys(body).length === 0) {
        setMessage({ kind: 'ok', text: t('No hay cambios para guardar.') })
        return
      }
      await api.updateMe(body)
      setAccount((current) => ({ ...current, current_password: '', password: '' }))
      await refreshUser()
      setMessage({ kind: 'ok', text: t('Datos de la cuenta actualizados.') })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo actualizar la cuenta') })
    } finally {
      setBusy(false)
    }
  }

  const identifierChanged = account.email.trim() !== (user?.email ?? '')

  return (
    <>
      <SectionHead
        title={t('Mi cuenta')}
        description={t(
          'Tu usuario, tu nombre y tu contraseña. El usuario o la contraseña siempre piden la contraseña actual; el rol y el estado los cambia un administrador desde Usuarios.',
        )}
      />
      <section className="panel">
        <div className="detail-list">
          <div>
            <span>{t('Usuario')}</span>
            <strong className="mono">{user?.email}</strong>
          </div>
          <div>
            <span>{t('Nombre')}</span>
            <strong>{user?.display_name || '—'}</strong>
          </div>
          <div>
            <span>{t('Rol')}</span>
            <strong>{user ? roleLabel(user.role) : ''}</strong>
          </div>
          <div>
            <span>{t('Sesión actual')}</span>
            <strong>
              {formatDateTime(user?.last_login_at)}
              {user?.last_login_at ? <small className="muted"> · {relativeTime(user.last_login_at)}</small> : null}
            </strong>
          </div>
          <div>
            <span>{t('Conexión anterior')}</span>
            <strong>
              {formatDateTime(user?.previous_login_at)}
              {user?.previous_login_at ? <small className="muted"> · {relativeTime(user.previous_login_at)}</small> : null}
            </strong>
          </div>
        </div>
        <form className="form-grid" onSubmit={save} style={{ marginTop: 16 }}>
          <label className="field">
            <span>{t('Usuario *')}</span>
            <input
              name="me-identifier"
              required
              autoComplete="username"
              value={account.email}
              onChange={(event) => setAccount({ ...account, email: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Nombre')}</span>
            <input
              name="me-name"
              value={account.display_name}
              onChange={(event) => setAccount({ ...account, display_name: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Contraseña actual')}</span>
            <input
              name="me-current-password"
              type="password"
              autoComplete="current-password"
              required={Boolean(account.password) || identifierChanged}
              value={account.current_password}
              onChange={(event) => setAccount({ ...account, current_password: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Nueva contraseña')}</span>
            <input
              name="me-new-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder={t('Mínimo 8 caracteres')}
              value={account.password}
              onChange={(event) => setAccount({ ...account, password: event.target.value })}
            />
          </label>
          <div className="field">
            <span>&nbsp;</span>
            <div className="setup-actions">
              <button className="button primary" type="submit" disabled={busy}>
                {busy ? t('Guardando…') : t('Guardar cambios')}
              </button>
            </div>
          </div>
        </form>
        {message ? (
          <div className={`integration-report ${message.kind === 'ok' ? 'ok' : 'error'}`} style={{ marginTop: 14 }}>
            <strong>{message.text}</strong>
          </div>
        ) : null}
      </section>
    </>
  )
}

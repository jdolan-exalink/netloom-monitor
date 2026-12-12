import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import type { UserSummary } from '../../api/types'
import { useT } from '../../i18n'
import { roleLabel, ROLE_LABELS } from '../../utils/roles'
import { SectionHead } from './common'

interface Props {
  users: UserSummary[]
  currentUserId?: string
  reload: () => Promise<void>
}

/**
 * User administration: listing, enable/disable, password reset and creation.
 * The current user's own password is not resettable here — the backend
 * refuses self-modification and Mi cuenta handles it with the current
 * password instead.
 */
export function UsersSection({ users, currentUserId, reload }: Props) {
  const t = useT()
  const [form, setForm] = useState({ email: '', password: '', display_name: '', role: 'viewer' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [resetFor, setResetFor] = useState<UserSummary | null>(null)
  const [newPassword, setNewPassword] = useState('')

  async function createUser(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      await api.createUser({ ...form })
      setForm({ email: '', password: '', display_name: '', role: 'viewer' })
      await reload()
      setMessage({ kind: 'ok', text: t('Usuario creado.') })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo crear el usuario') })
    } finally {
      setBusy(false)
    }
  }

  async function toggleDisabled(target: UserSummary) {
    setBusy(true)
    setMessage(null)
    try {
      await api.updateUser(target.id, { disabled: !target.disabled })
      await reload()
      setMessage({ kind: 'ok', text: target.disabled ? t('Usuario habilitado.') : t('Usuario deshabilitado.') })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo actualizar el usuario') })
    } finally {
      setBusy(false)
    }
  }

  /** Admin-side reset: no current password needed (it is never revealed). */
  async function resetPassword(target: UserSummary) {
    if (newPassword.length < 8) return
    setBusy(true)
    setMessage(null)
    try {
      await api.updateUser(target.id, { password: newPassword })
      setResetFor(null)
      setNewPassword('')
      await reload()
      setMessage({ kind: 'ok', text: t('Contraseña actualizada para {email}.', { email: target.email }) })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : t('No se pudo cambiar la contraseña') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SectionHead
        title={t('Usuarios')}
        description={t(
          'Altas, roles, accesos y restablecimiento de contraseñas del tenant. Un tenant conserva siempre al menos un administrador habilitado y nadie cambia su propio rol ni su estado.',
        )}
      />
      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>{t('Lista')}</h2>
            <span className="badge">{users.length}</span>
          </div>
          <div className="detail-list">
            {users.map((item) =>
              resetFor?.id === item.id ? (
                <div key={item.id} className="detail-row-edit">
                  <span>
                    {t('Contraseña de')} <strong className="mono">{item.email}</strong>
                  </span>
                  <strong>
                    <input
                      className="inline-input"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      autoFocus
                      placeholder={t('Nueva contraseña')}
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void resetPassword(item)
                        if (event.key === 'Escape') {
                          setResetFor(null)
                          setNewPassword('')
                        }
                      }}
                    />
                    <button
                      className="button primary small"
                      type="button"
                      disabled={busy || newPassword.length < 8}
                      onClick={() => void resetPassword(item)}
                    >
                      {busy ? t('Guardando…') : t('Guardar')}
                    </button>
                    <button
                      className="button ghost small"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setResetFor(null)
                        setNewPassword('')
                      }}
                    >
                      {t('Cancelar')}
                    </button>
                  </strong>
                </div>
              ) : (
                <div key={item.id}>
                  <span>
                    {item.display_name || item.email}
                    {item.display_name ? <small className="muted"> · {item.email}</small> : null}
                  </span>
                  <strong>
                    <span className={`badge ${item.disabled ? 'warning' : ''}`}>{roleLabel(item.role)}</span>
                    {item.id !== currentUserId ? (
                      <button
                        className="button ghost small"
                        style={{ marginLeft: 8 }}
                        disabled={busy}
                        onClick={() => {
                          setResetFor(item)
                          setNewPassword('')
                        }}
                      >
                        {t('Contraseña')}
                      </button>
                    ) : null}
                    <button
                      className="button ghost small"
                      style={{ marginLeft: 8 }}
                      disabled={busy}
                      onClick={() => void toggleDisabled(item)}
                    >
                      {item.disabled ? t('Habilitar') : t('Deshabilitar')}
                    </button>
                  </strong>
                </div>
              ),
            )}
            {users.length === 0 ? (
              <div>
                <span>{t('Sin usuarios')}</span>
                <strong>—</strong>
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Crear usuario')}</h2>
          </div>
          <form className="form-grid" onSubmit={createUser}>
            <label className="field">
              <span>{t('Usuario *')}</span>
              <input
                type="text"
                name="new-user"
                required
                value={form.email}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Contraseña *')}</span>
              <input
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Nombre')}</span>
              <input
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Rol *')}</span>
              <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
                {Object.entries(ROLE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>&nbsp;</span>
              <div className="setup-actions">
                <button className="button primary" type="submit" disabled={busy}>
                  {busy ? t('Guardando…') : t('Crear usuario')}
                </button>
              </div>
            </div>
          </form>
          <p className="hint">
            {t(
              'Roles: Super Admin y Admin de cliente administran; Operador NOC y Técnico editan; Viewer y Kiosco solo leen.',
            )}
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

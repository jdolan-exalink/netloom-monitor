import { useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import type {
  Device,
  VPNCheckReport,
  VPNKind,
  VPNService,
  VPNServiceInput,
} from '../../api/types'
import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'
import { ResultBox } from './common'
import { hostnameOf, kindLabel, providerOf, VPN_PROVIDERS } from './vpnProviders'

interface Props {
  devices: Device[]
  editingService: VPNService | null
  initialKind?: VPNKind
  onCancel: () => void
  onSaved: () => Promise<void>
}

interface FormState {
  name: string
  kind: VPNKind
  auth_mode: 'pat' | 'password' | 'oauth'
  base_url: string
  device_id: string
  verify_tls: boolean
  interval_seconds: number
  username: string
  password: string
  api_key: string
  api_secret: string
  token_url: string
  client_id: string
  client_secret: string
}

function initialState(editing: VPNService | null, initialKind?: VPNKind): FormState {
  if (editing) {
    const mode: FormState['auth_mode'] =
      editing.auth_mode === 'oauth'
        ? 'oauth'
        : editing.auth_mode === 'password'
          ? 'password'
          : 'pat'
    return {
      name: editing.name,
      kind: editing.kind,
      auth_mode: mode,
      base_url: editing.base_url,
      device_id: editing.device_id ?? '',
      verify_tls: editing.verify_tls,
      interval_seconds: editing.interval_seconds,
      // Secrets are write-only and stay encrypted in the vault.
      username: '',
      password: '',
      api_key: '',
      api_secret: '',
      token_url: '',
      client_id: '',
      client_secret: '',
    }
  }
  const kind = initialKind ?? 'netbird'
  const def = providerOf(kind)
  return {
    name: '',
    kind,
    auth_mode: 'pat',
    base_url: '',
    device_id: '',
    verify_tls: def.defaultVerifyTLS,
    interval_seconds: 60,
    username: '',
    password: '',
    api_key: '',
    api_secret: '',
    token_url: '',
    client_id: '',
    client_secret: '',
  }
}

function fail(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

/**
 * Simplified self-hosted VPN connection form: pick provider, enter URL +
 * admin credentials (or NetBird access token), follow the inline quick guide,
 * test and connect. All credentials are sealed with AES-256-GCM on the server.
 */
export function VpnForm({ devices, editingService, initialKind, onCancel, onSaved }: Props) {
  const t = useT()
  const [form, setForm] = useState<FormState>(() => initialState(editingService, initialKind))
  const [busy, setBusy] = useState<'check' | 'save' | null>(null)
  const [report, setReport] = useState<VPNCheckReport | null>(null)
  const [error, setError] = useState('')
  const [copiedCmd, setCopiedCmd] = useState(false)

  const def = providerOf(form.kind)
  const isNetBird = form.kind === 'netbird'
  const link = def.actionLink(form.base_url)
  const suggestedName = hostnameOf(form.base_url) || kindLabel(form.kind)

  // Editing keeps the stored encrypted secret unless the operator changes
  // NetBird's auth mode or has no stored secret yet.
  const modeChanged =
    editingService != null && isNetBird && editingService.auth_mode !== form.auth_mode
  const needsSecrets = !editingService || !editingService.has_credential || modeChanged

  const secretsFilled = isNetBird
    ? form.auth_mode === 'pat'
      ? Boolean(form.api_key.trim())
      : form.auth_mode === 'password'
        ? Boolean(form.username.trim() && form.password)
        : Boolean(form.token_url.trim() && form.client_id.trim() && form.client_secret)
    : Boolean(form.username.trim() && form.password)

  const secretsReady = !needsSecrets || secretsFilled
  const urlReady = Boolean(def.urlOptional) || Boolean(form.base_url.trim())
  const canCheck = urlReady && (secretsFilled || Boolean(editingService && !modeChanged))

  const netbirdModes: ('pat' | 'password' | 'oauth')[] =
    editingService?.auth_mode === 'oauth' || form.auth_mode === 'oauth'
      ? ['pat', 'password', 'oauth']
      : ['pat', 'password']

  const helpTitle =
    isNetBird && form.auth_mode === 'password'
      ? 'Conectar NetBird con usuario y contraseña'
      : def.helpTitle
  const helpSteps =
    isNetBird && form.auth_mode === 'password'
      ? [
          'Pegá la URL de tu servidor NetBird (ej. https://vpn.tuempresa.com).',
          'Ingresá tu email/usuario admin y contraseña: MonitorLoom detecta el servidor de login automáticamente.',
          'Si tu NetBird usa Dex o Zitadel con login solo por navegador, cambiá a la pestaña «Token de acceso» (toma 15 segundos).',
        ]
      : def.helpSteps
  const helpNote =
    isNetBird && form.auth_mode === 'password'
      ? 'Funciona en instalaciones con Keycloak o Authentik con Password Grant habilitado. En NetBird Community con Dex/Zitadel el Token de acceso funciona siempre.'
      : def.helpNote

  function selectKind(kind: VPNKind) {
    const nextDef = providerOf(kind)
    setForm((current) => ({
      ...current,
      kind,
      auth_mode: kind === 'netbird' ? current.auth_mode : 'pat',
      verify_tls: editingService ? current.verify_tls : nextDef.defaultVerifyTLS,
    }))
    setReport(null)
    setError('')
    setCopiedCmd(false)
  }

  function buildPayload(overrides?: Partial<FormState>): VPNServiceInput {
    const state = { ...form, ...overrides }
    const body: VPNServiceInput = {
      name: state.name.trim() || hostnameOf(state.base_url) || kindLabel(state.kind),
      kind: state.kind,
      base_url: state.base_url.trim(),
      device_id: state.device_id || undefined,
      verify_tls: state.verify_tls,
      interval_seconds: Number(state.interval_seconds) || 60,
      enabled: true,
    }
    if (editingService) body.service_id = editingService.id
    if (state.kind === 'netbird') {
      body.auth_mode = state.auth_mode
      if (state.api_key.trim()) body.api_key = state.api_key.trim()
      if (state.token_url.trim()) body.token_url = state.token_url.trim()
      if (state.client_id.trim()) body.client_id = state.client_id.trim()
      if (state.client_secret) body.client_secret = state.client_secret
      if (state.username.trim()) body.username = state.username.trim()
      if (state.password) body.password = state.password
    } else {
      if (state.username.trim()) body.username = state.username.trim()
      if (state.password) body.password = state.password
    }
    return body
  }

  function autofillName() {
    const host = hostnameOf(form.base_url)
    if (!host || form.name.trim()) return
    setForm((current) => ({ ...current, name: current.name.trim() || host }))
  }

  async function runCheck(overrides?: Partial<FormState>) {
    setBusy('check')
    setReport(null)
    setError('')
    try {
      setReport(await api.vpnCheck(buildPayload(overrides)))
    } catch (err) {
      setError(fail(err, t('No se pudo probar la conexión')))
    } finally {
      setBusy(null)
    }
  }

  async function retryAcceptingSelfSigned() {
    setForm((current) => ({ ...current, verify_tls: false }))
    await runCheck({ verify_tls: false })
  }

  async function copyCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command)
      setCopiedCmd(true)
      window.setTimeout(() => setCopiedCmd(false), 1800)
    } catch {
      // Clipboard API unavailable in non-HTTPS contexts; keep command selectable.
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy('save')
    setError('')
    try {
      if (editingService) {
        await api.updateVPNService(editingService.id, buildPayload())
      } else {
        await api.createVPNService(buildPayload())
      }
      await onSaved()
    } catch (err) {
      setError(fail(err, t('No se pudo guardar el servicio VPN')))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="stack">
      <section className="panel" data-section="vpns-form">
        <div className="panel-head">
          <button className="button ghost small" type="button" onClick={onCancel}>
            ← {t('Volver')}
          </button>
          <h2>{editingService ? t('Editar servicio VPN') : t('Conectar una VPN')}</h2>
        </div>

        <form className="vpn-form" onSubmit={submit}>
          {/* 1 · proveedor */}
          <div className="vpn-block">
            <strong className="vpn-block-title">{t('1 · Elegí el proveedor')}</strong>
            <div className="vpn-kind-grid">
              {VPN_PROVIDERS.map((option) => (
                <button
                  key={option.kind}
                  type="button"
                  disabled={Boolean(editingService && editingService.kind !== option.kind)}
                  className={`vpn-kind-card${form.kind === option.kind ? ' active' : ''}`}
                  onClick={() => selectKind(option.kind)}
                >
                  <Icon name="shield" size={17} />
                  <strong>{option.label}</strong>
                  <small>{t(option.blurb)}</small>
                </button>
              ))}
            </div>
          </div>

          {/* 2 · datos de conexión + ayuda rápida */}
          <div className="vpn-block">
            <strong className="vpn-block-title">{t('2 · Datos de conexión')}</strong>
            <div className="vpn-connect-layout">
              <div className="vpn-cred">
                <label className="field">
                  <span>{t(def.urlLabel)}</span>
                  <input
                    required={!def.urlOptional}
                    placeholder={def.urlPlaceholder}
                    value={form.base_url}
                    onChange={(event) => setForm({ ...form, base_url: event.target.value })}
                    onBlur={autofillName}
                  />
                </label>

                {isNetBird ? (
                  <>
                    <div className="vpn-auth-switch" role="tablist">
                      {netbirdModes.map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          role="tab"
                          aria-selected={form.auth_mode === mode}
                          className={form.auth_mode === mode ? 'active' : ''}
                          onClick={() => {
                            setForm({ ...form, auth_mode: mode })
                            setReport(null)
                            setError('')
                          }}
                        >
                          {mode === 'pat'
                            ? t('Token de acceso (recomendado)')
                            : mode === 'password'
                              ? t('Usuario y contraseña')
                              : t('OAuth2')}
                        </button>
                      ))}
                    </div>

                    {form.auth_mode === 'pat' ? (
                      <label className="field">
                        <span>{t('Token de NetBird *')}</span>
                        <input
                          type="password"
                          required={needsSecrets}
                          autoComplete="off"
                          placeholder={
                            editingService && !needsSecrets
                              ? t('Guardado cifrado · dejalo vacío para mantenerlo')
                              : 'nbp_…'
                          }
                          value={form.api_key}
                          onChange={(event) => setForm({ ...form, api_key: event.target.value })}
                        />
                        <small className="hint">
                          {t(
                            'Se crea en tu panel de NetBird: Team → Users → tu usuario → Access Tokens → Create Access Token.',
                          )}
                        </small>
                      </label>
                    ) : form.auth_mode === 'password' ? (
                      <>
                        <div className="vpn-cred-row">
                          <label className="field">
                            <span>{t(def.userLabel)}</span>
                            <input
                              required={needsSecrets}
                              autoComplete="username"
                              placeholder={
                                editingService && !needsSecrets
                                  ? t('Guardado · vacío para mantener')
                                  : def.userPlaceholder
                              }
                              value={form.username}
                              onChange={(event) =>
                                setForm({ ...form, username: event.target.value })
                              }
                            />
                          </label>
                          <label className="field">
                            <span>{t(def.passwordLabel)}</span>
                            <input
                              type="password"
                              required={needsSecrets}
                              autoComplete="current-password"
                              placeholder={
                                editingService && !needsSecrets
                                  ? t('Guardado · vacío para mantener')
                                  : '••••••••'
                              }
                              value={form.password}
                              onChange={(event) =>
                                setForm({ ...form, password: event.target.value })
                              }
                            />
                          </label>
                        </div>

                        <details className="vpn-advanced">
                          <summary>
                            {t('Si tu login está en otro servidor (Keycloak / Authentik)')}
                          </summary>
                          <div className="form-grid">
                            <label className="field">
                              <span>{t('URL del IdP (opcional)')}</span>
                              <input
                                placeholder="https://sso.tuempresa.com/realms/netbird"
                                value={form.token_url}
                                onChange={(event) =>
                                  setForm({ ...form, token_url: event.target.value })
                                }
                              />
                              <small className="hint">
                                {t('Si lo dejás vacío lo detectamos desde la URL de NetBird.')}
                              </small>
                            </label>
                            <label className="field">
                              <span>{t('Client ID (opcional)')}</span>
                              <input
                                autoComplete="off"
                                value={form.client_id}
                                onChange={(event) =>
                                  setForm({ ...form, client_id: event.target.value })
                                }
                              />
                            </label>
                          </div>
                        </details>
                      </>
                    ) : (
                      <>
                        <label className="field">
                          <span>{t('URL de tu IdP *')}</span>
                          <input
                            required={needsSecrets}
                            placeholder="https://sso.tuempresa.com/realms/netbird"
                            value={form.token_url}
                            onChange={(event) =>
                              setForm({ ...form, token_url: event.target.value })
                            }
                          />
                        </label>
                        <div className="vpn-cred-row">
                          <label className="field">
                            <span>{t('Client ID *')}</span>
                            <input
                              required={needsSecrets}
                              autoComplete="off"
                              value={form.client_id}
                              onChange={(event) =>
                                setForm({ ...form, client_id: event.target.value })
                              }
                            />
                          </label>
                          <label className="field">
                            <span>{t('Client secret *')}</span>
                            <input
                              type="password"
                              required={needsSecrets}
                              autoComplete="new-password"
                              value={form.client_secret}
                              onChange={(event) =>
                                setForm({ ...form, client_secret: event.target.value })
                              }
                            />
                          </label>
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <div className="vpn-cred-row">
                    <label className="field">
                      <span>{t(def.userLabel)}</span>
                      <input
                        required={needsSecrets}
                        autoComplete="username"
                        placeholder={
                          editingService && !needsSecrets
                            ? t('Guardado · vacío para mantener')
                            : def.userPlaceholder
                        }
                        value={form.username}
                        onChange={(event) => setForm({ ...form, username: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>{t(def.passwordLabel)}</span>
                      <input
                        type="password"
                        required={needsSecrets}
                        autoComplete="current-password"
                        placeholder={
                          editingService && !needsSecrets
                            ? t('Guardado · vacío para mantener')
                            : '••••••••'
                        }
                        value={form.password}
                        onChange={(event) => setForm({ ...form, password: event.target.value })}
                      />
                    </label>
                  </div>
                )}

                <label className="check-field vpn-tls-check">
                  <input
                    type="checkbox"
                    checked={!form.verify_tls}
                    onChange={(event) =>
                      setForm({ ...form, verify_tls: !event.target.checked })
                    }
                  />
                  {t('Aceptar certificado autofirmado (típico en servidores locales)')}
                </label>

                <p className="vpn-vault-note">
                  <Icon name="shield" size={14} />
                  <span>
                    {t(
                      'Las credenciales se guardan cifradas (AES-256-GCM) y solo se usan para monitoreo de lectura.',
                    )}
                  </span>
                </p>
              </div>

              {/* Ayuda rápida contextual del proveedor elegido */}
              <aside className="vpn-help-card" aria-label={t('Ayuda rápida')}>
                <div className="vpn-help-head">
                  <strong>{t(helpTitle)}</strong>
                </div>
                <ol className="vpn-help-steps">
                  {helpSteps.map((step) => (
                    <li key={step}>{t(step)}</li>
                  ))}
                </ol>
                {def.cliCommand ? (
                  <div className="vpn-help-cmd">
                    {def.cliLabel ? <small className="muted">{t(def.cliLabel)}</small> : null}
                    <div className="vpn-cmd-row">
                      <code>{def.cliCommand}</code>
                      <button
                        type="button"
                        className="button ghost tiny"
                        onClick={() => void copyCommand(def.cliCommand!)}
                      >
                        {copiedCmd ? t('Copiado') : t('Copiar')}
                      </button>
                    </div>
                  </div>
                ) : null}
                {helpNote ? <p className="hint">{t(helpNote)}</p> : null}
                {link ? (
                  <a
                    className="button ghost small vpn-help-link"
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t(link.label)} ↗
                  </a>
                ) : null}
              </aside>
            </div>
          </div>

          {/* Opciones avanzadas */}
          <details className="vpn-advanced">
            <summary>{t('Opciones avanzadas (nombre, intervalo, dispositivo)')}</summary>
            <div className="form-grid">
              <label className="field">
                <span>{t('Nombre')}</span>
                <input
                  placeholder={suggestedName}
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
                <small className="hint">{t('Vacío usa la URL que cargaste.')}</small>
              </label>
              <label className="field">
                <span>{t('Intervalo de sondeo (segundos)')}</span>
                <input
                  type="number"
                  min={15}
                  max={3600}
                  value={form.interval_seconds}
                  onChange={(event) =>
                    setForm({ ...form, interval_seconds: Number(event.target.value) })
                  }
                />
              </label>
              <label className="field">
                <span>{t('Dispositivo vinculado (opcional)')}</span>
                <select
                  value={form.device_id}
                  onChange={(event) => setForm({ ...form, device_id: event.target.value })}
                >
                  <option value="">{t('Sin vincular')}</option>
                  {devices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>

          {/* Acciones */}
          <div className="setup-actions">
            <button
              className="button primary"
              type="submit"
              disabled={Boolean(busy) || !secretsReady || !urlReady}
            >
              {busy === 'save'
                ? t('Guardando…')
                : editingService
                  ? t('Guardar cambios')
                  : t('Conectar')}
            </button>
            <button
              className="button ghost"
              type="button"
              disabled={Boolean(busy) || !canCheck}
              onClick={() => void runCheck()}
            >
              {busy === 'check' ? t('Probando…') : t('Probar conexión')}
            </button>
          </div>
          <p className="hint">
            {t(
              'La prueba es de solo lectura: nada cambia en el equipo ni se guarda hasta que conectás.',
            )}
          </p>
        </form>
      </section>

      {error ? <ResultBox kind="error" title={error} /> : null}
      {report ? (
        <ResultBox
          kind={report.ok ? 'ok' : 'error'}
          title={
            report.ok
              ? t('Conexión correcta: {n} usuarios, {o} en línea', {
                  n: report.total,
                  o: report.online,
                })
              : report.hint
                ? t(report.hint)
                : (report.error ?? t('No se pudo conectar'))
          }
        >
          {report.ok ? (
            <p className="hint">
              {report.has_traffic
                ? t('Este proveedor expone tráfico por usuario.')
                : t('Este proveedor no expone tráfico por usuario; se mostrará como n/d.')}
              {report.took_ms ? ` · ${report.took_ms} ms` : ''}
            </p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {report.hint && report.error ? (
                <p className="hint mono">{report.error}</p>
              ) : null}
              <div className="action-row">
                {report.error_code === 'tls_error' && form.verify_tls ? (
                  <button
                    type="button"
                    className="button ghost small"
                    disabled={Boolean(busy)}
                    onClick={() => void retryAcceptingSelfSigned()}
                  >
                    {t('Aceptar certificado autofirmado y reintentar')}
                  </button>
                ) : null}
                {isNetBird && form.auth_mode === 'password' && report.error_code === 'auth_error' ? (
                  <button
                    type="button"
                    className="button ghost small"
                    onClick={() => {
                      setForm((current) => ({ ...current, auth_mode: 'pat' }))
                      setReport(null)
                    }}
                  >
                    {t('Usar Token de acceso')}
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </ResultBox>
      ) : null}
    </div>
  )
}

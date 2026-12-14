import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../api/client'
import type {
  DudeImportResult,
  MikrotikApplyResult,
  MikrotikCheck,
  MikrotikCheckResult,
  SetupStatus,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { useT } from '../i18n'
import { tr } from '../i18n/registry'
import { nextSetupStep, SETUP_STEPS, type SetupStepId } from '../utils/setupSteps'

type PendingAction = 'admin' | 'check' | 'apply' | 'credential' | 'dude' | null

interface MikrotikForm {
  host: string
  port: string
  scheme: 'https' | 'http'
  verify_tls: boolean
  username: string
  password: string
}

interface DudeForm {
  ssh_host: string
  ssh_port: string
  ssh_user: string
  ssh_password: string
  remote_path: string
}

const MIKROTIK_DEFAULTS: MikrotikForm = {
  host: '',
  port: '443',
  scheme: 'https',
  verify_tls: false,
  username: '',
  password: '',
}

const DUDE_DEFAULTS: DudeForm = {
  ssh_host: '',
  ssh_port: '22',
  ssh_user: '',
  ssh_password: '',
  remote_path: '',
}

const EMPTY_STATUS: SetupStatus = {
  initialized: false,
  mikrotik_configured: false,
  opnsense_configured: false,
  device_count: 0,
  map_count: 0,
}

export function SetupPage() {
  const { user, canManage, applySession } = useAuth()
  const t = useT()

  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [loading, setLoading] = useState(true)
  const [step, setStep] = useState<SetupStepId>('admin')
  const [completed, setCompleted] = useState<SetupStepId[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState<PendingAction>(null)

  const [admin, setAdmin] = useState({
    tenant_name: '',
    site_name: '',
    email: '',
    password: '',
    display_name: '',
  })

  const [mik, setMik] = useState<MikrotikForm>(MIKROTIK_DEFAULTS)
  const [check, setCheck] = useState<MikrotikCheckResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [applied, setApplied] = useState<MikrotikApplyResult['applied'] | null>(null)
  const [credential, setCredential] = useState<{ id: string; name: string } | null>(null)
  const [savedMikrotik, setSavedMikrotik] = useState<import('../api/types').MikrotikSavedConfig | null>(null)
  const [reconfigure, setReconfigure] = useState(false)

  const [dude, setDude] = useState<DudeForm>(DUDE_DEFAULTS)
  const [dudeMode, setDudeMode] = useState<'upload' | 'ssh'>('upload')
  const [dudeFile, setDudeFile] = useState<File | null>(null)
  const [dudePreserveMaps, setDudePreserveMaps] = useState(true)
  const [dudePreview, setDudePreview] = useState<DudeImportResult | null>(null)
  const [dudeResult, setDudeResult] = useState<DudeImportResult | null>(null)

  const busy = pending !== null
  const current = status ?? EMPTY_STATUS
  const roleBlocked = Boolean(user) && !canManage

  const refreshStatus = useCallback(async (): Promise<SetupStatus | null> => {
    try {
      const fresh = await api.setupStatus()
      setStatus(fresh)
      setStatusError('')
      return fresh
    } catch {
      return null
    }
  }, [])

  const boot = useCallback(async () => {
    setLoading(true)
    try {
      const fresh = await api.setupStatus()
      setStatus(fresh)
      setStatusError('')
      setStep((currentStep) => (currentStep === 'admin' ? nextSetupStep(fresh, []) : currentStep))
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : tr('No se pudo consultar el estado de la instalación'),
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void boot()
  }, [boot])

  useEffect(() => {
    if (!user) return
    api
      .mikrotikConfig()
      .then((cfg) => {
        setSavedMikrotik(cfg)
        if (cfg.configured && cfg.host) {
          setMik((cur) => ({
            ...cur,
            host: cur.host || cfg.host || '',
            port: cfg.port ? String(cfg.port) : cur.port,
            scheme: cfg.scheme === 'http' ? 'http' : 'https',
            verify_tls: Boolean(cfg.verify_tls),
            username: cur.username || cfg.username || '',
          }))
        }
      })
      .catch(() => {})
  }, [user, status?.mikrotik_configured])

  useEffect(() => {
    if (step !== 'ready') return
    void refreshStatus()
  }, [step, refreshStatus])

  const markCompleted = useCallback((id: SetupStepId) => {
    setCompleted((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }, [])

  const stepIndex = SETUP_STEPS.findIndex((item) => item.id === step)
  const stepDef = SETUP_STEPS[stepIndex] ?? SETUP_STEPS[0]
  const nextDef = SETUP_STEPS[stepIndex + 1]

  function isDone(id: SetupStepId): boolean {
    if (completed.includes(id)) return true
    if (id === 'admin') return current.initialized
    if (id === 'mikrotik' || id === 'credential') return current.mikrotik_configured
    if (id === 'dude') return current.device_count > 0
    return false
  }

  function canVisit(id: SetupStepId): boolean {
    return id === 'admin' || Boolean(user)
  }

  function goTo(id: SetupStepId) {
    if (!canVisit(id)) return
    setError('')
    setConfirming(false)
    setStep(id)
  }

  const canGoNext = nextDef !== undefined && canVisit(nextDef.id) && !busy
  const navHint = user
    ? ''
    : current.initialized
      ? t('Iniciá sesión para reconfigurar la instalación.')
      : t('Creá el administrador para continuar.')

  function mikrotikBody(): MikrotikCheck {
    return {
      host: mik.host.trim(),
      port: Number(mik.port) || 443,
      scheme: mik.scheme,
      mode: 'rest',
      verify_tls: mik.verify_tls,
      username: mik.username,
      password: mik.password,
    }
  }

  async function submitAdmin(event: FormEvent) {
    event.preventDefault()
    setPending('admin')
    setError('')
    try {
      const response = await api.setupAdmin({
        tenant_name: admin.tenant_name.trim(),
        site_name: admin.site_name.trim(),
        email: admin.email.trim(),
        password: admin.password,
        ...(admin.display_name.trim() ? { display_name: admin.display_name.trim() } : {}),
      })
      applySession(response.token, {
        user: response.user,
        tenant: response.tenant,
        sites: response.sites,
      })
      const optimistic: SetupStatus = { ...current, initialized: true }
      setStatus(optimistic)
      markCompleted('admin')
      setStep(nextSetupStep(optimistic, ['admin']))
      void refreshStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el administrador'))
      if (err instanceof ApiError && err.code === 'already_initialized') void refreshStatus()
    } finally {
      setPending(null)
    }
  }

  async function runCheck(event: FormEvent) {
    event.preventDefault()
    setPending('check')
    setError('')
    setApplied(null)
    setConfirming(false)
    try {
      const result = await api.mikrotikCheck(mikrotikBody())
      setCheck(result)
      setReconfigure(true)
      if (result.reachable && (result.proposed_changes ?? []).length === 0) markCompleted('mikrotik')
    } catch (err) {
      setCheck(null)
      setError(err instanceof Error ? err.message : t('No se pudo verificar la conexión con MikroTik'))
    } finally {
      setPending(null)
    }
  }

  async function applyRules() {
    setPending('apply')
    setError('')
    try {
      const result = await api.mikrotikApply({ ...mikrotikBody(), confirm: true })
      setApplied(result.applied)
      setConfirming(false)
      setReconfigure(true)
      markCompleted('mikrotik')
      void refreshStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron aplicar las reglas en MikroTik'))
    } finally {
      setPending(null)
    }
  }

  async function saveCredential(event: FormEvent) {
    event.preventDefault()
    setPending('credential')
    setError('')
    try {
      const result = await api.mikrotikCredential(mikrotikBody())
      setCredential(result)
      setReconfigure(true)
      markCompleted('credential')
      void refreshStatus()
    } catch (err) {
      setCredential(null)
      setError(err instanceof Error ? err.message : t('No se pudo guardar la credencial de monitoreo'))
    } finally {
      setPending(null)
    }
  }

  async function importDude(event: FormEvent, dryRun = false) {
    event.preventDefault()
    setPending('dude')
    setError('')
    try {
      const result = await api.setupDude({
        ssh_host: dude.ssh_host.trim(),
        ssh_port: Number(dude.ssh_port) || 22,
        ssh_user: dude.ssh_user,
        ssh_password: dude.ssh_password,
        preserve_map_names: dudePreserveMaps,
        dry_run: dryRun,
        ...(dude.remote_path.trim() ? { remote_path: dude.remote_path.trim() } : {}),
      })
      if (dryRun) {
        setDudePreview(result)
      } else {
        setDudePreview(null)
        setDudeResult(result)
        markCompleted('dude')
        void refreshStatus()
      }
    } catch (err) {
      if (!dryRun) setDudeResult(null)
      setError(err instanceof Error ? err.message : t('No se pudo importar desde The Dude'))
    } finally {
      setPending(null)
    }
  }

  async function uploadDude(dryRun: boolean) {
    if (!dudeFile) {
      setError(t('Seleccioná un archivo dude.db o export.dude primero'))
      return
    }
    setPending('dude')
    setError('')
    try {
      const result = await api.setupDudeUpload(dudeFile, {
        dry_run: dryRun,
        preserve_map_names: dudePreserveMaps,
      })
      if (dryRun) {
        setDudePreview(result)
      } else {
        setDudePreview(null)
        setDudeResult(result)
        markCompleted('dude')
        void refreshStatus()
      }
    } catch (err) {
      if (!dryRun) setDudeResult(null)
      setError(err instanceof Error ? err.message : t('No se pudo importar el archivo de The Dude'))
    } finally {
      setPending(null)
    }
  }

  function mikrotikFormFields() {
    return (
      <>
        <label className="field">
          <span>{t('Host *')}</span>
          <input
            required
            value={mik.host}
            placeholder="192.0.2.1"
            onChange={(event) => setMik({ ...mik, host: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Puerto *')}</span>
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={mik.port}
            onChange={(event) => setMik({ ...mik, port: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Esquema *')}</span>
          <select
            value={mik.scheme}
            onChange={(event) => setMik({ ...mik, scheme: event.target.value as 'https' | 'http' })}
          >
            <option value="https">https</option>
            <option value="http">http</option>
          </select>
        </label>
        <label className="field">
          <span>{t('Modo')}</span>
          <input value="REST (RouterOS 7)" disabled />
        </label>
        <label className="field">
          <span>{t('Usuario *')}</span>
          <input
            required
            autoComplete="off"
            value={mik.username}
            onChange={(event) => setMik({ ...mik, username: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Contraseña *')}</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            value={mik.password}
            onChange={(event) => setMik({ ...mik, password: event.target.value })}
          />
        </label>
        <div className="field">
          <span>{t('Certificado')}</span>
          <label className="check-field">
            <input
              type="checkbox"
              checked={mik.verify_tls}
              onChange={(event) => setMik({ ...mik, verify_tls: event.target.checked })}
            />
            {t('Verificar TLS (certificado confiable)')}
          </label>
          <p className="hint">
            {t(
              'Por defecto desmarcado: acepta certificados autofirmados, como en un laboratorio. Si el RouterOS presenta un certificado de una CA real, marcá la casilla.',
            )}
          </p>
        </div>
      </>
    )
  }

  function sessionNote(what: string) {
    return (
      <>
        <div className="panel-note">
          <Icon name="alert" size={16} />
          <span>{t('Para {what} necesitás iniciar sesión con un rol de administrador.', { what })}</span>
        </div>
        <div className="setup-actions">
          <Link className="button primary" to="/login">{t('Iniciar sesión')}</Link>
        </div>
      </>
    )
  }

  function roleNote(what: string) {
    return (
      <div className="form-error">
        {t('Tu rol no alcanza para {what}: hace falta un rol de administrador (tenant_admin o super_admin).', {
          what,
        })}
      </div>
    )
  }

  function savedPanel() {
    return (
      <>
        <ul className="check-list">
          <li className="done">
            <Icon name="check" size={15} />{' '}
            {savedMikrotik?.configured && savedMikrotik.host
              ? t('MikroTik integrado en {scheme}://{host}:{port} (usuario: {user})', {
                  scheme: savedMikrotik.scheme || 'https',
                  host: savedMikrotik.host,
                  port: savedMikrotik.port || 443,
                  user: savedMikrotik.username || '—',
                })
              : t('MikroTik ya está configurado y la credencial quedó guardada')}
          </li>
        </ul>
        <p className="hint">
          {t('Este paso queda salteado hasta que pidas reconfigurar. Las acciones del asistente son idempotentes.')}
        </p>
        <div className="setup-actions">
          <button className="button ghost" type="button" onClick={() => setReconfigure(true)}>
            {t('Reconfigurar')}
          </button>
        </div>
      </>
    )
  }

  function renderAdmin(): ReactNode {
    if (current.initialized) {
      return (
        <div className="setup-body">
          <ul className="check-list">
            <li className="done">
              <Icon name="check" size={15} /> {t('La instalación ya está inicializada')}
            </li>
          </ul>
          <p className="hint">
            {t(
              'El tenant, el sitio inicial y el usuario administrador ya existen. Podés continuar con MikroTik, The Dude o volver al panel.',
            )}
          </p>
          {!user ? (
            <div className="setup-actions">
              <Link className="button primary" to="/login">{t('Iniciar sesión')}</Link>
            </div>
          ) : null}
        </div>
      )
    }

    return (
      <>
        <form className="form-grid" onSubmit={submitAdmin}>
          <label className="field">
            <span>{t('Nombre del tenant *')}</span>
            <input
              required
              maxLength={120}
              placeholder={t('Mi ISP')}
              value={admin.tenant_name}
              onChange={(event) => setAdmin({ ...admin, tenant_name: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Sitio inicial *')}</span>
            <input
              required
              maxLength={120}
              placeholder={t('Central')}
              value={admin.site_name}
              onChange={(event) => setAdmin({ ...admin, site_name: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Email del administrador *')}</span>
            <input
              type="email"
              required
              autoComplete="username"
              value={admin.email}
              onChange={(event) => setAdmin({ ...admin, email: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Contraseña *')}</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={admin.password}
              onChange={(event) => setAdmin({ ...admin, password: event.target.value })}
            />
          </label>
          <label className="field">
            <span>{t('Nombre a mostrar (opcional)')}</span>
            <input
              maxLength={120}
              value={admin.display_name}
              onChange={(event) => setAdmin({ ...admin, display_name: event.target.value })}
            />
          </label>
          <div className="field">
            <span>&nbsp;</span>
            <button className="button primary" type="submit" disabled={busy}>
              {pending === 'admin' ? t('Creando…') : t('Crear administrador')}
            </button>
          </div>
        </form>
        <p className="hint">
          {t(
            'Este paso crea el tenant, el sitio inicial y el primer usuario con rol Super Admin, y deja la sesión iniciada. La contraseña mínima es de 8 caracteres.',
          )}
        </p>
      </>
    )
  }

  function renderMikrotik(): ReactNode {
    if (!user) return sessionNote(t('verificar la conexión con tu MikroTik'))
    if (current.mikrotik_configured && !reconfigure) return savedPanel()

    return (
      <>
        {roleBlocked ? roleNote(t('configurar MikroTik')) : null}
        <form className="form-grid" onSubmit={runCheck}>
          {mikrotikFormFields()}
          <div className="field">
            <span>&nbsp;</span>
            <div className="setup-actions">
              <button className="button primary" type="submit" disabled={busy || roleBlocked}>
                {pending === 'check' ? t('Verificando…') : t('Verificar conexión')}
              </button>
            </div>
          </div>
        </form>

        {check ? (
          <div className="setup-body">
            <div className="detail-list">
              <div>
                <span>{t('Estado')}</span>
                <strong>{check.reachable ? t('Alcanzable') : t('No alcanzable')}</strong>
              </div>
              {check.version ? (
                <div>
                  <span>RouterOS</span>
                  <strong className="mono">{check.version}</strong>
                </div>
              ) : null}
            </div>

            {check.error ? <div className="form-error">{check.error}</div> : null}

            {(check.checks ?? []).length > 0 ? (
              <ul className="setup-checks">
                {(check.checks ?? []).map((item) => (
                  <li key={item.id} className={`setup-check ${item.ok ? 'ok' : 'fail'}`}>
                    <Icon name={item.ok ? 'check' : 'close'} size={16} />
                    <div>
                      <div className="setup-check-head">
                        <strong>{item.label}</strong>
                        <span className={`badge ${item.ok ? '' : 'warning'}`}>
                          {item.ok ? t('OK') : item.fixable ? t('Corregible') : t('Revisar')}
                        </span>
                      </div>
                      {item.detail ? <p className="hint">{item.detail}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            {(check.proposed_changes ?? []).length > 0 ? (
              <div>
                <p className="section-title">{t('Se aplicará')}</p>
                <ul className="bullet-list">
                  {(check.proposed_changes ?? []).map((change) => (
                    <li key={change.id}>{change.description}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {(check.proposed_changes ?? []).length > 0 ? (
              confirming ? (
                <div className="setup-confirm">
                  <p>
                    {t(
                      'Esto escribirá reglas en tu MikroTik (solo logging/detección, nunca bloqueos). ¿Continuar?',
                    )}
                  </p>
                  <div className="setup-confirm-actions">
                    <button
                      className="button primary"
                      type="button"
                      disabled={busy || roleBlocked}
                      onClick={() => void applyRules()}
                    >
                      {t('Sí, aplicar')}
                    </button>
                    <button
                      className="button ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirming(false)}
                    >
                      {t('No')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="setup-actions">
                  <button
                    className="button primary"
                    type="button"
                    disabled={busy || roleBlocked}
                    onClick={() => setConfirming(true)}
                  >
                    {t('Aplicar reglas')}
                  </button>
                </div>
              )
            ) : null}

            {applied ? (
              <div>
                <p className="section-title">{t('Registro de aplicación')}</p>
                <ul className="setup-log">
                  {applied.length === 0 ? (
                    <li>
                      <Icon name="check" size={14} /> {t('Sin cambios pendientes: el equipo ya estaba al día.')}
                    </li>
                  ) : null}
                  {applied.map((change) => (
                    <li key={change.id}>
                      <Icon name="check" size={14} />
                      <span>
                        <strong className="mono">{change.id}</strong> — {change.description}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        <p className="hint">
          {t(
            'La verificación solo lee estado y propone reglas de logging y detección; nunca escribe bloqueos.',
          )}
        </p>
      </>
    )
  }

  function renderCredential(): ReactNode {
    if (!user) return sessionNote(t('guardar la credencial de monitoreo'))
    if (current.mikrotik_configured && !reconfigure) return savedPanel()

    return (
      <>
        {roleBlocked ? roleNote(t('guardar la credencial de monitoreo')) : null}
        <p className="hint">
          {t(
            'Usá los mismos datos de conexión del paso anterior. La credencial se cifra con AES-256-GCM y la API nunca vuelve a devolver el secreto.',
          )}
        </p>
        <form className="form-grid" onSubmit={saveCredential}>
          {mikrotikFormFields()}
          <div className="field">
            <span>&nbsp;</span>
            <div className="setup-actions">
              <button className="button primary" type="submit" disabled={busy || roleBlocked}>
                {pending === 'credential' ? t('Guardando…') : t('Guardar credencial')}
              </button>
            </div>
          </div>
        </form>

        {credential ? (
          <ul className="check-list">
            <li className="done">
              <Icon name="check" size={15} /> {t('Credencial guardada:')} <strong>{credential.name}</strong>{' '}
              <span className="mono muted">({credential.id})</span>
            </li>
          </ul>
        ) : null}
      </>
    )
  }

  function renderDude(): ReactNode {
    if (!user) return sessionNote(t('importar el inventario de The Dude'))

    return (
      <>
        {roleBlocked ? roleNote(t('importar desde The Dude')) : null}
        <p className="hint">
          {t(
            'Importá equipos (con MAC/DNS), nubes (Internet/VPNs), el 100% de los enlaces con velocidades reales, mapas/submapas y servicios monitoreados. Reimportar es idempotente.',
          )}
        </p>

        <div className="segmented" role="group" aria-label={t('Método de importación')}>
          <button
            type="button"
            className={dudeMode === 'upload' ? 'active' : ''}
            onClick={() => {
              setDudeMode('upload')
              setError('')
            }}
          >
            {t('Subir archivo (dude.db / export.dude)')}
          </button>
          <button
            type="button"
            className={dudeMode === 'ssh' ? 'active' : ''}
            onClick={() => {
              setDudeMode('ssh')
              setError('')
            }}
          >
            {t('Descargar por SSH / SCP')}
          </button>
        </div>

        <label className="check-field" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={dudePreserveMaps}
            onChange={(e) => setDudePreserveMaps(e.target.checked)}
          />
          {t('Preservar nombres originales y múltiples mapas de The Dude')}
        </label>

        {dudeMode === 'upload' ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <label className="field">
              <span>{t('Archivo de The Dude (dude.db o export.dude comprimido)')}</span>
              <input
                type="file"
                accept=".db,.dude,.gz,.tgz,.tar,.zip,.sqlite,.sqlite3"
                disabled={busy || roleBlocked}
                onChange={(e) => {
                  setDudeFile(e.target.files?.[0] ?? null)
                  setDudePreview(null)
                  setDudeResult(null)
                }}
              />
            </label>
            <div className="setup-actions">
              <button
                className="button ghost"
                type="button"
                disabled={busy || roleBlocked || !dudeFile}
                onClick={() => void uploadDude(true)}
              >
                {pending === 'dude' ? t('Analizando…') : t('Vista previa (Dry-Run)')}
              </button>
              <button
                className="button primary"
                type="button"
                disabled={busy || roleBlocked || !dudeFile}
                onClick={() => void uploadDude(false)}
              >
                {pending === 'dude' ? t('Importando…') : t('Importar inventario y mapa')}
              </button>
            </div>
          </div>
        ) : (
          <form className="form-grid" style={{ marginTop: 12 }} onSubmit={(e) => void importDude(e, false)}>
            <label className="field">
              <span>{t('SSH Host *')}</span>
              <input
                required
                placeholder="192.0.2.10"
                value={dude.ssh_host}
                onChange={(event) => setDude({ ...dude, ssh_host: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Puerto SSH *')}</span>
              <input
                type="number"
                min={1}
                max={65535}
                required
                value={dude.ssh_port}
                onChange={(event) => setDude({ ...dude, ssh_port: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Usuario SSH *')}</span>
              <input
                required
                autoComplete="off"
                value={dude.ssh_user}
                onChange={(event) => setDude({ ...dude, ssh_user: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Contraseña SSH *')}</span>
              <input
                type="password"
                required
                autoComplete="new-password"
                value={dude.ssh_password}
                onChange={(event) => setDude({ ...dude, ssh_password: event.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Ruta del dude.db (opcional)')}</span>
              <input
                placeholder={t('automática')}
                value={dude.remote_path}
                onChange={(event) => setDude({ ...dude, remote_path: event.target.value })}
              />
            </label>
            <div className="field">
              <span>&nbsp;</span>
              <div className="setup-actions">
                <button
                  className="button ghost"
                  type="button"
                  disabled={busy || roleBlocked || !dude.ssh_host || !dude.ssh_user || !dude.ssh_password}
                  onClick={(e) => void importDude(e as unknown as FormEvent, true)}
                >
                  {t('Vista previa')}
                </button>
                <button className="button primary" type="submit" disabled={busy || roleBlocked}>
                  {pending === 'dude' ? t('Importando…') : t('Importar inventario y mapa')}
                </button>
              </div>
            </div>
          </form>
        )}

        {dudePreview ? (
          <div className="setup-result" style={{ marginTop: 12 }}>
            <div className="setup-result-head">
              <Icon name="alert" size={16} />
              <strong>{t('Vista previa (sin cambios aplicados todavía)')}</strong>
            </div>
            <p>
              {t('{devices} equipos · {networks} redes/nubes · {portals} portales · {links} enlaces · {monitors} monitores de servicio', {
                devices: dudePreview.imported.devices,
                networks: dudePreview.imported.networks ?? 0,
                portals: dudePreview.imported.portals ?? 0,
                links: dudePreview.imported.links,
                monitors: dudePreview.imported.monitors ?? 0,
              })}
            </p>
            {dudePreview.imported.map_names && dudePreview.imported.map_names.length > 0 ? (
              <p className="hint">
                {t('Mapas ({n})', { n: dudePreview.imported.map_names.length })}:{' '}
                {dudePreview.imported.map_names.slice(0, 8).join(', ')}
                {dudePreview.imported.map_names.length > 8
                  ? ` … (+${dudePreview.imported.map_names.length - 8} más)`
                  : ''}
              </p>
            ) : null}
            {dudePreview.imported.warnings && dudePreview.imported.warnings.length > 0 ? (
              <ul className="bullet-list">
                {dudePreview.imported.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            ) : null}
          </div>
        ) : null}

        {dudeResult ? (
          <div className="setup-result" style={{ marginTop: 12 }}>
            <div className="setup-result-head">
              <Icon name="check" size={16} />
              <strong>{t('Inventario importado')}</strong>
            </div>
            <p>
              {dudeResult.imported.map_names && dudeResult.imported.map_names.length > 1
                ? t('{devices} equipos · {networks} redes · {portals} portales · {links} enlaces · {monitors} monitores → {maps} mapas (raíz: "{map_name}")', {
                    devices: dudeResult.imported.devices,
                    networks: dudeResult.imported.networks ?? 0,
                    portals: dudeResult.imported.portals ?? 0,
                    links: dudeResult.imported.links,
                    monitors: dudeResult.imported.monitors ?? 0,
                    maps: dudeResult.imported.map_names.length,
                    map_name: dudeResult.imported.map_name,
                  })
                : t('{devices} equipos · {networks} redes/nubes · {links} enlaces · {monitors} monitores → mapa "{map_name}"', {
                    devices: dudeResult.imported.devices,
                    networks: dudeResult.imported.networks ?? 0,
                    links: dudeResult.imported.links,
                    monitors: dudeResult.imported.monitors ?? 0,
                    map_name: dudeResult.imported.map_name,
                  })}
            </p>
            <p className="hint mono">{dudeResult.source_path}</p>
            {dudeResult.imported.map_id ? (
              <div className="setup-actions" style={{ marginTop: 8 }}>
                <Link className="button primary small" to={`/maps/${dudeResult.imported.map_id}`}>
                  {t('Abrir mapa importado')}
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}
      </>
    )
  }

  function renderReady(): ReactNode {
    const items: Array<{ id: SetupStepId; label: string }> = [
      { id: 'admin', label: t('Administrador y tenant creados') },
      { id: 'mikrotik', label: t('Reglas de monitoreo en MikroTik') },
      { id: 'credential', label: t('Credencial de monitoreo guardada') },
      { id: 'dude', label: t('Inventario importado de The Dude') },
    ]

    return (
      <>
        <div className="detail-list">
          <div>
            <span>{t('Inicialización')}</span>
            <strong>{current.initialized ? t('Completada') : t('Pendiente')}</strong>
          </div>
          <div>
            <span>MikroTik</span>
            <strong>{current.mikrotik_configured ? t('Configurado') : t('Pendiente')}</strong>
          </div>
          <div>
            <span>{t('Dispositivos')}</span>
            <strong>{current.device_count}</strong>
          </div>
          <div>
            <span>{t('Mapas')}</span>
            <strong>{current.map_count}</strong>
          </div>
        </div>

        <ul className="check-list">
          {items.map((item) => (
            <li key={item.id} className={isDone(item.id) ? 'done' : ''}>
              <Icon name={isDone(item.id) ? 'check' : 'close'} size={15} />
              {item.label}
            </li>
          ))}
        </ul>

        <p className="hint">
          {t(
            'Cualquier paso se puede rehacer desde este asistente; todas las acciones son idempotentes.',
          )}
        </p>

        <div className="setup-actions">
          <Link className="button primary" to="/maps">{t('Ir a Mapas')}</Link>
          <Link className="button ghost" to="/devices">{t('Ir a Dispositivos')}</Link>
          {!user ? <Link className="button ghost" to="/login">{t('Iniciar sesión')}</Link> : null}
        </div>
      </>
    )
  }

  function renderStep(): ReactNode {
    switch (step) {
      case 'admin':
        return renderAdmin()
      case 'mikrotik':
        return renderMikrotik()
      case 'credential':
        return renderCredential()
      case 'dude':
        return renderDude()
      case 'ready':
        return renderReady()
    }
  }

  if (loading) {
    return (
      <div className="boot-splash">
        <div className="brand-mark"><span /><span /><span /></div>
        <span>NetLoom Monitor</span>
      </div>
    )
  }

  if (statusError && !status) {
    return (
      <div className="setup-page">
        <div className="setup-shell">
          <div className="setup-brand">
            <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
            <div>
              <strong>NetLoom Monitor</strong>
              <small>{t('Primer arranque')}</small>
            </div>
          </div>
          <div className="form-error">{statusError}</div>
          <div className="setup-actions">
            <button className="button primary" type="button" onClick={() => void boot()}>
              {t('Reintentar')}
            </button>
            <Link className="button ghost" to="/login">{t('Ir a inicio de sesión')}</Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="setup-page">
      <div className="setup-shell">
        <div className="setup-brand">
          <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
          <div>
            <strong>NetLoom Monitor</strong>
            <small>{t('Primer arranque')}</small>
          </div>
        </div>

        <PageHeader
          title={t('Configuración inicial')}
          subtitle={t(
            'Creá el administrador, conectá MikroTik, guardá la credencial e importá The Dude. Los pasos que el estado ya indica como satisfechos se pueden saltear.',
          )}
          actions={
            user ? (
              <Link className="button ghost" to="/">{t('Ir al dashboard')}</Link>
            ) : current.initialized ? (
              <Link className="button ghost" to="/login">{t('Iniciar sesión')}</Link>
            ) : null
          }
        />

        <ol className="setup-steps">
          {SETUP_STEPS.map((item, index) => {
            const done = isDone(item.id)
            const active = item.id === step
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`setup-step ${active ? 'active' : ''} ${done ? 'done' : ''}`}
                  disabled={!canVisit(item.id) || busy}
                  aria-current={active ? 'step' : undefined}
                  onClick={() => goTo(item.id)}
                >
                  <span className="step-index">
                    {done ? <Icon name="check" size={13} /> : index + 1}
                  </span>
                  <span className="setup-step-text">
                    <strong>{t(item.title)}</strong>
                    <small>{t(item.subtitle)}</small>
                  </span>
                </button>
              </li>
            )
          })}
        </ol>

        <section className="panel">
          <div className="panel-head">
            <h2>{t(stepDef.title)}</h2>
            <span className="badge">{stepIndex + 1} / {SETUP_STEPS.length}</span>
          </div>
          <div className="setup-body">
            {renderStep()}
            {statusError ? <div className="form-error">{statusError}</div> : null}
            {error ? <div className="form-error">{error}</div> : null}
          </div>
        </section>

        <div className="setup-nav">
          <button
            className="button ghost"
            type="button"
            disabled={busy || stepIndex <= 0}
            onClick={() => {
              const prev = SETUP_STEPS[stepIndex - 1]
              if (prev) goTo(prev.id)
            }}
          >
            {t('Atrás')}
          </button>
          <div className="setup-nav-right">
            {step !== 'ready' ? (
              <button
                className="button primary"
                type="button"
                disabled={!canGoNext}
                onClick={() => {
                  if (nextDef) goTo(nextDef.id)
                }}
              >
                {t('Siguiente')}
              </button>
            ) : null}
          </div>
        </div>
        {navHint && !canGoNext && !busy && step !== 'ready' ? (
          <p className="hint">{navHint}</p>
        ) : null}
      </div>
    </div>
  )
}

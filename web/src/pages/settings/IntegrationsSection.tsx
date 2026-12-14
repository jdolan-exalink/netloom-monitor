import { useState, type FormEvent, type ReactNode } from 'react'
import { api } from '../../api/client'
import type {
  Device,
  DudeImportResult,
  MikrotikApplyResult,
  MikrotikCheckResult,
  OpnsenseReport,
  SetupStatus,
  TunnelsResponse,
} from '../../api/types'
import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'
import { relativeTime } from '../../utils/format'
import { ResultBox, SectionHead, StatusChip } from './common'

interface Props {
  status: SetupStatus | null
  devices: Device[]
  tunnels?: TunnelsResponse | null
  reload: () => Promise<void>
}

type Busy = 'check' | 'apply' | 'credential' | 'import' | null

function fail(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback
}

function CardHead({
  icon,
  title,
  description,
  chip,
}: {
  icon: string
  title: string
  description: string
  chip: ReactNode
}) {
  return (
    <div className="integration-head">
      <div className="integration-title">
        <Icon name={icon} size={18} />
        <div>
          <h3>{title}</h3>
          <p>{description}</p>
        </div>
      </div>
      {chip}
    </div>
  )
}

/* ------------------------------------------------------------------ MikroTik */

function MikrotikCard({ configured, reload }: { configured: boolean; reload: () => Promise<void> }) {
  const t = useT()
  const [form, setForm] = useState({
    host: '',
    port: '443',
    scheme: 'https',
    verify_tls: false,
    username: '',
    password: '',
  })
  const [busy, setBusy] = useState<Busy>(null)
  const [report, setReport] = useState<MikrotikCheckResult | null>(null)
  const [applied, setApplied] = useState<MikrotikApplyResult['applied'] | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState('')

  const ready = Boolean(form.host.trim() && form.username && form.password)

  function body() {
    return {
      host: form.host.trim(),
      port: Number(form.port) || 443,
      scheme: form.scheme as 'https' | 'http',
      mode: 'rest' as const,
      verify_tls: form.verify_tls,
      username: form.username,
      password: form.password,
    }
  }

  async function runCheck(event: FormEvent) {
    event.preventDefault()
    setBusy('check')
    setError('')
    setApplied(null)
    setSaved(null)
    try {
      setReport(await api.mikrotikCheck(body()))
    } catch (err) {
      setReport(null)
      setError(fail(err, t('No se pudo verificar la conexión con MikroTik')))
    } finally {
      setBusy(null)
    }
  }

  async function applyRules() {
    setBusy('apply')
    setError('')
    try {
      const result = await api.mikrotikApply({ ...body(), confirm: true })
      setApplied(result.applied ?? [])
      const refreshed = await api.mikrotikCheck(body()).catch(() => null)
      if (refreshed) setReport(refreshed)
      await reload()
    } catch (err) {
      setError(fail(err, t('No se pudieron aplicar las reglas en MikroTik')))
    } finally {
      setBusy(null)
    }
  }

  async function saveCredential() {
    setBusy('credential')
    setError('')
    try {
      const credential = await api.mikrotikCredential(body())
      setSaved(credential.name)
      setForm((current) => ({ ...current, password: '' }))
      await reload()
    } catch (err) {
      setError(fail(err, t('No se pudo guardar la credencial de monitoreo')))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel integration-card">
      <CardHead
        icon="wifi"
        title="MikroTik (RouterOS 7)"
        description={t(
          'Auditoría de solo lectura, reglas de logging/detección y credencial sellada para el agente y el worker.',
        )}
        chip={
          <StatusChip
            state={configured ? 'ok' : 'pending'}
            label={configured ? t('Configurado') : t('Sin configurar')}
          />
        }
      />

      <form className="form-grid" onSubmit={runCheck}>
        <label className="field">
          <span>{t('Host *')}</span>
          <input
            required
            placeholder="192.0.2.1"
            value={form.host}
            onChange={(event) => setForm({ ...form, host: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Puerto *')}</span>
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={form.port}
            onChange={(event) => setForm({ ...form, port: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Esquema *')}</span>
          <select
            value={form.scheme}
            onChange={(event) => setForm({ ...form, scheme: event.target.value as 'https' | 'http' })}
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
            value={form.username}
            onChange={(event) => setForm({ ...form, username: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Contraseña *')}</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            value={form.password}
            onChange={(event) => setForm({ ...form, password: event.target.value })}
          />
        </label>
        <div className="field">
          <span>{t('Certificado')}</span>
          <label className="check-field">
            <input
              type="checkbox"
              checked={form.verify_tls}
              onChange={(event) => setForm({ ...form, verify_tls: event.target.checked })}
            />
            {t('Verificar TLS (certificado confiable)')}
          </label>
          <p className="hint">{t('Sin marcar se aceptan certificados autofirmados, como en un laboratorio.')}</p>
        </div>
        <div className="field">
          <span>&nbsp;</span>
          <div className="setup-actions">
            <button className="button primary" type="submit" disabled={Boolean(busy) || !ready}>
              {busy === 'check' ? t('Verificando…') : t('1. Verificar conexión')}
            </button>
            <button
              className={`button ${report?.reachable ? 'primary' : 'ghost'}`}
              type="button"
              disabled={Boolean(busy) || !ready}
              onClick={() => void saveCredential()}
            >
              {busy === 'credential' ? t('Guardando…') : t('2. Guardar credencial')}
            </button>
            <button
              className="button ghost"
              type="button"
              disabled={Boolean(busy) || !ready || !report?.reachable}
              onClick={() => void applyRules()}
              title={t('Opcional: crea regla PSD de detección de escaneos y sube buffer de logs (requiere permiso write en RouterOS)')}
            >
              {busy === 'apply' ? t('Aplicando…') : t('3. Aplicar reglas (opcional)')}
            </button>
          </div>
        </div>
      </form>

      {error ? <ResultBox kind="error" title={error} /> : null}

      {report ? (
        <div className="setup-body">
          <div className="detail-list">
            <div>
              <span>{t('Estado')}</span>
              <strong>{report.reachable ? t('Alcanzable') : t('No alcanzable')}</strong>
            </div>
            {report.version ? (
              <div>
                <span>RouterOS</span>
                <strong className="mono">{report.version}</strong>
              </div>
            ) : null}
          </div>
          {report.error ? <ResultBox kind="error" title={report.error} /> : null}
          {(report.checks ?? []).length > 0 ? (
            <ul className="setup-checks">
              {(report.checks ?? []).map((item) => (
                <li key={item.id} className={`setup-check ${item.ok ? 'ok' : 'fail'}`}>
                  <Icon name={item.ok ? 'check' : 'close'} size={16} />
                  <div>
                    <div className="setup-check-head">
                      <strong>{item.label}</strong>
                      <span className={`badge ${item.ok ? '' : 'warning'}`}>
                        {item.ok ? 'OK' : item.fixable ? t('Corregible') : t('Revisar')}
                      </span>
                    </div>
                    {item.detail ? <p className="hint">{item.detail}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {(report.proposed_changes ?? []).length > 0 ? (
            <div>
              <p className="section-title">{t('Se aplicará')}</p>
              <ul className="bullet-list">
                {(report.proposed_changes ?? []).map((change) => (
                  <li key={change.id}>{change.description}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {applied ? (
        <ResultBox
          kind="ok"
          title={
            (applied ?? []).length === 0
              ? t('El equipo ya estaba al día')
              : t('{n} cambio(s) aplicados', { n: (applied ?? []).length })
          }
        >
          <ul className="setup-log">
            {(applied ?? []).map((change) => (
              <li key={change.id}>
                <Icon name="check" size={14} />
                <span>
                  <strong className="mono">{change.id}</strong> — {change.description}
                </span>
              </li>
            ))}
          </ul>
        </ResultBox>
      ) : null}

      {saved ? <ResultBox kind="ok" title={t('Credencial guardada: {name}', { name: saved })} /> : null}

      <p className="hint">
        {t(
          'La verificación solo lee estado y propone reglas de logging y detección; nunca escribe bloqueos. La credencial queda cifrada con AES-256-GCM y solo la leen el agente y el worker.',
        )}
      </p>
    </section>
  )
}

/* ----------------------------------------------------------------- OPNsense */

function OpnsenseCard({
  configured,
  devices,
  reload,
}: {
  configured: boolean
  devices: Device[]
  reload: () => Promise<void>
}) {
  const t = useT()
  const [form, setForm] = useState({
    host: '',
    port: '443',
    scheme: 'https',
    verify_tls: false,
    api_key: '',
    api_secret: '',
    device_id: '',
  })
  const [busy, setBusy] = useState<Busy>(null)
  const [report, setReport] = useState<OpnsenseReport | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState('')

  const ready = Boolean(form.host.trim() && form.api_key && form.api_secret)

  function body() {
    return {
      host: form.host.trim(),
      port: Number(form.port) || 443,
      scheme: form.scheme as 'https' | 'http',
      verify_tls: form.verify_tls,
      api_key: form.api_key,
      api_secret: form.api_secret,
      ...(form.device_id ? { device_id: form.device_id } : {}),
    }
  }

  async function runCheck(event: FormEvent) {
    event.preventDefault()
    setBusy('check')
    setError('')
    setSaved(null)
    try {
      setReport(await api.opnsenseCheck(body()))
    } catch (err) {
      setReport(null)
      setError(fail(err, t('No se pudo verificar la conexión con OPNsense')))
    } finally {
      setBusy(null)
    }
  }

  async function saveCredential() {
    setBusy('credential')
    setError('')
    try {
      const credential = await api.opnsenseCredential(body())
      setSaved(credential.name)
      setForm((current) => ({ ...current, api_secret: '' }))
      await reload()
    } catch (err) {
      setError(fail(err, t('No se pudo guardar la configuración de OPNsense')))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel integration-card">
      <CardHead
        icon="shield"
        title="OPNsense"
        description={t(
          'API key/secret para leer el log de firewall y las alias. El worker AttackMap trae los eventos en vivo.',
        )}
        chip={
          <StatusChip
            state={configured ? 'ok' : 'pending'}
            label={configured ? t('Configurado') : t('Sin configurar')}
          />
        }
      />

      <form className="form-grid" onSubmit={runCheck}>
        <label className="field">
          <span>{t('Host *')}</span>
          <input
            required
            placeholder="192.0.2.2"
            value={form.host}
            onChange={(event) => setForm({ ...form, host: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Puerto *')}</span>
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={form.port}
            onChange={(event) => setForm({ ...form, port: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Esquema *')}</span>
          <select
            value={form.scheme}
            onChange={(event) => setForm({ ...form, scheme: event.target.value as 'https' | 'http' })}
          >
            <option value="https">https</option>
            <option value="http">http</option>
          </select>
        </label>
        <label className="field">
          <span>{t('API Key *')}</span>
          <input
            required
            autoComplete="off"
            value={form.api_key}
            onChange={(event) => setForm({ ...form, api_key: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('API Secret *')}</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            value={form.api_secret}
            onChange={(event) => setForm({ ...form, api_secret: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Dispositivo del inventario')}</span>
          <select
            value={form.device_id}
            onChange={(event) => setForm({ ...form, device_id: event.target.value })}
          >
            <option value="">{t('Asignar después')}</option>
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
                {device.primary_ip ? ` · ${device.primary_ip}` : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>{t('Certificado')}</span>
          <label className="check-field">
            <input
              type="checkbox"
              checked={form.verify_tls}
              onChange={(event) => setForm({ ...form, verify_tls: event.target.checked })}
            />
            {t('Verificar TLS (certificado confiable)')}
          </label>
          <p className="hint">{t('Sin marcar se aceptan certificados autofirmados, como en un laboratorio.')}</p>
        </div>
        <div className="field">
          <span>&nbsp;</span>
          <div className="setup-actions">
            <button className="button primary" type="submit" disabled={Boolean(busy) || !ready}>
              {busy === 'check' ? t('Probando…') : t('Probar conexión')}
            </button>
            <button
              className="button ghost"
              type="button"
              disabled={Boolean(busy) || !ready}
              onClick={() => void saveCredential()}
            >
              {busy === 'credential' ? t('Guardando…') : t('Guardar configuración')}
            </button>
          </div>
        </div>
      </form>

      {error ? <ResultBox kind="error" title={error} /> : null}

      {report ? (
        <ResultBox
          kind={report.reachable && report.authorized ? 'ok' : 'error'}
          title={
            report.reachable
              ? report.authorized
                ? report.version
                  ? t('Conectado · OPNsense {version}', { version: report.version })
                  : t('Conectado')
                : t('Alcanzable, pero la API key o el secret fueron rechazados')
              : t('No se pudo alcanzar el firewall')
          }
        >
          {report.error ? <span>{report.error}</span> : null}
          {report.message ? <span className="hint">{report.message}</span> : null}
        </ResultBox>
      ) : null}

      {saved ? <ResultBox kind="ok" title={t('Configuración guardada: {name}', { name: saved })} /> : null}

      <p className="hint">
        {t('La prueba solo llama a')} <code>/api/core/firmware/status</code>{' '}
        {t(
          '(solo lectura). Al guardar, la configuración queda sellada y el worker la usa para traer bloqueos y escaneos: elegí el dispositivo del inventario para que los eventos se le atribuyan, porque sin él el worker omite el collector hasta que lo asignes.',
        )}
      </p>
    </section>
  )
}

/* --------------------------------------------------------------------- Dude */

function DudeCard({ deviceCount, reload }: { deviceCount: number; reload: () => Promise<void> }) {
  const t = useT()
  const [form, setForm] = useState({
    ssh_host: '',
    ssh_port: '22',
    ssh_user: '',
    ssh_password: '',
    remote_path: '',
  })
  const [busy, setBusy] = useState<Busy>(null)
  const [result, setResult] = useState<DudeImportResult | null>(null)
  const [error, setError] = useState('')

  async function importDude(event: FormEvent) {
    event.preventDefault()
    setBusy('import')
    setError('')
    try {
      const imported = await api.setupDude({
        ssh_host: form.ssh_host.trim(),
        ssh_port: Number(form.ssh_port) || 22,
        ssh_user: form.ssh_user,
        ssh_password: form.ssh_password,
        ...(form.remote_path.trim() ? { remote_path: form.remote_path.trim() } : {}),
      })
      setResult(imported)
      setForm((current) => ({ ...current, ssh_password: '' }))
      await reload()
    } catch (err) {
      setResult(null)
      setError(fail(err, t('No se pudo importar desde The Dude')))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel integration-card">
      <CardHead
        icon="server"
        title="The Dude"
        description={t('Importá el inventario y el mapa existentes por SSH. Reimportar es idempotente.')}
        chip={
          <StatusChip
            state={deviceCount > 0 ? 'ok' : 'pending'}
            label={deviceCount > 0 ? t('{n} dispositivos', { n: deviceCount }) : t('Sin importar')}
          />
        }
      />

      <form className="form-grid" onSubmit={importDude}>
        <label className="field">
          <span>{t('SSH Host *')}</span>
          <input
            required
            placeholder="192.0.2.10"
            value={form.ssh_host}
            onChange={(event) => setForm({ ...form, ssh_host: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Puerto SSH *')}</span>
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={form.ssh_port}
            onChange={(event) => setForm({ ...form, ssh_port: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Usuario SSH *')}</span>
          <input
            required
            autoComplete="off"
            value={form.ssh_user}
            onChange={(event) => setForm({ ...form, ssh_user: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Contraseña SSH *')}</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            value={form.ssh_password}
            onChange={(event) => setForm({ ...form, ssh_password: event.target.value })}
          />
        </label>
        <label className="field">
          <span>{t('Ruta del dude.db (opcional)')}</span>
          <input
            placeholder={t('automática')}
            value={form.remote_path}
            onChange={(event) => setForm({ ...form, remote_path: event.target.value })}
          />
        </label>
        <div className="field">
          <span>&nbsp;</span>
          <div className="setup-actions">
            <button className="button primary" type="submit" disabled={Boolean(busy)}>
              {busy === 'import' ? t('Importando…') : t('Importar inventario y mapa')}
            </button>
          </div>
        </div>
      </form>

      {error ? <ResultBox kind="error" title={error} /> : null}

      {result ? (
        <div className="setup-result">
          <div className="setup-result-head">
            <Icon name="check" size={16} />
            <strong>{t('Inventario importado')}</strong>
          </div>
          <p>
            {t('{devices} dispositivos · {elements} elementos · {links} enlaces → mapa “{map}”', {
              devices: result.imported.devices,
              elements: result.imported.elements,
              links: result.imported.links,
              map: result.imported.map_name,
            })}
          </p>
          <p className="hint mono">{result.source_path}</p>

          {result.imported.source_links !== undefined ? (
            <p className="hint">
              {t('En el origen: {source} enlaces · importados {links} · descartados {dropped} · sin elemento {skipped}', {
                source: result.imported.source_links,
                links: result.imported.links,
                dropped: result.imported.links_dropped ?? 0,
                skipped: result.imported.links_skipped ?? 0,
              })}
            </p>
          ) : null}

          {result.imported.links === 0 && (result.imported.source_links ?? 0) === 0 ? (
            <p className="hint">
              {t(
                'El archivo no contiene enlaces reconocibles. Revisá que sea el dude.db completo (no un export .dude) y volvé a importar: el proceso es idempotente.',
              )}
            </p>
          ) : null}

          {result.imported.warnings?.length ? (
            <ul className="check-list">
              {result.imported.warnings.map((warning) => (
                <li key={warning}>
                  <Icon name="alert" size={14} />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <p className="hint">
        {t('La contraseña SSH viaja solo en este request y nunca se almacena: el archivo')} <code>dude.db</code>{' '}
        {t('se descarga a un temporal, se importa y se borra.')}
      </p>
    </section>
  )
}

/* ------------------------------------------------------------------ section */

type IntegrationTab = 'mikrotik' | 'opnsense' | 'dude' | 'tunnels'

export function IntegrationsSection({ status, devices, tunnels, reload }: Props) {
  const t = useT()
  const [activeTab, setActiveTab] = useState<IntegrationTab>('mikrotik')
  const configured = [status?.mikrotik_configured, status?.opnsense_configured].filter(Boolean).length
  const tunnelItems = tunnels?.items ?? []
  const activeTunnels = tunnelItems.filter((item) => item.active).length
  const readyTunnels = tunnelItems.filter((item) => !item.disabled).length

  return (
    <>
      <SectionHead
        title={t('Integraciones')}
        description={t(
          'Conectá tus routers, firewalls e importación de The Dude desde pestañas ordenadas. {n}/2 integraciones activas.',
          { n: configured },
        )}
      />

      <div className="integration-tabs" role="tablist" aria-label={t('Integraciones disponibles')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'mikrotik'}
          className={`integration-tab${activeTab === 'mikrotik' ? ' active' : ''}`}
          onClick={() => setActiveTab('mikrotik')}
        >
          <span className={`dot ${status?.mikrotik_configured ? 'status-up' : 'status-unknown'}`} />
          <div>
            <strong>MikroTik RouterOS</strong>
            <small>{status?.mikrotik_configured ? t('Configurado') : t('Pendiente')}</small>
          </div>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'opnsense'}
          className={`integration-tab${activeTab === 'opnsense' ? ' active' : ''}`}
          onClick={() => setActiveTab('opnsense')}
        >
          <span className={`dot ${status?.opnsense_configured ? 'status-up' : 'status-unknown'}`} />
          <div>
            <strong>OPNsense</strong>
            <small>{status?.opnsense_configured ? t('Configurado') : t('Pendiente')}</small>
          </div>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'dude'}
          className={`integration-tab${activeTab === 'dude' ? ' active' : ''}`}
          onClick={() => setActiveTab('dude')}
        >
          <span className={`dot ${(status?.device_count ?? 0) > 0 ? 'status-up' : 'status-unknown'}`} />
          <div>
            <strong>The Dude</strong>
            <small>{t('{n} equipos', { n: status?.device_count ?? 0 })}</small>
          </div>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tunnels'}
          className={`integration-tab${activeTab === 'tunnels' ? ' active' : ''}`}
          onClick={() => setActiveTab('tunnels')}
        >
          <span className={`dot ${activeTunnels > 0 ? 'status-up' : 'status-unknown'}`} />
          <div>
            <strong>{t('Túneles IPsec')}</strong>
            <small>
              {tunnels?.configured ? t('{a}/{b} activos', { a: activeTunnels, b: readyTunnels }) : t('Sin MikroTik')}
            </small>
          </div>
        </button>
      </div>

      <div className="settings-stack">
        {activeTab === 'mikrotik' ? (
          <MikrotikCard configured={Boolean(status?.mikrotik_configured)} reload={reload} />
        ) : null}
        {activeTab === 'opnsense' ? (
          <OpnsenseCard configured={Boolean(status?.opnsense_configured)} devices={devices} reload={reload} />
        ) : null}
        {activeTab === 'dude' ? (
          <DudeCard deviceCount={status?.device_count ?? 0} reload={reload} />
        ) : null}
        {activeTab === 'tunnels' ? (
          <section className="panel integration-card">
            <CardHead
              icon="plug"
              title={t('Túneles IPsec (MikroTik)')}
              description={t('Estado en vivo de los peers IPsec configurados en el router MikroTik vinculado.')}
              chip={
                <StatusChip
                  state={tunnels?.configured && activeTunnels > 0 ? 'ok' : tunnels?.error ? 'error' : 'pending'}
                  label={
                    tunnels?.configured && activeTunnels > 0
                      ? t('{a}/{b} activos', { a: activeTunnels, b: readyTunnels })
                      : tunnels?.configured
                        ? t('Sin túneles activos')
                        : t('Sin configurar')
                  }
                />
              }
            />
            {!tunnels ? (
              <p className="hint">{t('Cargando…')}</p>
            ) : !tunnels.configured ? (
              <div className="summary-empty">
                <p className="hint">
                  {t('Guardá primero la credencial de MikroTik en la pestaña MikroTik RouterOS para leer sus túneles IPsec.')}
                </p>
                <button
                  type="button"
                  className="button primary small"
                  onClick={() => setActiveTab('mikrotik')}
                >
                  {t('Ir a MikroTik RouterOS')}
                </button>
              </div>
            ) : tunnels.error ? (
              <div className="form-error">{tunnels.error}</div>
            ) : tunnelItems.length === 0 ? (
              <p className="hint">{t('El router no tiene peers IPsec configurados.')}</p>
            ) : (
              <div className="tunnel-list">
                {tunnelItems.map((tunnel) => (
                  <div key={tunnel.id} className="tunnel-row">
                    <span className={`dot ${tunnel.active ? 'status-up' : 'status-down'}`} />
                    <span className="tunnel-name" title={tunnel.remote}>
                      {tunnel.name}
                    </span>
                    <strong className="mono muted">{tunnel.remote}</strong>
                    <small className="muted">
                      {tunnel.disabled
                        ? t('Desactivado')
                        : tunnel.active
                          ? t('Activo {when}', { when: relativeTime(tunnel.connected_since ?? null) })
                          : t('Inactivo')}
                    </small>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </>
  )
}

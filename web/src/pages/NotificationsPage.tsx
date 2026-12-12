import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import type { AlertRule, NotificationChannel, NotificationItem } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { EmptyState } from '../components/Indicators'
import { useT } from '../i18n'
import { formatDateTime, relativeTime } from '../utils/format'

export function NotificationsPage() {
  const { canManage } = useAuth()
  const [items, setItems] = useState<NotificationItem[]>([])
  const [channels, setChannels] = useState<NotificationChannel[]>([])
  const [rules, setRules] = useState<AlertRule[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [testMsg, setTestMsg] = useState('')
  const [chForm, setChForm] = useState({
    name: '',
    kind: 'telegram' as 'telegram' | 'smtp' | 'webhook',
    bot_token: '',
    chat_id: '',
    url: '',
    host: '',
    port: '587',
    from: '',
    to: '',
    username: '',
    password: '',
  })
  const [ruleForm, setRuleForm] = useState({
    name: 'Equipo caído',
    event: 'device_down',
    severity: 'critical',
    cooldown_seconds: '300',
    channel_id: '',
  })
  const t = useT()

  async function load() {
    try {
      const [outbox, ch, rl] = await Promise.all([
        api.notifications(),
        api.notificationChannels(),
        api.alertRules(),
      ])
      setItems(outbox.items)
      setChannels(ch.items)
      setRules(rl.items)
      if (!ruleForm.channel_id && ch.items[0]) {
        setRuleForm((prev) => ({ ...prev, channel_id: ch.items[0].id }))
      }
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar las notificaciones'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function addChannel(e: FormEvent) {
    e.preventDefault()
    setError('')
    const config: Record<string, unknown> =
      chForm.kind === 'telegram'
        ? { bot_token: chForm.bot_token.trim(), chat_id: chForm.chat_id.trim() }
        : chForm.kind === 'webhook'
          ? { url: chForm.url.trim() }
          : {
              host: chForm.host.trim(),
              port: chForm.port.trim() || '587',
              from: chForm.from.trim(),
              to: chForm.to.trim(),
              username: chForm.username.trim(),
              password: chForm.password,
            }
    try {
      await api.createNotificationChannel({ name: chForm.name.trim(), kind: chForm.kind, config, enabled: true })
      setChForm({ ...chForm, name: '', bot_token: '', chat_id: '', url: '', password: '' })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear el canal'))
    }
  }

  async function testChannel(id: string) {
    setTestMsg('')
    try {
      const res = await api.testNotificationChannel(id)
      setTestMsg(res.ok ? `OK: ${res.detail}` : `Error: ${res.detail}`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al probar el canal'))
    }
  }

  async function addRule(e: FormEvent) {
    e.preventDefault()
    setError('')
    try {
      await api.createAlertRule({
        name: ruleForm.name.trim(),
        severity: ruleForm.severity,
        condition: { event: ruleForm.event },
        channel_ids: ruleForm.channel_id ? [ruleForm.channel_id] : [],
        cooldown_seconds: Number(ruleForm.cooldown_seconds) || 300,
        enabled: true,
      })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear la regla'))
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Alertas y Notificaciones')}
        subtitle={t('Configurá canales (Telegram, Email SMTP, Webhook/Slack/Discord), reglas de alerta con supresión de causa raíz y probá el envío en 1 clic.')}
      />
      {error ? <div className="form-error">{error}</div> : null}
      {testMsg ? <div className="notice">{testMsg}</div> : null}
      {loading ? <div className="loading-block">{t('Cargando notificaciones…')}</div> : null}

      <div className="card stack">
        <h3>{t('Canales de notificación')}</h3>
        {channels.length === 0 ? (
          <p className="hint">{t('Todavía no hay canales configurados.')}</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>{t('Nombre')}</th>
                  <th>{t('Tipo')}</th>
                  <th>{t('Estado')}</th>
                  {canManage ? <th>{t('Acciones')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {channels.map((ch) => (
                  <tr key={ch.id}>
                    <td><strong>{ch.name}</strong></td>
                    <td><span className="badge">{ch.kind.toUpperCase()}</span></td>
                    <td><span className={`badge ${ch.enabled ? 'status-up' : 'status-unknown'}`}>{ch.enabled ? t('Activo') : t('Inactivo')}</span></td>
                    {canManage ? (
                      <td>
                        <div className="action-row">
                          <button className="button ghost tiny" onClick={() => void testChannel(ch.id)}>
                            {t('Probar envío')}
                          </button>
                          <button className="button danger tiny" onClick={() => void api.deleteNotificationChannel(ch.id).then(load)}>
                            {t('Eliminar')}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {canManage ? (
          <form className="form-grid" onSubmit={addChannel}>
            <label className="field">
              <span>{t('Nombre del canal *')}</span>
              <input required value={chForm.name} placeholder="NOC Telegram" onChange={(e) => setChForm({ ...chForm, name: e.target.value })} />
            </label>
            <label className="field">
              <span>{t('Tipo *')}</span>
              <select value={chForm.kind} onChange={(e) => setChForm({ ...chForm, kind: e.target.value as 'telegram' | 'smtp' | 'webhook' })}>
                <option value="telegram">Telegram Bot</option>
                <option value="webhook">Webhook (Slack / Discord / JSON)</option>
                <option value="smtp">Email (SMTP)</option>
              </select>
            </label>
            {chForm.kind === 'telegram' ? (
              <>
                <label className="field">
                  <span>Bot Token *</span>
                  <input required value={chForm.bot_token} placeholder="123456:ABC..." onChange={(e) => setChForm({ ...chForm, bot_token: e.target.value })} />
                </label>
                <label className="field">
                  <span>Chat ID *</span>
                  <input required value={chForm.chat_id} placeholder="-1001234567890" onChange={(e) => setChForm({ ...chForm, chat_id: e.target.value })} />
                </label>
              </>
            ) : null}
            {chForm.kind === 'webhook' ? (
              <label className="field">
                <span>Webhook URL *</span>
                <input required value={chForm.url} placeholder="https://hooks.slack.com/..." onChange={(e) => setChForm({ ...chForm, url: e.target.value })} />
              </label>
            ) : null}
            {chForm.kind === 'smtp' ? (
              <>
                <label className="field"><span>SMTP Host *</span><input required value={chForm.host} placeholder="smtp.gmail.com" onChange={(e) => setChForm({ ...chForm, host: e.target.value })} /></label>
                <label className="field"><span>{t('Puerto')}</span><input value={chForm.port} onChange={(e) => setChForm({ ...chForm, port: e.target.value })} /></label>
                <label className="field"><span>From *</span><input required value={chForm.from} placeholder="noc@empresa.com" onChange={(e) => setChForm({ ...chForm, from: e.target.value })} /></label>
                <label className="field"><span>To *</span><input required value={chForm.to} placeholder="guardia@empresa.com" onChange={(e) => setChForm({ ...chForm, to: e.target.value })} /></label>
                <label className="field"><span>{t('Usuario')}</span><input value={chForm.username} onChange={(e) => setChForm({ ...chForm, username: e.target.value })} /></label>
                <label className="field"><span>{t('Contraseña')}</span><input type="password" value={chForm.password} onChange={(e) => setChForm({ ...chForm, password: e.target.value })} /></label>
              </>
            ) : null}
            <div className="field">
              <span>&nbsp;</span>
              <button className="button primary" type="submit">{t('Agregar canal')}</button>
            </div>
          </form>
        ) : null}
      </div>

      <div className="card stack">
        <h3>{t('Reglas de alerta')}</h3>
        {rules.length > 0 ? (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>{t('Regla')}</th>
                  <th>{t('Disparador')}</th>
                  <th>{t('Severidad')}</th>
                  <th>{t('Cooldown')}</th>
                  <th>{t('Estado')}</th>
                  {canManage ? <th>{t('Acciones')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong></td>
                    <td className="mono">{String(r.condition?.event || 'any')}</td>
                    <td><span className={`badge severity-${r.severity}`}>{r.severity}</span></td>
                    <td>{r.cooldown_seconds}s</td>
                    <td><span className={`badge ${r.enabled ? 'status-up' : 'status-unknown'}`}>{r.enabled ? t('Activa') : t('Pausada')}</span></td>
                    {canManage ? (
                      <td>
                        <div className="action-row">
                          <button className="button ghost tiny" onClick={() => void api.toggleAlertRule(r.id, !r.enabled).then(load)}>
                            {r.enabled ? t('Pausar') : t('Activar')}
                          </button>
                          <button className="button danger tiny" onClick={() => void api.deleteAlertRule(r.id).then(load)}>
                            ×
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {canManage ? (
          <form className="form-grid" onSubmit={addRule}>
            <label className="field">
              <span>{t('Nombre de regla *')}</span>
              <input required value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} />
            </label>
            <label className="field">
              <span>{t('Evento disparador')}</span>
              <select value={ruleForm.event} onChange={(e) => setRuleForm({ ...ruleForm, event: e.target.value })}>
                <option value="device_down">{t('Equipo caído (ICMP)')}</option>
                <option value="monitor_down">{t('Servicio caído')}</option>
                <option value="any">{t('Cualquier alerta')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Severidad')}</span>
              <select value={ruleForm.severity} onChange={(e) => setRuleForm({ ...ruleForm, severity: e.target.value })}>
                <option value="critical">{t('Crítica')}</option>
                <option value="high">{t('Alta')}</option>
                <option value="medium">{t('Media')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('Canal destino')}</span>
              <select value={ruleForm.channel_id} onChange={(e) => setRuleForm({ ...ruleForm, channel_id: e.target.value })}>
                <option value="">{t('Elegir canal…')}</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>{ch.name} ({ch.kind})</option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>&nbsp;</span>
              <button className="button primary" type="submit">{t('Crear regla')}</button>
            </div>
          </form>
        ) : null}
      </div>

      <div className="card stack">
        <h3>{t('Historial de envíos (Outbox)')}</h3>
        {!loading && items.length === 0 ? (
          <EmptyState title={t('Sin notificaciones')}>{t('El outbox está vacío.')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('Canal')}</th>
                  <th>{t('Estado')}</th>
                  <th>{t('Intentos')}</th>
                  <th>{t('Payload')}</th>
                  <th>{t('Creada')}</th>
                  <th>{t('Enviada')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.id}</td>
                    <td><span className="badge">{item.channel}</span></td>
                    <td><span className={`badge notification-${item.status}`}>{item.status}</span></td>
                    <td>{item.attempts}</td>
                    <td className="mono truncate-cell">{JSON.stringify(item.payload)}</td>
                    <td title={formatDateTime(item.created_at)}>{relativeTime(item.created_at)}</td>
                    <td>{item.sent_at ? formatDateTime(item.sent_at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

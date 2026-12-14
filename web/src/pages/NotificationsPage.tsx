import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import type {
  AlertRule,
  Device,
  MaintenanceWindow,
  NotificationChannel,
  NotificationItem,
  ReportSchedule,
} from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState } from '../components/Indicators'
import { useT } from '../i18n'
import { formatDateTime, relativeTime } from '../utils/format'

type OpsTab = 'alerts' | 'maintenance' | 'reports'

const WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']

export function NotificationsPage() {
  const { canManage, canWrite } = useAuth()
  const [tab, setTab] = useState<OpsTab>('alerts')
  const [items, setItems] = useState<NotificationItem[]>([])
  const [channels, setChannels] = useState<NotificationChannel[]>([])
  const [rules, setRules] = useState<AlertRule[]>([])
  const [maintWindows, setMaintWindows] = useState<MaintenanceWindow[]>([])
  const [schedules, setSchedules] = useState<ReportSchedule[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [testMsg, setTestMsg] = useState('')
  const [sendingSchedId, setSendingSchedId] = useState<string | null>(null)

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
  const [maintForm, setMaintForm] = useState({
    name: 'Mantenimiento programado',
    scope: 'global' as 'global' | 'device',
    device_id: '',
    duration_minutes: 120,
    reason: '',
  })
  const [schedForm, setSchedForm] = useState({
    name: 'Resumen SLA Semanal',
    frequency: 'weekly' as 'daily' | 'weekly' | 'monthly',
    day_of_week: 1,
    hour_utc: 11,
    days_window: 7,
    channel_id: '',
  })
  const t = useT()

  async function load() {
    try {
      const [outbox, ch, rl, mw, sc, devs] = await Promise.all([
        api.notifications(),
        api.notificationChannels(),
        api.alertRules(),
        api.maintenanceWindows().catch(() => ({ items: [] })),
        api.reportSchedules().catch(() => ({ items: [] })),
        api.devices().catch(() => ({ items: [] })),
      ])
      setItems(outbox.items)
      setChannels(ch.items)
      setRules(rl.items)
      setMaintWindows(mw.items)
      setSchedules(sc.items)
      setDevices(devs.items)
      if (!ruleForm.channel_id && ch.items[0]) {
        setRuleForm((prev) => ({ ...prev, channel_id: ch.items[0].id }))
      }
      if (!schedForm.channel_id && ch.items[0]) {
        setSchedForm((prev) => ({ ...prev, channel_id: ch.items[0].id }))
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

  async function createPresetRule(preset: { name: string; event: string; severity: string; cooldown: number }) {
    setError('')
    const targetCh = ruleForm.channel_id || channels[0]?.id || ''
    try {
      await api.createAlertRule({
        name: preset.name,
        severity: preset.severity,
        condition: { event: preset.event },
        channel_ids: targetCh ? [targetCh] : [],
        cooldown_seconds: preset.cooldown,
        enabled: true,
      })
      setTestMsg(`${t('Regla creada')}: ${preset.name}`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear la regla'))
    }
  }

  async function addMaintenance(e: FormEvent) {
    e.preventDefault()
    setError('')
    setTestMsg('')
    try {
      await api.createMaintenanceWindow({
        name: maintForm.name.trim() || t('Ventana de mantenimiento'),
        scope: maintForm.scope,
        device_id: maintForm.scope === 'device' ? maintForm.device_id : undefined,
        duration_minutes: maintForm.duration_minutes,
        reason: maintForm.reason.trim(),
        suppress_alerts: true,
      })
      setTestMsg(t('Ventana de mantenimiento activada: las alertas quedarán silenciadas durante este período.'))
      setMaintForm((prev) => ({ ...prev, reason: '' }))
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear la ventana de mantenimiento'))
    }
  }

  async function addSchedule(e: FormEvent) {
    e.preventDefault()
    setError('')
    setTestMsg('')
    try {
      await api.createReportSchedule({
        name: schedForm.name.trim() || t('Reporte SLA'),
        frequency: schedForm.frequency,
        day_of_week: schedForm.day_of_week,
        hour_utc: schedForm.hour_utc,
        days_window: schedForm.days_window,
        channel_ids: schedForm.channel_id ? [schedForm.channel_id] : [],
        enabled: true,
      })
      setTestMsg(t('Reporte programado guardado.'))
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo crear la programación'))
    }
  }

  async function sendScheduleNow(id: string) {
    setSendingSchedId(id)
    setError('')
    setTestMsg('')
    try {
      const res = await api.sendReportScheduleNow(id)
      setTestMsg(
        res.sent > 0
          ? `${t('Reporte enviado')} (${res.sent} ${t('canal/es')}): ${res.details.join(' · ')}`
          : `${t('Resumen generado (sin canales activos)')}: ${res.details.join(' · ')}`,
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo enviar el reporte'))
    } finally {
      setSendingSchedId(null)
    }
  }

  const activeMaintCount = maintWindows.filter((m) => m.active).length

  return (
    <div className="stack">
      <PageHeader
        title={t('Alertas y Notificaciones')}
        subtitle={t('Canales, reglas inteligentes, ventanas de mantenimiento para silenciar falsos positivos y reportes SLA programados.')}
      />

      <div className="ops-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'alerts'}
          className={`ops-tab ${tab === 'alerts' ? 'active' : ''}`}
          onClick={() => setTab('alerts')}
        >
          <Icon name="notifications" size={15} />
          {t('Canales y Reglas')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'maintenance'}
          className={`ops-tab ${tab === 'maintenance' ? 'active' : ''}`}
          onClick={() => setTab('maintenance')}
        >
          <Icon name="wrench" size={15} />
          {t('Mantenimiento')}
          {activeMaintCount > 0 ? <span className="badge status-degraded">{activeMaintCount}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'reports'}
          className={`ops-tab ${tab === 'reports' ? 'active' : ''}`}
          onClick={() => setTab('reports')}
        >
          <Icon name="calendar" size={15} />
          {t('Reportes programados')}
          {schedules.length > 0 ? <span className="badge">{schedules.length}</span> : null}
        </button>
      </div>

      {error ? <div className="form-error">{error}</div> : null}
      {testMsg ? <div className="notice">{testMsg}</div> : null}
      {loading ? <div className="loading-block">{t('Cargando notificaciones…')}</div> : null}

      {tab === 'alerts' ? (
        <>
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
              <>
                <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>{t('Reglas rápidas (1 clic):')}</span>
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => void createPresetRule({ name: t('Caída de WAN / ISP'), event: 'wan_down', severity: 'critical', cooldown: 180 })}
                  >
                    + {t('Caída WAN / ISP')}
                  </button>
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => void createPresetRule({ name: t('Enlace caído'), event: 'link_down', severity: 'high', cooldown: 300 })}
                  >
                    + {t('Enlace caído')}
                  </button>
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => void createPresetRule({ name: t('Servicio VPN caído'), event: 'vpn_down', severity: 'critical', cooldown: 300 })}
                  >
                    + {t('VPN caída')}
                  </button>
                  <button
                    type="button"
                    className="button ghost tiny"
                    onClick={() => void createPresetRule({ name: t('Saturación de enlace > 85%'), event: 'link_saturated', severity: 'medium', cooldown: 600 })}
                  >
                    + {t('Saturación > 85%')}
                  </button>
                </div>
                <form className="form-grid" onSubmit={addRule}>
                  <label className="field">
                    <span>{t('Nombre de regla *')}</span>
                    <input required value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>{t('Evento disparador')}</span>
                    <select value={ruleForm.event} onChange={(e) => setRuleForm({ ...ruleForm, event: e.target.value })}>
                      <option value="device_down">{t('Equipo caído (ICMP)')}</option>
                      <option value="wan_down">{t('Caída de WAN / ISP')}</option>
                      <option value="link_down">{t('Enlace / interfaz caída')}</option>
                      <option value="link_saturated">{t('Saturación de enlace (> 85%)')}</option>
                      <option value="vpn_down">{t('Servicio VPN caído')}</option>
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
              </>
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
        </>
      ) : null}

      {tab === 'maintenance' ? (
        <div className="card stack">
          <div>
            <h3>{t('Ventanas de mantenimiento y silenciamiento')}</h3>
            <p className="hint">
              {t('Durante una ventana activa, el motor de alertas suprime automáticamente notificaciones de caída o degradación para el equipo seleccionado o para toda la red.')}
            </p>
          </div>

          {canWrite ? (
            <form className="form-grid" onSubmit={addMaintenance}>
              <label className="field">
                <span>{t('Nombre')}</span>
                <input
                  value={maintForm.name}
                  onChange={(e) => setMaintForm({ ...maintForm, name: e.target.value })}
                  placeholder={t('Actualización de firmware MikroTik')}
                />
              </label>
              <label className="field">
                <span>{t('Alcance')}</span>
                <select
                  value={maintForm.scope}
                  onChange={(e) => setMaintForm({ ...maintForm, scope: e.target.value as 'global' | 'device' })}
                >
                  <option value="global">{t('Toda la red (Global)')}</option>
                  <option value="device">{t('Equipo específico')}</option>
                </select>
              </label>
              {maintForm.scope === 'device' ? (
                <label className="field">
                  <span>{t('Equipo *')}</span>
                  <select
                    required
                    value={maintForm.device_id}
                    onChange={(e) => setMaintForm({ ...maintForm, device_id: e.target.value })}
                  >
                    <option value="">{t('Seleccionar equipo…')}</option>
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.primary_ip})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="field">
                <span>{t('Duración')}</span>
                <select
                  value={maintForm.duration_minutes}
                  onChange={(e) => setMaintForm({ ...maintForm, duration_minutes: Number(e.target.value) })}
                >
                  <option value={30}>{t('30 minutos')}</option>
                  <option value={60}>{t('1 hora')}</option>
                  <option value={120}>{t('2 horas')}</option>
                  <option value={240}>{t('4 horas')}</option>
                  <option value={480}>{t('8 horas')}</option>
                  <option value={1440}>{t('24 horas')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t('Motivo (opcional)')}</span>
                <input
                  value={maintForm.reason}
                  onChange={(e) => setMaintForm({ ...maintForm, reason: e.target.value })}
                  placeholder={t('Reinicio planificado / cambio de fibra')}
                />
              </label>
              <div className="field">
                <span>&nbsp;</span>
                <button className="button primary" type="submit">
                  <Icon name="wrench" size={14} /> {t('Silenciar alertas')}
                </button>
              </div>
            </form>
          ) : null}

          {maintWindows.length === 0 ? (
            <EmptyState title={t('Sin ventanas de mantenimiento')}>
              {t('Creá una ventana antes de reiniciar un router o switch para evitar falsas alarmas.')}
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>{t('Estado')}</th>
                    <th>{t('Nombre')}</th>
                    <th>{t('Alcance')}</th>
                    <th>{t('Inicio')}</th>
                    <th>{t('Fin')}</th>
                    <th>{t('Motivo')}</th>
                    {canWrite ? <th>{t('Acciones')}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {maintWindows.map((mw) => (
                    <tr key={mw.id}>
                      <td>
                        <span className={`badge ${mw.active ? 'status-degraded' : 'status-unknown'}`}>
                          {mw.active ? t('Activa') : t('Finalizada')}
                        </span>
                      </td>
                      <td><strong>{mw.name}</strong></td>
                      <td>
                        {mw.scope === 'global'
                          ? t('Global (toda la red)')
                          : mw.device_name || mw.device_id || t('Equipo')}
                      </td>
                      <td className="mono">{formatDateTime(mw.starts_at)}</td>
                      <td className="mono">{formatDateTime(mw.ends_at)}</td>
                      <td>{mw.reason || '—'}</td>
                      {canWrite ? (
                        <td>
                          <button
                            className="button danger tiny"
                            onClick={() => void api.deleteMaintenanceWindow(mw.id).then(load)}
                          >
                            {mw.active ? t('Finalizar ahora') : t('Eliminar')}
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab === 'reports' ? (
        <div className="card stack">
          <div>
            <h3>{t('Reportes SLA y disponibilidad programados')}</h3>
            <p className="hint">
              {t('Enviá automáticamente un resumen ejecutivo de uptime, equipos caídos, volumen transferido, VPN y bloqueos de seguridad por Telegram, Email o Webhook.')}
            </p>
          </div>

          {canWrite ? (
            <form className="form-grid" onSubmit={addSchedule}>
              <label className="field">
                <span>{t('Nombre del reporte')}</span>
                <input
                  required
                  value={schedForm.name}
                  onChange={(e) => setSchedForm({ ...schedForm, name: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{t('Frecuencia')}</span>
                <select
                  value={schedForm.frequency}
                  onChange={(e) => {
                    const freq = e.target.value as 'daily' | 'weekly' | 'monthly'
                    setSchedForm({
                      ...schedForm,
                      frequency: freq,
                      days_window: freq === 'daily' ? 1 : freq === 'monthly' ? 30 : 7,
                    })
                  }}
                >
                  <option value="daily">{t('Diario')}</option>
                  <option value="weekly">{t('Semanal')}</option>
                  <option value="monthly">{t('Mensual (día 1)')}</option>
                </select>
              </label>
              {schedForm.frequency === 'weekly' ? (
                <label className="field">
                  <span>{t('Día de la semana')}</span>
                  <select
                    value={schedForm.day_of_week}
                    onChange={(e) => setSchedForm({ ...schedForm, day_of_week: Number(e.target.value) })}
                  >
                    {WEEKDAYS.map((d, idx) => (
                      <option key={d} value={idx}>{t(d)}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="field">
                <span>{t('Hora (UTC)')}</span>
                <select
                  value={schedForm.hour_utc}
                  onChange={(e) => setSchedForm({ ...schedForm, hour_utc: Number(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00 UTC`}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('Ventana de datos')}</span>
                <select
                  value={schedForm.days_window}
                  onChange={(e) => setSchedForm({ ...schedForm, days_window: Number(e.target.value) })}
                >
                  <option value={1}>{t('Últimas 24 horas')}</option>
                  <option value={7}>{t('Últimos 7 días')}</option>
                  <option value={30}>{t('Últimos 30 días')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t('Canal destino')}</span>
                <select
                  value={schedForm.channel_id}
                  onChange={(e) => setSchedForm({ ...schedForm, channel_id: e.target.value })}
                >
                  <option value="">{t('Todos los canales activos')}</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>{ch.name} ({ch.kind})</option>
                  ))}
                </select>
              </label>
              <div className="field">
                <span>&nbsp;</span>
                <button className="button primary" type="submit">
                  <Icon name="calendar" size={14} /> {t('Programar envío')}
                </button>
              </div>
            </form>
          ) : null}

          {schedules.length === 0 ? (
            <EmptyState title={t('Sin reportes programados')}>
              {t('Programá un reporte semanal o diario y probá el envío instantáneo con «Enviar ahora».')}
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>{t('Nombre')}</th>
                    <th>{t('Frecuencia')}</th>
                    <th>{t('Ventana')}</th>
                    <th>{t('Último envío')}</th>
                    {canWrite ? <th>{t('Acciones')}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((sc) => (
                    <tr key={sc.id}>
                      <td><strong>{sc.name}</strong></td>
                      <td>
                        <span className="badge">
                          {sc.frequency === 'daily'
                            ? `${t('Diario')} ${String(sc.hour_utc).padStart(2, '0')}:00 UTC`
                            : sc.frequency === 'monthly'
                              ? `${t('Mensual')} (día 1, ${String(sc.hour_utc).padStart(2, '0')}:00 UTC)`
                              : `${t('Semanal')} (${t(WEEKDAYS[sc.day_of_week] ?? 'Lunes')} ${String(sc.hour_utc).padStart(2, '0')}:00 UTC)`}
                        </span>
                      </td>
                      <td className="mono">{sc.days_window}d</td>
                      <td className="mono">{sc.last_sent_at ? formatDateTime(sc.last_sent_at) : t('Nunca')}</td>
                      {canWrite ? (
                        <td>
                          <div className="action-row">
                            <button
                              className="button ghost tiny"
                              disabled={sendingSchedId === sc.id}
                              onClick={() => void sendScheduleNow(sc.id)}
                            >
                              <Icon name="send" size={13} />{' '}
                              {sendingSchedId === sc.id ? t('Enviando…') : t('Enviar ahora')}
                            </button>
                            <button
                              className="button danger tiny"
                              onClick={() => void api.deleteReportSchedule(sc.id).then(load)}
                            >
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
          )}
        </div>
      ) : null}
    </div>
  )
}

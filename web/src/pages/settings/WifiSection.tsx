import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api } from '../../api/client'
import type { WiFiCheckReport, WiFiController, WiFiControllerKind } from '../../api/types'
import { Icon } from '../../components/Icons'
import { MapWifiDrawer } from '../../components/MapWifiDrawer'
import { useT } from '../../i18n'
import { formatBpsCompact, formatBytes, relativeTime } from '../../utils/format'
import { SectionHead } from './common'

interface Props {
  canWrite: boolean
  reload?: () => Promise<void>
}

export function WifiSection({ canWrite, reload }: Props) {
  const t = useT()
  const [controllers, setControllers] = useState<WiFiController[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [checkReport, setCheckReport] = useState<WiFiCheckReport | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerControllerId, setDrawerControllerId] = useState<string | null>(null)

  const [form, setForm] = useState({
    name: '',
    kind: 'unifi' as WiFiControllerKind,
    base_url: '',
    site_name: 'default',
    verify_tls: false,
    interval_seconds: 30,
    username: '',
    password: '',
    api_key: '',
  })

  const loadControllers = useCallback(async () => {
    try {
      const res = await api.wifiControllers()
      setControllers(res.items ?? [])
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudieron cargar los controladores WiFi'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void loadControllers()
  }, [loadControllers])

  function resetForm(kind: WiFiControllerKind = form.kind) {
    setEditingId(null)
    setCheckReport(null)
    setForm({
      name: '',
      kind,
      base_url: '',
      site_name: 'default',
      verify_tls: false,
      interval_seconds: 30,
      username: '',
      password: '',
      api_key: '',
    })
  }

  function startEdit(c: WiFiController) {
    setEditingId(c.id)
    setCheckReport(null)
    setNotice('')
    setError('')
    setForm({
      name: c.name,
      kind: c.kind,
      base_url: c.base_url,
      site_name: c.site_name || 'default',
      verify_tls: c.verify_tls,
      interval_seconds: c.interval_seconds || 30,
      username: '',
      password: '',
      api_key: '',
    })
  }

  async function handleCheck() {
    setChecking(true)
    setError('')
    setNotice('')
    setCheckReport(null)
    try {
      const res = await api.wifiCheck({
        controller_id: editingId ?? undefined,
        name: form.name.trim() || (form.kind === 'unifi' ? 'UniFi' : 'Omada'),
        kind: form.kind,
        base_url: form.base_url.trim(),
        site_name: form.site_name.trim() || 'default',
        verify_tls: form.verify_tls,
        interval_seconds: form.interval_seconds,
        username: form.username.trim(),
        password: form.password,
        api_key: form.api_key.trim(),
      })
      setCheckReport(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo probar la conexión'))
    } finally {
      setChecking(false)
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const body = {
        name: form.name.trim() || (form.kind === 'unifi' ? 'UniFi Controller' : 'Omada Controller'),
        kind: form.kind,
        base_url: form.base_url.trim(),
        site_name: form.site_name.trim() || 'default',
        verify_tls: form.verify_tls,
        interval_seconds: Number(form.interval_seconds) || 30,
        enabled: true,
        username: form.username.trim() || undefined,
        password: form.password || undefined,
        api_key: form.api_key.trim() || undefined,
      }
      if (editingId) {
        await api.updateWiFiController(editingId, body)
        setNotice(t('Controlador WiFi actualizado y consultado.'))
      } else {
        await api.createWiFiController(body)
        setNotice(t('Controlador WiFi guardado (credenciales encriptadas con AES-256-GCM).'))
      }
      resetForm(form.kind)
      await loadControllers()
      if (reload) await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo guardar el controlador WiFi'))
    } finally {
      setSaving(false)
    }
  }

  async function handleRefresh(id: string) {
    setRefreshingId(id)
    setError('')
    try {
      const res = await api.refreshWiFiController(id)
      if (!res.ok && res.error) setError(res.error)
      await loadControllers()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al actualizar controlador WiFi'))
    } finally {
      setRefreshingId(null)
    }
  }

  async function handleDelete(c: WiFiController) {
    if (!window.confirm(t('¿Eliminar el controlador WiFi «{name}» y sus credenciales?', { name: c.name }))) return
    try {
      await api.deleteWiFiController(c.id)
      if (editingId === c.id) resetForm()
      await loadControllers()
      if (reload) await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo eliminar'))
    }
  }

  return (
    <div className="stack">
      <SectionHead
        title={t('Controladores WiFi (UniFi y TP-Link Omada)')}
        description={t(
          'Conectá tu servidor UniFi o Omada self-hosted para ver clientes WiFi conectados en vivo, señal, SSID, tráfico por cliente y cantidad de conectados directamente sobre cada AP en el mapa.',
        )}
      />

      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}

      {/* Configured controllers list */}
      <section className="panel">
        <div className="panel-head">
          <h2>{t('Controladores configurados')}</h2>
          <button type="button" className="button ghost tiny" onClick={() => void loadControllers()}>
            <Icon name="refresh" size={14} /> {t('Actualizar')}
          </button>
        </div>

        {loading ? (
          <p className="muted">{t('Cargando controladores WiFi…')}</p>
        ) : controllers.length === 0 ? (
          <p className="hint">
            {t('Todavía no hay controladores WiFi configurados. Agregá tu UniFi o Omada abajo para empezar a ver los clientes conectados en el mapa.')}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>{t('Controlador')}</th>
                  <th>{t('Tipo')}</th>
                  <th>{t('Estado')}</th>
                  <th>{t('APs')}</th>
                  <th>{t('Clientes WiFi')}</th>
                  <th>{t('Tráfico vivo')}</th>
                  <th>{t('Último chequeo')}</th>
                  <th>{t('Acciones')}</th>
                </tr>
              </thead>
              <tbody>
                {controllers.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>{c.name}</strong>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>{c.base_url} · {c.site_name}</div>
                      {c.last_error ? (
                        <div style={{ color: 'var(--danger)', fontSize: 11.5, marginTop: 2 }}>{c.last_error}</div>
                      ) : null}
                    </td>
                    <td>
                      <span className="badge">{c.kind === 'unifi' ? 'UniFi' : 'Omada'}</span>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          c.last_status === 'ok'
                            ? 'status-up'
                            : c.last_status === 'error'
                              ? 'status-down'
                              : 'status-unknown'
                        }`}
                      >
                        {c.last_status === 'ok' ? t('Conectado') : c.last_status === 'error' ? t('Error') : t('Pendiente')}
                      </span>
                    </td>
                    <td className="mono">
                      {c.aps_online}/{c.aps_total}
                    </td>
                    <td>
                      <strong className="mono" style={{ color: 'var(--accent)', fontSize: 15 }}>
                        {c.clients_online}
                      </strong>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      <span style={{ color: '#46cfa4' }}>↓ {formatBpsCompact(c.rx_bps)}</span>
                      {' · '}
                      <span style={{ color: '#63aff7' }}>↑ {formatBpsCompact(c.tx_bps)}</span>
                      <div className="muted" style={{ fontSize: 11 }}>
                        {formatBytes(c.rx_bytes + c.tx_bytes)}
                      </div>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {c.last_checked_at ? relativeTime(c.last_checked_at) : '—'}
                    </td>
                    <td>
                      <div className="action-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                        <button
                          type="button"
                          className="button primary tiny"
                          onClick={() => {
                            setDrawerControllerId(c.id)
                            setDrawerOpen(true)
                          }}
                        >
                          <Icon name="wifi" size={13} /> {t('Clientes')} ({c.clients_online})
                        </button>
                        <a
                          href={c.base_url}
                          target="_blank"
                          rel="noreferrer"
                          className="button ghost tiny"
                          title={t('Abrir panel web del controlador')}
                        >
                          <Icon name="external" size={13} />
                        </a>
                        {canWrite ? (
                          <>
                            <button
                              type="button"
                              className="button ghost tiny"
                              disabled={refreshingId === c.id}
                              onClick={() => void handleRefresh(c.id)}
                            >
                              {refreshingId === c.id ? '…' : t('Sincronizar')}
                            </button>
                            <button type="button" className="button ghost tiny" onClick={() => startEdit(c)}>
                              {t('Editar')}
                            </button>
                            <button type="button" className="button danger tiny" onClick={() => void handleDelete(c)}>
                              ×
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Simple self-hosted connection form */}
      {canWrite ? (
        <section className="panel">
          <div className="panel-head">
            <h2>{editingId ? t('Editar controlador WiFi') : t('Conectar controlador UniFi u Omada')}</h2>
            {editingId ? (
              <button type="button" className="button ghost tiny" onClick={() => resetForm()}>
                {t('Cancelar edición')}
              </button>
            ) : null}
          </div>

          <div className="ops-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={form.kind === 'unifi'}
              className={`ops-tab ${form.kind === 'unifi' ? 'active' : ''}`}
              onClick={() => setForm((f) => ({ ...f, kind: 'unifi' }))}
            >
              <Icon name="wifi" size={15} /> Ubiquiti UniFi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={form.kind === 'omada'}
              className={`ops-tab ${form.kind === 'omada' ? 'active' : ''}`}
              onClick={() => setForm((f) => ({ ...f, kind: 'omada' }))}
            >
              <Icon name="wifi" size={15} /> TP-Link Omada
            </button>
          </div>

          <p className="hint" style={{ marginBottom: 12 }}>
            {form.kind === 'unifi'
              ? t(
                  'Soporta UniFi Network Server self-hosted (puerto :8443) y UniFi OS / UDM / Cloud Key (puerto :443). Ingresá un usuario local administrador (sin 2FA) o una API Key. Los APs se emparejan solos con tu mapa por MAC, IP o nombre.',
                )
              : t(
                  'Soporta Omada Software Controller (puerto :8043) y hardware OC200 / OC300. Usá un usuario local administrador (ej. solo lectura o admin). El sitio se autodetecta si dejás «default».',
                )}
          </p>

          <form className="form-grid" onSubmit={handleSubmit}>
            <label className="field">
              <span>{t('Nombre *')}</span>
              <input
                required
                value={form.name}
                placeholder={form.kind === 'unifi' ? 'UniFi Sede Central' : 'Omada Sucursal'}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('URL del controlador *')}</span>
              <input
                required
                value={form.base_url}
                placeholder={form.kind === 'unifi' ? 'https://10.87.0.10:8443' : 'https://10.87.0.11:8043'}
                onChange={(e) => setForm({ ...form, base_url: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Sitio (opcional)')}</span>
              <input
                value={form.site_name}
                placeholder="default"
                onChange={(e) => setForm({ ...form, site_name: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Usuario admin')} {editingId ? t('(vacío = mantener)') : '*'}</span>
              <input
                required={!editingId && !form.api_key.trim()}
                value={form.username}
                placeholder="admin"
                onChange={(e) => setForm({ ...form, username: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{t('Contraseña')} {editingId ? t('(vacío = mantener)') : '*'}</span>
              <input
                type="password"
                required={!editingId && !form.api_key.trim()}
                value={form.password}
                placeholder="••••••••"
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </label>
            {form.kind === 'unifi' ? (
              <label className="field">
                <span>{t('API Key UniFi (opcional, en vez de usuario/clave)')}</span>
                <input
                  type="password"
                  value={form.api_key}
                  placeholder={t('Opcional')}
                  onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                />
              </label>
            ) : null}
            <label className="field">
              <span>{t('Intervalo de consulta (seg)')}</span>
              <input
                type="number"
                min={15}
                max={3600}
                value={form.interval_seconds}
                onChange={(e) => setForm({ ...form, interval_seconds: Number(e.target.value) || 30 })}
              />
            </label>
            <label className="field" style={{ justifyContent: 'flex-end' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={form.verify_tls}
                  onChange={(e) => setForm({ ...form, verify_tls: e.target.checked })}
                />
                {t('Validar certificado TLS (desmarcar para certificados autofirmados)')}
              </span>
            </label>

            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <div className="action-row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="button ghost"
                  disabled={checking || !form.base_url.trim()}
                  onClick={() => void handleCheck()}
                >
                  {checking ? t('Probando…') : t('Probar conexión')}
                </button>
                <button type="submit" className="button primary" disabled={saving}>
                  {saving ? t('Guardando…') : editingId ? t('Guardar cambios') : t('Guardar y conectar')}
                </button>
              </div>
            </div>
          </form>

          {checkReport ? (
            <div className={checkReport.ok ? 'notice' : 'form-error'} style={{ marginTop: 12 }}>
              {checkReport.ok ? (
                <>
                  <strong>{t('Conexión exitosa')}</strong> ({checkReport.took_ms} ms · {t('Sitio')}:{' '}
                  <code>{checkReport.site_resolved || 'default'}</code>) —{' '}
                  <strong>
                    {checkReport.aps_online}/{checkReport.aps_total} APs
                  </strong>{' '}
                  · <strong>{checkReport.clients_online} {t('clientes WiFi en línea')}</strong>
                </>
              ) : (
                <>
                  <strong>{t('Error de conexión')}:</strong> {checkReport.error}
                </>
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      {drawerOpen ? (
        <MapWifiDrawer
          controllers={controllers}
          initialControllerId={drawerControllerId}
          onClose={() => setDrawerOpen(false)}
          onRefresh={() => void loadControllers()}
        />
      ) : null}
    </div>
  )
}

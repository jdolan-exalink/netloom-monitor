import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import type { ConfigBackupDetail, ConfigBackupSummary, SystemHealth } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Icon } from '../../components/Icons'
import { PopupCloseButton } from '../../components/PopupCloseButton'
import { useT } from '../../i18n'
import { formatBytes, formatDateTime, relativeTime } from '../../utils/format'
import { SectionHead } from './common'

interface DiffRow {
  type: 'add' | 'del' | 'ctx'
  text: string
}

/** Lightweight LCS-free line diff suitable for sorted RouterOS config snapshots. */
function computeLineDiff(prevText: string, currText: string): DiffRow[] {
  const prevLines = prevText ? prevText.split('\n') : []
  const currLines = currText ? currText.split('\n') : []
  const prevSet = new Set(prevLines)
  const currSet = new Set(currLines)
  const rows: DiffRow[] = []

  // Emit removed lines first within their rough context, then current lines marking additions
  const emittedDel = new Set<number>()
  let pIdx = 0
  for (let cIdx = 0; cIdx < currLines.length; cIdx++) {
    const line = currLines[cIdx]
    while (pIdx < prevLines.length && !currSet.has(prevLines[pIdx])) {
      if (!emittedDel.has(pIdx)) {
        rows.push({ type: 'del', text: prevLines[pIdx] })
        emittedDel.add(pIdx)
      }
      pIdx++
    }
    if (prevSet.has(line)) {
      rows.push({ type: 'ctx', text: line })
      if (pIdx < prevLines.length && prevLines[pIdx] === line) pIdx++
    } else {
      rows.push({ type: 'add', text: line })
    }
  }
  for (; pIdx < prevLines.length; pIdx++) {
    if (!currSet.has(prevLines[pIdx]) && !emittedDel.has(pIdx)) {
      rows.push({ type: 'del', text: prevLines[pIdx] })
    }
  }
  return rows
}

/**
 * System: live platform self-health diagnostics (PostgreSQL storage, metric
 * retention, WebSockets, agents, VPN pollers), automated network device config
 * backups (Oxidized-style with visual diff), 1-click Dude interface
 * reconciliation, JSON topology backup export, and contracts.
 */
export function SystemSection() {
  const t = useT()
  const { canManage, canWrite } = useAuth()
  const [health, setHealth] = useState<SystemHealth | null>(null)
  const [backups, setBackups] = useState<ConfigBackupSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'reconcile' | 'backup' | 'config-backup' | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  // Visual Diff Modal state
  const [activeBackup, setActiveBackup] = useState<ConfigBackupDetail | null>(null)
  const [diffMode, setDiffMode] = useState<'diff' | 'raw'>('diff')
  const [loadingDetail, setLoadingDetail] = useState(false)

  const loadHealth = useCallback(async () => {
    try {
      const [data, cfgBks] = await Promise.all([
        api.systemHealth(),
        api.configBackups().catch(() => ({ items: [] })),
      ])
      setHealth(data)
      setBackups(cfgBks.items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo leer el estado del sistema'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void loadHealth()
  }, [loadHealth])

  async function handleReconcile() {
    setBusy('reconcile')
    setNotice('')
    setError('')
    try {
      const rep = await api.reconcileInterfaces()
      setNotice(
        rep.merged_count > 0
          ? `${t('Interfaces reconciliadas')}: ${rep.merged_count} (${rep.links_moved} ${t('enlaces')}, ${rep.samples_moved} ${t('muestras')})`
          : t('No se encontraron interfaces duplicadas para fusionar.'),
      )
      await loadHealth()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Error al reconciliar interfaces'))
    } finally {
      setBusy(null)
    }
  }

  async function handleBackup() {
    setBusy('backup')
    setNotice('')
    setError('')
    try {
      await api.downloadBackup()
      setNotice(t('Backup JSON descargado (sin exponer secretos en texto plano).'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo exportar el backup'))
    } finally {
      setBusy(null)
    }
  }

  async function handleRunConfigBackup() {
    setBusy('config-backup')
    setNotice('')
    setError('')
    try {
      const res = await api.runConfigBackups()
      if (res.created.length > 0) {
        const changed = res.created.filter((b) => b.changed_from_prev).length
        setNotice(
          `${t('Respaldo completado')}: ${res.created.length} ${t('equipo(s)')}` +
            (changed > 0 ? ` · ${changed} ${t('con cambios detectados')}` : ` · ${t('sin cambios respecto al respaldo anterior')}`),
        )
      } else if (res.errors.length > 0) {
        setError(res.errors.join(' · '))
      }
      await loadHealth()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo respaldar la configuración'))
    } finally {
      setBusy(null)
    }
  }

  async function openBackupDetail(id: string) {
    setLoadingDetail(true)
    setError('')
    try {
      const detail = await api.configBackup(id)
      setActiveBackup(detail)
      setDiffMode(detail.prev_config_text ? 'diff' : 'raw')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo abrir el respaldo'))
    } finally {
      setLoadingDetail(false)
    }
  }

  function downloadRsc(b: ConfigBackupDetail) {
    const blob = new Blob([b.config_text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeName = (b.device_name || b.host || 'device').replace(/[^a-zA-Z0-9_-]+/g, '_')
    a.href = url
    a.download = `${safeName}-${b.created_at.slice(0, 10)}.rsc`
    a.click()
    URL.revokeObjectURL(url)
  }

  const diffRows = useMemo(() => {
    if (!activeBackup) return []
    if (!activeBackup.prev_config_text) {
      return activeBackup.config_text.split('\n').map((text) => ({ type: 'ctx' as const, text }))
    }
    return computeLineDiff(activeBackup.prev_config_text, activeBackup.config_text)
  }, [activeBackup])

  const diffStats = useMemo(() => {
    let added = 0
    let removed = 0
    for (const r of diffRows) {
      if (r.type === 'add') added++
      if (r.type === 'del') removed++
    }
    return { added, removed }
  }, [diffRows])

  return (
    <>
      <SectionHead
        title={t('Sistema')}
        description={t(
          'Estado interno de MonitorLoom, respaldos automáticos de configuración de red con diff visual, salud de PostgreSQL y backup JSON.',
        )}
      />
      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}

      {/* Automated Network Config Backups (Oxidized-style) */}
      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">
          <div>
            <h2>{t('Backups de Configuración de Red (Oxidized)')}</h2>
            <p className="hint" style={{ marginTop: 2 }}>
              {t('Instantáneas diarias automáticas vía RouterOS 7 REST API con detección de cambios SHA-256, visor Diff visual y descarga .rsc.')}
            </p>
          </div>
          {canWrite ? (
            <button
              type="button"
              className="button primary small"
              disabled={busy !== null}
              onClick={() => void handleRunConfigBackup()}
            >
              <Icon name="backup" size={14} />{' '}
              {busy === 'config-backup' ? t('Respaldando…') : t('Respaldar ahora')}
            </button>
          ) : null}
        </div>

        {backups.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            {t('Todavía no hay instantáneas guardadas. Hacé clic en «Respaldar ahora» para capturar la configuración actual de tu MikroTik.')}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>{t('Fecha')}</th>
                  <th>{t('Equipo')}</th>
                  <th>{t('Host')}</th>
                  <th>{t('Tamaño')}</th>
                  <th>{t('Cambios')}</th>
                  <th>SHA-256</th>
                  <th>{t('Acciones')}</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="mono" title={formatDateTime(b.created_at)}>
                      {relativeTime(b.created_at)}
                    </td>
                    <td><strong>{b.device_name}</strong></td>
                    <td className="mono">{b.host}</td>
                    <td className="mono">{formatBytes(b.size_bytes)}</td>
                    <td>
                      <span className={`badge ${b.changed_from_prev ? 'status-degraded' : 'status-up'}`}>
                        {b.changed_from_prev ? t('Modificado') : t('Sin cambios')}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 11 }}>{b.sha256.slice(0, 10)}</td>
                    <td>
                      <button
                        type="button"
                        className="button ghost tiny"
                        disabled={loadingDetail}
                        onClick={() => void openBackupDetail(b.id)}
                      >
                        <Icon name="diff" size={13} /> {t('Ver Diff / Config')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>{t('Salud de la plataforma')}</h2>
            <button type="button" className="button ghost tiny" onClick={() => void loadHealth()} disabled={loading}>
              {t('Actualizar')}
            </button>
          </div>
          {loading && !health ? (
            <p className="muted">{t('Consultando estado…')}</p>
          ) : health ? (
            <div className="detail-list">
              <div>
                <span>PostgreSQL</span>
                <strong className="mono">{formatBytes(health.db_size_bytes)}</strong>
              </div>
              <div>
                <span>{t('Muestras de métricas')}</span>
                <strong className="mono">{health.metric_samples_count.toLocaleString('es-AR')}</strong>
              </div>
              <div>
                <span>{t('Retención automática')}</span>
                <strong className="mono">{health.metric_retention_days} d</strong>
              </div>
              <div>
                <span>{t('Muestra más antigua')}</span>
                <strong className="mono">
                  {health.oldest_metric_sample ? formatDateTime(health.oldest_metric_sample) : '—'}
                </strong>
              </div>
              <div>
                <span>{t('WebSockets activos')}</span>
                <strong className="mono">{health.ws_clients}</strong>
              </div>
              <div>
                <span>{t('Equipos (UP / Total)')}</span>
                <strong className="mono">
                  {health.devices.up} / {health.devices.total}
                  {health.devices.down > 0 ? ` (${health.devices.down} DOWN)` : ''}
                </strong>
              </div>
              <div>
                <span>{t('Agentes en línea')}</span>
                <strong className="mono">
                  {health.agents.online} / {health.agents.total}
                </strong>
              </div>
              <div>
                <span>{t('Servicios VPN OK')}</span>
                <strong className="mono">
                  {health.vpns.ok} / {health.vpns.total}
                </strong>
              </div>
            </div>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Mantenimiento y Backup')}</h2>
          </div>
          <p className="muted" style={{ marginBottom: 10 }}>
            {t(
              'Exportá un respaldo completo de tus sitios, equipos, mapas, enlaces y reglas de alerta, o fusioná interfaces duplicadas heredadas de The Dude sin perder historial.',
            )}
          </p>
          <div className="detail-list" style={{ marginBottom: 12 }}>
            <div>
              <span>{t('Interfaces duplicadas (The Dude)')}</span>
              <strong className="mono" style={{ color: health && health.duplicate_dude_interfaces > 0 ? 'var(--warning)' : 'var(--success)' }}>
                {health ? health.duplicate_dude_interfaces : '—'}
              </strong>
            </div>
            <div>
              <span>{t('Entorno')}</span>
              <strong className="mono">{health?.env ?? '—'}</strong>
            </div>
          </div>
          {canManage ? (
            <div className="action-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="button primary small"
                disabled={busy !== null}
                onClick={() => void handleBackup()}
              >
                {busy === 'backup' ? t('Exportando…') : t('Descargar Backup JSON')}
              </button>
              <button
                type="button"
                className="button ghost small"
                disabled={busy !== null}
                onClick={() => void handleReconcile()}
              >
                {busy === 'reconcile' ? t('Reconciliando…') : t('Reconciliar interfaces duplicadas')}
              </button>
            </div>
          ) : (
            <p className="hint">{t('Solo administradores pueden exportar backups o reconciliar interfaces.')}</p>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Contratos y Puertos')}</h2>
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
              <span>Syslog UDP</span>
              <strong className="mono">UDP :5514 (RFC3164/5424)</strong>
            </div>
            <div>
              <span>SNMP Traps UDP</span>
              <strong className="mono">UDP :5162 (SNMP v1/v2c)</strong>
            </div>
            <div>
              <span>{t('Ingesta AttackMap')}</span>
              <strong className="mono">POST /api/v1/security/ingest</strong>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Seguridad del entorno')}</h2>
          </div>
          <ul className="bullet-list">
            <li>{t('El ticket WS es de un solo uso y expira en 45 segundos; el JWT no viaja en la URL.')}</li>
            <li>{t('El token del worker AttackMap es distinto de cualquier credencial de usuario.')}</li>
            <li>{t('Credenciales de dispositivo cifradas (AES-256-GCM); la API solo devuelve metadatos.')}</li>
            <li>{t('PostgreSQL restringido a 127.0.0.1 y limpieza automática de métricas antiguas.')}</li>
          </ul>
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

      {/* Visual Diff & Config Viewer Modal */}
      {activeBackup ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setActiveBackup(null)
          }}
        >
          <div className="modal" style={{ maxWidth: 880, width: '94vw' }}>
            <div className="modal-head">
              <div>
                <h3>
                  {activeBackup.device_name} · {formatDateTime(activeBackup.created_at)}
                </h3>
                <p className="hint mono" style={{ marginTop: 2 }}>
                  {activeBackup.host} · {formatBytes(activeBackup.size_bytes)} · SHA-256 {activeBackup.sha256.slice(0, 12)}
                </p>
              </div>
              <div className="action-row" style={{ gap: 8 }}>
                {activeBackup.prev_config_text ? (
                  <div className="ops-tabs" style={{ marginBottom: 0 }}>
                    <button
                      type="button"
                      className={`ops-tab ${diffMode === 'diff' ? 'active' : ''}`}
                      onClick={() => setDiffMode('diff')}
                    >
                      Diff (+{diffStats.added} / -{diffStats.removed})
                    </button>
                    <button
                      type="button"
                      className={`ops-tab ${diffMode === 'raw' ? 'active' : ''}`}
                      onClick={() => setDiffMode('raw')}
                    >
                      {t('Completo')}
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  className="button ghost small"
                  onClick={() => downloadRsc(activeBackup)}
                >
                  <Icon name="download" size={14} /> .rsc
                </button>
                <PopupCloseButton onClick={() => setActiveBackup(null)} />
              </div>
            </div>

            <div className="diff-viewer">
              {diffMode === 'diff' && activeBackup.prev_config_text ? (
                diffRows.map((row, idx) => (
                  <div key={idx} className={`diff-line diff-line--${row.type}`}>
                    <span className="diff-line-sign">
                      {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}
                    </span>
                    <span>{row.text || ' '}</span>
                  </div>
                ))
              ) : (
                activeBackup.config_text.split('\n').map((line, idx) => (
                  <div key={idx} className="diff-line diff-line--ctx">
                    <span className="diff-line-sign" style={{ width: 28, flexBasis: 28, opacity: 0.45 }}>
                      {idx + 1}
                    </span>
                    <span>{line || ' '}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

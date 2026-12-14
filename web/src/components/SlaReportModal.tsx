import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { SlaReport } from '../api/types'
import { useT } from '../i18n'
import { formatBpsCompact, formatBytes, formatDateTime, statusLabel } from '../utils/format'
import { Icon } from './Icons'
import { PopupCloseButton } from './PopupCloseButton'

interface Props {
  onClose: () => void
}

function escapeCsv(v: string | number): string {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function buildSlaCsv(report: SlaReport): string {
  const lines: string[] = [
    `MonitorLoom - Reporte Ejecutivo SLA y Consumo (${report.days} dias)`,
    `Generado,${escapeCsv(report.generated_at)}`,
    `SLA Global (%),${report.overall_sla_pct.toFixed(1)}`,
    `Equipos UP / Total,${report.devices_up}/${report.devices_total}`,
    `Degradados / Caidos,${report.devices_degraded}/${report.devices_down}`,
    `Trafico Total RX (bytes),${report.total_rx_bytes}`,
    `Trafico Total TX (bytes),${report.total_tx_bytes}`,
    `VPN En Linea / Total,${report.vpn_online}/${report.vpn_total}`,
    `Eventos Seguridad / Incidentes,${report.security_events_total}/${report.security_incidents}`,
    '',
    'DISPONIBILIDAD POR EQUIPO',
    'Equipo,IP,Fabricante,Estado,SLA (%),Latencia Prom (ms),CPU Prom (%),Muestras',
    ...report.devices.map((d) =>
      [
        d.name,
        d.primary_ip,
        d.vendor,
        d.status,
        d.sla_pct.toFixed(1),
        d.avg_latency_ms != null ? d.avg_latency_ms.toFixed(1) : '',
        d.avg_cpu_pct != null ? d.avg_cpu_pct.toFixed(1) : '',
        d.samples,
      ]
        .map(escapeCsv)
        .join(','),
    ),
    '',
    'CONSUMO DE ANCHO DE BANDA POR INTERFAZ',
    'Equipo,Interfaz,Bajada (bytes),Subida (bytes),Total (bytes),Pico (bps)',
    ...report.bandwidth.map((b) =>
      [b.device_name, b.interface_name, b.rx_bytes, b.tx_bytes, b.total_bytes, Math.round(b.peak_bps)]
        .map(escapeCsv)
        .join(','),
    ),
  ]
  return '\uFEFF' + lines.join('\n')
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function printReportPdf(report: SlaReport) {
  const win = window.open('', '_blank', 'width=980,height=780')
  if (!win) return
  const devRows = report.devices
    .map(
      (d) =>
        `<tr><td>${escapeHtml(d.name)}</td><td>${escapeHtml(d.primary_ip || '—')}</td><td>${escapeHtml(d.status)}</td><td><b>${d.sla_pct.toFixed(1)}%</b></td><td>${d.avg_latency_ms != null ? `${d.avg_latency_ms.toFixed(1)} ms` : '—'}</td><td>${d.avg_cpu_pct != null ? `${d.avg_cpu_pct.toFixed(0)}%` : '—'}</td></tr>`,
    )
    .join('')
  const bwRows = report.bandwidth
    .map(
      (b) =>
        `<tr><td>${escapeHtml(b.device_name)}</td><td>${escapeHtml(b.interface_name)}</td><td>${formatBytes(b.rx_bytes)}</td><td>${formatBytes(b.tx_bytes)}</td><td><b>${formatBytes(b.total_bytes)}</b></td><td>${formatBpsCompact(b.peak_bps)}</td></tr>`,
    )
    .join('')

  win.document.write(`<!doctype html>
<html lang="es"><head><meta charset="utf-8" />
<title>MonitorLoom · Reporte SLA ${report.days}d</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #111827; margin: 28px; font-size: 12px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  .sub { color: #4b5563; margin-bottom: 18px; }
  .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-bottom: 20px; }
  .kpi { border: 1px solid #d1d5db; border-radius: 8px; padding: 10px; }
  .kpi span { display: block; font-size: 10px; text-transform: uppercase; color: #6b7280; }
  .kpi strong { font-size: 18px; }
  h2 { margin: 18px 0 8px; font-size: 14px; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; }
  th { background: #f9fafb; font-size: 10.5px; text-transform: uppercase; color: #4b5563; }
  @media print { body { margin: 12mm; } }
</style></head><body>
  <h1>MonitorLoom · Reporte Ejecutivo SLA y Consumo (${report.days} días)</h1>
  <div class="sub">Generado: ${escapeHtml(formatDateTime(report.generated_at))}</div>
  <div class="kpis">
    <div class="kpi"><span>SLA Global</span><strong>${report.overall_sla_pct.toFixed(1)}%</strong></div>
    <div class="kpi"><span>Equipos Operativos</span><strong>${report.devices_up}/${report.devices_total}</strong></div>
    <div class="kpi"><span>Tráfico Total</span><strong>${formatBytes(report.total_rx_bytes + report.total_tx_bytes)}</strong></div>
    <div class="kpi"><span>VPN En Línea</span><strong>${report.vpn_online}/${report.vpn_total}</strong></div>
    <div class="kpi"><span>Seguridad / Incid.</span><strong>${report.security_events_total} / ${report.security_incidents}</strong></div>
  </div>
  <h2>Top Consumo de Ancho de Banda</h2>
  <table><thead><tr><th>Equipo</th><th>Interfaz</th><th>↓ Bajada</th><th>↑ Subida</th><th>Total</th><th>Pico</th></tr></thead><tbody>${bwRows || '<tr><td colspan="6">Sin muestras</td></tr>'}</tbody></table>
  <h2>Disponibilidad SLA por Equipo</h2>
  <table><thead><tr><th>Equipo</th><th>IP</th><th>Estado</th><th>SLA</th><th>Latencia prom.</th><th>CPU prom.</th></tr></thead><tbody>${devRows}</tbody></table>
</body></html>`)
  win.document.close()
  win.focus()
  win.print()
}

export function SlaReportModal({ onClose }: Props) {
  const t = useT()
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [report, setReport] = useState<SlaReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    api
      .slaReport(days)
      .then((res) => {
        if (active) setReport(res)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : t('No se pudo generar el reporte SLA'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [days, t])

  function downloadCsv() {
    if (!report) return
    const csv = buildSlaCsv(report)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `monitorloom-sla-${report.days}d-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <div
      className="inspector-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('Reporte Ejecutivo SLA y Consumo')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="inspector map-vpn-wide">
        <div className="inspector-head">
          <div className="inspector-title">
            <div>
              <h2>{t('Reporte SLA y Consumo')}</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                {report
                  ? `${t('Período')}: ${report.days} d · ${t('Generado')}: ${formatDateTime(report.generated_at)}`
                  : t('Calculando disponibilidad, GBs transferidos y métricas ejecutivas…')}
              </span>
            </div>
          </div>
          <div className="inspector-head-actions">
            <div className="segmented" role="group" aria-label={t('Período del reporte')}>
              {([7, 30, 90] as const).map((d) => (
                <button key={d} type="button" className={days === d ? 'active' : ''} onClick={() => setDays(d)}>
                  {d}d
                </button>
              ))}
            </div>
            <button type="button" className="button ghost small" disabled={!report} onClick={downloadCsv}>
              ⬇ CSV
            </button>
            <button
              type="button"
              className="button primary small"
              disabled={!report}
              onClick={() => report && printReportPdf(report)}
            >
              <Icon name="events" size={14} /> {t('Imprimir / PDF')}
            </button>
            <PopupCloseButton onClick={onClose} />
          </div>
        </div>

        <div className="inspector-body stack">
          {error ? <div className="form-error">{error}</div> : null}
          {loading && !report ? <div className="loading-block">{t('Generando reporte…')}</div> : null}

          {report ? (
            <>
              <div className="summary-metrics map-vpn-kpis-wide">
                <div>
                  <span>{t('SLA Global')}</span>
                  <strong className="mono" style={{ color: report.overall_sla_pct >= 98 ? '#46cfa4' : 'var(--warning)' }}>
                    {report.overall_sla_pct.toFixed(1)}%
                  </strong>
                  <small className="muted">{t('{n} días', { n: report.days })}</small>
                </div>
                <div>
                  <span>{t('Equipos UP')}</span>
                  <strong className="mono">
                    {report.devices_up}/{report.devices_total}
                  </strong>
                  <small className="muted">
                    {report.devices_down} {t('caídos')} · {report.devices_degraded} {t('degr.')}
                  </small>
                </div>
                <div>
                  <span>{t('Volumen transferido')}</span>
                  <strong className="mono">{formatBytes(report.total_rx_bytes + report.total_tx_bytes)}</strong>
                  <small className="muted">
                    ↓{formatBytes(report.total_rx_bytes)} · ↑{formatBytes(report.total_tx_bytes)}
                  </small>
                </div>
                <div>
                  <span>{t('VPN y Seguridad')}</span>
                  <strong className="mono">
                    {report.vpn_online}/{report.vpn_total} VPN
                  </strong>
                  <small className="muted">
                    {report.security_events_total} ev. · {report.security_incidents} inc.
                  </small>
                </div>
              </div>

              {report.bandwidth.length > 0 ? (
                <section className="mk-card">
                  <div className="mk-card-head">
                    <h3>{t('Top consumo de ancho de banda ({d} días)', { d: report.days })}</h3>
                  </div>
                  <div className="table-wrap">
                    <table className="data-table compact">
                      <thead>
                        <tr>
                          <th>{t('Equipo')}</th>
                          <th>{t('Interfaz')}</th>
                          <th>↓ {t('Bajada')}</th>
                          <th>↑ {t('Subida')}</th>
                          <th>{t('Total')}</th>
                          <th>{t('Pico')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.bandwidth.map((b) => (
                          <tr key={`${b.device_id}|${b.interface_name}`}>
                            <td><strong>{b.device_name}</strong></td>
                            <td className="mono">{b.interface_name}</td>
                            <td className="mono" style={{ color: '#46cfa4' }}>{formatBytes(b.rx_bytes)}</td>
                            <td className="mono" style={{ color: '#63aff7' }}>{formatBytes(b.tx_bytes)}</td>
                            <td className="mono"><strong>{formatBytes(b.total_bytes)}</strong></td>
                            <td className="mono">{formatBpsCompact(b.peak_bps)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}

              <section className="mk-card">
                <div className="mk-card-head">
                  <h3>{t('Disponibilidad SLA por equipo ({n})', { n: report.devices.length })}</h3>
                </div>
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>{t('Equipo')}</th>
                        <th>IP</th>
                        <th>{t('Estado')}</th>
                        <th>SLA</th>
                        <th>{t('Latencia prom.')}</th>
                        <th>{t('CPU prom.')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.devices.map((d) => (
                        <tr key={d.device_id}>
                          <td>
                            <strong>{d.name}</strong>
                            {d.vendor ? <small>{d.vendor}</small> : null}
                          </td>
                          <td className="mono">{d.primary_ip || '—'}</td>
                          <td>
                            <span className={`dot status-${d.status}`} /> {statusLabel(d.status)}
                          </td>
                          <td className="mono">
                            <strong style={{ color: d.sla_pct >= 98 ? '#46cfa4' : d.sla_pct >= 90 ? 'var(--warning)' : 'var(--danger)' }}>
                              {d.sla_pct.toFixed(1)}%
                            </strong>
                          </td>
                          <td className="mono">{d.avg_latency_ms != null ? `${d.avg_latency_ms.toFixed(1)} ms` : '—'}</td>
                          <td className="mono">{d.avg_cpu_pct != null ? `${d.avg_cpu_pct.toFixed(0)}%` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  )
}

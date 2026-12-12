import type { Edge } from '@xyflow/react'
import { HardwareSvg } from './HardwareSvg'
import { pickDeviceIcon } from '../flow/DeviceNode'
import type { DeviceNodeData, LinkEdgeData } from '../flow/mapUtils'
import { useT } from '../i18n'
import { formatBps, formatPercent, relativeTime, statusLabel } from '../utils/format'

interface DeviceHoverCardProps {
  data: DeviceNodeData
  edges: Edge<LinkEdgeData>[]
  nodeId: string
  x: number
  y: number
}

function formatShortUptime(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

/**
 * Floating tooltip card shown on mouse hover over a device node in the map.
 * Rendered at the viewport level (position: fixed) so React Flow transforms
 * and canvas overflow never clip it.
 */
export function DeviceHoverCard({ data, edges, nodeId, x, y }: DeviceHoverCardProps) {
  const t = useT()
  const { device, metrics, monitors, security } = data
  const iconName = pickDeviceIcon(device)
  const cpu = metrics.cpu_percent
  const mem = metrics.mem_percent
  const rtt = metrics.latency_ms
  const uptime = metrics.uptime_seconds

  const connectedLinks = edges.filter((e) => e.source === nodeId || e.target === nodeId).slice(0, 4)
  const switchUplinks = (() => {
    const out: Array<{ switchName: string; portName: string; vlan?: number; localIface?: string }> = []
    const raw = device.config?.switch_uplinks
    if (raw && typeof raw === 'object') {
      for (const [iface, val] of Object.entries(raw as Record<string, unknown>)) {
        if (val && typeof val === 'object') {
          const rec = val as Record<string, unknown>
          const portName = typeof rec.switch_port_name === 'string' ? rec.switch_port_name.trim() : ''
          const switchName = typeof rec.switch_name === 'string' ? rec.switch_name.trim() : ''
          const vlan = typeof rec.vlan === 'number' && rec.vlan > 0 ? rec.vlan : undefined
          if (portName) out.push({ switchName, portName, vlan, localIface: iface })
        }
      }
    }
    if (out.length === 0) {
      for (const e of connectedLinks) {
        const lk = e.data?.link
        if (!lk) continue
        const isSrc = e.source === nodeId
        const peerPort = isSrc ? lk.target_interface_name : lk.source_interface_name
        const peerName = isSrc ? e.data?.targetName : e.data?.sourceName
        const localPort = isSrc ? lk.source_interface_name : lk.target_interface_name
        if (peerPort) {
          out.push({ switchName: peerName || '', portName: peerPort, localIface: localPort })
          break
        }
      }
    }
    return out
  })()
  const monitorItems = monitors?.items ?? []
  const visibleMonitors = monitorItems.slice(0, 7)
  const extraMonitors = Math.max(0, (monitors?.total ?? 0) - visibleMonitors.length)

  const vendorModel = [device.vendor, device.model].filter(Boolean).join(' · ')

  // Position smartly so the card never overflows viewport edges.
  const cardWidth = 310
  const estHeight = 290 + visibleMonitors.length * 18 + connectedLinks.length * 18
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800

  let left = x + 18
  if (left + cardWidth + 12 > vw) {
    left = Math.max(12, x - cardWidth - 18)
  }
  let top = y - 16
  if (top + estHeight + 12 > vh) {
    top = Math.max(12, vh - estHeight - 14)
  }
  if (top < 12) top = 12

  return (
    <div
      className={`device-hover-card status-border-${device.status}`}
      style={{ left, top, width: cardWidth }}
      role="tooltip"
    >
      <div className="dhc-head">
        <span className={`dhc-hw-badge status-${device.status}`}>
          <HardwareSvg kind={iconName} width={44} height={24} />
        </span>
        <div className="dhc-title">
          <strong>{device.name}</strong>
          <span className="dhc-sub">
            {vendorModel || device.os || t('Dispositivo de red')}
          </span>
        </div>
        <span className={`dhc-status-pill status-${device.status}`}>
          <span className={`dot status-${device.status}`} />
          {statusLabel(device.status)}
        </span>
      </div>

      <div className="dhc-kv-grid">
        <div>
          <span>IP</span>
          <b className="mono">{device.primary_ip || '—'}</b>
        </div>
        <div>
          <span>MAC</span>
          <b className="mono">{device.mac || '—'}</b>
        </div>
        <div>
          <span>{t('Latencia')}</span>
          <b className="mono">{rtt === undefined ? '—' : `${rtt.toFixed(1)} ms`}</b>
        </div>
        <div>
          <span>{t('Uptime')}</span>
          <b className="mono">{formatShortUptime(uptime)}</b>
        </div>
      </div>

      {switchUplinks.length > 0 ? (
        <div className="dhc-section" style={{ paddingTop: 6 }}>
          <div className="dhc-section-head">
            <span>{t('Boca de Switch')}</span>
            <span className="mono" style={{ color: 'var(--info)', fontSize: 11 }}>
              {switchUplinks
                .map(
                  (u) =>
                    `${u.switchName ? `${u.switchName} · ` : ''}${u.portName}${u.vlan ? ` (VLAN ${u.vlan})` : ''}`,
                )
                .join(' / ')}
            </span>
          </div>
        </div>
      ) : null}

      {cpu !== undefined || mem !== undefined ? (
        <div className="dhc-bars">
          <div className="dhc-bar-row">
            <span>CPU</span>
            <div className="dhc-bar-track">
              <div
                className="dhc-bar-fill"
                style={{
                  width: `${Math.min(100, Math.max(0, cpu ?? 0))}%`,
                  background: (cpu ?? 0) > 85 ? 'var(--danger)' : (cpu ?? 0) > 65 ? 'var(--warning)' : 'var(--accent)',
                }}
              />
            </div>
            <b className="mono">{formatPercent(cpu)}</b>
          </div>
          <div className="dhc-bar-row">
            <span>RAM</span>
            <div className="dhc-bar-track">
              <div
                className="dhc-bar-fill"
                style={{
                  width: `${Math.min(100, Math.max(0, mem ?? 0))}%`,
                  background: (mem ?? 0) > 85 ? 'var(--danger)' : (mem ?? 0) > 70 ? 'var(--warning)' : 'var(--info)',
                }}
              />
            </div>
            <b className="mono">{formatPercent(mem)}</b>
          </div>
        </div>
      ) : null}

      {monitors && monitors.total > 0 ? (
        <div className="dhc-section">
          <div className="dhc-section-head">
            <span>{t('Servicios')}</span>
            <span className={`dhc-srv-summary ${monitors.down > 0 ? 'is-bad' : 'is-ok'}`}>
              {monitors.up}/{monitors.total} OK{monitors.down > 0 ? ` · ${monitors.down} ${t('caídos')}` : ''}
            </span>
          </div>
          {visibleMonitors.length > 0 ? (
            <div className="dhc-services">
              {visibleMonitors.map((srv) => (
                <div key={srv.id} className={`dhc-srv-row srv-${srv.status}`}>
                  <span className={`dot status-${srv.status === 'up' ? 'up' : srv.status === 'down' ? 'down' : 'unknown'}`} />
                  <span className="dhc-srv-name">{srv.name}</span>
                  <span className="dhc-srv-val mono">
                    {srv.status === 'down'
                      ? srv.error
                        ? srv.error.slice(0, 22)
                        : t('Caído')
                      : srv.value_ms != null
                        ? `${srv.value_ms.toFixed(1)} ms`
                        : 'OK'}
                  </span>
                </div>
              ))}
              {extraMonitors > 0 ? (
                <div className="dhc-more">+{extraMonitors} {t('servicios más')}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {connectedLinks.length > 0 ? (
        <div className="dhc-section">
          <div className="dhc-section-head">
            <span>{t('Enlaces')}</span>
            <span className="muted">{connectedLinks.length}</span>
          </div>
          <div className="dhc-links">
            {connectedLinks.map((edge) => {
              const m = edge.data?.metrics
              const lbl = edge.data?.link.label || t('Enlace')
              return (
                <div key={edge.id} className="dhc-link-row">
                  <span className={`dot status-${m?.status === 'up' ? 'up' : m?.status === 'down' ? 'down' : 'unknown'}`} />
                  <span className="dhc-link-name">{lbl}</span>
                  <span className="dhc-link-traffic mono">
                    {m && (m.rx_bps > 0 || m.tx_bps > 0)
                      ? `↓${formatBps(m.rx_bps)} ↑${formatBps(m.tx_bps)}`
                      : m?.status === 'down'
                        ? t('Caído')
                        : '—'}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="dhc-foot">
        <span>{t('Visto')}: {relativeTime(device.last_seen_at)}</span>
        {security && security.last_24h > 0 ? (
          <span className="dhc-sec-count">{security.last_24h} ev. seg.</span>
        ) : (
          <span>{t('Clic para editar · Clic der. menú')}</span>
        )}
      </div>
    </div>
  )
}

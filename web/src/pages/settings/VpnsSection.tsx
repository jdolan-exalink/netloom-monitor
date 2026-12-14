import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api/client'
import type { Device, VPNKind, VPNService, VPNTrafficResponse } from '../../api/types'
import { Icon } from '../../components/Icons'
import { VpnPeersTable } from '../../components/VpnPeers'
import { useT } from '../../i18n'
import { useRealtime } from '../../realtime/RealtimeContext'
import { formatBytes, formatDateTime, relativeTime } from '../../utils/format'
import { ResultBox, SectionHead, StatusChip, type ChipState } from './common'
import { VpnForm } from './VpnForm'
import { kindLabel, VPN_PROVIDERS } from './vpnProviders'

export { kindLabel }

interface Props {
  devices: Device[]
  canWrite: boolean
  reload: () => Promise<void>
}

type View = 'list' | 'detail' | 'form'

function fail(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

function serviceChip(
  service: VPNService,
  t: ReturnType<typeof useT>,
): { state: ChipState; label: string } {
  if (!service.has_credential) return { state: 'error', label: t('Sin credencial') }
  if (service.last_status === 'ok') return { state: 'ok', label: t('OK') }
  if (service.last_status === 'error') return { state: 'error', label: t('Error') }
  return { state: 'pending', label: t('Pendiente') }
}

/**
 * Configuración → VPNs: every VPN control plane the tenant monitors
 * (NetBird, NetLoom 2.0, WireGuard on MikroTik or OPNsense), the users
 * currently online on each one and their traffic history.
 */
export function VpnsSection({ devices, canWrite, reload }: Props) {
  const t = useT()
  const { subscribe } = useRealtime()

  const [services, setServices] = useState<VPNService[] | null>(null)
  const [view, setView] = useState<View>('list')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [initialKind, setInitialKind] = useState<VPNKind>('netbird')
  const [traffic, setTraffic] = useState<VPNTrafficResponse | null>(null)
  const [hours, setHours] = useState(24)
  const [busy, setBusy] = useState<'delete' | 'refresh' | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const { items } = await api.vpnServices()
      setServices(items)
      setError('')
    } catch (err) {
      setError(fail(err, 'No se pudo cargar los servicios VPN'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // The background poller broadcasts every snapshot: keep the list live.
  useEffect(
    () =>
      subscribe('', (message) => {
        if (message.type === 'vpn.service') void load()
      }),
    [subscribe, load],
  )

  // Deep links such as /settings?section=vpns&new=netbird open the form with
  // the provider already selected (dashboard card, docs, another tab).
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    const wanted = searchParams.get('new')
    if (!wanted || !canWrite) return
    if (!VPN_PROVIDERS.some((option) => option.kind === wanted)) return
    setInitialKind(wanted as VPNKind)
    setEditingId(null)
    setView('form')
    const next = new URLSearchParams(searchParams)
    next.delete('new')
    setSearchParams(next, { replace: true })
  }, [searchParams, canWrite, setSearchParams])

  const selected = services?.find((service) => service.id === selectedId) ?? null
  const editingService = services?.find((service) => service.id === editingId) ?? null

  const loadTraffic = useCallback(async (id: string, span: number) => {
    try {
      setTraffic(await api.vpnServiceTraffic(id, span))
    } catch {
      setTraffic(null)
    }
  }, [])

  useEffect(() => {
    if (view === 'detail' && selectedId) void loadTraffic(selectedId, hours)
  }, [view, selectedId, hours, loadTraffic])

  function openCreate(kind: VPNKind = 'netbird') {
    setInitialKind(kind)
    setEditingId(null)
    setError('')
    setView('form')
  }

  function openEdit(service: VPNService) {
    setEditingId(service.id)
    setError('')
    setView('form')
  }

  function openDetail(service: VPNService) {
    setSelectedId(service.id)
    setTraffic(null)
    setView('detail')
  }

  async function refresh() {
    if (!selectedId) return
    setBusy('refresh')
    setError('')
    try {
      const result = await api.refreshVPNService(selectedId)
      if (!result.ok) setError(result.hint || result.error || t('No se pudo actualizar el servicio'))
      await load()
      await loadTraffic(selectedId, hours)
    } catch (err) {
      setError(fail(err, 'No se pudo actualizar el servicio'))
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    if (!selectedId) return
    setBusy('delete')
    setError('')
    try {
      await api.deleteVPNService(selectedId)
      await load()
      await reload()
      setView('list')
      setSelectedId(null)
    } catch (err) {
      setError(fail(err, 'No se pudo eliminar el servicio VPN'))
    } finally {
      setBusy(null)
    }
  }

  /* ------------------------------------------------------------------ form */

  if (view === 'form') {
    return (
      <VpnForm
        key={editingService ? editingService.id : `new-${initialKind}`}
        devices={devices}
        editingService={editingService}
        initialKind={initialKind}
        onCancel={() => setView(selectedId && editingService ? 'detail' : 'list')}
        onSaved={async () => {
          await load()
          await reload()
          setView('list')
        }}
      />
    )
  }

  /* ---------------------------------------------------------------- detail */

  if (view === 'detail' && selected) {
    const chip = serviceChip(selected, t)
    const perUserTraffic = Boolean(selected.capabilities?.per_user_traffic)
    return (
      <section className="panel" data-section="vpn-detail">
        <div className="panel-head">
          <button className="button ghost small" type="button" onClick={() => setView('list')}>
            ← {t('Volver')}
          </button>
          <h2>{selected.name}</h2>
          <StatusChip state={chip.state} label={chip.label} />
        </div>

        <div className="integration-title" style={{ marginBottom: 12 }}>
          <Icon name="shield" size={18} />
          <div>
            <h3>{kindLabel(selected.kind)}</h3>
            <p className="mono">{selected.base_url}</p>
          </div>
        </div>

        <div className="summary-metrics">
          <div>
            <span>{t('Usuarios en línea')}</span>
            <strong>
              {selected.peers_online}/{selected.peers_total}
            </strong>
            <small className="muted">{t('según el último sondeo')}</small>
          </div>
          <div>
            <span>{t('↓ Recibido')}</span>
            <strong>{perUserTraffic ? formatBytes(selected.rx_bytes) : 'n/d'}</strong>
            <small className="muted">{t('acumulado')}</small>
          </div>
          <div>
            <span>{t('↑ Enviado')}</span>
            <strong>{perUserTraffic ? formatBytes(selected.tx_bytes) : 'n/d'}</strong>
            <small className="muted">{t('acumulado')}</small>
          </div>
          <div>
            <span>{t('Último sondeo')}</span>
            <strong>{selected.last_checked_at ? relativeTime(selected.last_checked_at) : '—'}</strong>
            <small className="muted">
              {selected.last_checked_at ? formatDateTime(selected.last_checked_at) : t('sin datos')}
            </small>
          </div>
        </div>

        {selected.last_status === 'error' ? (
          <ResultBox kind="error" title={selected.last_error || t('Último sondeo falló')} />
        ) : null}
        {!selected.has_credential ? (
          <ResultBox kind="error" title={t('Falta la credencial guardada; volvé a cargarla.')} />
        ) : null}
        {error ? <ResultBox kind="error" title={error} /> : null}

        <div className="setup-actions" style={{ marginBottom: 12 }}>
          <button
            className="button primary"
            type="button"
            disabled={Boolean(busy) || !canWrite}
            onClick={() => void refresh()}
          >
            {busy === 'refresh' ? t('Actualizando…') : t('Actualizar ahora')}
          </button>
          {canWrite ? (
            <button className="button ghost" type="button" onClick={() => openEdit(selected)}>
              {t('Editar')}
            </button>
          ) : null}
          {canWrite ? (
            <button
              className="button ghost"
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void remove()}
            >
              {busy === 'delete' ? t('Eliminando…') : t('Eliminar')}
            </button>
          ) : null}
          <span className="hint">{t('Rango:')}</span>
          {[1, 24, 168].map((span) => (
            <button
              key={span}
              className={`button small${hours === span ? ' primary' : ' ghost'}`}
              type="button"
              onClick={() => setHours(span)}
            >
              {span === 1 ? t('1 h') : span === 24 ? t('24 h') : t('7 días')}
            </button>
          ))}
        </div>

        <div className="panel-head">
          <h3>{t('Usuarios conectados')}</h3>
          {!perUserTraffic ? (
            <span className="hint">{t('Este proveedor no reporta bytes por usuario.')}</span>
          ) : null}
        </div>
        <VpnPeersTable peers={selected.peers} history={perUserTraffic ? traffic : null} />
      </section>
    )
  }

  /* ------------------------------------------------------------------ list */

  const totalOnline = services?.reduce((sum, service) => sum + service.peers_online, 0) ?? 0

  return (
    <div className="stack">
      <SectionHead
        title={t('VPNs')}
        description={t(
          'Varios servicios de VPN en paralelo: NetBird, NetLoom 2.0 y WireGuard sobre MikroTik u OPNsense, con usuarios en línea y tráfico por usuario.',
        )}
      />

      <div className="setup-actions">
        <span className="hint">
          {services
            ? t('{n} servicios · {o} usuarios en línea', {
                n: services.length,
                o: totalOnline,
              })
            : t('Cargando…')}
        </span>
        {canWrite ? (
          <button className="button primary" type="button" onClick={() => openCreate()}>
            + {t('Agregar servicio VPN')}
          </button>
        ) : null}
      </div>

      {error ? <ResultBox kind="error" title={error} /> : null}

      {services === null ? (
        <p className="hint">{t('Cargando…')}</p>
      ) : services.length === 0 ? (
        <section className="panel">
          <p className="hint" style={{ marginBottom: 12 }}>
            {t(
              'Todavía no hay servicios VPN configurados. Elegí un proveedor para conectar en pocos pasos:',
            )}
          </p>
          {canWrite ? (
            <div className="vpn-kind-grid">
              {VPN_PROVIDERS.map((option) => (
                <button
                  key={option.kind}
                  type="button"
                  className="vpn-kind-card"
                  onClick={() => openCreate(option.kind)}
                >
                  <Icon name="shield" size={17} />
                  <strong>{option.label}</strong>
                  <small>{t(option.blurb)}</small>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : (
        <div className="settings-cards">
          {services.map((service) => {
            const chip = serviceChip(service, t)
            const perUserTraffic = Boolean(service.capabilities?.per_user_traffic)
            return (
              <section key={service.id} className="summary-card">
                <header>
                  <Icon name="shield" size={16} />
                  <h3>{service.name}</h3>
                  <StatusChip state={chip.state} label={chip.label} />
                </header>
                <p className="hint">
                  {kindLabel(service.kind)} · <span className="mono">{service.base_url}</span>
                </p>
                <div className="summary-metrics">
                  <div>
                    <span>{t('En línea')}</span>
                    <strong>
                      {service.peers_online}/{service.peers_total}
                    </strong>
                    <small className="muted">{t('usuarios')}</small>
                  </div>
                  <div>
                    <span>{t('↓ / ↑')}</span>
                    <strong>{perUserTraffic ? formatBytes(service.rx_bytes) : 'n/d'}</strong>
                    <small className="muted">
                      {perUserTraffic ? `↑ ${formatBytes(service.tx_bytes)}` : t('sin contadores')}
                    </small>
                  </div>
                  <div>
                    <span>{t('Último sondeo')}</span>
                    <strong>
                      {service.last_checked_at ? relativeTime(service.last_checked_at) : '—'}
                    </strong>
                    <small className="muted">
                      {service.last_error ||
                        t('cada {n} s', { n: service.interval_seconds })}
                    </small>
                  </div>
                </div>
                <button className="button ghost small" type="button" onClick={() => openDetail(service)}>
                  {t('Ver usuarios y tráfico')} →
                </button>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

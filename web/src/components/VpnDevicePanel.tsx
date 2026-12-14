import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { Device, VPNService } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useT } from '../i18n'
import { formatBytes, relativeTime } from '../utils/format'
import { EmptyState } from './Indicators'
import { Icon } from './Icons'
import { matchVpnServicesToMapDevices } from './MapVpnDrawer'
import { VpnPeersTable } from './VpnPeers'

interface Props {
  device: Device
}

/**
 * VPN tab of the device inspector: shows VPN services linked to (or
 * auto-matched with) this device, their live online users and traffic, and
 * lets operators bind or unbind a VPN service in one click.
 */
export function VpnDevicePanel({ device }: Props) {
  const t = useT()
  const { canWrite } = useAuth()
  const [allServices, setAllServices] = useState<VPNService[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const { items } = await api.vpnServices()
      setAllServices(items)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los servicios VPN')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function refresh(serviceID: string) {
    setBusy(serviceID)
    setError('')
    try {
      const report = await api.refreshVPNService(serviceID)
      if (!report.ok) setError(report.hint || report.error || t('No se pudo actualizar el servicio VPN'))
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el servicio VPN')
    } finally {
      setBusy(null)
    }
  }

  async function bindService(svc: VPNService, deviceId: string | undefined) {
    setBusy(svc.id)
    setError('')
    try {
      await api.updateVPNService(svc.id, {
        name: svc.name,
        kind: svc.kind,
        auth_mode: svc.auth_mode,
        base_url: svc.base_url,
        device_id: deviceId,
        verify_tls: svc.verify_tls,
        interval_seconds: svc.interval_seconds,
        enabled: svc.enabled,
      })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo vincular el equipo'))
    } finally {
      setBusy(null)
    }
  }

  if (allServices === null) {
    return <p className="hint">{t('Cargando…')}</p>
  }

  const matched = matchVpnServicesToMapDevices(allServices, [device]).filter(
    (b) => b.device?.id === device.id,
  )
  const otherServices = allServices.filter(
    (s) => !matched.some((b) => b.service.id === s.id),
  )

  if (matched.length === 0) {
    return (
      <div className="stack">
        {error ? <div className="form-error">{error}</div> : null}
        <EmptyState title={t('Sin servicios VPN vinculados')}>
          <p>
            {t(
              'Vinculá un servicio VPN a este equipo para ver sus usuarios en línea directo en el mapa.',
            )}
          </p>
          {canWrite && otherServices.length > 0 ? (
            <div className="stack" style={{ marginTop: 10 }}>
              {otherServices.map((svc) => (
                <button
                  key={svc.id}
                  type="button"
                  className="button ghost small"
                  disabled={busy === svc.id}
                  onClick={() => void bindService(svc, device.id)}
                >
                  <i className="dot status-vpn" aria-hidden="true" />{' '}
                  {t('Vincular {name}', { name: svc.name })} ({svc.peers_online}/{svc.peers_total})
                </button>
              ))}
            </div>
          ) : (
            <Link className="button ghost small" to="/settings?section=vpns" style={{ marginTop: 8 }}>
              {t('Configurar VPNs')} ↗
            </Link>
          )}
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="stack">
      {error ? <div className="form-error">{error}</div> : null}

      {matched.map(({ service, explicit }) => (
        <section key={service.id} className="mk-card">
          <div className="mk-card-head">
            <div>
              <h3>{service.name}</h3>
              <small className="muted mono">{service.base_url}</small>
            </div>
            <div className="action-row">
              <span className={`dot ${service.last_status === 'ok' ? 'status-up' : 'status-down'}`} />
              <span className="muted">
                {t('{o}/{n} en línea', { o: service.peers_online, n: service.peers_total })}
              </span>
              <button
                className="button ghost tiny"
                type="button"
                disabled={busy === service.id}
                onClick={() => void refresh(service.id)}
              >
                {busy === service.id ? t('Actualizando…') : t('Actualizar')}
              </button>
            </div>
          </div>

          {!explicit && canWrite ? (
            <div className="map-vpn-link-row">
              <span className="hint">{t('Detectado automáticamente para este equipo.')}</span>
              <button
                type="button"
                className="button ghost tiny"
                disabled={busy === service.id}
                onClick={() => void bindService(service, device.id)}
              >
                {t('Fijar vínculo')}
              </button>
            </div>
          ) : null}

          {service.last_status === 'error' && service.last_error ? (
            <div className="form-error">{service.last_error}</div>
          ) : null}

          <div className="summary-metrics">
            <div>
              <span>{t('↓ Recibido')}</span>
              <strong>
                {service.capabilities?.per_user_traffic ? formatBytes(service.rx_bytes) : 'n/d'}
              </strong>
              <small className="muted">{t('acumulado')}</small>
            </div>
            <div>
              <span>{t('↑ Enviado')}</span>
              <strong>
                {service.capabilities?.per_user_traffic ? formatBytes(service.tx_bytes) : 'n/d'}
              </strong>
              <small className="muted">{t('acumulado')}</small>
            </div>
            <div>
              <span>{t('Último sondeo')}</span>
              <strong>{service.last_checked_at ? relativeTime(service.last_checked_at) : '—'}</strong>
              <small className="muted">{t('cada {n} s', { n: service.interval_seconds })}</small>
            </div>
          </div>

          <VpnPeersTable peers={service.peers} compact />

          <p className="hint">
            <Icon name="shield" size={13} />{' '}
            {t('Los datos salen de la API del proveedor; nada se modifica en el equipo.')}
          </p>
        </section>
      ))}
    </div>
  )
}

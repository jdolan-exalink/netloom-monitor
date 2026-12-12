import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { DiscoveredHost, DiscoveryScanResult } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { PageHeader } from '../components/AppShell'
import { Icon } from '../components/Icons'
import { EmptyState } from '../components/Indicators'
import { useT } from '../i18n'

export function DiscoveryPage() {
  const { sites, canWrite } = useAuth()
  const navigate = useNavigate()
  const t = useT()

  const [cidr, setCidr] = useState('192.168.1.0/24')
  const [community, setCommunity] = useState('public')
  const [timeoutMs, setTimeoutMs] = useState('1200')
  const [scanning, setScanning] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [scan, setScan] = useState<DiscoveryScanResult | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '')
  const [createMap, setCreateMap] = useState(true)
  const [mapName, setMapName] = useState('')
  const [applied, setApplied] = useState<{
    devices_created: number
    devices_reused: number
    interfaces_created: number
    monitors_created: number
    links_created: number
    map_id?: string
    map_name?: string
  } | null>(null)

  async function runScan(e: FormEvent) {
    e.preventDefault()
    setScanning(true)
    setError('')
    setApplied(null)
    try {
      const res = await api.discoveryScan({
        cidr: cidr.trim(),
        snmp_community: community.trim(),
        timeout_ms: Number(timeoutMs) || 1200,
      })
      setScan(res)
      setSelected(new Set(res.hosts.map((h) => h.ip)))
      if (!mapName) setMapName(`Red ${res.cidr}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo ejecutar el descubrimiento'))
    } finally {
      setScanning(false)
    }
  }

  function toggleHost(ip: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(ip)) next.delete(ip)
      else next.add(ip)
      return next
    })
  }

  async function applySelected() {
    if (!scan) return
    const chosen: DiscoveredHost[] = scan.hosts.filter((h) => selected.has(h.ip))
    if (chosen.length === 0) return
    setApplying(true)
    setError('')
    try {
      const res = await api.discoveryApply({
        site_id: siteId || undefined,
        create_map: createMap,
        map_name: mapName.trim() || undefined,
        snmp_community: community.trim() || undefined,
        hosts: chosen,
        links: scan.links,
      })
      setApplied(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo importar los equipos descubiertos'))
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="stack">
      <PageHeader
        title={t('Auto-Descubrimiento de Red')}
        subtitle={t('Escaneá una subred (ICMP + TCP + SNMP + LLDP/CDP), detectá fabricantes e interfaces y generá el mapa automáticamente.')}
      />

      {error ? <div className="form-error">{error}</div> : null}

      <div className="card">
        <form className="form-grid" onSubmit={runScan}>
          <label className="field">
            <span>{t('Subred CIDR o IP *')}</span>
            <input
              required
              value={cidr}
              placeholder="10.87.0.0/24"
              onChange={(e) => setCidr(e.target.value)}
              disabled={scanning || !canWrite}
            />
          </label>
          <label className="field">
            <span>{t('Comunidad SNMP v2c (opcional)')}</span>
            <input
              value={community}
              placeholder="public"
              onChange={(e) => setCommunity(e.target.value)}
              disabled={scanning || !canWrite}
            />
          </label>
          <label className="field">
            <span>{t('Timeout (ms)')}</span>
            <input
              type="number"
              min={300}
              max={8000}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(e.target.value)}
              disabled={scanning || !canWrite}
            />
          </label>
          <div className="field">
            <span>&nbsp;</span>
            <button className="button primary" type="submit" disabled={scanning || !canWrite}>
              {scanning ? t('Escaneando red…') : t('Escanear subred')}
            </button>
          </div>
        </form>
        <p className="hint">
          {t('Máximo /22 (1024 hosts) por escaneo. Se detectan puertos abiertos, fabricante por OID/OUI, interfaces SNMP y vecinos LLDP/CDP.')}
        </p>
      </div>

      {applied ? (
        <div className="setup-result">
          <div className="setup-result-head">
            <Icon name="check" size={16} />
            <strong>{t('Equipos y mapa creados')}</strong>
          </div>
          <p>
            {t('{d} nuevos · {r} existentes · {i} interfaces · {m} monitores · {l} enlaces', {
              d: applied.devices_created,
              r: applied.devices_reused,
              i: applied.interfaces_created,
              m: applied.monitors_created,
              l: applied.links_created,
            })}
          </p>
          {applied.map_id ? (
            <button className="button primary small" onClick={() => navigate(`/maps/${applied.map_id}`)}>
              {t('Abrir mapa "{name}"', { name: applied.map_name || 'Mapa' })}
            </button>
          ) : null}
        </div>
      ) : null}

      {scan ? (
        <div className="card stack">
          <div className="action-row" style={{ justifyContent: 'space-between' }}>
            <div>
              <strong>
                {t('{found} equipos encontrados de {scanned} IPs ({ms} ms)', {
                  found: scan.hosts.length,
                  scanned: scan.scanned,
                  ms: scan.duration_ms,
                })}
              </strong>
              {scan.links.length > 0 ? (
                <span className="badge" style={{ marginLeft: 8 }}>
                  {t('{n} enlaces L2 detectados', { n: scan.links.length })}
                </span>
              ) : null}
            </div>
            <div className="action-row">
              <label className="check-field">
                <input type="checkbox" checked={createMap} onChange={(e) => setCreateMap(e.target.checked)} />
                {t('Crear mapa automático')}
              </label>
              {createMap ? (
                <input
                  value={mapName}
                  onChange={(e) => setMapName(e.target.value)}
                  placeholder={t('Nombre del mapa')}
                  style={{ width: 200 }}
                />
              ) : null}
              {sites.length > 0 ? (
                <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              ) : null}
              <button
                className="button primary"
                type="button"
                disabled={applying || selected.size === 0 || !canWrite}
                onClick={() => void applySelected()}
              >
                {applying
                  ? t('Importando…')
                  : t('Importar {n} equipos y aplicar plantillas', { n: selected.size })}
              </button>
            </div>
          </div>

          {scan.hosts.length === 0 ? (
            <EmptyState title={t('Sin equipos activos')}>
              {t('Ningún host respondió en el rango indicado. Verificá la subred o el firewall local.')}
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        checked={selected.size === scan.hosts.length}
                        onChange={(e) =>
                          setSelected(e.target.checked ? new Set(scan.hosts.map((h) => h.ip)) : new Set())
                        }
                      />
                    </th>
                    <th>IP</th>
                    <th>{t('Nombre')}</th>
                    <th>{t('Fabricante')}</th>
                    <th>{t('Plantilla')}</th>
                    <th>SNMP</th>
                    <th>{t('Puertos')}</th>
                    <th>{t('Interfaces')}</th>
                    <th>RTT</th>
                  </tr>
                </thead>
                <tbody>
                  {scan.hosts.map((h) => (
                    <tr key={h.ip}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.has(h.ip)}
                          onChange={() => toggleHost(h.ip)}
                        />
                      </td>
                      <td className="mono"><strong>{h.ip}</strong></td>
                      <td>
                        <div>{h.hostname || '—'}</div>
                        {h.mac ? <small className="mono muted">{h.mac}</small> : null}
                      </td>
                      <td>{h.vendor || '—'}</td>
                      <td><span className="badge">{h.template}</span></td>
                      <td>
                        <span className={`badge ${h.snmp_ok ? 'status-up' : 'status-unknown'}`}>
                          {h.snmp_ok ? 'OK' : '—'}
                        </span>
                      </td>
                      <td className="mono">{h.open_ports?.join(', ') || '—'}</td>
                      <td>{h.interfaces?.length ?? 0}</td>
                      <td className="mono">{h.rtt_ms > 0 ? `${h.rtt_ms.toFixed(1)} ms` : '—'}</td>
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

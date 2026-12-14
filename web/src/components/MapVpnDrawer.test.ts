import { describe, expect, it } from 'vitest'
import type { Device, VPNService } from '../api/types'
import { inferVpnPrefix, isVpnNetworkElement, vpnIconForKind, vpnThemeForKind } from '../flow/NetworkNode'
import { matchVpnServicesToMapDevices, vpnWebAdminUrl } from './MapVpnDrawer'
import { formatConnectedDuration } from './VpnPeers'

function dev(partial: Partial<Device> & { id: string; name: string }): Device {
  return {
    tenant_id: 't1',
    site_id: 's1',
    hostname: '',
    primary_ip: '',
    mac: '',
    vendor: '',
    model: '',
    os: '',
    status: 'up',
    security_status: 'clear',
    source: 'manual',
    approved: true,
    config: {},
    last_seen_at: null,
    created_at: '2026-01-01T00:00:00Z',
    ...partial,
  }
}

function vpn(partial: Partial<VPNService> & { id: string; name: string; kind: VPNService['kind'] }): VPNService {
  return {
    tenant_id: 't1',
    auth_mode: 'pat',
    base_url: 'https://vpn.local',
    verify_tls: true,
    interval_seconds: 60,
    enabled: true,
    last_status: 'ok',
    last_error: '',
    peers_online: 7,
    peers_total: 30,
    rx_bytes: 0,
    tx_bytes: 0,
    capabilities: {},
    peers: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    has_credential: true,
    ...partial,
  }
}

describe('matchVpnServicesToMapDevices', () => {
  it('prefers explicit device_id over heuristics', () => {
    const router = dev({ id: 'd-router', name: 'netbird-router', primary_ip: '10.87.0.20' })
    const server = dev({ id: 'd-server', name: 'netbird-server', primary_ip: '10.87.0.17' })
    const svc = vpn({ id: 'v1', name: 'vpn.uomsantafe.com.ar', kind: 'netbird', device_id: 'd-router' })

    const [binding] = matchVpnServicesToMapDevices([svc], [router, server])
    expect(binding.device?.id).toBe('d-router')
    expect(binding.explicit).toBe(true)
  })

  it('auto-matches an unlinked NetBird service to netbird-server over netbird-router', () => {
    const router = dev({ id: 'd-router', name: 'netbird-router', primary_ip: '10.87.0.20' })
    const server = dev({ id: 'd-server', name: 'netbird-server', primary_ip: '10.87.0.17' })
    const svc = vpn({ id: 'v1', name: 'vpn.uomsantafe.com.ar', kind: 'netbird' })

    const [binding] = matchVpnServicesToMapDevices([svc], [router, server])
    expect(binding.device?.id).toBe('d-server')
    expect(binding.explicit).toBe(false)
  })

  it('auto-matches by IP/hostname from base_url', () => {
    const fw = dev({ id: 'd-fw', name: 'Firewall Principal', primary_ip: '192.168.1.1' })
    const svc = vpn({ id: 'v2', name: 'WG Oficina', kind: 'opnsense_wg', base_url: 'https://192.168.1.1' })

    const [binding] = matchVpnServicesToMapDevices([svc], [fw])
    expect(binding.device?.id).toBe('d-fw')
    expect(binding.explicit).toBe(false)
  })
})

describe('VPN exit NetworkNode auto-configuration', () => {
  it('picks provider-specific icons and themes for NetBird, NetLoom and WireGuard', () => {
    expect(vpnIconForKind('netbird')).toBe('devVpnNetbird')
    expect(vpnThemeForKind('netbird')).toBe('netbird')
    expect(vpnIconForKind('netloom')).toBe('devVpnNetloom')
    expect(vpnThemeForKind('netloom')).toBe('netloom')
    expect(vpnIconForKind('mikrotik_wg')).toBe('devVpnWireguard')
    expect(vpnIconForKind('opnsense_wg')).toBe('devVpnWireguard')
    expect(vpnThemeForKind('opnsense_wg')).toBe('wireguard')
  })

  it('detects VPN exit network nodes and infers prefix from peer IPs', () => {
    expect(isVpnNetworkElement({ kind: 'network', label: 'VPNs', config: {} })).toBe(true)
    expect(isVpnNetworkElement({ kind: 'network', label: 'Internet', config: {} })).toBe(false)
    expect(isVpnNetworkElement({ kind: 'network', label: 'Salida', config: { vpn_service_id: 'abc' } })).toBe(true)

    const svc = vpn({
      id: 'v1',
      name: 'vpn.uomsantafe.com.ar',
      kind: 'netbird',
      peers: [{ id: 'p1', name: 'pc-1', ip: '100.89.12.5', online: true, rx_bytes: 0, tx_bytes: 0, has_traffic: false }],
    })
    expect(inferVpnPrefix(svc)).toBe('100.89.0.0/16')
  })

  it('builds safe web admin URLs and formats connected duration', () => {
    expect(vpnWebAdminUrl(vpn({ id: 'v1', name: 'NB', kind: 'netbird', base_url: 'https://vpn.uomsantafe.com.ar/api' }))).toBe(
      'https://vpn.uomsantafe.com.ar',
    )
    expect(vpnWebAdminUrl(vpn({ id: 'v2', name: 'MK', kind: 'mikrotik_wg', base_url: '10.87.0.1' }))).toBe(
      'https://10.87.0.1',
    )
    expect(vpnWebAdminUrl(vpn({ id: 'v3', name: 'Bad', kind: 'netbird', base_url: 'javascript:alert(1)' }))).toBeNull()

    const now = Date.parse('2026-12-13T13:00:00Z')
    expect(formatConnectedDuration('2026-12-13T10:42:00Z', now)).toBe('2h 18m')
    expect(formatConnectedDuration('2026-12-11T09:00:00Z', now)).toBe('2d 4h')
    expect(formatConnectedDuration('2026-12-13T12:59:30Z', now)).toBe('< 1m')
  })
})

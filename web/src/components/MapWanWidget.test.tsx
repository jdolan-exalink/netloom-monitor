import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { MetricSeries, VPNService } from '../api/types'
import type { NetworkNodeWanData } from '../flow/mapUtils'
import { I18nProvider } from '../i18n'
import { computeWanWindowStats } from '../utils/wanAnalytics'
import { VpnKpiCard } from './MapVpnDrawer'
import { MapWanWidget } from './MapWanWidget'

const mkWan = (overrides: Partial<NetworkNodeWanData> = {}): NetworkNodeWanData => ({
  provider: 'Telecom Fibra',
  role: 'primary',
  index: 1,
  status: 'up',
  routerName: 'Mk Router',
  routerElementId: 'el-mk',
  routerDeviceId: 'dev-mk',
  interfaceId: 'if-wan1',
  interfaceName: 'ether6-WAN',
  rxBps: 12_500_000,
  txBps: 4_200_000,
  utilization: 12.5,
  capacityBps: 100_000_000,
  recordedAt: '2026-12-13T01:45:00Z',
  linkId: 'link-wan1',
  elementId: 'el-wan1',
  ...overrides,
})

const sampleSeries: MetricSeries[] = [
  {
    device_id: 'dev-mk',
    interface_id: 'if-wan1',
    metric: 'rx_bps',
    unit: 'bps',
    source: 'snmp',
    points: [
      { t: '2026-12-13T01:41:00Z', v: 8_000_000 },
      { t: '2026-12-13T01:43:00Z', v: 16_000_000 },
      { t: '2026-12-13T01:45:00Z', v: 12_500_000 },
    ],
  },
  {
    device_id: 'dev-mk',
    interface_id: 'if-wan1',
    metric: 'tx_bps',
    unit: 'bps',
    source: 'snmp',
    points: [
      { t: '2026-12-13T01:41:00Z', v: 2_000_000 },
      { t: '2026-12-13T01:43:00Z', v: 5_000_000 },
      { t: '2026-12-13T01:45:00Z', v: 4_200_000 },
    ],
  },
  {
    device_id: 'dev-mk',
    interface_id: 'if-wan1',
    metric: 'if_in_octets',
    unit: 'octets',
    source: 'snmp',
    points: [
      { t: '2026-12-13T01:41:00Z', v: 1_000_000_000 },
      { t: '2026-12-13T01:45:00Z', v: 3_147_483_648 },
    ],
  },
  {
    device_id: 'dev-mk',
    interface_id: 'if-wan1',
    metric: 'if_out_octets',
    unit: 'octets',
    source: 'snmp',
    points: [
      { t: '2026-12-13T01:41:00Z', v: 500_000_000 },
      { t: '2026-12-13T01:45:00Z', v: 1_573_741_824 },
    ],
  },
]

describe('computeWanWindowStats', () => {
  it('computes exact GB transferred from SNMP octet deltas, plus peaks and P95', () => {
    const stats = computeWanWindowStats(sampleSeries, 5, Date.parse('2026-12-13T01:45:00Z'))
    expect(stats.volumeSource).toBe('snmp_counters')
    expect(stats.rxBytes).toBe(2_147_483_648) // 2 GiB
    expect(stats.txBytes).toBe(1_073_741_824) // 1 GiB
    expect(stats.totalBytes).toBe(3_221_225_472) // 3 GiB
    expect(stats.peakRxBps).toBe(16_000_000)
    expect(stats.peakTxBps).toBe(5_000_000)
    expect(stats.buckets).toHaveLength(30)
  })
})

describe('MapWanWidget', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders a WAN KPI card with ISP ‹ › cycling and opens full WAN detail modal with 5m/1h/24h histogram and GBs', async () => {
    const metricsSpy = vi.spyOn(api, 'metrics').mockResolvedValue({ series: sampleSeries })
    const wan1 = mkWan()
    const wan2 = mkWan({
      provider: 'Starlink Backup',
      role: 'backup',
      index: 2,
      interfaceId: 'if-wan2',
      interfaceName: 'ether5-STARLINK',
      rxBps: 500_000,
      txBps: 120_000,
      linkId: 'link-wan2',
      elementId: 'el-wan2',
    })
    const onOpenModal = vi.fn()
    const onSelectWan = vi.fn()

    const { rerender } = render(
      <I18nProvider>
        <MapWanWidget
          mapId="map-1"
          wans={[wan1, wan2]}
          selectedWanId="link-wan1"
          modalOpen={false}
          onOpenModal={onOpenModal}
          onCloseModal={vi.fn()}
          onSelectWan={onSelectWan}
          onFocusNode={vi.fn()}
          routerElements={[]}
          canWrite={true}
          liveTick={1}
          onMapChanged={vi.fn(async () => undefined)}
        />
      </I18nProvider>,
    )

    // KPI card shows ISP 1 of 2 and cycles via › arrow without opening the modal
    expect(screen.getByText('Telecom Fibra')).toBeTruthy()
    expect(screen.getByText('1/2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente WAN' }))
    expect(onSelectWan).toHaveBeenCalledWith('link-wan2')
    expect(onOpenModal).not.toHaveBeenCalled()

    // Clicking the card opens the modal for the active WAN
    fireEvent.click(screen.getByText('Telecom Fibra'))
    expect(onOpenModal).toHaveBeenCalledWith('link-wan1')

    // Open full modal
    rerender(
      <I18nProvider>
        <MapWanWidget
          mapId="map-1"
          wans={[wan1, wan2]}
          selectedWanId="link-wan1"
          modalOpen={true}
          onOpenModal={onOpenModal}
          onCloseModal={vi.fn()}
          onSelectWan={onSelectWan}
          onFocusNode={vi.fn()}
          routerElements={[]}
          canWrite={true}
          liveTick={1}
          onMapChanged={vi.fn(async () => undefined)}
        />
      </I18nProvider>,
    )

    expect(await screen.findByText('3.00 GB')).toBeTruthy()
    expect(screen.getByText('2.00 GB')).toBeTruthy()
    expect(screen.getByText('1.00 GB')).toBeTruthy()

    // Switch histogram to 1h and 24h
    fireEvent.click(screen.getByRole('tab', { name: '1h' }))
    await waitFor(() => {
      expect(metricsSpy).toHaveBeenCalledWith('dev-mk', { interface_id: 'if-wan1', minutes: 60 })
    })
    fireEvent.click(screen.getByRole('tab', { name: '24h' }))
    await waitFor(() => {
      expect(metricsSpy).toHaveBeenCalledWith('dev-mk', { interface_id: 'if-wan1', minutes: 1440 })
    })
  })
})

describe('VpnKpiCard', () => {
  it('cycles between multiple VPN services with ‹ › arrows and opens VPN modal on click', () => {
    const svc1: VPNService = {
      id: 'vpn-1',
      tenant_id: 't-1',
      name: 'NetBird Corp',
      kind: 'netbird',
      auth_mode: 'pat',
      base_url: 'https://vpn.example.com',
      verify_tls: true,
      interval_seconds: 30,
      enabled: true,
      last_status: 'ok',
      last_error: '',
      peers_total: 12,
      peers_online: 7,
      rx_bytes: 0,
      tx_bytes: 0,
      capabilities: {},
      has_credential: true,
      peers: [],
      created_at: '2026-12-13T00:00:00Z',
      updated_at: '2026-12-13T00:00:00Z',
    }
    const svc2: VPNService = {
      ...svc1,
      id: 'vpn-2',
      name: 'WireGuard Backup',
      kind: 'opnsense_wg',
      peers_total: 4,
      peers_online: 2,
    }
    const onOpenModal = vi.fn()

    render(
      <I18nProvider>
        <VpnKpiCard services={[svc1, svc2]} onOpenModal={onOpenModal} />
      </I18nProvider>,
    )

    expect(screen.getByText('NetBird Corp')).toBeTruthy()
    expect(screen.getByText('1/2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente VPN' }))
    expect(screen.getByText('WireGuard Backup')).toBeTruthy()
    expect(screen.getByText('2/2')).toBeTruthy()
    expect(onOpenModal).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('WireGuard Backup'))
    expect(onOpenModal).toHaveBeenCalledWith('vpn-2')
  })
})

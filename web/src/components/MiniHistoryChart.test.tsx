import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { MetricSeries } from '../api/types'
import { I18nProvider } from '../i18n'
import { MiniHistoryChart, selectDeviceChart, sumMetricSeries } from './MiniHistoryChart'

const mkSeries = (metric: string, pts: Array<[string, number]>): MetricSeries => ({
  device_id: 'dev-1',
  interface_id: 'if-1',
  metric,
  unit: 'bps',
  source: 'proxmox',
  points: pts.map(([t, v]) => ({ t, v })),
})

describe('MiniHistoryChart helpers', () => {
  it('sums matching metric series across multiple gateways in aligned buckets', () => {
    const t1 = '2026-12-12T23:00:02Z'
    const t2 = '2026-12-12T23:00:15Z'
    const s1 = mkSeries('rx_bps', [
      [t1, 100_000],
      [t2, 200_000],
    ])
    const s2 = mkSeries('rx_bps', [
      ['2026-12-12T23:00:05Z', 50_000],
      ['2026-12-12T23:00:18Z', 25_000],
    ])

    const merged = sumMetricSeries([s1, s2], 'rx_bps')
    expect(merged).toHaveLength(2)
    expect(merged[0].v).toBe(150_000)
    expect(merged[1].v).toBe(225_000)
  })

  it('selects traffic first, then CPU/RAM, then latency for device popups', () => {
    const id = (s: string) => s
    const t1 = '2026-12-12T23:00:00Z'
    const t2 = '2026-12-12T23:01:00Z'

    const traffic = selectDeviceChart(
      [
        mkSeries('rx_bps', [[t1, 1000], [t2, 2000]]),
        mkSeries('cpu_percent', [[t1, 10], [t2, 20]]),
      ],
      id,
    )
    expect(traffic?.title).toBe('Tráfico · 3m')

    const cpu = selectDeviceChart(
      [mkSeries('cpu_percent', [[t1, 12], [t2, 24]])],
      id,
    )
    expect(cpu?.title).toBe('CPU / RAM · 3m')

    const rtt = selectDeviceChart(
      [mkSeries('latency_ms', [[t1, 1.5], [t2, 2.3]])],
      id,
    )
    expect(rtt?.title).toBe('Latencia · 3m')
  })

  it('renders a 3-minute SVG chart with axis and peak label', () => {
    render(
      <I18nProvider>
        <MiniHistoryChart
          title="Ancho de banda · 3m"
          lines={[
            {
              label: '↓ RX',
              color: '#46cfa4',
              points: [
                { t: '2026-12-12T23:00:00Z', v: 100_000 },
                { t: '2026-12-12T23:01:30Z', v: 250_000 },
                { t: '2026-12-12T23:03:00Z', v: 180_000 },
              ],
            },
          ]}
          formatValue={(v) => `${Math.round(v / 1000)} Kbps`}
        />
      </I18nProvider>,
    )

    expect(screen.getByRole('img', { name: 'Ancho de banda · 3m' })).toBeTruthy()
    expect(screen.getByText('-3m')).toBeTruthy()
    expect(screen.getByText('máx 250 Kbps')).toBeTruthy()
  })
})

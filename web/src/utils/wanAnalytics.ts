import type { MetricPoint, MetricSeries } from '../api/types'
import { sumMetricSeries } from '../components/MiniHistoryChart'

export type WanRangeMinutes = 5 | 60 | 1440 | 10080 | 43200

export interface WanHistogramBucket {
  startMs: number
  endMs: number
  rxBps: number
  txBps: number
  rxBytes: number
  txBytes: number
  hasData: boolean
}

export interface WanWindowStats {
  rxBytes: number
  txBytes: number
  totalBytes: number
  volumeSource: 'snmp_counters' | 'rate_integral'
  avgRxBps: number
  avgTxBps: number
  peakRxBps: number
  peakTxBps: number
  p95RxBps: number
  p95TxBps: number
  sampleCount: number
  uptimePct: number
  buckets: WanHistogramBucket[]
}

/** Computes exact transferred bytes from monotonic octet counter samples,
 * skipping negative jumps caused by router reboots or 32-bit counter wraps. */
function bytesFromOctets(points: MetricPoint[]): number | null {
  if (points.length < 2) return null
  let total = 0
  let counted = 0
  for (let i = 1; i < points.length; i++) {
    const delta = points[i].v - points[i - 1].v
    if (delta >= 0 && Number.isFinite(delta)) {
      total += delta
      counted++
    }
  }
  return counted > 0 ? total : null
}

/** Trapezoidal integration of bits/sec samples into transferred bytes. Gaps
 * longer than 5 minutes are clamped so offline periods never inflate volume. */
function bytesFromBps(points: MetricPoint[]): number {
  if (points.length < 2) return 0
  const MAX_GAP_S = 300
  let bytes = 0
  for (let i = 1; i < points.length; i++) {
    const t0 = Date.parse(points[i - 1].t)
    const t1 = Date.parse(points[i].t)
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) continue
    const dt = Math.min(MAX_GAP_S, (t1 - t0) / 1000)
    const avgBps = (Math.max(0, points[i - 1].v) + Math.max(0, points[i].v)) / 2
    bytes += (avgBps * dt) / 8
  }
  return bytes
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/**
 * Computes transferred volume (bytes/GB), averages, peaks, P95 throughput and
 * time-aligned histogram buckets for a 5m / 1h / 24h WAN window.
 */
export function computeWanWindowStats(
  series: MetricSeries[],
  minutes: WanRangeMinutes,
  nowMs = Date.now(),
): WanWindowStats {
  const rxPts = sumMetricSeries(series, 'rx_bps')
  const txPts = sumMetricSeries(series, 'tx_bps')
  const inOctets = sumMetricSeries(series, 'if_in_octets')
  const outOctets = sumMetricSeries(series, 'if_out_octets')

  const octetRx = bytesFromOctets(inOctets)
  const octetTx = bytesFromOctets(outOctets)
  const useOctets = octetRx !== null && octetTx !== null
  const rxBytes = useOctets ? octetRx : bytesFromBps(rxPts)
  const txBytes = useOctets ? octetTx : bytesFromBps(txPts)

  const rxVals = rxPts.map((p) => Math.max(0, p.v))
  const txVals = txPts.map((p) => Math.max(0, p.v))

  const bucketCount =
    minutes === 5 ? 30 : minutes === 60 ? 40 : minutes === 1440 ? 48 : minutes === 10080 ? 42 : 30
  const windowMs = minutes * 60 * 1000
  const endMs = Math.max(
    nowMs,
    ...rxPts.map((p) => Date.parse(p.t)).filter(Number.isFinite),
    ...txPts.map((p) => Date.parse(p.t)).filter(Number.isFinite),
  )
  const startMs = endMs - windowMs
  const stepMs = windowMs / bucketCount

  const acc = Array.from({ length: bucketCount }, (_, i) => ({
    startMs: startMs + i * stepMs,
    endMs: startMs + (i + 1) * stepMs,
    rxSum: 0,
    rxN: 0,
    txSum: 0,
    txN: 0,
  }))

  for (const pt of rxPts) {
    const ms = Date.parse(pt.t)
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs) continue
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - startMs) / stepMs)))
    acc[idx].rxSum += Math.max(0, pt.v)
    acc[idx].rxN++
  }
  for (const pt of txPts) {
    const ms = Date.parse(pt.t)
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs) continue
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - startMs) / stepMs)))
    acc[idx].txSum += Math.max(0, pt.v)
    acc[idx].txN++
  }

  const bucketSec = stepMs / 1000
  const buckets: WanHistogramBucket[] = acc.map((b) => {
    const rxBps = b.rxN > 0 ? b.rxSum / b.rxN : 0
    const txBps = b.txN > 0 ? b.txSum / b.txN : 0
    const hasData = b.rxN > 0 || b.txN > 0
    return {
      startMs: b.startMs,
      endMs: b.endMs,
      rxBps,
      txBps,
      rxBytes: (rxBps * bucketSec) / 8,
      txBytes: (txBps * bucketSec) / 8,
      hasData,
    }
  })

  const bucketsWithData = buckets.filter((b) => b.hasData).length
  const uptimePct = buckets.length > 0 ? (bucketsWithData / buckets.length) * 100 : 0

  return {
    rxBytes,
    txBytes,
    totalBytes: rxBytes + txBytes,
    volumeSource: useOctets ? 'snmp_counters' : 'rate_integral',
    avgRxBps: average(rxVals),
    avgTxBps: average(txVals),
    peakRxBps: rxVals.length > 0 ? Math.max(...rxVals) : 0,
    peakTxBps: txVals.length > 0 ? Math.max(...txVals) : 0,
    p95RxBps: percentile(rxVals, 95),
    p95TxBps: percentile(txVals, 95),
    sampleCount: Math.max(rxPts.length, txPts.length),
    uptimePct,
    buckets,
  }
}

export function formatBucketTime(ms: number, minutes: WanRangeMinutes): string {
  const d = new Date(ms)
  if (minutes >= 10080) {
    return d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) +
      (minutes === 10080 ? ' ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }) : '')
  }
  if (minutes === 1440) {
    return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return d.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    ...(minutes === 5 ? { second: '2-digit' } : {}),
    hour12: false,
  })
}

export function rangeShortLabel(minutes: WanRangeMinutes): string {
  switch (minutes) {
    case 5:
      return '5m'
    case 60:
      return '1h'
    case 1440:
      return '24h'
    case 10080:
      return '7d'
    case 43200:
      return '30d'
  }
}

export function buildWanCsv(provider: string, stats: WanWindowStats, minutes: WanRangeMinutes): string {
  const header = 'provider,window,bucket_start_iso,bucket_end_iso,rx_bps,tx_bps,rx_bytes,tx_bytes'
  const label = rangeShortLabel(minutes)
  const safeProvider = `"${provider.replace(/"/g, '""')}"`
  const rows = stats.buckets.map((b) =>
    [
      safeProvider,
      label,
      new Date(b.startMs).toISOString(),
      new Date(b.endMs).toISOString(),
      Math.round(b.rxBps),
      Math.round(b.txBps),
      Math.round(b.rxBytes),
      Math.round(b.txBytes),
    ].join(','),
  )
  return [header, ...rows].join('\n')
}

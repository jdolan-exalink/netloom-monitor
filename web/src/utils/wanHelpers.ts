import type { MapElement, MapView, VPNService, WanLiveSample } from '../api/types'
import { isVpnNetworkElement } from '../flow/NetworkNode'
import type { NetworkNodeWanData } from '../flow/mapUtils'

/**
 * Extracts every WAN / ISP exit from a MapView (every non-VPN network cloud
 * linked to a device) and merges 1-second live SNMP readings when available.
 */
export function extractMapWansFromView(
  view: MapView | null,
  liveByIface?: Record<string, WanLiveSample>,
): NetworkNodeWanData[] {
  if (!view) return []

  const devElById = new Map<string, MapElement & { device: NonNullable<MapElement['device']> }>()
  const netEls: MapElement[] = []
  for (const el of view.elements) {
    if (el.kind === 'device' && el.device) {
      devElById.set(el.id, el as MapElement & { device: NonNullable<MapElement['device']> })
    } else if (el.kind === 'network' && !isVpnNetworkElement(el)) {
      netEls.push(el)
    }
  }

  const list: NetworkNodeWanData[] = []
  let idx = 0

  for (const net of netEls) {
    for (const link of view.links) {
      const isTarget = link.target_element_id === net.id
      const isSource = link.source_element_id === net.id
      if (!isTarget && !isSource) continue
      const peerId = isTarget ? link.source_element_id : link.target_element_id
      const routerEl = devElById.get(peerId)
      if (!routerEl) continue

      idx++
      const metrics = link.metrics
      const elCfg = (net.config ?? {}) as Record<string, unknown>
      const linkCfg = (link.config ?? {}) as Record<string, unknown>

      const explicitProvider =
        (typeof elCfg.isp_provider === 'string' && elCfg.isp_provider.trim()) ||
        (typeof linkCfg.isp_provider === 'string' && linkCfg.isp_provider.trim()) ||
        ''
      const provider = explicitProvider || net.label || link.label || `ISP ${idx}`
      const rawRole =
        (typeof elCfg.wan_role === 'string' && elCfg.wan_role) ||
        (typeof linkCfg.wan_role === 'string' && linkCfg.wan_role) ||
        (idx === 1 ? 'primary' : 'backup')
      const role: 'primary' | 'secondary' | 'backup' =
        rawRole === 'backup' || rawRole === 'secondary' ? rawRole : 'primary'

      const ifaceId = isTarget ? (link.source_interface_id ?? null) : (link.target_interface_id ?? null)
      const ifaceName = (isTarget ? link.source_interface_name : link.target_interface_name) || ''
      const cfgCapMbps = Number(elCfg.wan_capacity_mbps)
      const capacityBps =
        (Number.isFinite(cfgCapMbps) && cfgCapMbps > 0 ? cfgCapMbps * 1_000_000 : 0) ||
        metrics?.capacity_bps ||
        Number(linkCfg.capacity_bps) ||
        1_000_000_000

      const live = ifaceId ? liveByIface?.[ifaceId] : undefined
      const rxBps = live?.has_rate ? live.rx_bps : (metrics?.rx_bps ?? 0)
      const txBps = live?.has_rate ? live.tx_bps : (metrics?.tx_bps ?? 0)
      const utilization =
        !live?.has_rate && metrics?.utilization !== undefined && capacityBps === metrics.capacity_bps
          ? metrics.utilization
          : capacityBps > 0
            ? Math.min(100, (Math.max(rxBps, txBps) / capacityBps) * 100)
            : 0
      const rawStatus =
        live && (live.status === 'up' || live.status === 'down')
          ? live.status
          : (metrics?.status ?? 'unknown')
      const status: 'up' | 'down' | 'unknown' =
        rawStatus === 'up' || rawStatus === 'down' ? rawStatus : 'unknown'

      list.push({
        provider,
        role,
        index: idx,
        status,
        routerName: routerEl.device.name,
        routerElementId: peerId,
        routerDeviceId: routerEl.device.id,
        interfaceId: ifaceId,
        interfaceName: ifaceName,
        rxBps,
        txBps,
        utilization,
        capacityBps,
        recordedAt: live?.has_rate ? live.sampled_at : metrics?.recorded_at,
        linkId: link.id,
        elementId: net.id,
        routerIsSource: isTarget,
      })
    }
  }

  return list
}

export interface VpnBandwidthRate {
  rxBps: number
  txBps: number
  hasBandwidth: boolean
}

/**
 * Computes live RX/TX bandwidth (bps) for each VPN service from its linked or
 * auto-matched gateway device(s) on a MapView + 1s live samples, falling back
 * to backend-reported capabilities.
 */
export function computeVpnBandwidthFromView(
  services: VPNService[],
  view: MapView | null,
  liveByIface?: Record<string, WanLiveSample>,
): Map<string, VpnBandwidthRate> {
  const out = new Map<string, VpnBandwidthRate>()
  const mapDevices = (view?.elements ?? [])
    .filter((e): e is MapElement & { device: NonNullable<MapElement['device']> } => e.kind === 'device' && Boolean(e.device))
  const devElIdByDevId = new Map(mapDevices.map((e) => [e.device.id, e.id]))

  const edgeRateForDevice = (deviceId: string): { rx: number; tx: number; has: boolean } => {
    const elId = devElIdByDevId.get(deviceId)
    if (!elId || !view) return { rx: 0, tx: 0, has: false }
    let rx = 0
    let tx = 0
    let has = false
    for (const link of view.links) {
      if (link.source_element_id !== elId && link.target_element_id !== elId) continue
      const srcLive = link.source_interface_id ? liveByIface?.[link.source_interface_id] : undefined
      const tgtLive = link.target_interface_id ? liveByIface?.[link.target_interface_id] : undefined
      const live = srcLive?.has_rate ? srcLive : tgtLive?.has_rate ? tgtLive : (srcLive ?? tgtLive)
      if (live && live.status !== 'down' && live.has_rate) {
        rx += live.rx_bps || 0
        tx += live.tx_bps || 0
        has = true
        continue
      }
      const m = link.metrics
      if (!m || m.status === 'down') continue
      if (m.rx_bps > 0 || m.tx_bps > 0 || m.recorded_at) {
        rx += m.rx_bps || 0
        tx += m.tx_bps || 0
        has = true
      }
    }
    return { rx, tx, has }
  }

  for (const svc of services) {
    let rxBps = 0
    let txBps = 0
    let hasBandwidth = false

    const candidates = svc.device_id
      ? mapDevices.filter((e) => e.device.id === svc.device_id)
      : svc.kind === 'netbird'
        ? mapDevices.filter((e) => /\bnetbird\b/i.test(`${e.device.name} ${e.device.hostname ?? ''}`))
        : svc.kind === 'netloom'
          ? mapDevices.filter((e) => /\bnetloom\b/i.test(`${e.device.name} ${e.device.hostname ?? ''}`))
          : svc.kind === 'opnsense_wg'
            ? mapDevices.filter((e) => /\bopnsense\b/i.test(`${e.device.name} ${e.device.hostname ?? ''}`))
            : []

    for (const el of candidates) {
      const rate = edgeRateForDevice(el.device.id)
      if (rate.has) {
        rxBps += rate.rx
        txBps += rate.tx
        hasBandwidth = true
      }
    }

    if (!hasBandwidth && svc.capabilities) {
      const capRx = Number(svc.capabilities.rx_bps)
      const capTx = Number(svc.capabilities.tx_bps)
      if (Boolean(svc.capabilities.has_bandwidth) || capRx > 0 || capTx > 0) {
        rxBps = Number.isFinite(capRx) ? capRx : 0
        txBps = Number.isFinite(capTx) ? capTx : 0
        hasBandwidth = true
      }
    }

    out.set(svc.id, { rxBps, txBps, hasBandwidth })
  }

  return out
}

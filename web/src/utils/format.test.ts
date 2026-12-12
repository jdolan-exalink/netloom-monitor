import { describe, expect, it } from 'vitest'
import {
  formatBps,
  formatPercent,
  isSimulated,
  relativeTime,
  sourceLabel,
  statusLabel,
  utilizationColor,
} from './format'

describe('formatBps', () => {
  it('formats bits per second with units', () => {
    expect(formatBps(0)).toBe('0 bps')
    expect(formatBps(950)).toBe('950 bps')
    expect(formatBps(1_500_000)).toBe('1.50 Mbps')
    expect(formatBps(212_073_234)).toBe('212 Mbps')
    expect(formatBps(10_000_000_000)).toBe('10.0 Gbps')
  })

  it('handles invalid values', () => {
    expect(formatBps(Number.NaN)).toBe('0 bps')
    expect(formatBps(undefined)).toBe('0 bps')
  })
})

describe('labels', () => {
  it('maps device statuses', () => {
    expect(statusLabel('up')).toBe('Operativo')
    expect(statusLabel('down')).toBe('Caído')
    expect(statusLabel('maintenance')).toBe('Mantenimiento')
    expect(statusLabel('whatever')).toBe('Desconocido')
  })

  it('marks simulated sources', () => {
    expect(isSimulated('simulated')).toBe(true)
    expect(isSimulated('attackmap-simulated')).toBe(true)
    expect(isSimulated('agent-simulated:abc')).toBe(true)
    expect(isSimulated('agent:abc')).toBe(false)
    expect(sourceLabel('simulated')).toBe('SIMULADO')
    expect(sourceLabel('agent:abc')).toBe('AGENTE')
  })

  it('colors utilization thresholds', () => {
    expect(utilizationColor(10)).toBe('var(--success)')
    expect(utilizationColor(70)).toBe('var(--warning)')
    expect(utilizationColor(90)).toBe('var(--danger)')
  })
})

describe('relativeTime', () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  it('describes recent timestamps', () => {
    expect(relativeTime('2026-12-09T11:59:55Z', now)).toBe('ahora')
    expect(relativeTime('2026-12-09T11:59:30Z', now)).toBe('hace 30 s')
    expect(relativeTime('2026-12-09T11:30:00Z', now)).toBe('hace 30 min')
    expect(relativeTime('2026-12-09T09:00:00Z', now)).toBe('hace 3 h')
    expect(relativeTime('2026-12-08T12:00:00Z', now)).toBe('hace 1 d')
  })

  it('handles missing values', () => {
    expect(relativeTime(null, now)).toBe('sin datos')
  })
})

describe('formatPercent', () => {
  it('formats percentages', () => {
    expect(formatPercent(42.345, 1)).toBe('42.3%')
    expect(formatPercent(null)).toBe('—')
  })
})

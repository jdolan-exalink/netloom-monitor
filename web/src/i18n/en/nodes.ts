/**
 * English strings for the map device node (flow/DeviceNode.tsx):
 * Spanish source → English. Keys are self-contained for this component so
 * the file works standalone; entries shared with other dictionaries keep
 * the same value.
 */
export const EN_NODES: Record<string, string> = {
  // Resting card
  'sin IP': 'no IP',
  Operativo: 'Operational',
  'Caído': 'Down',
  Degradado: 'Degraded',
  Mantenimiento: 'Maintenance',
  Desconocido: 'Unknown',

  // Hover popover
  CPU: 'CPU',
  RTT: 'RTT',
  Memoria: 'Memory',
  'Últ. visto': 'Last seen',
  '{n} ev.': '{n} ev.',
  SIMULADO: 'SIMULATED',

  // relativeTime() / statusLabel() helpers used by the popover
  'sin datos': 'no data',
  ahora: 'now',
  'hace {n} s': '{n}s ago',
  'hace {n} min': '{n} min ago',
  'hace {n} h': '{n} h ago',
  'hace {n} d': '{n} d ago',
}

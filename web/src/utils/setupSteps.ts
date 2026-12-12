import type { SetupStatus } from '../api/types'

export type SetupStepId = 'admin' | 'mikrotik' | 'credential' | 'dude' | 'ready'

export interface SetupStepDef {
  id: SetupStepId
  title: string
  subtitle: string
}

/** Orden del asistente de primer arranque. */
export const SETUP_STEPS: SetupStepDef[] = [
  { id: 'admin', title: 'Administrador', subtitle: 'Tenant, sitio y usuario inicial' },
  { id: 'mikrotik', title: 'MikroTik', subtitle: 'Conexión y reglas de monitoreo' },
  { id: 'credential', title: 'Credencial', subtitle: 'Credencial de monitoreo' },
  { id: 'dude', title: 'The Dude', subtitle: 'Inventario y mapa (opcional)' },
  { id: 'ready', title: 'Listo', subtitle: 'Resumen y acceso' },
]

function isDone(id: SetupStepId, status: SetupStatus, completed: SetupStepId[]): boolean {
  if (completed.includes(id)) return true
  switch (id) {
    case 'admin':
      return status.initialized
    case 'mikrotik':
    case 'credential':
      return status.mikrotik_configured
    case 'dude':
      return status.device_count > 0
    case 'ready':
      return false
  }
}

/**
 * Devuelve el siguiente paso pendiente del asistente, saltando los que el
 * estado del backend o la sesión ya satisficieron. Es idempotente: con los
 * mismos argumentos siempre devuelve el mismo paso.
 */
export function nextSetupStep(status: SetupStatus, completed: SetupStepId[]): SetupStepId {
  for (const step of SETUP_STEPS) {
    if (step.id === 'ready') continue
    if (!isDone(step.id, status, completed)) return step.id
  }
  return 'ready'
}

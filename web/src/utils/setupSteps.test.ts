import { describe, expect, it } from 'vitest'
import type { SetupStatus } from '../api/types'
import { nextSetupStep, SETUP_STEPS, type SetupStepId } from './setupSteps'

function status(overrides: Partial<SetupStatus> = {}): SetupStatus {
  return {
    initialized: false,
    mikrotik_configured: false,
    opnsense_configured: false,
    device_count: 0,
    map_count: 0,
    ...overrides,
  }
}

describe('nextSetupStep', () => {
  it('empieza por el administrador en una instalación virgen', () => {
    expect(nextSetupStep(status(), [])).toBe('admin')
    expect(nextSetupStep(status({ map_count: 3 }), ['admin'])).toBe('mikrotik')
  })

  it('salta el administrador cuando la instalación ya está inicializada', () => {
    expect(nextSetupStep(status({ initialized: true }), [])).toBe('mikrotik')
  })

  it('salta MikroTik y credencial cuando ya están configurados', () => {
    expect(nextSetupStep(status({ initialized: true, mikrotik_configured: true }), [])).toBe('dude')
    expect(
      nextSetupStep(status({ initialized: true, mikrotik_configured: true }), ['mikrotik', 'credential']),
    ).toBe('dude')
  })

  it('trata la importación de The Dude como opcional cuando ya hay dispositivos', () => {
    expect(
      nextSetupStep(status({ initialized: true, mikrotik_configured: true, device_count: 4, map_count: 1 }), []),
    ).toBe('ready')
  })

  it('es idempotente: con los mismos argumentos devuelve siempre el mismo paso', () => {
    const current = status({ initialized: true })
    const completed: SetupStepId[] = ['admin']
    const first = nextSetupStep(current, completed)
    expect(nextSetupStep(current, completed)).toBe(first)
    expect(first).toBe('mikrotik')
    expect(nextSetupStep(current, [...completed, 'mikrotik', 'credential'])).toBe('dude')
  })

  it('termina en "ready" cuando todos los pasos están satisfechos', () => {
    const done = status({ initialized: true, mikrotik_configured: true, device_count: 2, map_count: 1 })
    expect(nextSetupStep(done, [])).toBe('ready')
    expect(nextSetupStep(done, ['admin', 'mikrotik', 'credential', 'dude'])).toBe('ready')
  })

  it('mantiene el orden declarado del asistente', () => {
    expect(SETUP_STEPS.map((step) => step.id)).toEqual([
      'admin',
      'mikrotik',
      'credential',
      'dude',
      'ready',
    ])
  })
})

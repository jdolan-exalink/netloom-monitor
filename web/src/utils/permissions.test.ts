import { describe, expect, it } from 'vitest'
import { canManage, canWrite } from './permissions'

describe('permissions', () => {
  it('grants write to operators and above, not to read-only roles', () => {
    expect(canWrite('super_admin')).toBe(true)
    expect(canWrite('tenant_admin')).toBe(true)
    expect(canWrite('noc_operator')).toBe(true)
    expect(canWrite('technician')).toBe(true)
    expect(canWrite('viewer')).toBe(false)
    expect(canWrite('kiosk')).toBe(false)
  })

  it('restricts manage to tenant administrators', () => {
    expect(canManage('super_admin')).toBe(true)
    expect(canManage('tenant_admin')).toBe(true)
    expect(canManage('noc_operator')).toBe(false)
    expect(canManage('technician')).toBe(false)
    expect(canManage('viewer')).toBe(false)
    expect(canManage('kiosk')).toBe(false)
  })

  it('fails closed for missing or unknown roles', () => {
    expect(canWrite(undefined)).toBe(false)
    expect(canWrite(null)).toBe(false)
    expect(canWrite('')).toBe(false)
    expect(canWrite('root')).toBe(false)
    expect(canManage(undefined)).toBe(false)
    expect(canManage('root')).toBe(false)
  })
})

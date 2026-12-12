import { tr } from '../i18n/registry'

/** Human labels for the RBAC roles, shared by the shell and the settings. */
export const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Super Admin',
  tenant_admin: 'Admin de cliente',
  noc_operator: 'Operador NOC',
  technician: 'Técnico',
  viewer: 'Viewer',
  kiosk: 'Kiosco',
}

export function roleLabel(role: string): string {
  return tr(ROLE_LABELS[role] ?? role)
}

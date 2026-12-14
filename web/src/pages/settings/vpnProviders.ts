import type { VPNKind } from '../../api/types'

export interface VPNHelpLink {
  href: string
  label: string
}

export interface VPNProviderDef {
  kind: VPNKind
  label: string
  blurb: string
  urlLabel: string
  urlPlaceholder: string
  urlOptional?: boolean
  /** Default verify_tls for new connections; local routers/firewalls usually use self-signed certs. */
  defaultVerifyTLS: boolean
  /** Whether the provider accepts a simple admin user + password pair. */
  usesUserPass: boolean
  userLabel: string
  userPlaceholder: string
  passwordLabel: string
  helpTitle: string
  helpSteps: string[]
  helpNote?: string
  cliCommand?: string
  cliLabel?: string
  actionLink: (baseURL: string) => VPNHelpLink | null
}

function cleanBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return trimmed.includes('://') ? trimmed : `https://${trimmed}`
}

/**
 * Single declarative catalog for every supported self-hosted VPN provider:
 * connection defaults, credential labels, and step-by-step operator help.
 * All strings are Spanish sources translated via useT() at render time.
 */
export const VPN_PROVIDERS: VPNProviderDef[] = [
  {
    kind: 'netbird',
    label: 'NetBird',
    blurb: 'Self-hosted Community · token (15 s) o usuario admin',
    urlLabel: 'URL de tu servidor NetBird *',
    urlPlaceholder: 'https://vpn.tuempresa.com',
    defaultVerifyTLS: true,
    usesUserPass: false,
    userLabel: 'Email / Usuario admin *',
    userPlaceholder: 'admin@tuempresa.com',
    passwordLabel: 'Contraseña *',
    helpTitle: 'Cómo sacar el token en tu NetBird self-hosted',
    helpSteps: [
      'Abrí tu panel de NetBird en el navegador e iniciá sesión con tu usuario admin.',
      'En el menú izquierdo entrá a Team → Users (en versiones muy nuevas: Users).',
      'Hacé clic en tu usuario admin (dice YOU) y abrí la pestaña Access Tokens.',
      'Tocá Create Access Token (ej. nombre «MonitorLoom», vencimiento 365 días), copiá el código que empieza con nbp_… y pegalo acá.',
    ],
    helpNote:
      'NetBird Community usa login web (Zitadel/Dex), por eso su API usa un token en vez de contraseña directa. También podés crear un Service User con rol Auditor (solo lectura).',
    actionLink: (baseURL) => {
      const base = cleanBase(baseURL)
      return base ? { href: `${base}/team/users`, label: 'Abrir Team → Users en mi NetBird' } : null
    },
  },
  {
    kind: 'netloom',
    label: 'NetLoom 2.0',
    blurb: 'Self-hosted WireGuard · usuario admin y contraseña',
    urlLabel: 'URL de tu panel NetLoom 2.0 *',
    urlPlaceholder: 'https://vpn.tuempresa.com:7777',
    defaultVerifyTLS: true,
    usesUserPass: true,
    userLabel: 'Usuario admin *',
    userPlaceholder: 'admin',
    passwordLabel: 'Contraseña *',
    helpTitle: 'Conectar NetLoom 2.0 en 2 pasos',
    helpSteps: [
      'Pegá la dirección donde abrís tu panel web de NetLoom 2.0 (incluido el puerto si usa uno).',
      'Ingresá el mismo usuario administrador (ej. admin) y contraseña con los que entrás al panel.',
    ],
    helpNote:
      'Si tu servidor usa HTTPS con certificado propio, activá «Aceptar certificado autofirmado».',
    actionLink: (baseURL) => {
      const base = cleanBase(baseURL)
      return base ? { href: base, label: 'Abrir panel de NetLoom 2.0' } : null
    },
  },
  {
    kind: 'mikrotik_wg',
    label: 'MikroTik WireGuard',
    blurb: 'RouterOS 7 · usuario admin (mismo de WinBox)',
    urlLabel: 'IP o URL del MikroTik *',
    urlPlaceholder: 'https://192.168.88.1 (o http://192.168.88.1)',
    defaultVerifyTLS: false,
    usesUserPass: true,
    userLabel: 'Usuario admin *',
    userPlaceholder: 'admin',
    passwordLabel: 'Contraseña *',
    helpTitle: 'Conectar MikroTik WireGuard en 3 pasos',
    helpSteps: [
      'Asegurate de tener RouterOS 7 y el servicio www-ssl (HTTPS) o www (HTTP) activo en IP → Services.',
      'Ingresá la IP o URL del router (usá http:// si solo habilitaste www sin SSL).',
      'Usá tu usuario admin y contraseña (los mismos de WinBox; necesita permiso rest-api).',
    ],
    cliLabel: 'Comando rápido en Terminal de MikroTik (habilitar REST)',
    cliCommand: '/ip service enable www-ssl',
    helpNote: 'Por defecto se acepta certificado autofirmado para equipos locales.',
    actionLink: () => ({
      href: 'https://help.mikrotik.com/docs/spaces/ROS/pages/47579162/REST+API',
      label: 'Ver guía oficial de REST API en RouterOS 7',
    }),
  },
  {
    kind: 'opnsense_wg',
    label: 'OPNsense WireGuard',
    blurb: 'Firewall OPNsense CE · usuario root/admin o API key',
    urlLabel: 'URL de tu firewall OPNsense *',
    urlPlaceholder: 'https://192.168.1.1',
    defaultVerifyTLS: false,
    usesUserPass: true,
    userLabel: 'Usuario admin (o API key) *',
    userPlaceholder: 'root',
    passwordLabel: 'Contraseña (o API secret) *',
    helpTitle: 'Conectar OPNsense WireGuard en 2 pasos',
    helpSteps: [
      'Pegá la URL del panel web de tu OPNsense (ej. https://192.168.1.1).',
      'Ingresá tu usuario root/admin y contraseña del panel web. También podés pegar un par API key / API secret.',
    ],
    helpNote:
      'Si tu usuario admin tiene 2FA/TOTP activo, creá una API key en System → Access → Users → tu usuario → + API Key.',
    actionLink: (baseURL) => {
      const base = cleanBase(baseURL)
      return base
        ? { href: `${base}/ui/core/access`, label: 'Abrir Usuarios y API keys en OPNsense' }
        : null
    },
  },
]

export function providerOf(kind: VPNKind): VPNProviderDef {
  return VPN_PROVIDERS.find((p) => p.kind === kind) ?? VPN_PROVIDERS[0]
}

export function kindLabel(kind: VPNKind): string {
  return providerOf(kind).label
}

/** Hostname of a pasted URL, used to auto-name the service when left blank. */
export function hostnameOf(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    return url.hostname
  } catch {
    return ''
  }
}

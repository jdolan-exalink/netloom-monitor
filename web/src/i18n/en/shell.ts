/** English strings for the app shell: Spanish source → English. */
export const EN_SHELL: Record<string, string> = {
  // Navigation
  Dashboard: 'Dashboard',
  Mapas: 'Maps',
  Dispositivos: 'Devices',
  Servicios: 'Services',
  Seguridad: 'Security',
  Eventos: 'Events',
  Notificaciones: 'Notifications',
  Agentes: 'Agents',
  Configuración: 'Settings',
  // Sidebar / realtime pill
  'Tiempo real': 'Live',
  Conectando: 'Connecting',
  'Sin conexión': 'Offline',
  Tenant: 'Tenant',
  // Topbar
  'Abrir menú': 'Open menu',
  'Cambiar tema': 'Change theme',
  'Tema oscuro': 'Dark theme',
  'Tema claro': 'Light theme',
  'Cerrar sesión': 'Sign out',
  'Cerrar menú': 'Close menu',
  'Mi cuenta': 'My account',

  // Login page
  'El mapa es el centro de operaciones.': 'The map is the operations centre.',
  'Descubrimiento, topología, monitoreo, seguridad contextual y alertas en una sola aplicación multiempresa.':
    'Discovery, topology, monitoring, contextual security and alerts in a single multi-tenant application.',
  'Un inventario, múltiples mapas': 'One inventory, many maps',
  'MikroTik y OPNsense como integraciones de primera clase':
    'MikroTik and OPNsense as first-class integrations',
  'Datos simulados siempre identificados': 'Simulated data is always labelled',
  'Fase 01 · spike de desarrollo': 'Phase 01 · development spike',
  'Iniciar sesión': 'Sign in',
  'Autenticación local con sesión JWT. MFA, LDAP y OIDC quedan para fases posteriores.':
    'Local authentication with a JWT session. MFA, LDAP and OIDC are left for later phases.',
  'Ingresando…': 'Signing in…',
  Ingresar: 'Sign in',
  'Primer arranque': 'First run',
  'Usuario por defecto {user} con contraseña {password}. Se crea en el primer arranque —o con BOOTSTRAP_ADMIN_EMAIL y BOOTSTRAP_ADMIN_PASSWORD del archivo .env— y se cambia desde Configuración → Mi cuenta.':
    'Default login {user} with password {password}. It is created on the first run —or with BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD in .env— and can be changed from Settings → My account.',
  'Inventario y mapas se cargan con dude-import desde la base de The Dude.':
    'Inventory and maps are loaded with dude-import from The Dude database.',
  'Sin Laravel · Go + PostgreSQL + React Flow 12': 'No Laravel · Go + PostgreSQL + React Flow 12',
  'No se pudo iniciar sesión': 'Could not sign in',

  // Shared labels (formatters)
  'sin datos': 'no data',
  Ahora: 'now',
  'hace {n} s': '{n}s ago',
  'hace {n} min': '{n} min ago',
  'hace {n} h': '{n} h ago',
  'hace {n} d': '{n} d ago',
  Operativo: 'Operational',
  'Caído': 'Down',
  Degradado: 'Degraded',
  Mantenimiento: 'Maintenance',
  Desconocido: 'Unknown',
  Escaneo: 'Scan',
  Drop: 'Drop',
  Bloqueo: 'Block',
  Incidente: 'Incident',
  'Crítica': 'Critical',
  Alta: 'High',
  Media: 'Medium',
  Baja: 'Low',
  Info: 'Info',
  DESCONOCIDO: 'UNKNOWN',
  SIMULADO: 'SIMULATED',
  AGENTE: 'AGENT',

  // Shared API / shell messages
  'No se pudo contactar al servidor': 'Could not reach the server',
  'Error HTTP {status}': 'HTTP error {status}',
  'Página no encontrada': 'Page not found',
  'La ruta solicitada no existe en este spike.': 'The requested route does not exist in this spike.',
  Técnico: 'Technician',

  // User dropdown + theme menu
  Idioma: 'Language',
  Temas: 'Themes',
  Tema: 'Theme',
}

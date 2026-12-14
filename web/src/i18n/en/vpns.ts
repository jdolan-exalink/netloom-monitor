/** English strings for the VPN services module: Spanish source → English. */
export const EN_VPNS: Record<string, string> = {
  // Settings section
  'VPNs': 'VPNs',
  'NetBird, NetLoom 2.0 y WireGuard': 'NetBird, NetLoom 2.0 and WireGuard',
  'Varios servicios de VPN en paralelo: NetBird, NetLoom 2.0 y WireGuard sobre MikroTik u OPNsense, con usuarios en línea y tráfico por usuario.':
    'Several VPN services side by side: NetBird, NetLoom 2.0 and WireGuard on MikroTik or OPNsense, with online users and traffic per user.',
  'Todavía no hay servicios VPN configurados. Elegí un proveedor para conectar en pocos pasos:':
    'No VPN services configured yet. Pick a provider to connect in a few steps:',
  '{n} servicios · {o} usuarios en línea': '{n} services · {o} users online',
  'Agregar servicio VPN': 'Add VPN service',
  'Ver usuarios y tráfico': 'View users and traffic',
  'Conectar una VPN': 'Connect a VPN',
  'Editar servicio VPN': 'Edit VPN service',
  'Volver': 'Back',

  // Provider catalog & quick help
  'Self-hosted Community · token (15 s) o usuario admin':
    'Self-hosted Community · token (15 s) or admin user',
  'Self-hosted WireGuard · usuario admin y contraseña':
    'Self-hosted WireGuard · admin user and password',
  'RouterOS 7 · usuario admin (mismo de WinBox)':
    'RouterOS 7 · admin user (same as WinBox)',
  'Firewall OPNsense CE · usuario root/admin o API key':
    'OPNsense CE firewall · root/admin user or API key',
  'URL de tu servidor NetBird *': 'Your NetBird server URL *',
  'URL de tu panel NetLoom 2.0 *': 'Your NetLoom 2.0 panel URL *',
  'IP o URL del MikroTik *': 'MikroTik IP or URL *',
  'URL de tu firewall OPNsense *': 'Your OPNsense firewall URL *',
  'Email / Usuario admin *': 'Admin email / user *',
  'Usuario admin *': 'Admin user *',
  'Usuario admin (o API key) *': 'Admin user (or API key) *',
  'Contraseña *': 'Password *',
  'Contraseña (o API secret) *': 'Password (or API secret) *',

  'Ayuda rápida': 'Quick help',
  'Cómo sacar el token en tu NetBird self-hosted':
    'How to get the token in self-hosted NetBird',
  'Abrí tu panel de NetBird en el navegador e iniciá sesión con tu usuario admin.':
    'Open your NetBird dashboard in the browser and sign in as admin.',
  'En el menú izquierdo entrá a Team → Users (en versiones muy nuevas: Users).':
    'In the left sidebar open Team → Users (in newer versions: Users).',
  'Hacé clic en tu usuario admin (dice YOU) y abrí la pestaña Access Tokens.':
    'Click your admin user (marked YOU) and open the Access Tokens tab.',
  'Tocá Create Access Token (ej. nombre «MonitorLoom», vencimiento 365 días), copiá el código que empieza con nbp_… y pegalo acá.':
    'Click Create Access Token (e.g. name "MonitorLoom", 365 days), copy the nbp_… code and paste it here.',
  'NetBird Community usa login web (Zitadel/Dex), por eso su API usa un token en vez de contraseña directa. También podés crear un Service User con rol Auditor (solo lectura).':
    'NetBird Community uses web SSO login (Zitadel/Dex), so its API uses a token instead of direct password login. You can also create a read-only Auditor Service User.',
  'Abrir Team → Users en mi NetBird': 'Open Team → Users in my NetBird',
  'Conectar NetBird con usuario y contraseña': 'Connect NetBird with user and password',
  'Pegá la URL de tu servidor NetBird (ej. https://vpn.tuempresa.com).':
    'Paste your NetBird server URL (e.g. https://vpn.yourcompany.com).',
  'Ingresá tu email/usuario admin y contraseña: MonitorLoom detecta el servidor de login automáticamente.':
    'Enter your admin email/user and password: MonitorLoom auto-detects the login server.',
  'Si tu NetBird usa Dex o Zitadel con login solo por navegador, cambiá a la pestaña «Token de acceso» (toma 15 segundos).':
    'If your NetBird uses Dex or Zitadel with browser-only login, switch to the "Access token" tab (takes 15 seconds).',
  'Funciona en instalaciones con Keycloak o Authentik con Password Grant habilitado. En NetBird Community con Dex/Zitadel el Token de acceso funciona siempre.':
    'Works on Keycloak or Authentik setups with Password Grant enabled. On NetBird Community with Dex/Zitadel the Access token always works.',

  'Conectar NetLoom 2.0 en 2 pasos': 'Connect NetLoom 2.0 in 2 steps',
  'Pegá la dirección donde abrís tu panel web de NetLoom 2.0 (incluido el puerto si usa uno).':
    'Paste the address of your NetLoom 2.0 web panel (including its port if any).',
  'Ingresá el mismo usuario administrador (ej. admin) y contraseña con los que entrás al panel.':
    'Enter the same admin user (e.g. admin) and password you use to sign in.',
  'Si tu servidor usa HTTPS con certificado propio, activá «Aceptar certificado autofirmado».':
    'If your server uses HTTPS with a self-signed certificate, enable "Accept self-signed certificate".',
  'Abrir panel de NetLoom 2.0': 'Open NetLoom 2.0 panel',

  'Conectar MikroTik WireGuard en 3 pasos': 'Connect MikroTik WireGuard in 3 steps',
  'Asegurate de tener RouterOS 7 y el servicio www-ssl (HTTPS) o www (HTTP) activo en IP → Services.':
    'Make sure you run RouterOS 7 with www-ssl (HTTPS) or www (HTTP) enabled in IP → Services.',
  'Ingresá la IP o URL del router (usá http:// si solo habilitaste www sin SSL).':
    'Enter the router IP or URL (use http:// if only www without SSL is enabled).',
  'Usá tu usuario admin y contraseña (los mismos de WinBox; necesita permiso rest-api).':
    'Use your admin user and password (same as WinBox; needs the rest-api policy).',
  'Comando rápido en Terminal de MikroTik (habilitar REST)':
    'Quick command in MikroTik Terminal (enable REST)',
  'Por defecto se acepta certificado autofirmado para equipos locales.':
    'Self-signed certificates are accepted by default for local devices.',
  'Ver guía oficial de REST API en RouterOS 7': 'Open official RouterOS 7 REST API guide',
  'Copiar': 'Copy',
  'Copiado': 'Copied',

  'Conectar OPNsense WireGuard en 2 pasos': 'Connect OPNsense WireGuard in 2 steps',
  'Pegá la URL del panel web de tu OPNsense (ej. https://192.168.1.1).':
    'Paste your OPNsense web UI URL (e.g. https://192.168.1.1).',
  'Ingresá tu usuario root/admin y contraseña del panel web. También podés pegar un par API key / API secret.':
    'Enter your root/admin web UI user and password. You can also paste an API key / API secret pair.',
  'Si tu usuario admin tiene 2FA/TOTP activo, creá una API key en System → Access → Users → tu usuario → + API Key.':
    'If your admin user has 2FA/TOTP enabled, create an API key under System → Access → Users → your user → + API Key.',
  'Abrir Usuarios y API keys en OPNsense': 'Open OPNsense Users & API keys',

  // Form
  '1 · Elegí el proveedor': '1 · Pick the provider',
  '2 · Datos de conexión': '2 · Connection details',
  'Token de acceso (recomendado)': 'Access token (recommended)',
  'Token de NetBird *': 'NetBird token *',
  'Se crea en tu panel de NetBird: Team → Users → tu usuario → Access Tokens → Create Access Token.':
    'Create it in your NetBird panel: Team → Users → your user → Access Tokens → Create Access Token.',
  'Guardado cifrado · dejalo vacío para mantenerlo': 'Stored encrypted · leave blank to keep',
  'Guardado · vacío para mantener': 'Stored · leave blank to keep',
  'Usuario y contraseña': 'User and password',
  'OAuth2': 'OAuth2',
  'Si tu login está en otro servidor (Keycloak / Authentik)':
    'If your login runs on another server (Keycloak / Authentik)',
  'URL del IdP (opcional)': 'IdP URL (optional)',
  'Si lo dejás vacío lo detectamos desde la URL de NetBird.':
    'Leave blank to auto-detect from your NetBird URL.',
  'Client ID (opcional)': 'Client ID (optional)',
  'URL de tu IdP *': 'Your IdP URL *',
  'Client ID *': 'Client ID *',
  'Client secret *': 'Client secret *',
  'Aceptar certificado autofirmado (típico en servidores locales)':
    'Accept self-signed certificate (common on local servers)',
  'Aceptar certificado autofirmado y reintentar': 'Accept self-signed certificate and retry',
  'Usar Token de acceso': 'Use Access token',
  'Tu NetBird self-hosted usa login web (Zitadel/Dex) y no permite entrar por contraseña directa en la API. Cambiá a la pestaña «Token de acceso»: se crea en 15 s en tu panel (Team → Users → tu usuario → Access Tokens).':
    'Your self-hosted NetBird uses web login (Zitadel/Dex) and blocks direct password API login. Switch to the "Access token" tab: create one in 15 s in your panel (Team → Users → your user → Access Tokens).',
  'Las credenciales se guardan cifradas (AES-256-GCM) y solo se usan para monitoreo de lectura.':
    'Credentials are stored encrypted (AES-256-GCM) and used for read-only monitoring.',
  'Opciones avanzadas (nombre, intervalo, dispositivo)':
    'Advanced options (name, interval, device)',
  'Nombre': 'Name',
  'Vacío usa la URL que cargaste.': 'Empty uses the URL you entered.',
  'Intervalo de sondeo (segundos)': 'Polling interval (seconds)',
  'Dispositivo vinculado (opcional)': 'Linked device (optional)',
  'Sin vincular': 'Not linked',
  'Conectar': 'Connect',
  'Guardar cambios': 'Save changes',
  'Guardando…': 'Saving…',
  'Probar conexión': 'Test connection',
  'Probando…': 'Testing…',
  'La prueba es de solo lectura: nada cambia en el equipo ni se guarda hasta que conectás.':
    'The test is read-only: nothing changes on the device and nothing is saved until you connect.',
  'Conexión correcta: {n} usuarios, {o} en línea': 'Connection OK: {n} users, {o} online',
  'No se pudo conectar': 'Could not connect',
  'Este proveedor expone tráfico por usuario.': 'This provider exposes traffic per user.',
  'Este proveedor no expone tráfico por usuario; se mostrará como n/d.':
    'This provider does not expose traffic per user; it will show as n/a.',
  'No se pudo probar la conexión': 'Could not test the connection',
  'No se pudo guardar el servicio VPN': 'Could not save the VPN service',
  'No se pudo cargar los servicios VPN': 'Could not load the VPN services',
  'No se pudo actualizar el servicio': 'Could not refresh the service',
  'No se pudo eliminar el servicio VPN': 'Could not delete the VPN service',

  // Actionable error hints from backend ClassifyError
  'El certificado HTTPS no es confiable o es autofirmado. Activá «Aceptar certificado autofirmado» para conectar.':
    'The HTTPS certificate is untrusted or self-signed. Enable "Accept self-signed certificate" to connect.',
  'Usuario o contraseña rechazados. Verificá las credenciales admin y que el usuario tenga permiso rest-api.':
    'User or password rejected. Verify your admin credentials and that the user has the rest-api policy.',
  'OPNsense rechazó el acceso. Verificá usuario/contraseña admin (si usás 2FA/TOTP, creá una API Key en System → Access → Users).':
    'OPNsense rejected the login. Check your admin user/password (if 2FA/TOTP is enabled, create an API Key under System → Access → Users).',
  'NetLoom 2.0 rechazó el usuario o la contraseña.': 'NetLoom 2.0 rejected the user or password.',
  'NetBird rechazó el token o las credenciales. Verificá que el token (nbp_…) siga vigente y tenga acceso de lectura.':
    'NetBird rejected the token or credentials. Check that the token (nbp_…) is still valid and has read access.',
  'No se encontró el endpoint de WireGuard en OPNsense. Verificá la URL base y que el plugin WireGuard esté habilitado.':
    'WireGuard endpoint not found on OPNsense. Check the base URL and that WireGuard is enabled.',
  'No se encontró la API REST de WireGuard. Requiere RouterOS 7 con el servicio www-ssl o www activo.':
    'WireGuard REST API not found. Requires RouterOS 7 with www-ssl or www enabled.',
  'Endpoint no encontrado (HTTP 404). Verificá la URL base del servicio.':
    'Endpoint not found (HTTP 404). Check the service base URL.',
  'Conexión rechazada. Verificá IP/puerto y habilitá www-ssl (443) o www (80) en IP → Services.':
    'Connection refused. Check the IP/port and enable www-ssl (443) or www (80) in IP → Services.',
  'Conexión rechazada. Verificá la URL, el puerto y que el servicio esté escuchando.':
    'Connection refused. Check the URL, port and that the service is listening.',
  'No se pudo resolver el nombre del servidor. Verificá la dirección o usá la IP directamente.':
    'Could not resolve the hostname. Check the address or use the IP directly.',
  'Tiempo de espera agotado. Verificá la red, el firewall y el puerto del equipo.':
    'Connection timed out. Check network connectivity, firewall rules and port.',

  // Detail
  'Sin credencial': 'No credential',
  'Último sondeo falló': 'Last poll failed',
  'Falta la credencial guardada; volvé a cargarla.': 'The stored credential is missing; load it again.',
  'Actualizar ahora': 'Refresh now',
  'Actualizando…': 'Refreshing…',
  'Eliminando…': 'Deleting…',
  'Rango:': 'Range:',
  '1 h': '1 h',
  '24 h': '24 h',
  '7 días': '7 days',
  'Usuarios conectados': 'Connected users',
  'Este proveedor no reporta bytes por usuario.': 'This provider does not report bytes per user.',
  'Usuarios en línea': 'Users online',
  'según el último sondeo': 'as of the last poll',
  '↓ Recibido': '↓ Received',
  '↑ Enviado': '↑ Sent',
  '↓ / ↑': '↓ / ↑',
  'acumulado': 'cumulative',
  'sin contadores': 'no counters',
  'Último sondeo': 'Last poll',
  'cada 60 s': 'every 60 s',
  'usuarios': 'users',
  'En línea': 'Online',
  'Error': 'Error',
  'OK': 'OK',
  'Pendiente': 'Pending',

  // Peers table
  'Usuario': 'User',
  'IP': 'IP',
  'Endpoint': 'Endpoint',
  'Estado': 'Status',
  'Última conexión': 'Last seen',
  'Uso en el período': 'Usage in the period',
  'Deshabilitado': 'Disabled',
  'Desconectado': 'Offline',
  'sin nombre': 'unnamed',
  'sin registro': 'no record',
  'Uso de {name}': 'Usage of {name}',
  'sin historial': 'no history',
  'Todavía no hay usuarios registrados en este servicio.': 'No users registered on this service yet.',

  // Dashboard card
  'Ver detalle': 'View details',
  'Sin servicios VPN': 'No VPN services',
  'Cargá NetBird, NetLoom 2.0 o WireGuard en Configuración → VPNs para ver usuarios en línea.':
    'Add NetBird, NetLoom 2.0 or WireGuard in Settings → VPNs to see online users.',
  'en {n} servicios': 'across {n} services',
  'Servicios': 'Services',
  'sondeando bien': 'polling fine',

  // Device inspector tab & map VPN overlay
  'Sin servicios VPN vinculados': 'No VPN services linked',
  'Vinculá un servicio VPN a este equipo para ver sus usuarios en línea directo en el mapa.':
    'Link a VPN service to this device to see its online users right on the map.',
  'Vincular {name}': 'Link {name}',
  'Configurar VPNs': 'Configure VPNs',
  'Detectado automáticamente para este equipo.': 'Automatically matched to this device.',
  'Fijar vínculo': 'Pin link',
  'VPN activa': 'Active VPN',
  'usuarios en línea más': 'more users online',
  'VPNs en el mapa': 'VPNs on the map',
  'VPNs en vivo': 'Live VPNs',
  '{n} servicios conectados': '{n} connected services',
  'Solo en línea': 'Online only',
  'Todos': 'All',
  'Gestionar VPNs': 'Manage VPNs',
  'sin sondeo': 'not polled yet',
  'Enfocar': 'Focus',
  'auto': 'auto',
  'Sin equipo en este mapa': 'No device on this map',
  'Vincular a equipo del mapa': 'Link to map device',
  'Auto: {name}': 'Auto: {name}',
  'Vincular a equipo…': 'Link to device…',
  'No hay usuarios conectados en este momento.': 'No users connected right now.',
  'No se pudo vincular el equipo': 'Could not link the device',
  'Ver usuarios VPN conectados y ancho de banda en vivo':
    'View connected VPN users and live bandwidth',
  'VPN · {o} en línea': 'VPN · {o} online',
  'Conexiones en línea': 'Online connections',
  'de {n} totales': 'of {n} total',
  'Ancho de banda ↓': 'Bandwidth ↓',
  'Ancho de banda ↑': 'Bandwidth ↑',
  'Ancho de banda en vivo': 'Live bandwidth',
  'en vivo': 'live',
  '↓ Bajada': '↓ Download',
  '↑ Subida': '↑ Upload',
  'Tráfico · 3m': 'Traffic · 3m',
  'CPU / RAM · 3m': 'CPU / RAM · 3m',
  'Latencia · 3m': 'Latency · 3m',
  'Histórico · 3m': 'History · 3m',
  'Ancho de banda · 3m': 'Bandwidth · 3m',
  'Cargando histórico…': 'Loading history…',
  'Sin muestras en los últimos 3 min': 'No samples in the last 3 min',
  'máx': 'max',
  'Monitor WAN · ISP': 'WAN · ISP Monitor',
  'Monitor WAN en tiempo real': 'Live WAN Monitor',
  'Expandir monitor WAN / Proveedores ISP': 'Expand WAN / ISP Monitor',
  'Minimizar widget WAN': 'Minimize WAN widget',
  'Agregar otro proveedor ISP / WAN al MikroTik': 'Add another ISP / WAN provider to router',
  'Conectar proveedor ISP (Multi-WAN)': 'Connect ISP provider (Multi-WAN)',
  'Configurar proveedor ISP': 'Configure ISP provider',
  'Nombre del proveedor (ISP) *': 'ISP provider name *',
  'Proveedor ISP (ej. Telecom, Fibertel, Starlink)': 'ISP provider (e.g. Telecom, Fibertel, Starlink)',
  'Nombre del proveedor': 'Provider name',
  'Rol': 'Role',
  'Rol WAN': 'WAN role',
  'Principal': 'Primary',
  'Secundaria': 'Secondary',
  'Backup': 'Backup',
  'Interfaz WAN *': 'WAN interface *',
  'Sin interfaces': 'No interfaces',
  'Plan (Mbps)': 'Plan (Mbps)',
  'Plan contratado (Mbps)': 'Contracted plan (Mbps)',
  'Agregar WAN al mapa': 'Add WAN to map',
  'Conectar WAN del router': 'Connect router WAN',
  'No hay salidas WAN conectadas en este mapa.': 'No WAN exits connected on this map.',
  'Editar nombre del proveedor ISP': 'Edit ISP provider name',
  'Enfocar salida WAN en el mapa': 'Focus WAN exit on map',
  'Bajada': 'Download',
  'Subida': 'Upload',
  'Tráfico WAN · 3m': 'WAN Traffic · 3m',
  'Router · Interfaz': 'Router · Interface',
  'Sin WAN': 'No WAN',
  'No se pudo agregar la WAN': 'Could not add the WAN',
  'No se pudo guardar el proveedor WAN': 'Could not save the WAN provider',
  'Clic para abrir detalle WAN, histograma (5m / 1h / 24h) y GB transferidos':
    'Click to open WAN details, histogram (5m / 1h / 24h) and GB transferred',
  'Agregar proveedor ISP': 'Add ISP provider',
  'Clic para ver detalle completo': 'Click to view full details',
  'Clic para ver histograma completo (5m / 1h / 24h) y GB transferidos':
    'Click to view full histogram (5m / 1h / 24h) and GB transferred',
  'Detalle de tráfico WAN / ISP': 'WAN / ISP traffic details',
  'Plan': 'Plan',
  'Proveedores de Internet conectados al mapa': 'Internet providers connected to the map',
  'Editar ISP': 'Edit ISP',
  'Agregar ISP': 'Add ISP',
  'Total WAN': 'Total WAN',
  'Bajada en vivo': 'Live download',
  'Subida en vivo': 'Live upload',
  'Total en vivo': 'Live total',
  'Utilización del plan': 'Plan utilization',
  'Pico': 'Peak',
  'Histograma de tráfico': 'Traffic histogram',
  'Rango del histograma': 'Histogram timeframe',
  'Histograma de ancho de banda WAN': 'WAN bandwidth histogram',
  'Cargando histograma…': 'Loading histogram…',
  'Sin muestras registradas en este período': 'No samples recorded in this period',
  'Bajada (RX)': 'Download (RX)',
  'Subida (TX)': 'Upload (TX)',
  'Pasá el mouse por las barras para ver detalle': 'Hover bars for bucket details',
  'Descargado': 'Downloaded',
  'Subido': 'Uploaded',
  'Total transferido': 'Total transferred',
  'Promedio ↓ / ↑': 'Average ↓ / ↑',
  'Percentil 95 (P95)': '95th percentile (P95)',
  'Tiempo real · últimos 60s': 'Real-time · last 60s',
  'Recibiendo muestras en tiempo real…': 'Receiving real-time samples…',
  'Muestras · Origen': 'Samples · Source',
  'en línea': 'online',
  'servicios': 'services',
  'Servidor': 'Server',
  'Clic para ver todos los usuarios VPN': 'Click to view all VPN users',
  'Servicio VPN de esta salida': 'VPN service for this exit',
  'Automático (todos los servicios VPN activos)': 'Automatic (all active VPN services)',
  'El ícono (NetBird, NetLoom o WireGuard) y los usuarios en línea se actualizan solos.':
    'The icon (NetBird, NetLoom or WireGuard) and online users update automatically.',
  '{o}/{n} en línea': '{o}/{n} online',
  'Actualizar': 'Refresh',
  'cada {n} s': 'every {n} s',
  'Los datos salen de la API del proveedor; nada se modifica en el equipo.':
    'Data comes from the provider API; nothing is changed on the device.',
  'No se pudieron cargar los servicios VPN': 'Could not load the VPN services',
  'No se pudo actualizar el servicio VPN': 'Could not refresh the VPN service',
}

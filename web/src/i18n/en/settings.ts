/** English strings for the settings surface: Spanish source → English. */
export const EN_SETTINGS: Record<string, string> = {
  // Settings page / section navigation
  'Configuración': 'Settings',
  'Tu cuenta, la organización, las integraciones y la seguridad del tenant, ordenadas por sección.':
    'Your account, the organization, the integrations and the tenant security, ordered by section.',
  'Secciones de configuración': 'Settings sections',
  'Cuenta': 'Account',
  'Tu usuario, nombre y contraseña': 'Your user, name and password',
  'Organización': 'Organization',
  'Tenant y sitios': 'Tenant and sites',
  'Usuarios': 'Users',
  'Altas, roles y accesos': 'Users, roles and access',
  'Integraciones': 'Integrations',
  'MikroTik, OPNsense y The Dude': 'MikroTik, OPNsense and The Dude',
  'Seguridad': 'Security',
  'Credenciales y auditoría': 'Credentials and audit',
  'Sistema': 'System',
  'Contratos, límites y procedencia': 'Contracts, limits and provenance',
  'No se pudo cargar la configuración': 'Could not load the settings',

  // Mi cuenta
  'Mi cuenta': 'My account',
  'Tu usuario, tu nombre y tu contraseña. El usuario o la contraseña siempre piden la contraseña actual; el rol y el estado los cambia un administrador desde Usuarios.':
    'Your user, your name and your password. The user or the password always asks for the current password; an administrator changes the role and status from Users.',
  'Usuario': 'User',
  'Nombre': 'Name',
  'Rol': 'Role',
  'Usuario *': 'User *',
  'Contraseña actual': 'Current password',
  'Nueva contraseña': 'New password',
  'Mínimo 8 caracteres': 'At least 8 characters',
  'Guardando…': 'Saving…',
  'Guardar cambios': 'Save changes',
  'No hay cambios para guardar.': 'No changes to save.',
  'Datos de la cuenta actualizados.': 'Account details updated.',
  'No se pudo actualizar la cuenta': 'Could not update the account',

  // Organización
  'El tenant que agrupa todo y sus sitios. Las direcciones IP se resuelven por sitio y tenant: nunca son claves globales.':
    'The tenant that groups everything and its sites. IP addresses are resolved per site and tenant: they are never global keys.',
  'Tenant': 'Tenant',
  'Sitios': 'Sites',
  'Sin sitios todavía': 'No sites yet',
  'Los sitios del wizard se crean en el primer arranque y agrupan dispositivos, mapas y monitores.':
    'Wizard sites are created on the first run and group devices, maps and monitors.',

  // Usuarios
  'Altas, roles, accesos y restablecimiento de contraseñas del tenant. Un tenant conserva siempre al menos un administrador habilitado y nadie cambia su propio rol ni su estado.':
    'User creation, roles, access and password resets for the tenant. A tenant always keeps at least one enabled administrator and nobody changes their own role or status.',
  'Lista': 'List',
  'Contraseña de': 'Password for',
  'Guardar': 'Save',
  'Cancelar': 'Cancel',
  'Contraseña': 'Password',
  'Habilitar': 'Enable',
  'Deshabilitar': 'Disable',
  'Sin usuarios': 'No users',
  'Crear usuario': 'Create user',
  'Contraseña *': 'Password *',
  'Rol *': 'Role *',
  'Usuario creado.': 'User created.',
  'No se pudo crear el usuario': 'Could not create the user',
  'Usuario habilitado.': 'User enabled.',
  'Usuario deshabilitado.': 'User disabled.',
  'No se pudo actualizar el usuario': 'Could not update the user',
  'Contraseña actualizada para {email}.': 'Password updated for {email}.',
  'No se pudo cambiar la contraseña': 'Could not change the password',
  'Roles: Super Admin y Admin de cliente administran; Operador NOC y Técnico editan; Viewer y Kiosco solo leen.':
    'Roles: Super Admin and Client Admin manage; NOC Operator and Technician edit; Viewer and Kiosk are read-only.',

  // Role labels (ROLE_LABELS)
  'Super Admin': 'Super Admin',
  'Admin de cliente': 'Client Admin',
  'Operador NOC': 'NOC Operator',
  'Técnico': 'Technician',
  'Viewer': 'Viewer',
  'Kiosco': 'Kiosk',

  // Seguridad
  'Los secretos del tenant cifrados con AES-256-GCM y la traza de acciones privilegiadas. Los secretos nunca se devuelven por la API.':
    'The tenant secrets encrypted with AES-256-GCM and the trail of privileged actions. Secrets are never returned by the API.',
  'Credenciales': 'Credentials',
  'Sin credenciales guardadas. Las integraciones (MikroTik y OPNsense) guardan la suya propia desde la sección Integraciones.':
    'No saved credentials. The integrations (MikroTik and OPNsense) store their own from the Integrations section.',
  'Eliminar': 'Delete',
  'Nombre *': 'Name *',
  'Tipo *': 'Type *',
  'Comunidad SNMPv2c': 'SNMPv2c community',
  'SNMPv3 autenticación': 'SNMPv3 authentication',
  'SNMPv3 privacidad': 'SNMPv3 privacy',
  'Token de API': 'API token',
  'Secreto *': 'Secret *',
  'Sitio': 'Site',
  'Todo el tenant': 'Whole tenant',
  'Guardar credencial': 'Save credential',
  'Auditoría': 'Audit',
  'Actualizar': 'Refresh',
  'Sin entradas todavía.': 'No entries yet.',
  'Acciones privilegiadas y denegaciones de permiso. Los secretos nunca se registran.':
    'Privileged actions and permission denials. Secrets are never logged.',
  'Credencial guardada.': 'Credential saved.',
  'No se pudo guardar la credencial': 'Could not save the credential',
  'Credencial eliminada.': 'Credential deleted.',
  'No se pudo eliminar la credencial': 'Could not delete the credential',

  // Sistema
  'Los contratos que expone esta instalación, los límites conocidos del entorno y la procedencia del código.':
    'The contracts this deployment exposes, the known limits of the environment and where the code came from.',
  'Contratos': 'Contracts',
  'WebSocket navegador': 'Browser WebSocket',
  'WebSocket agente': 'Agent WebSocket',
  'Ingesta AttackMap': 'AttackMap ingest',
  'Salud': 'Health',
  'Los eventos WS incluyen': 'WS events include',
  '. El cliente vuelve a pedir el snapshot del mapa al reconectar.':
    '. The client requests the map snapshot again after reconnecting.',
  'Seguridad del entorno': 'Environment security',
  'El ticket WS es de un solo uso y expira en 45 segundos; el JWT no viaja en la URL.':
    'The WS ticket is single use and expires after 45 seconds; the JWT never travels in the URL.',
  'El token del worker AttackMap es distinto de cualquier credencial de usuario.':
    'The AttackMap worker token is different from any user credential.',
  'Monitoreo de solo lectura: la plataforma no ejecuta bloqueos ni comandos de escritura en equipos.':
    'Read-only monitoring: the platform never runs blocks or write commands on devices.',
  'Los secretos de agentes se almacenan hasheados y el estado local usa permisos 0600.':
    'Agent secrets are stored hashed and the local state uses 0600 permissions.',
  'Credenciales de dispositivo cifradas (AES-256-GCM); la API solo devuelve metadatos.':
    'Encrypted device credentials (AES-256-GCM); the API only returns metadata.',
  'Las integraciones sellan su configuración y solo el worker la lee con su propio token.':
    'Integrations seal their configuration and only the worker reads it with its own token.',
  'Procedencia': 'Provenance',
  'Este repositorio no copia código de My Mate ni de YAD. El editor se reconstruyó sobre React Flow 12 y las decisiones se registran en':
    'This repository copies no code from My Mate or YAD. The editor was rebuilt on React Flow 12 and the decisions are recorded in',
  ' junto con': ' together with',
  'y el inventario de procedencia.': 'and the provenance inventory.',
  'Commits upstream fijados: My Mate 02f43ad · YAD 3bcc075. Sin fork ni repositorio remoto.':
    'Pinned upstream commits: My Mate 02f43ad · YAD 3bcc075. No fork and no remote repository.',
  'ADR 0008: integraciones reales y de solo lectura': 'ADR 0008: real, read-only integrations',
  'ADR 0009: asistente de primera puesta en marcha': 'ADR 0009: first-run setup assistant',

  // Tarjetas de resumen
  'Última conexión': 'Last connection',
  'Sesión actual': 'Current session',
  'Conexión anterior': 'Previous connection',
  'Identificador': 'Identifier',
  'Datos de red': 'Network data',
  'Dispositivos': 'Devices',
  '{up} operativos · {down} caídos': '{up} up · {down} down',
  'Agentes': 'Agents',
  'en línea': 'online',
  'en el tenant': 'in the tenant',
  'Mapas · Monitores': 'Maps · Monitors',
  'y {n} por aprobar': 'and {n} pending approval',
  'Túneles VPN': 'VPN tunnels',
  '{a}/{b} activos': '{a}/{b} active',
  'Cargando…': 'Loading…',
  'Sin MikroTik guardado todavía: la configuración de los túneles IPsec sale del equipo que declares en Integraciones.':
    'No MikroTik saved yet: the IPsec tunnel setup comes from the device you declare in Integrations.',
  'Configurar MikroTik': 'Set up MikroTik',
  'El equipo no tiene peers IPsec configurados.': 'The device has no configured IPsec peers.',
  'Desactivado': 'Disabled',
  'Activo {when}': 'Active {when}',
  'Inactivo': 'Inactive',
  '+{n} túneles más en el equipo.': '+{n} more tunnels on the device.',

  // Integraciones — MikroTik
  'No se pudo verificar la conexión con MikroTik': 'Could not verify the connection to MikroTik',
  'No se pudieron aplicar las reglas en MikroTik': 'Could not apply the rules on MikroTik',
  'No se pudo guardar la credencial de monitoreo': 'Could not save the monitoring credential',
  'Auditoría de solo lectura, reglas de logging/detección y credencial sellada para el agente y el worker.':
    'Read-only audit, logging/detection rules and a sealed credential for the agent and the worker.',
  'Configurado': 'Configured',
  'Sin configurar': 'Not configured',
  'Host *': 'Host *',
  'Puerto *': 'Port *',
  'Esquema *': 'Scheme *',
  'Modo': 'Mode',
  'Certificado': 'Certificate',
  'Verificar TLS (certificado confiable)': 'Verify TLS (trusted certificate)',
  'Sin marcar se aceptan certificados autofirmados, como en un laboratorio.':
    'When unchecked, self-signed certificates are accepted, as in a lab.',
  'Verificando…': 'Checking…',
  'Verificar conexión': 'Check connection',
  'Aplicando…': 'Applying…',
  'Aplicar reglas': 'Apply rules',
  'Estado': 'Status',
  'Alcanzable': 'Reachable',
  'No alcanzable': 'Not reachable',
  'Corregible': 'Fixable',
  'Revisar': 'Review',
  'Se aplicará': 'Will be applied',
  'El equipo ya estaba al día': 'The device was already up to date',
  '{n} cambio(s) aplicados': '{n} change(s) applied',
  'Credencial guardada: {name}': 'Credential saved: {name}',
  'La verificación solo lee estado y propone reglas de logging y detección; nunca escribe bloqueos. La credencial queda cifrada con AES-256-GCM y solo la leen el agente y el worker.':
    'The check only reads state and proposes logging/detection rules; it never writes blocks. The credential is stored encrypted with AES-256-GCM and only the agent and the worker can read it.',

  // Integraciones — OPNsense
  'No se pudo verificar la conexión con OPNsense': 'Could not verify the connection to OPNsense',
  'No se pudo guardar la configuración de OPNsense': 'Could not save the OPNsense settings',
  'API key/secret para leer el log de firewall y las alias. El worker AttackMap trae los eventos en vivo.':
    'API key/secret to read the firewall log and the aliases. The AttackMap worker brings the events live.',
  'API Key *': 'API Key *',
  'API Secret *': 'API Secret *',
  'Dispositivo del inventario': 'Inventory device',
  'Asignar después': 'Assign later',
  'Probando…': 'Testing…',
  'Probar conexión': 'Test connection',
  'Guardar configuración': 'Save settings',
  'Conectado': 'Connected',
  'Conectado · OPNsense {version}': 'Connected · OPNsense {version}',
  'Alcanzable, pero la API key o el secret fueron rechazados':
    'Reachable, but the API key or secret was rejected',
  'No se pudo alcanzar el firewall': 'Could not reach the firewall',
  'Configuración guardada: {name}': 'Settings saved: {name}',
  'La prueba solo llama a': 'The test only calls',
  '(solo lectura). Al guardar, la configuración queda sellada y el worker la usa para traer bloqueos y escaneos: elegí el dispositivo del inventario para que los eventos se le atribuyan, porque sin él el worker omite el collector hasta que lo asignes.':
    '(read-only). On save, the configuration is sealed and the worker uses it to pull blocks and scans: pick the inventory device so events are attributed to it, because without it the worker skips the collector until you assign one.',

  // Integraciones — The Dude
  'No se pudo importar desde The Dude': 'Could not import from The Dude',
  'Importá el inventario y el mapa existentes por SSH. Reimportar es idempotente.':
    'Import the existing inventory and map over SSH. Reimporting is idempotent.',
  '{n} dispositivos': '{n} devices',
  'Sin importar': 'Not imported',
  'SSH Host *': 'SSH Host *',
  'Puerto SSH *': 'SSH port *',
  'Usuario SSH *': 'SSH user *',
  'Contraseña SSH *': 'SSH password *',
  'Ruta del dude.db (opcional)': 'dude.db path (optional)',
  'automática': 'automatic',
  'Importando…': 'Importing…',
  'Importar inventario y mapa': 'Import inventory and map',
  'Inventario importado': 'Inventory imported',
  '{devices} dispositivos · {elements} elementos · {links} enlaces → mapa “{map}”':
    '{devices} devices · {elements} elements · {links} links → map “{map}”',
  'La contraseña SSH viaja solo en este request y nunca se almacena: el archivo':
    'The SSH password travels only in this request and is never stored: the file',
  'se descarga a un temporal, se importa y se borra.': 'is downloaded to a temp file, imported and deleted.',
  'Los equipos que NetLoom Monitor monitorea y el inventario existente. {n}/2 integraciones activas: MikroTik y OPNsense, más la importación desde The Dude.':
    'The devices NetLoom Monitor monitors and the existing inventory. {n}/2 active integrations: MikroTik and OPNsense, plus the import from The Dude.',

  // Sección bloqueada (rol sin permisos)
  'Permisos': 'Permissions',
  'Tu rol permite consultar dashboards, mapas, dispositivos y seguridad':
    'Your role can view dashboards, maps, devices and security',
  'Administrar usuarios, integraciones y credenciales requiere rol de administrador':
    'Managing users, integrations and credentials requires an admin role',
  'Pedile a un administrador del tenant que haga el cambio, o que te asigne un rol con permisos de administración.':
    'Ask a tenant administrator to make the change, or to assign you a role with administration permissions.',

  // The Dude import result: counts that explain a zero-link import
  'En el origen: {source} enlaces · importados {links} · descartados {dropped} · sin elemento {skipped}':
    'In the source: {source} links · imported {links} · discarded {dropped} · without an element {skipped}',
  'El archivo no contiene enlaces reconocibles. Revisá que sea el dude.db completo (no un export .dude) y volvé a importar: el proceso es idempotente.':
    'The file contains no recognisable links. Make sure it is the full dude.db (not a .dude export) and import again: the process is idempotent.',
}

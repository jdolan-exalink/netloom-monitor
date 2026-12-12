/** English strings for the setup surface: Spanish source → English. */
export const EN_SETUP: Record<string, string> = {
  // Status / nav hints and error fallbacks
  'No se pudo consultar el estado de la instalación': 'Could not fetch the setup status',
  'Iniciá sesión para reconfigurar la instalación.': 'Sign in to reconfigure the installation.',
  'Creá el administrador para continuar.': 'Create the administrator to continue.',
  'No se pudo crear el administrador': 'Could not create the administrator',
  'No se pudo verificar la conexión con MikroTik': 'Could not verify the connection to MikroTik',
  'No se pudieron aplicar las reglas en MikroTik': 'Could not apply the rules on MikroTik',
  'No se pudo guardar la credencial de monitoreo': 'Could not save the monitoring credential',
  'No se pudo importar desde The Dude': 'Could not import from The Dude',

  // MikroTik / credential form
  'Host *': 'Host *',
  'Puerto *': 'Port *',
  'Esquema *': 'Scheme *',
  Modo: 'Mode',
  'Usuario *': 'User *',
  'Contraseña *': 'Password *',
  Certificado: 'Certificate',
  'Verificar TLS (certificado confiable)': 'Verify TLS (trusted certificate)',
  'Por defecto desmarcado: acepta certificados autofirmados, como en un laboratorio. Si el RouterOS presenta un certificado de una CA real, marcá la casilla.':
    'Unchecked by default: self-signed certificates are accepted, as in a lab. If RouterOS presents a certificate from a real CA, tick the box.',

  // Session / role notes ({what} is translated at the call site)
  'Para {what} necesitás iniciar sesión con un rol de administrador.':
    'To {what} you need to sign in with an administrator role.',
  'Tu rol no alcanza para {what}: hace falta un rol de administrador (tenant_admin o super_admin).':
    'Your role is not enough to {what}: an administrator role is required (tenant_admin or super_admin).',
  'verificar la conexión con tu MikroTik': 'verify the connection to your MikroTik',
  'configurar MikroTik': 'configure MikroTik',
  'guardar la credencial de monitoreo': 'save the monitoring credential',
  'importar el inventario de The Dude': 'import the inventory from The Dude',
  'importar desde The Dude': 'import from The Dude',

  // Already configured panel
  'MikroTik ya está configurado y la credencial quedó guardada':
    'MikroTik is already configured and the credential has been saved',
  'Este paso queda salteado hasta que pidas reconfigurar. Las acciones del asistente son idempotentes.':
    'This step is skipped until you ask to reconfigure. The wizard actions are idempotent.',
  Reconfigurar: 'Reconfigure',

  // Administrator step
  'La instalación ya está inicializada': 'The installation is already initialized',
  'El tenant, el sitio inicial y el usuario administrador ya existen. Podés continuar con MikroTik, The Dude o volver al panel.':
    'The tenant, the initial site and the administrator user already exist. You can continue with MikroTik, The Dude or go back to the dashboard.',
  'Nombre del tenant *': 'Tenant name *',
  'Mi ISP': 'My ISP',
  'Sitio inicial *': 'Initial site *',
  Central: 'Central',
  'Email del administrador *': 'Administrator email *',
  'Nombre a mostrar (opcional)': 'Display name (optional)',
  'Creando…': 'Creating…',
  'Crear administrador': 'Create administrator',
  'Este paso crea el tenant, el sitio inicial y el primer usuario con rol Super Admin, y deja la sesión iniciada. La contraseña mínima es de 8 caracteres.':
    'This step creates the tenant, the initial site and the first Super Admin user, and leaves you signed in. The minimum password length is 8 characters.',

  // MikroTik step
  Estado: 'Status',
  Alcanzable: 'Reachable',
  'No alcanzable': 'Not reachable',
  OK: 'OK',
  Corregible: 'Fixable',
  Revisar: 'Review',
  'Se aplicará': 'Will be applied',
  'Esto escribirá reglas en tu MikroTik (solo logging/detección, nunca bloqueos). ¿Continuar?':
    'This will write rules to your MikroTik (logging/detection only, never blocks). Continue?',
  'Sí, aplicar': 'Yes, apply',
  No: 'No',
  'Aplicar reglas': 'Apply rules',
  'Registro de aplicación': 'Application log',
  'Sin cambios pendientes: el equipo ya estaba al día.':
    'No pending changes: the device was already up to date.',
  'La verificación solo lee estado y propone reglas de logging y detección; nunca escribe bloqueos.':
    'The check only reads state and proposes logging and detection rules; it never writes blocks.',

  // Credential step
  'Usá los mismos datos de conexión del paso anterior. La credencial se cifra con AES-256-GCM y la API nunca vuelve a devolver el secreto.':
    'Use the same connection details as the previous step. The credential is encrypted with AES-256-GCM and the API never returns the secret again.',
  'Guardando…': 'Saving…',
  'Guardar credencial': 'Save credential',
  'Credencial guardada:': 'Credential saved:',

  // The Dude step
  'Conectate por SSH al equipo donde vive The Dude e importá su base: dispositivos, elementos y enlaces del mapa. Reimportar es idempotente.':
    'Connect over SSH to the machine running The Dude and import its database: devices, elements and map links. Reimporting is idempotent.',
  'SSH Host *': 'SSH Host *',
  'Puerto SSH *': 'SSH port *',
  'Usuario SSH *': 'SSH user *',
  'Contraseña SSH *': 'SSH password *',
  automática: 'automatic',
  'Importando…': 'Importing…',
  'Importar inventario y mapa': 'Import inventory and map',
  'Inventario importado': 'Inventory imported',
  '{devices} dispositivos · {elements} elementos · {links} enlaces → mapa "{map_name}"':
    '{devices} devices · {elements} elements · {links} links → map "{map_name}"',

  // Ready step
  'Administrador y tenant creados': 'Administrator and tenant created',
  'Reglas de monitoreo en MikroTik': 'Monitoring rules on MikroTik',
  'Credencial de monitoreo guardada': 'Monitoring credential saved',
  'Inventario importado de The Dude': 'Inventory imported from The Dude',
  Inicialización: 'Initialization',
  Completada: 'Completed',
  Pendiente: 'Pending',
  Configurado: 'Configured',
  'Cualquier paso se puede rehacer desde este asistente; todas las acciones son idempotentes.':
    'Any step can be redone from this wizard; all actions are idempotent.',
  'Ir a Mapas': 'Go to Maps',
  'Ir a Dispositivos': 'Go to Devices',

  // Page chrome and navigation
  Reintentar: 'Retry',
  'Ir a inicio de sesión': 'Go to sign in',
  'Configuración inicial': 'Initial setup',
  'Creá el administrador, conectá MikroTik, guardá la credencial e importá The Dude. Los pasos que el estado ya indica como satisfechos se pueden saltear.':
    'Create the administrator, connect MikroTik, save the credential and import The Dude. Steps that the status already shows as satisfied can be skipped.',
  'Ir al dashboard': 'Go to dashboard',
  Atrás: 'Back',
  Siguiente: 'Next',

  // Step rail (web/src/utils/setupSteps.ts)
  Administrador: 'Administrator',
  'Tenant, sitio y usuario inicial': 'Tenant, site and initial user',
  'Conexión y reglas de monitoreo': 'Connection and monitoring rules',
  Credencial: 'Credential',
  'Credencial de monitoreo': 'Monitoring credential',
  'Inventario y mapa (opcional)': 'Inventory and map (optional)',
  Listo: 'Done',
  'Resumen y acceso': 'Summary and access',
}

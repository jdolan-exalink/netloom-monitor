/** English strings for the agents surface: Spanish source → English. */
export const EN_AGENTS: Record<string, string> = {
  // Agents page
  'Agentes locales con conexión saliente al Core, protocolo versionado, ACK y spool durable.':
    'Local agents with outbound connections to the Core, versioned protocol, ACK and durable spool.',
  Actualizar: 'Refresh',
  'Agente de la Fase 00.': 'Phase 00 agent.',
  'El agente Go incluido en': 'The Go agent included in',
  'usa un driver de laboratorio que reporta contadores simulados. Cada lote viaja marcado como simulado y el Core lo etiqueta como':
    'uses a lab driver that reports simulated counters. Every batch travels marked as simulated and the Core labels it as',
  'TLS y RouterOS API-SSL reales se validan en el Gate B.':
    'Real TLS and RouterOS API-SSL are validated in Gate B.',
  'No se pudieron cargar los agentes': 'Could not load the agents',
  'Cargando agentes…': 'Loading agents…',
  'Sin agentes': 'No agents',
  'Enrolá un agente con el token configurado en el Core.':
    'Enrol an agent with the token configured in the Core.',
  'Versión': 'Version',
  'Último contacto': 'Last contact',
  Sitio: 'Site',
  'Enrolar un agente': 'Enrol an agent',
  'El agente se enrola una vez con': 'The agent enrols once with',
  'recibe un secreto rotable y lo guarda con permisos 0600. Los lotes se escriben en disco antes de enviarse y se eliminan solo después del ACK.':
    'receives a rotatable secret and stores it with 0600 permissions. Batches are written to disk before being sent and are only removed after the ACK.',
  'El token de demostración está en': 'The demo token is in',
  'nunca uses ese valor en un entorno compartido.':
    'never use that value in a shared environment.',

  // Notifications page
  'Outbox transaccional. El envío real por Telegram, SMTP y webhook llega en la Fase 05.':
    'Transactional outbox. Real sending by Telegram, SMTP and webhook arrives in Phase 05.',
  'Outbox durable.': 'Durable outbox.',
  'Cada notificación se persiste antes de intentar el envío, con reintentos y deduplicación. En esta fase no se despachan mensajes externos para no enviar correos o mensajes reales desde el entorno de demostración.':
    'Every notification is persisted before attempting delivery, with retries and deduplication. In this phase no external messages are dispatched, to avoid sending real emails or messages from the demo environment.',
  'Cargando notificaciones…': 'Loading notifications…',
  'Sin notificaciones': 'No notifications',
  'El outbox está vacío.': 'The outbox is empty.',
  Canal: 'Channel',
  Estado: 'Status',
  Intentos: 'Attempts',
  Payload: 'Payload',
  Creada: 'Created',
  Enviada: 'Sent',
}

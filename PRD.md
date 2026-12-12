PRD v0.2 — Network Monitoring & Security
Fecha: 9 de diciembre de 2026
Estado: aprobado para iniciar spike de desarrollo; producción condicionada a validaciones
Nombre comercial: pendiente
1. Visión del producto
Plataforma web centralizada para descubrimiento, monitoreo, topología y seguridad de redes empresariales, ISP y proveedores de servicios IT. Combinar la experiencia visual de The Dude, la facilidad de monitoreo y alertas de Uptime Kuma, las referencias de UI/UX de My Mate y las capacidades de nuestro AttackMap.

El mapa es el centro de operaciones. Desde un dispositivo se consultarán métricas, interfaces, servicios, VPN, eventos y seguridad sin abandonar la interfaz. Una única aplicación, autenticación, inventario y motor de alertas; no aplicaciones web separadas.
2. Decisión técnica y resultados de auditoría
Adoptar Core propio Go + PostgreSQL, adaptar editor React Flow 12 y agente Go de My Mate, integrar AttackMap como worker interno. No adoptar Laravel ni hacer fork integral de YAD. La decisión autoriza iniciar el spike, no declarar la integración terminada.
Componente	Decisión
My Mate	Fuente principal de editor, agente, drivers y extractor Dude
Yet Another Dude	Evaluar piezas aisladas, especialmente Syslog
The Dude	Referencia UX e importación
Uptime Kuma	Referencia de monitores y notificaciones
AttackMap	Reutilizar recolectores y lógica de seguridad


My Mate tiene editor multimapa, enlaces con binding, inspector y agente Go; YAD tiene stack compatible pero carece de ciclo productivo completo de probes, actualización real de tráfico y suscripción del mapa, según auditoría. Ninguno aporta driver OPNsense nativo verificado. Ambos tienen licencia raíz MIT; revisar dependencias y assets antes de distribuir. La puntuación funcional orientativa favorece My Mate, pero no habilita adoptar su backend Laravel. No estimar porcentaje de reutilización hasta medir el spike.

Fuentes fijadas: My Mate 02f43ad, YAD 3bcc075. Registrar procedencia, licencia y cambios de cada componente importado. Ver anexo de auditoría incluido.
3. Interfaz general
Interfaz responsive, modo claro/oscuro y PWA. Navegación: Dashboard, Mapas, Dispositivos, Servicios, Seguridad, Eventos, Notificaciones, Agentes y Configuración. Vista de operación NOC y panel contextual sin perder posición ni zoom del mapa.
4. Editor de mapas (P0, módulo crítico)
4.1 Edición visual
- Canvas libre, zoom, desplazamiento y minimapa.
- Arrastrar y soltar; selección individual y múltiple.
- Copiar, pegar, duplicar, deshacer y rehacer.
- Alineación, distribución, grilla y ajuste magnético.
- Fondos personalizados, planos, imágenes, textos, figuras y agrupaciones.
- Biblioteca de iconos de fabricantes e importación SVG personalizada.
- Guardado automático, modo edición/operación y pantalla completa NOC.
4.2 Dispositivos y estados
Mostrar nombre, IP, fabricante y métricas configurables sobre cada nodo. Estados: verde operativo, rojo caído, amarillo degradado, gris desconocido, azul mantenimiento. Indicador independiente naranja de seguridad. Un firewall operativo puede registrar incidentes sin cambiar su estado de disponibilidad.
4.3 Enlaces inteligentes
Asociar enlaces a interfaces físicas o lógicas mediante SNMP/API. Mostrar RX/TX, velocidad, utilización, errores, descartes, latencia cuando sea medible, estado e histórico. Color y grosor dinámicos según umbrales. Soportar VLAN, VPN, túneles, enlaces inalámbricos y físicos.
4.4 Mapas y submapas
Múltiples mapas por cliente, sitio o sector dentro de la misma aplicación. Un dispositivo puede aparecer en varios mapas sin duplicar monitoreo. Estado agregado de submapas.
5. Inventario y descubrimiento
Inventario único con hostname, fabricante, modelo, IP, MAC, interfaces, sistema operativo y servicios disponibles. Aprobar dispositivos descubiertos antes de incorporarlos al mapa.
Método	Prioridad
ICMP, SNMP v1/v2c/v3, MikroTik Neighbor Discovery, LLDP, ARP	P0
API MikroTik y OPNsense	P0
CDP y escaneo TCP	P1
ONVIF	P2


6. Integraciones nativas
MikroTik y OPNsense serán integraciones de primera clase, con drivers independientes y capacidades detectadas según versión y modelo.
Capacidad	MikroTik	OPNsense
Disponibilidad, uptime, CPU, RAM, temperatura disponible	P0	P0
Interfaces y tráfico	P0	P0
Eventos de firewall e IP bloqueadas	P0	P0
WireGuard, IPsec, rutas, gateways, DHCP	P1	P1
Alta disponibilidad VRRP/CARP	P1	P1
Tabla de conexiones	P1	P1
CrowdSec, Suricata	—	P2
PPPoE, CAPsMAN	P2	—
Colas/QoS	P2	P2


MikroTik: RouterOS 6 y 7, API clásica/segura, REST y SNMP según compatibilidad. OPNsense: API oficial, SNMP y mecanismos adicionales según necesidad; especial atención a CARP y sincronización HA. Otros drivers futuros: pfSense, Ubiquiti, Fortinet, Cisco, TP-Link, Aruba y SNMP genérico.
7. Panel contextual
Al seleccionar un equipo, abrir popup o panel lateral con pestañas:
- General: estado, uptime, CPU, RAM, temperatura, latencia e histórico.
- Interfaces: puertos, velocidad, estado y gráficos RX/TX.
- Servicios: monitores y disponibilidad.
- Seguridad: escaneos, drops, bloqueos, origen geográfico, rankings y detalle IP.
- Eventos: histórico operativo y de seguridad.
- VPN: túneles y estado.
Accesos directos a WebFig, WinBox, SSH o administración web según corresponda. Mantener contexto del mapa.
8. AttackMap (P0)
Reutilizar el proyecto propio existente, que el usuario informa operativo contra MikroTik. Su documentación describe soporte para RouterOS 6/7 y OPNsense, logs, address-lists, aliases, GeoIP, mapa mundial con arcos, rankings por país/IP/puerto/ASN, detalle IP, histórico, SSE y retención configurable. OPNsense debe validarse en laboratorio.

Integrar recolectores y datos en el inventario central mediante identificadores estables de dispositivo. Compartir autenticación, credenciales y alertas. Mostrar indicadores sobre los nodos y seguridad filtrada por firewall, además de un dashboard global con filtros y mapa mundial.

Distinguir escaneos, paquetes descartados, bloqueos e incidentes confirmados: no todo drop es un ataque. Mantener operación de solo lectura.

Estrategia inicial: conservar recolectores Python como worker privado, adaptar sus contratos de ingesta y reutilizar la lógica de estadísticas. El Core autentica y autoriza, recibe lotes idempotentes, persiste en PostgreSQL y publica eventos. No exponer una segunda UI ni API pública independiente. Importar histórico SQLite de forma idempotente. Corregir todos los hallazgos P0 de seguridad del anexo antes de piloto; no migrar recolectores a Go sin necesidad demostrada.
9. Motor de monitoreo estilo Uptime Kuma
Monitor	Prioridad
ICMP, TCP, HTTP/HTTPS, SNMP, DNS, certificados TLS	P0
HTTP Keyword, JSON Query, Push/Heartbeat, Docker	P1
MQTT, PostgreSQL/MySQL, WebSocket	P2


Monitores asociados a dispositivos o independientes. Intervalo, timeout, reintentos, umbrales, mantenimiento, dependencias, disponibilidad histórica y tiempo de respuesta. Suprimir alertas derivadas de una caída raíz sin ocultar el estado de los equipos afectados.
10. Notificaciones y alarmas
Canal	Prioridad
Telegram, SMTP, webhook, web	P0
WhatsApp Business API, Teams, Slack, Discord, Web Push, ntfy/Gotify	P1


Motor compartido por dispositivos, servicios, interfaces y seguridad. Condiciones, severidad, destinatarios, horarios, escalamiento, recuperación, repetición, agrupación y deduplicación. Ejemplos: VPN caída más de 60 segundos, utilización superior al 90% durante cinco minutos, aumento anormal de escaneos. Umbrales configurables.
11. Arquitectura técnica propuesta
Componente	Tecnología preferida
Core	Go
Frontend	React 19 + TypeScript
Editor	React Flow 12, adaptar My Mate
Datos	PostgreSQL; evaluar TimescaleDB
API	REST
Tiempo real	WebSocket/SSE
Agentes	Go, adaptar agente My Mate
Seguridad inicial	Recolectores Python de AttackMap
Despliegue	Docker Compose
Mapas geográficos	Leaflet


```mermaid
flowchart TD
 UI[Frontend web / PWA] --> Core[Core API]
 Core --> Monitor[Monitoring scheduler]
 Core --> Security[AttackMap interno]
 Core --> Alert[Motor de alertas]
 Core --> DB[(PostgreSQL)]
 Monitor --> Agent[Agentes o polling directo]
 Agent --> MT[MikroTik]
 Agent --> OPN[OPNsense]
 Agent --> SNMP[SNMP y otros]
 Security --> Alert
 Monitor --> Alert
```
Despliegue inicial en un único servidor o LXC sin Kubernetes. Arquitectura modular sin Laravel; contratos REST/WS propios. PostgreSQL es la fuente de verdad. Evaluar TimescaleDB únicamente con evidencia de carga.
12. Multisede y agentes
Agentes locales para descubrimiento, SNMP, monitoreo y métricas. Conexión saliente segura al Core, registro por token, actualización remota en etapa posterior al MVP, almacenamiento temporal durante cortes y sincronización posterior. Permitir polling directo desde el Core cuando exista conectividad LAN/VPN. Identificar redes y dispositivos por cliente/sitio para evitar conflictos de IP superpuestas.
13. Multiempresa, usuarios y permisos
Aislamiento de dispositivos, mapas, credenciales, eventos y notificaciones por cliente. Roles: Super Admin, administrador de cliente, operador NOC, técnico, viewer y kiosco. Autenticación local, MFA, AD/LDAP y OIDC como objetivos; permisos por cliente/sitio y auditoría.
14. Seguridad de plataforma
Credenciales cifradas, TLS y validación segura de certificados. Monitoreo de solo lectura por defecto. Futuras acciones sobre equipos requieren autorización, confirmación y auditoría. No habilitar bloqueos automáticos desde AttackMap en el MVP.
15. Rendimiento y escalabilidad
Objetivos de diseño no verificados: 5.000 dispositivos por instalación, 500 por mapa, 20.000 monitores activos y más de 100 agentes. Validar mediante pruebas de carga. Polling concurrente, límites por equipo, actualización diferencial del mapa, agregación histórica y retención configurable.
16. Roadmap y entregables de desarrollo
Fase	Alcance y salida verificable
00	Spike sin Laravel: Core mínimo, DB, auth, editor adaptado, dos mapas, agente Go y seguridad contextual; ADR go/no-go
01	Core, inventario, credenciales, tenant/RBAC, migraciones y contratos REST/WS
02	Editor de mapas, enlaces, estados, inspector, persistencia y pruebas UX
03	Drivers MikroTik, OPNsense, SNMP, descubrimiento y scheduler real
04	AttackMap: ingesta idempotente, correcciones P0, panel y dashboard global
05	Monitores, dependencias, incidentes, outbox y notificaciones
06	Agentes, spool durable, multisede, permisos y pruebas de aislamiento
07	Importador Dude, carga, backups, documentación y piloto; mejoras P1/P2 según prioridad


Cada fase entrega código, migraciones, pruebas, documentación y demostración reproducible. La fase 00 debe validar el mapa primero; si la extracción de MapCanvas resulta excesivamente acoplada, reconstruir sobre React Flow 12 reutilizando utilidades y componentes puros. No volver automáticamente a YAD ni introducir Laravel. Las fases pueden solaparse si los contratos están fijados.
17. Criterios de aceptación del MVP
Pendientes de validación real; marcar únicamente después de ejecutar pruebas.
- [ ] Crear y editar mapas desde la web.
- [ ] Descubrir dispositivos mediante ICMP y SNMP.
- [ ] Agregar MikroTik mediante API.
- [ ] Agregar OPNsense mediante API.
- [ ] Visualizar RX/TX sobre enlaces.
- [ ] Consultar métricas desde panel contextual.
- [ ] Visualizar eventos AttackMap por firewall.
- [ ] Consultar mapa global de seguridad.
- [ ] Crear monitores HTTP, TCP, DNS e ICMP.
- [ ] Recibir alertas de caída y recuperación por Telegram.
- [ ] Evitar alertas duplicadas mediante dependencias.
- [ ] Conservar configuración y mapas tras reinicio.
- [ ] Desplegar mediante Docker Compose.
18. Diferenciación
La propuesta combina topología editable estilo The Dude, monitoreo sencillo estilo Uptime Kuma, integración nativa MikroTik/OPNsense, seguridad contextual y global de AttackMap, agentes multisede y gestión multiempresa en una sola interfaz. Las capacidades de los competidores deben verificarse antes de publicar comparativas comerciales.
19. Instrucciones para iniciar desarrollo
1. Crear un repositorio propio (nombre provisional network-monitoring-security; nombre comercial pendiente). No crear repositorios remotos ni modificar upstream sin autorización. Mantener THIRD_PARTY_NOTICES, inventario de procedencia y commits fijados.
2. Propuesta de estructura: cmd/core, internal/{auth,inventory,topology,monitoring,drivers,security,alerts,agents}, agent/, web/, workers/attackmap/, migrations/, deploy/, docs/adr/, tests/. Ajustar mediante ADR si el spike lo justifica.
3. Implementar primero un flujo vertical: login → inventario → dos mapas con el mismo dispositivo → binding de interfaz → muestra real/simulada etiquetada → actualización WS → inspector con seguridad filtrada. Persistir cambios y demostrar reconexión.
4. Extraer agente Go de My Mate con hub Go propio, enrolamiento, heartbeat, protocolo versionado, ACK y spool durable. Validar TLS y RouterOS API-SSL; no habilitar comandos de escritura o upgrades remotos en MVP.
5. Desacoplar React de Sanctum, Echo, Reverb y convenciones Laravel; adaptar IDs a UUID. Definir DTO, OpenAPI y eventos con secuencia y resync. No duplicar inventario ni autenticación.
6. Crear fixtures deterministas y CI para Go, TypeScript, integración PostgreSQL y aislamiento de tenants. Ejecutar pruebas con equipos reales antes de declarar capacidades soportadas. No usar credenciales reales en fixtures ni logs.
7. Registrar decisiones, archivos reutilizados/modificados/nuevos, resultados y bloqueos. No marcar requisitos completados por existir una pantalla o un endpoint CRUD.
Definition of Done: prueba reproducible, persistencia tras reinicio, autorización por tenant, errores controlados, secretos fuera de respuestas/logs, documentación y evidencia de aceptación. Los datos simulados deben identificarse como tales.

Pendientes: nombre comercial, repositorio remoto, dimensionamiento definitivo, licencias transitivas, prueba visual real, compilación Go y hardware. P0 = esencial, P1 = siguiente etapa, P2 = expansión. Los objetivos de carga no son resultados medidos. No se ha creado el fork ni iniciado implementación.
20. Contratos y controles mínimos
- Identidad UUID por tenant/sitio; IP no es clave global. Separar dispositivo, interfaz, enlace físico y representación visual. Un único polling por dispositivo aunque aparezca en múltiples mapas.
- Entidades mínimas: tenants, sites, agents, credentials, devices, interfaces, maps, map_elements, physical_links, monitors, metric_samples, event_log, security_events, block_snapshots, alert_rules, incidents, notification_outbox.
- Drivers con Discover, Capabilities, Health, Interfaces, Sample, Neighbors y SecurityEvents; VPN/HA según capacidad. Distinguir unknown/stale, down, degradación y seguridad. Calcular RX/TX por delta temporal con manejo de reset/wrap.
- Aislar todas las lecturas, escrituras, suscripciones y detalle IP por tenant. Usar credenciales cifradas, CA confiable, tokens rotables y mínimo privilegio. No desactivar TLS por defecto.
- AttackMap: cursor y lote atómicos o ACK durable, identidad de evento única, replay seguro, scope obligatorio, paginación acotada, snapshot de bloqueos por firewall/alias/IP y UTC. GeoIP es aproximada; un drop no prueba ataque.
- Alertas: transición de estado, deduplicación, supresión de descendientes sin ocultar estado, mantenimiento sin falsa recuperación, outbox con reintentos y recuperación única.
21. Gates de aceptación
Gate A: spike end-to-end sin Laravel, editor con persistencia y viewport conservado, agente conectado al hub Go, seguridad contextual. Gate B: laboratorio Proxmox con MikroTik, OPNsense, SNMP y HTTP; ejecutar M1–M14 del anexo. Gate C: ADR de confirmación, revisión de licencias/SBOM, seguridad, rendimiento y esfuerzo. Los gates son condiciones de avance y publicación, no impedimento para comenzar el spike. La lista de aceptación del MVP sigue pendiente.
Anexo A — Auditoría técnica v0.1 (evidencia histórica íntegra)
El siguiente informe conserva sus recomendaciones y decisiones pendientes originales como evidencia. En caso de diferencia, prevalecen las decisiones de desarrollo del PRD v0.2. La matriz publicada redondea My Mate a 78; la suma de las notas mostradas es 77,5.
Auditoría técnica v0.1 — Network Monitoring & Security
Fecha: 9 de diciembre de 2026, Argentina.
Referencia: PRD_Network_Monitoring_Security_v0.1.md y attackmap.zip.
Alcance: revisión de código fuente y pruebas parciales locales; no certificación de seguridad ni prueba de producción.
1. Resumen y decisión
My Mate es funcionalmente más avanzado, especialmente en topología y monitoreo RouterOS. Yet Another Dude (YAD) coincide con el stack deseado, pero se encontraron capacidades anunciadas que en realidad son CRUD o campos sin un ciclo funcional que las alimente.

Recomendación: Core propio Go + PostgreSQL, adaptar el editor de My Mate y su agente remoto Go, conservar AttackMap como worker interno y seleccionar componentes pequeños de YAD. No adoptar Laravel ni hacer un fork completo antes de validar la integración. No se creó ningún fork.
2. Evidencia y pruebas
Repositorios clonados:
- YAD, commit 3bcc075, 09/04/2026.
- My Mate, commit 02f43ad, 05/12/2026. VERSION = 2.2.0; no implica que el commit sea un release.
- AttackMap ZIP aportado por Juan, SHA-256 408579ef4f1cdd873a5ce5bd0e828e68aa5542d4f40a7d6beff73d4ebf01c7c7.
- PRD v0.1 leído completo, no modificado.
Leyenda: C = código funcional observado; P = parcial; N = no encontrado; ? = sin evidencia suficiente. C no equivale a validación extremo a extremo.
Prueba	Resultado
YAD: npm ci --ignore-scripts y npm run build	Compiló TypeScript/Vite
YAD: npm test	14/14 aprobados, Toolbar.test.tsx; páginas de mapa mockeadas
My Mate: npm ci --ignore-scripts y npx tsc --noEmit	Aprobado
My Mate: extractor scripts/dude-extract.py contra fixture full.db	Aprobado: 3 dispositivos, 2 posiciones, 1 mapa, 6 elementos, 1 map-link, 1 outage
AttackMap: Store en memoria	Filtros y detalle IP correctos; duplicados aceptados y límite negativo devuelve todos
YAD: intento mapa mock API en Chromium	Bloqueado por ejecutable del navegador ausente
My Mate: consulta demo desde entorno local	Timeout
Go/PHP y equipos reales	No ejecutados: entorno sin compilador Go funcional, stack PHP/lab del usuario


No se hicieron pruebas CVE, carga, acceso a firewalls ni notificaciones reales. Se revisó UX mediante código y flujos; no se afirma haber probado visualmente los editores. No se modificó el código upstream.
3. Comparación técnica
Criterio	YAD	My Mate
Core	Go 1.22, Gin	Laravel 13, PHP
UI	React 18 / TypeScript	React 19 / TypeScript
Motor gráfico	React Flow 11	React Flow 12
DB	SQLite	PostgreSQL, Redis
API RouterOS	No encontrada	C
SNMP v1/v2c/v3	v3 parcial	C, USM
Agentes remotos	N	C, Go
OPNsense API nativa	N	N
Alertas	Básicas	Políticas y dependencias
Licencia raíz	MIT	MIT
Sin Laravel central	Cumple	Excluido como fork integral
Último commit auditado	09/04/2026	05/12/2026


4. Editor de mapas — evaluación prioritaria
Función	YAD	My Mate	Acción
Canvas pan/zoom/minimap/fit	C	C	React Flow 12
Drag y persistencia	C	C: lotes de posiciones	Adaptar My Mate
Selección y drag múltiple	P: primitivas motor	C	Adaptar
Alineación y grilla	P: grilla visual	C	Adaptar
Orden automático	N	C	Adaptar layout
Undo/redo	N	P: snapshots de layout; no historial universal	Completar
Copiar/pegar	N	P: notas	Extender
Fondo personalizado	N	C	Adaptar
Biblioteca imágenes/iconos	P: tipos, nodo rectangular	C	Adaptar, atribución
SVG arbitrario	N	?	Sanitizar y desarrollar
Notas/textos	N	C	Adaptar
Grupos/figuras arbitrarias	N	P	Extender
Multimapas por dispositivo	N	C	Desacoplar inventario/mapas
Jerarquía y breadcrumbs	N	C	Adaptar
Portal entre mapas	N	C	Adaptar
Modo edición/operador/NOC	P	C	Adaptar roles propios
Conectar nodos con drag	N: sin onConnect	C	Adaptar
Binding interfaces ambos extremos	P: un extremo	C	Adaptar
RX/TX y color por utilización	P: campos y etiqueta sin ciclo real	C	Adaptar
Tooltip y gráficos de enlace	P	C	Adaptar
Inspector contextual	P: tooltip, página separada	C	Adaptar pestaña seguridad
Actualización en vivo del mapa	N: carga inicial	C: WS	Reemplazar Echo/Reverb
Búsqueda de dispositivo en mapa	N	C	Adaptar
Mapa geográfico	N	C: GeoFlow/Leaflet	Adaptar
Permisos por mapa	N	C	Reimplementar tenant/RBAC
Importación Dude	N	C: extractor e import backend	Reutilizar extractor
500 nodos fluidos	?	?	Benchmark


4.1 YAD
Fuentes: web/src/components/TopologyMap.tsx (245 líneas), web/src/pages/Topology.tsx, web/src/App.tsx, internal/db/db.go.
- Nodos rectangulares de color, nombre/IP, métricas CPU/disco si existen en el modelo, popup hover. Tiene controles de zoom, minimapa y fondo de grilla.
- El código gestiona posiciones con debounce de 600 ms. La persistencia después de recarga no se verificó en navegador.
- Los enlaces son aristas con label RX/TX si el dato existe; stroke con color fijo, sólo grosor/línea punteada según wireless. No hay color por saturación.
- No hay onConnect de aplicación ni diálogo de binding en el canvas.
- Topology usa Promise.all al montar; no tiene suscripción ni intervalo de refresco. El mapa queda con datos antiguos hasta reabrir/recargar.
- topology_nodes usa device_id como PK; no hay tabla maps ni posiciones múltiples del mismo equipo.
- La navegación contiene entradas clásicas estilo The Dude que no prueban que la funcionalidad se encuentre implementada. Preferir una identidad UX propia.
4.2 My Mate
Fuentes: resources/js/features/topology/components/MapCanvas.tsx (2.083 líneas), DeviceInspector.tsx (1.182), MapControls.tsx, MapSearch.tsx, MapLinkEditor.tsx, LinkBinderDialog.tsx, LinkHistoryDialog.tsx; nodes/DeviceNode.tsx, ChildMapNode.tsx, MapImageNode.tsx, MapPortalNode.tsx, MapNoteNode.tsx; edges/UtilEdge.tsx; lib/align.ts, layout.ts, gridArrange.ts; features/maps/api/maps.ts.
- onNodeDragStop conserva todos los nodos arrastrados y envía un lote de movimientos, actualizando caché.
- onConnect abre binding de interfaces y guarda handles; soporta anclaje a diferentes lados, tooltip y gráfico de histórico al clicar enlace.
- Migración 2026_06_29_000017_create_maps_tables.php: parent_map_id, unicidad device_id + map_id; el equipo aparece en varios mapas sin duplicar inventario.
- Portales, submapas, gráficos, ordenamiento, imagen y notas, búsqueda, wallboard e inspector que abre también sheet en móviles.
- El editor es mucho más avanzado funcionalmente, pero componentes grandes y acoplados a hooks/estado del producto. No son drop-in. La adaptación implica una capa de contratos y pruebas.
UX propia: mapa como centro de operaciones, con modo edición/operador separado, panel General / Interfaces / Monitores / Seguridad / VPN / Eventos, y dos indicadores independientes de disponibilidad y seguridad. Mostrar métricas sobre enlaces y nodos según configuración. Al cerrar el inspector conservar el viewport. No ofrecer páginas separadas para AttackMap ni copiar de forma indistinguible interfaces propietarias.
5. YAD — hallazgos críticos del backend
Hallazgo	Evidencia	Impacto
SNMP no es RouterOS API	internal/snmp/poller.go, collector.go, go.mod; detecta vendor	Driver nativo por hacer
SNMPv3 incompleto	newSNMP asigna versión y comunidad, no USM auth/priv	No acreditar v3 seguro
SNMP caído = equipo down	collector.pollDevice	Confunde disponibilidad con falla de monitor
Tráfico no calculado	PollDevice lee ifInOctets/ifOutOctets; UpdateLinkTraffic sin caller productivo	No bps real ni delta64/reset
Probes incompletos	handlers/services.go crea filas; UpdateServiceStatus/CreateOutage/ResolveOutage sin caller de runner productivo	Motor real HTTP/TCP/DNS pendiente
CPU/disco en nodo	collector guarda metrics pero no observé actualizar cpu_percent/disk_percent	Validar visibilidad
Descubrimiento	discovery.go usa ping del SO; handler crea Device directamente	Sin aprobación y dependencia del binario ping
Alertas	internal/alerts/engine.go/notifier.go	Umbrales y notifiers simples, no incidentes completos
DB	SQLite MaxOpenConns(1), IP única global	Reescritura schema/consultas, IP superpuestas
Concurrencia	Una goroutine por equipo, espera lote completo	Limitar workers, deadlines y batch writes
Credenciales	db/models.go snmp_community JSON; CRUD retorna objeto	No exponer secretos, cifrar y usar DTO
API key opcional global	middleware/auth.go	No RBAC/tenant
Cliente web no agrega API key	web/src/api/client.ts	Auth a reemplazar
Syslog	internal/syslog/server.go y tests	Buen candidato de reutilización, validar límites y fuentes


Mucho del esfuerzo del Core YAD sería reemplazar persistencia, identidad, scheduler, drivers, enlaces, actualización UI y editor. No basta con poner PostgreSQL encima.
6. My Mate — componentes a extraer
Agente Go: oportunidad principal
agent/go.mod: Go 1.25, go-routeros/routeros/v3, gosnmp, gorilla/websocket.
Archivo	Reutilización
agent/internal/poll/routeros.go y routeros_dial.go	Métodos recursos, interfaces y uptime; adaptar transporte TLS
snmp.go	SNMPv1/2c/3 USM, Counter64 y fallback32
neighbors.go, discover.go, discover_routeros.go, discover_device.go	Descubrimiento, tablas vecinos; validar LLDP real
icmp.go, probe.go	ICMP, TCP/HTTP, keyword, estado esperado y certificado
state.go	Estado contadores/intervalos
agent/internal/proto/proto.go	Contrato JSON: adaptar identificadores y scopes
agent/internal/agent/agent.go, config, packaging	WebSocket saliente y reconexión; adaptar enrolamiento


Advertencias: routeros_dial.go conecta TCP clásico 8728, sin TLS nativo en esa función. Implementar TLS/API-SSL validado o REST según capacidades, no abrir API a internet. Hub original en Laravel (app/Console/Commands/Agent/AgentHubCommand.php); reemplazar en Go. No se observó cola offline durable; reconectar no conserva resultados necesariamente. Añadir spool/idempotencia, ACK, heartbeats, rotación de token, versión de protocolo; excluir upgrades/configuración del MVP read-only.
Monitoreo, alertas y auth
- app/Services/Polling/Driver, app/Actions/Polling: polling, recursos y cálculo RX/TX (RateCalculator.php trata reset/wrap). Aprovechar equivalentes Go del agente.
- agent/internal/poll/probe.go: HTTP TCP, keyword y TLS expiry. DNS monitor dedicado no encontrado.
- app/Actions/Alerts/EvaluateAlerts.php y app/Enums/AlertCondition.php: caída, métrica, enlace, probe y agente; supresión descendientes y mantenimiento sin falsa recuperación.
- TransportType.php: email, Slack, Teams, webhook, Discord, Telegram, PagerDuty y otros. Portar comportamiento a Go con cola de entrega y retries.
- OIDC/roles/passkeys y permisos mapa existen según README/SSO/migraciones; no se encontró aislamiento multiempresa por tenant_id. Reimplementar.
- Importación The Dude: scripts/dude-extract.py y app/Actions/Import/ImportDudeDatabase.php. Prueba de extractor exitosa con fixture; falta import real. Manejar CSV de credenciales como temporales sensibles, importación transaccional y revisión previa.
- Backup, upgrades y CMR son referencias futuras; no habilitar escrituras a dispositivos en MVP.
Desacoplar frontend de Laravel
resources/js/lib/apiClient.ts usa Axios y Sanctum; lib/echo.ts usa Laravel Echo/Pusher/Reverb; maps.ts usa React Query y respuestas envueltas en data. Propuesta: mantener lógica visual, componentes y utilidades puras; sustituir API/auth/WS mediante gateways TypeScript: Topology, Inventory, Metrics, Security, Event. Adaptar conversiones Number(id) a UUID; testear contratos, suscripción por tenant, secuencia de eventos y resync tras reconexión. Separar la vista del modelo de dominio; no simular todo el backend Laravel. Mantener los avisos de licencia y cambiar identidad visual del producto.
7. AttackMap — auditoría del proyecto propio
Código revisado: app/collectors.py, app/store.py, app/main.py, app/geo.py y estructura static. Operativo contra MikroTik según Juan; OPNsense existe en fuente, no validado con firewall real.

Reutilizable: recolectores MikroTik REST v7 y clásico v6/v7; OPNsense alias GET y log firewall; parser scan/block/drop, filtro IP pública, GeoIP, rankings, línea temporal, SQLite WAL, API stats/events/blocked/status/ip y SSE, demo, mapa Leaflet. Retención y dashboard. Integrar sin reescribir todo en Go.
Prioridad	Hallazgo	Corrección
P0	device texto, nombres repetidos o editados	UUID + tenant_id + site_id
P0	Basic Auth opcional, sin scope	Servicio privado autenticado, Core autoriza
P0	/api/ip/{ip} agrega todos los firewalls	Scope obligatorio y permisos
P0	verify_tls False por defecto	TLS verificado, CA propia, mínimo privilegio
P0	Cursor MikroTik persiste antes de insertar eventos	Transacción cursor+batch, idempotencia
P0	Cursor OPNsense timestamp; digests RAM	Huella única, replay seguro y ventana de solapamiento
P0	SQLite permite duplicados (reproducido)	UNIQUE por identidad fuente
P1	SSE descarta lotes con queue >=200, sin replay	seq/resume, snapshot autorizado
P1	min(limit,1000) permite negativos; SQLite -1 retorna todo (reproducido)	Clamp y paginación
P1	Un config.home global	Ubicación por firewall/sitio; GeoIP aproximada
P1	known_blocked por IP en RAM/historial 48h	Snapshot actual por firewall+alias+IP y alta/baja
P1	Buffer log/paginación/zonas horarias	UTC, cursor y detección de gaps, medir lag
P1	CIDR tratado como parte antes de /	Mantener redes originales y distinguir bloqueos IP
P1	SQLite y consultas sincronizadas	Batch, límites, métricas y transición a PostgreSQL
P2	GeoIP/assets y dependencias	Licencia, atribución DB-IP/OSM/CARTO, revisar MaxMind


Integración: un único registro del dispositivo. El Core configura worker con credencial referenciada; worker Python privado sin UI pública ni usuarios propios, entrega batches autenticados; Core persiste, agrega y avisa. Importar SQLite histórico una vez con idempotencia. Conservar distinción scan/drop/block; ni un drop ni geolocalización demuestran un ataque confirmado. Mantener lectura únicamente.
8. Arquitectura propuesta
- Core Go modular: API REST, hub WS, auth/RBAC, scheduler, inventario, monitor engine, security ingestion, alert engine, cola de entrega.
- PostgreSQL como fuente de verdad. Tablas: tenants, sites, agents, credentials, devices, interfaces, maps, map_elements, physical_links, monitors, metric_samples, event_log, security_events, block_snapshots, alert_rules, incidents, notification_outbox.
- React 19/TypeScript + React Flow 12 (adaptar My Mate) y Leaflet para geografía. UI propia y un inspector integrado.
- Agente Go extraído/adaptado; polling directo opcional si Core tiene LAN/VPN. Worker Python AttackMap inicialmente.
- Drivers Discover, Capabilities, Health, Interfaces, Sample, Neighbors y SecurityEvents; VPN/HA por capability. OPNsense API + SNMP, validar CARP, gateways y VPN conforme versiones/plugins. MikroTik API clásica/segura/REST 6/7 según soporte.
- Dispositivo e interfaz con identidad estable; múltiples representaciones visuales no duplican polling. Separar estado unknown/stale, down, monitor degraded y seguridad. Rate RX/TX con tiempo real y reset/wrap, capacidad y utilización por dirección.
9. Matriz ponderada (juicio técnico, no benchmark)
Escala 0–5: ausente a madura; estimación funcional por fuentes. No representa porcentaje reutilizable ni rendimiento medido.
Criterio	Peso %	YAD	My Mate
Editor/UI/UX funcional	30	2	4.5
Arquitectura/extensibilidad	20	3	2.5
MikroTik	15	1	4.5
Motor monitoreo	10	1.5	4
Facilidad OPNsense	10	2	3.5
Escalabilidad arquitectónica	5	2	4
Notificaciones	5	2	4.5
Actividad/mantenimiento	5	1	4
Total ponderado /100	100	39	78


Fórmula: suma(peso * nota/5) redondeada. My Mate gana funcionalidad pero no cumple ausencia de Laravel central. YAD cumple stack/licencia raíz pero no P0 de mapa/monitoreo. Estrategia híbrida preferida.
Subsistema	Fuente	Acción
Editor, nodos, aristas, layout	My Mate	Adaptar
RouterOS/SNMP/ICMP/probes	My Mate Go	Reutilizar/adaptar
WS del frontend	Echo/Reverb	Reemplazar
Hub server	My Mate PHP	Desarrollar Go
Persistencia/auth/inventario	Ambos	Core propio
Syslog y alertas sencillas	YAD	Evaluar piezas acotadas
Alertas y dependencias	My Mate	Portar semántica a Go
Seguridad	AttackMap	Adaptar worker/ingesta
Importador Dude	My Mate Python	Adaptar
OPNsense health/VPN/CARP	Nuevo	Desarrollar


No inventar un porcentaje de LOC. Medirlo tras el spike por archivos copiados, modificados, descartados y nuevos, separado por subsistema.
10. Plan de validación antes de fork
Gate A: spike sin Laravel
- [ ] Core Go mínimo, PostgreSQL, UUID, auth.
- [ ] Adaptar editor con dos mapas, mismo dispositivo, enlaces y binding, persistencia, WS.
- [ ] Separar MapCanvas de Echo/Sanctum y probar piezas puras; mantener viewport en vivo.
- [ ] Adaptar agente Go contra hub Go: enroll, heartbeat y muestras de interfaz, sin upgrades.
- [ ] Panel del firewall integra eventos de AttackMap por UUID.
- Go/no-go: flujo end-to-end sin Laravel; código aislado y mantenible. Si MapCanvas acopla demasiado estado, reconstruir canvas con React Flow y utilidades reutilizables; no volver automáticamente a YAD.
Gate B: laboratorio Proxmox
Dos CT Debian 13 (2 vCPU, 4 GB, 20 GB sugeridos para laboratorio, no sizing verificado), ambos candidatos aislados, mismo MikroTik, OPNsense, switch SNMP y servicio HTTP de prueba. Conectividad LAN/VPN y cuentas read-only. Laravel solamente en laboratorio de comparación.
Caso	Aceptación
M1	Crear 10 equipos, 2 mapas, fondo y enlaces; persistencia al recargar
M2	Drag múltiple, selección, undo/layout, edición concurrente y conflictos
M3	RX/TX coincide con counters, reset sin picos, binding de ambos extremos
M4	Inspector y seguridad sin perder zoom, navegación móvil y teclado
M5	SNMP falla con ping OK: degradado, no down
M6	HTTP/TCP/DNS alternan caída y recuperación con historial
M7	Una alerta raíz, sin tormenta de hijos; recuperación única y mantenimiento
M8	RouterOS 6/7, API-SSL CA, SNMPv3 authPriv
M9	OPNsense métricas, interfaces, logs/aliases; CARP/VPN P1 según versión
M10	Lote de seguridad repetido no duplica; evento en firewall exacto
M11	Cortar WAN 15 min; recuperar resultados con spool e idempotencia
M12	Importar backup Dude real sanitizado; validar dispositivos/mapas/links
M13	50/200/500 nodos y 100/1000/5000 devices simulados; CPU/RAM/p95/pérdidas
M14	Dos tenants, ambos 192.168.1.1; accesos cruzados rechazados incluso WS/IP detail


Medir pasos, tiempo de operación, errores, fluidez y latencias. Objetivos sugeridos a ratificar: p95 API lecturas <500 ms en laboratorio, mapa 500 nodos interactivo sin congelamientos >200 ms durante updates, polling dentro de SLA configurable.
Gate C: decidir y registrar ADR
Validar licencia de dependencias/assets y SBOM, seguridad de credenciales, prueba real de mapa, desempeño y esfuerzo del spike. Recién entonces elegir base/repositorio; no se ha autorizado ni creado fork externo.
11. Licencias y fuentes
Licencias raíz verificadas en archivos de repositorios: YAD MIT, My Mate MIT. Permiten adaptación y distribución conservando avisos. No equivale a revisar cada dependencia y asset. Auditar antes de distribución comercial.
- https://yetanotherdude.io/
- https://mymate.network/
- https://mymate.network/api-docs
- Rutas de fuente auditadas en secciones precedentes.
12. Decisiones pendientes
La propuesta de Core propio e integración selectiva es una recomendación, no una decisión irreversible. Pendientes de validar: UI visual real, compilación Go, tests backend, hardware, seguridad y rendimiento, licencias transitivas, nombre comercial y base definitiva. Mantener PRD original como requisito; este documento es su auditoría complementaria.

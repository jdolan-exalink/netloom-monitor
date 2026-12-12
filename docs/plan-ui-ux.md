# Plan de trabajo — UI/UX + i18n

> Estado: **Fase 1 completada** y **Fase 2 (i18n EN/ES) completada y
> desplegada**: E2E **70 PASS / 0 FAIL**,740 claves EN en8 diccionarios.
> Creado el 11/12/2026 a pedido, para seguir el orden acordado.

## Arreglo prioritario: importación desde The Dude — ✅ hecho

- **Síntoma**: `scp /dude/dude.db: unexpected scp header: "0644 10629120 dude.db"`.
- **Causa raíz**: en una transferencia SCP de fuente (`scp -f`), el servidor
  escribe el registro `C<modo> <tamaño> <nombre>\n` directamente después del
  ack del cliente. `internal/dudefetch` leía **un byte de estado previo**,
  se comía la `C` y después exigía que la línea empezara por `C`: por eso el
  error muestra la línea ya sin la letra inicial.
- **Efecto doble**: la sonda de existencia (`remoteFileExists`) también
  estaba mal para el dialecto con `\x00` (devolvía "no existe" para un archivo
  que sí existía), y la descarga fallaba siempre.
- **Fix aplicado**: un único parser `readSCPHeader` que acepta ambos dialectos
  (con y sin byte de estado, y con registros `T` previos), usado por la sonda
  y por la descarga. `DefaultCandidates` ahora empieza por `/dude/dude.db`
  (RouterOS con el paquete The Dude) y mantiene la variante reportada
  `/dudr/dude.db`. El deadline de la conexión se refresca a 5 minutos durante
  la bajada de los 10 MB.
- **Tests**: `internal/dudefetch` con parser de regresión + **servidor SSH
  real** que habla los dos dialectos (`scp_integration_test.go`).

## Bug: los enlaces de The Dude — ✅ hecho

- **Diagnóstico primero**: el importador descartaba enlaces en silencio.
  Se agregaron contadores y motivos (`LinkObjects`, `LinkDropCount`,
  `LinkDrops`) expuestos en la respuesta, la auditoría y la UI. Con eso el
  usuario reportó: *"25 enlaces en origen,0 importados,25 descartados:
  link B side does not resolve to a device"*.
- **Causa raíz** (verificada contra el `dude.db` real): `0x55F5` no apunta a
  un dispositivo sino a la **caja de info del enlace** que The Dude dibuja en
  el lienzo: un nodo sin dispositivo (`0x5DC4 = 0xFFFFFFFF`) que guarda las
  dos puntas en `0x5DDB`/`0x5DDC`. El importador lo trataba como nodo
  decorativo y perdía la referencia.
- **Fix** (`internal/dudeimport/nova.go`): los nodos con endpoints se
  registran aunque no tengan dispositivo; la punta B se resuelve por la caja,
  eligiendo el endpoint que **no** es el dispositivo A. Un enlace que termina
  en un objeto de red ("Internet") sigue descartado, ahora con motivo claro.
- **Resultado con el archivo real**: **23 de25 enlaces importados** (los2
  restantes son dispositivo→red). Aplicado con `cmd/dude-import` sobre la
  base viva y verificado: `GET /maps/{id}` →27 elementos/23 enlaces y
  React Flow renderiza **27 nodos /23 aristas**.
- **Tests**: `TestExtractResolvesLinkThroughLinkInfoBox` (caja de info +
  endpoint no resoluble) y `TestExtractExplainsUnresolvedLinks` (contadores).
  `doc.go` actualizado con la semántica real de `0x55F5/0x5DDB/0x5DDC`.

## Fase 3 — Mapa vivo (dude.db) — ✅ hecho y desplegado

- **Datos**: el importador extrae las **interfaces** de los monitores del
  dude.db (19) y vincula cada enlace a la suya por el monitor tx (17/23);
  binding de un solo lado con `map_links.source_interface_id` (migración
  0004, `CreateLink` lo acepta). Los elementos quedan compactos **132×64**
  (migración 0003 + `elementWidth/Height`).
- **Tráfico**: `internal/monitoring/linktraffic.go` muestrea cada5s los
  enlaces vinculados con `source="simulated"` (etiquetado siempre) y **se
  aparta** cuando un agente real muestrea esa interfaz. Encendido fuera de
  producción (`LINK_TRAFFIC_SIM`). Verificado en vivo: **17/23 enlaces con
  rx/tx/utilización**.
- **Nodos estilo YAD**: chip de icono por tipo de equipo (9 iconos nuevos),
  nombre, punto de estado, colores por estado y **popover de estadísticas al
  hover** (CSS-only, dentro del caja para no recortarse). Verificado con
  puntero real (`opacity:1`).
- **Click derecho**: en nodo → `DeviceInspector` (General · Interfaces ·
  Seguridad · Eventos · VPN); en enlace → panel del enlace. Menú del
  navegador suprimido (`MapCanvas` + `MapPage`).
- **Label de tráfico ordenado**: era un bug (`position: relative` hacía que
  el label midiera **todo el ancho del canvas**,656px visuales) → con
  `position: absolute` queda **68-148px** centrado sobre la línea.
- **Cabecera**: tema con **disco dividido** (oscuro/claro) + menú de paletas;
  **idioma ES/EN y Cerrar sesión dentro del desplegable de usuario**.
- **i18n**:10 diccionarios, **668 claves,0 conflictos** (`EN_NODES` y
  `EN_LINKS` cableados en `en.ts`;3 claves duplicadas unificadas).
- Tests: Go (unit + integración, con `TestLinkTraffic…`), web48/48,
  **E2E70 PASS /0 FAIL**.

## Fase 1 — Ajustes de UI — ✅ hecho y desplegado

1. **Cabecera**: chip con el **usuario** + rol arriba a la derecha, con menú
   (Mi cuenta, Configuración, Cerrar sesión). ✅
2. **Tema**: selector con **muestras de color** (la combinación de la paleta)
   en vez de sol/luna. ✅
3. **Contraseña**: el administrador restablece la de otros desde *Usuarios*
   (fila inline, Enter/Escape, sin exponer la actual). ✅
4. **Configuración**: tres tarjetas arriba — *Última conexión* (sesión actual
   y anterior, desde `/me`), *Datos de red* (dispositivos por estado, agentes,
   sitios, mapas, monitores) y *Túneles VPN*. ✅
5. **Túneles VPN**: `GET /api/v1/tunnels` (solo lectura: `/ip/ipsec/peer` +
   `/ip/ipsec/active` del MikroTik guardado, con `connected_since`). ✅
6. **Navegación rediseñada**: tiles de icono, descripción solo en la sección
   activa, sección activa fijada en la URL (`?section=`). ✅
7. Verificación: gofmt/vet/unit + integración (`TestTunnelsEndpoint`),
   `npm typecheck` + 48 unit + **E2E 62 PASS / 0 FAIL**. ✅

## Fase 2 — i18n EN/ES — ✅ hecho y desplegado

- Infraestructura en `src/i18n/`: `I18nProvider`, `useT()`, `tr()` (registry)
  para formateadores fuera de React, cambio de idioma persistido en
  `localStorage` + `document.documentElement.lang`, switch **EN/ES** en la
  cabecera.
- Estrategia: `t(texto, vars)` usa el español como clave (un solo diccionario
  que mantener) y cae al español si falta la traducción.
- **740 claves EN en8 diccionarios** por módulo (`en/*.ts`), todos con
  cobertura verificada por script (0 sin traducir, 0 sin uso, 0 conflictos):
  shell (63) · settings (194) · dashboard (43) · agents (30) · devices (97) ·
  security (54) · maps (164) · setup (95).
- Traducido por superficie: shell/login, Configuración completa, Dashboard,
  Servicios, Notificaciones, Agentes, Dispositivos, Seguridad, Eventos,
  Mapas + editor, asistente, formateadores (`statusLabel`, `relativeTime`,
  `severityLabel`, `securityKindLabel`, `sourceLabel`), errores de la API y
  el404.
- Sin traducir (a propósito): datos de API, marcas/protocolos, identificadores
  de rol/tipo, clases CSS y placeholders técnicos.
- Idioma por defecto **es** (el E2E depende de él) y6 checks nuevos de
  idioma en la suite.

## Verificación en cada entrega

- `gofmt -l` · `go vet ./...` · `go test ./internal/... ./agent/... ./cmd/...`
- `go test ./tests/... -count=1` (TEST_DATABASE_URL con BD que contenga "test")
- `python -m unittest discover -s tests` en `workers/attackmap`
- `npm run typecheck` · `npm test` · `npm run e2e` (CDP, 70 checks)
- Despliegue: `docker compose build core web attackmap && docker compose up -d core web attackmap`

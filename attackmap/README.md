# AttackMap — mapa de ataques en vivo para MikroTik y OPNsense

Lee por API tus MikroTik (RouterOS 6 y 7) y OPNsense, geolocaliza las IPs atacantes y las muestra
en un mapamundi interactivo con arcos en vivo, rankings (países, IPs, puertos, ASN), una línea de
tiempo, la lista de IPs bloqueadas y el detalle de cada IP.

| Fuente | Qué lee | Tipo de evento |
|---|---|---|
| MikroTik `/log` | Líneas del firewall con `log-prefix` (ej. `PORTSCAN`) | `scan` (configurable) |
| MikroTik address-list | IPs nuevas en `port_scanners` | `block` |
| OPNsense log del firewall | Paquetes `block` entrantes (regla default deny, etc.) | `drop` |
| OPNsense alias | IPs nuevas en un alias usado como blocklist | `block` |

Todo funciona **en solo lectura**: no modifica nada en los equipos.

---

## 1. Despliegue (Docker Compose)

```bash
# en tu server
unzip attackmap.zip && cd attackmap
cp config.example.yaml config.yaml     # editar equipos
cp .env.example .env                   # editar claves y usuario del dashboard
docker compose up -d --build
docker compose logs -f
```

Abrí `http://IP-del-server:8080`. Al arrancar por primera vez descarga sola la base GeoIP
**DB-IP Lite** (gratis, sin registro) y la renueva cada mes. Para usar **MaxMind GeoLite2**,
cargá `MAXMIND_LICENSE_KEY` en `.env`.

> Para probarlo sin equipos, descomentá el bloque `type: demo` en `config.yaml`.

Los secretos van en `.env` y se referencian desde `config.yaml` como `${VARIABLE}`.
Para publicarlo afuera, ponelo detrás de tu proxy inverso (Traefik, NPM, Caddy) con TLS.
Ya trae autenticación básica (`DASH_USER` / `DASH_PASS`).

---

## 2. MikroTik

### 2.1 Usuario de solo lectura

```routeros
/user group add name=attackmap policy=read,api,rest-api,!write,!policy,!sensitive,!ftp,!ssh,!telnet,!winbox,!reboot,!test,!password,!sniff,!romon,!web
/user add name=attackmap group=attackmap password="CLAVE-LARGA" address=IP-DEL-SERVER/32
```
En RouterOS 7 anteriores a la 7.9 no existe la policy `rest-api`: usá `read,api,web`.
En RouterOS 6, alcanza con `read,api`.

### 2.2 Servicio de la API

**RouterOS 7 (REST, `mode: rest`)** usa `www-ssl`:
```routeros
/certificate add name=local-ca common-name=local-ca key-usage=key-cert-sign,crl-sign
/certificate sign local-ca
/certificate add name=www common-name=router.local
/certificate sign www ca=local-ca
/ip service set www-ssl certificate=www disabled=no address=IP-DEL-SERVER/32
```

**RouterOS 6 o API clásica (`mode: api`)**:
```routeros
/ip service set api disabled=no address=IP-DEL-SERVER/32
# o la versión con TLS (api_ssl: true, puerto 8729)
/ip service set api-ssl disabled=no certificate=www address=IP-DEL-SERVER/32
```

### 2.3 Que las reglas de detección generen log

En las reglas del detector de escaneo (PSD, flags y honeypot), activá el log con el prefijo que
espera AttackMap:
```routeros
/ip firewall filter set [find comment~"^SCAN:"] log=yes log-prefix=PORTSCAN
```
Cuando una IP entra en `port_scanners`, la regla `raw` la descarta antes de llegar al filter.
Por eso se registra una línea cuando se la detecta y no por cada paquete posterior.

Ampliá el buffer de log en memoria para no perder líneas entre lecturas:
```routeros
/system logging action set memory memory-lines=5000
```

**Opcional — contar también lo que se descarta después:** podés registrar los drops de la lista
negra con un límite de frecuencia y mapear ese prefijo como `drop`:
```routeros
/ip firewall raw add chain=prerouting src-address-list=port_scanners action=drop \
    log=yes log-prefix=BLOCKED limit=20,5:packet place-before=[find comment="DROP escaneres (24h)"]
```
```yaml
log_prefixes: { PORTSCAN: scan, BLOCKED: drop }
```

---

## 3. OPNsense

1. **System → Access → Users → +**: creá el usuario `attackmap` sin acceso a la GUI.
2. En **Effective Privileges**, asignale:
   - el privilegio del log del firewall (filtrá por *firewall log*)
   - si vas a leer alias, el privilegio de alias (filtrá por *alias*)
3. En el usuario, **API keys → +** descarga un archivo con `key` y `secret`. Copialos en `.env`
   como `OPN_KEY` y `OPN_SECRET`.
4. Verificá que el firewall registre lo bloqueado en **Firewall → Settings → Advanced →
   Log packets matched from the default block rules** (viene activado). Para tus reglas de block
   propias, tildá *Log* en cada una.
5. Para ver solo la WAN, poné el nombre del dispositivo en `log_interfaces`, por ejemplo `[igb0]`.
   El nombre aparece en **Interfaces → Overview**.

OPNsense no trae detección de escaneos como el PSD de MikroTik. Lo más parecido es la
**default deny** sobre la WAN: todo lo que llega sin haberse pedido es, en la práctica,
escaneo o ruido. Si usás CrowdSec o un alias propio como blocklist, agregalo en `aliases`.

---

## 4. Uso del dashboard

- **Filtros** de rango (1 h a 30 días), equipo y tipo de evento.
- **Mapa**: los círculos se agrupan por ubicación y su tamaño y color muestran la intensidad.
  Al hacer clic aparecen las IPs de ese punto. Los arcos animados muestran cada evento al llegar;
  se pueden apagar con el checkbox *Arcos*.
- **Ranking**: países, IPs, puertos (con nombre de servicio) y ASN. Al hacer clic en una IP se abre el detalle.
- **Detalle de IP**: eventos, puertos, primera y última vez, equipos que la vieron, si está
  bloqueada ahora y enlaces a AbuseIPDB, Shodan, GreyNoise, ipinfo y VirusTotal.
- **Bloqueadas**: contenido actual de las address-lists y alias, con su tiempo de expiración.
- **Equipos**: estado de conexión y último error de cada router.

## 5. API (por si querés llevarlo a Grafana o Home Assistant)

| Endpoint | Descripción |
|---|---|
| `GET /api/stats?hours=24&device=&kind=` | Totales, rankings, línea de tiempo y puntos del mapa |
| `GET /api/events?limit=100` | Últimos eventos |
| `GET /api/ip/{ip}` | Detalle de una IP |
| `GET /api/blocked` | IPs que están hoy en las listas |
| `GET /api/status` | Estado de cada equipo |
| `GET /api/stream` | Server-Sent Events con los eventos en vivo |

## 6. Datos

- Base SQLite en el volumen `attackmap-data` (`/data/attackmap.db`), con retención de `retention_days`.
- Bases GeoIP en `/data/geoip/`.
- Backup: `docker run --rm -v attackmap_attackmap-data:/d -v $PWD:/b alpine tar czf /b/attackmap-data.tgz -C /d .`

## 7. Problemas comunes

| Síntoma | Causa probable |
|---|---|
| Chip del equipo en rojo con `401` | Usuario o clave mal cargados, o al grupo le falta la policy `rest-api`/`api` |
| `ConnectError` | Servicio `www-ssl`/`api` deshabilitado, o restringido a otra IP con `address=` |
| Hay IPs bloqueadas pero no eventos `scan` | Falta `log=yes log-prefix=PORTSCAN` en las reglas |
| Cartel "Sin base GeoIP" | El server no tiene salida a `download.db-ip.com`. Copiá `city.mmdb` y `asn.mmdb` a `/data/geoip/` a mano |
| Mapa sin fondo | El navegador no llega a `basemaps.cartocdn.com` (los tiles se cargan desde el navegador) |

Geolocalización IP: [DB-IP](https://db-ip.com) (CC BY 4.0). Mapa: © OpenStreetMap, © CARTO.

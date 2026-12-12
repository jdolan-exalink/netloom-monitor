export interface ServicePreset {
  label: string
  name: string
  kind: string
  port?: number
  category: 'Web & Red' | 'Bases de Datos' | 'Acceso & Archivos' | 'VPN & Túneles' | 'Correo & Directorio' | 'Infraestructura'
}

export interface ServiceKindOption {
  value: string
  label: string
  group: string
  defaultPort?: number
}

export const SERVICE_PRESETS: ReadonlyArray<ServicePreset> = [
  // Web & Red
  { label: 'Ping (ICMP)', name: 'ping', kind: 'icmp', category: 'Web & Red' },
  { label: 'HTTP :80', name: 'http', kind: 'http', port: 80, category: 'Web & Red' },
  { label: 'HTTPS :443', name: 'https', kind: 'https', port: 443, category: 'Web & Red' },
  { label: 'IIS :80', name: 'iis', kind: 'iis', port: 80, category: 'Web & Red' },
  { label: 'DNS :53', name: 'dns', kind: 'dns', port: 53, category: 'Web & Red' },
  { label: 'Cert TLS :443', name: 'tls-cert', kind: 'tls', port: 443, category: 'Web & Red' },
  { label: 'NTP :123', name: 'ntp', kind: 'ntp', port: 123, category: 'Web & Red' },
  // Bases de Datos
  { label: 'MySQL :3306', name: 'mysql', kind: 'mysql', port: 3306, category: 'Bases de Datos' },
  { label: 'PostgreSQL :5432', name: 'postgresql', kind: 'postgresql', port: 5432, category: 'Bases de Datos' },
  { label: 'SQL Server :1433', name: 'mssql', kind: 'mssql', port: 1433, category: 'Bases de Datos' },
  { label: 'Redis :6379', name: 'redis', kind: 'redis', port: 6379, category: 'Bases de Datos' },
  { label: 'MongoDB :27017', name: 'mongodb', kind: 'mongodb', port: 27017, category: 'Bases de Datos' },
  // Acceso & Archivos
  { label: 'SSH :22', name: 'ssh', kind: 'ssh', port: 22, category: 'Acceso & Archivos' },
  { label: 'Telnet :23', name: 'telnet', kind: 'telnet', port: 23, category: 'Acceso & Archivos' },
  { label: 'FTP :21', name: 'ftp', kind: 'ftp', port: 21, category: 'Acceso & Archivos' },
  { label: 'RDP :3389', name: 'rdp', kind: 'rdp', port: 3389, category: 'Acceso & Archivos' },
  { label: 'SMB :445', name: 'smb', kind: 'smb', port: 445, category: 'Acceso & Archivos' },
  { label: 'VNC :5900', name: 'vnc', kind: 'vnc', port: 5900, category: 'Acceso & Archivos' },
  // VPN & Túneles
  { label: 'NetBird VPN', name: 'netbird', kind: 'netbird', category: 'VPN & Túneles' },
  { label: 'WireGuard :51820', name: 'wireguard', kind: 'wireguard', port: 51820, category: 'VPN & Túneles' },
  // Correo & Directorio
  { label: 'SMTP :25', name: 'smtp', kind: 'smtp', port: 25, category: 'Correo & Directorio' },
  { label: 'IMAP :143', name: 'imap', kind: 'imap', port: 143, category: 'Correo & Directorio' },
  { label: 'POP3 :110', name: 'pop3', kind: 'pop3', port: 110, category: 'Correo & Directorio' },
  { label: 'LDAP/AD :389', name: 'ldap', kind: 'ldap', port: 389, category: 'Correo & Directorio' },
  // Infraestructura
  { label: 'UniFi :8443', name: 'unifi', kind: 'unifi', port: 8443, category: 'Infraestructura' },
  { label: 'Proxmox :8006', name: 'proxmox', kind: 'proxmox', port: 8006, category: 'Infraestructura' },
  { label: 'WinBox :8291', name: 'winbox', kind: 'winbox', port: 8291, category: 'Infraestructura' },
  { label: 'SNMP :161', name: 'snmp', kind: 'snmp', port: 161, category: 'Infraestructura' },
  { label: 'Docker :2375', name: 'docker', kind: 'docker', port: 2375, category: 'Infraestructura' },
  { label: 'MQTT :1883', name: 'mqtt', kind: 'mqtt', port: 1883, category: 'Infraestructura' },
  { label: 'Impresora :9100', name: 'printer', kind: 'tcp', port: 9100, category: 'Infraestructura' },
]

export const SERVICE_KIND_OPTIONS: ReadonlyArray<ServiceKindOption> = [
  { value: 'icmp', label: 'ICMP (Ping)', group: 'Red & Web' },
  { value: 'http', label: 'HTTP (Web)', group: 'Red & Web', defaultPort: 80 },
  { value: 'https', label: 'HTTPS (Web SSL)', group: 'Red & Web', defaultPort: 443 },
  { value: 'iis', label: 'Microsoft IIS (HTTP/S)', group: 'Red & Web', defaultPort: 80 },
  { value: 'dns', label: 'DNS (Resolución :53)', group: 'Red & Web', defaultPort: 53 },
  { value: 'tls', label: 'TLS / SSL (Certificado)', group: 'Red & Web', defaultPort: 443 },
  { value: 'ntp', label: 'NTP (Reloj UDP :123)', group: 'Red & Web', defaultPort: 123 },
  { value: 'tcp', label: 'TCP (Puerto genérico)', group: 'Red & Web' },
  { value: 'udp', label: 'UDP (Puerto genérico)', group: 'Red & Web' },
  { value: 'mysql', label: 'MySQL / MariaDB (:3306)', group: 'Bases de Datos', defaultPort: 3306 },
  { value: 'postgresql', label: 'PostgreSQL (:5432)', group: 'Bases de Datos', defaultPort: 5432 },
  { value: 'mssql', label: 'Microsoft SQL Server (:1433)', group: 'Bases de Datos', defaultPort: 1433 },
  { value: 'redis', label: 'Redis (PING/PONG :6379)', group: 'Bases de Datos', defaultPort: 6379 },
  { value: 'mongodb', label: 'MongoDB (:27017)', group: 'Bases de Datos', defaultPort: 27017 },
  { value: 'ssh', label: 'SSH (Banner :22)', group: 'Acceso & Archivos', defaultPort: 22 },
  { value: 'telnet', label: 'Telnet (:23)', group: 'Acceso & Archivos', defaultPort: 23 },
  { value: 'ftp', label: 'FTP (Banner 220 :21)', group: 'Acceso & Archivos', defaultPort: 21 },
  { value: 'rdp', label: 'RDP Escritorio Remoto (:3389)', group: 'Acceso & Archivos', defaultPort: 3389 },
  { value: 'smb', label: 'SMB / Windows Share (:445)', group: 'Acceso & Archivos', defaultPort: 445 },
  { value: 'vnc', label: 'VNC (RFB :5900)', group: 'Acceso & Archivos', defaultPort: 5900 },
  { value: 'netbird', label: 'NetBird (Salida VPN / Mgmt)', group: 'VPN & Túneles' },
  { value: 'wireguard', label: 'WireGuard (Salida VPN :51820)', group: 'VPN & Túneles', defaultPort: 51820 },
  { value: 'smtp', label: 'SMTP Correo (:25 / :587)', group: 'Correo & Directorio', defaultPort: 25 },
  { value: 'imap', label: 'IMAP / IMAPS (:143 / :993)', group: 'Correo & Directorio', defaultPort: 143 },
  { value: 'pop3', label: 'POP3 / POP3S (:110 / :995)', group: 'Correo & Directorio', defaultPort: 110 },
  { value: 'ldap', label: 'LDAP / Active Directory (:389)', group: 'Correo & Directorio', defaultPort: 389 },
  { value: 'unifi', label: 'UniFi Controller (:8443)', group: 'Infraestructura', defaultPort: 8443 },
  { value: 'proxmox', label: 'Proxmox VE API (:8006)', group: 'Infraestructura', defaultPort: 8006 },
  { value: 'winbox', label: 'MikroTik WinBox (:8291)', group: 'Infraestructura', defaultPort: 8291 },
  { value: 'snmp', label: 'SNMP v2c (:161)', group: 'Infraestructura', defaultPort: 161 },
  { value: 'docker', label: 'Docker Engine API (:2375)', group: 'Infraestructura', defaultPort: 2375 },
  { value: 'mqtt', label: 'MQTT Broker (:1883)', group: 'Infraestructura', defaultPort: 1883 },
  { value: 'sip', label: 'SIP / VoIP (:5060)', group: 'Infraestructura', defaultPort: 5060 },
]

export const SERVICE_KIND_GROUPS: ReadonlyArray<{ group: string; options: ServiceKindOption[] }> = (() => {
  const map = new Map<string, ServiceKindOption[]>()
  for (const opt of SERVICE_KIND_OPTIONS) {
    const arr = map.get(opt.group) ?? []
    arr.push(opt)
    map.set(opt.group, arr)
  }
  return [...map.entries()].map(([group, options]) => ({ group, options }))
})()

export function buildServiceTarget(ip: string, kind: string, port?: number): string {
  if (!ip) return ''
  if (kind === 'http' || kind === 'iis') return port && port !== 80 ? `http://${ip}:${port}` : `http://${ip}`
  if (kind === 'https') return port && port !== 443 ? `https://${ip}:${port}` : `https://${ip}`
  if (kind === 'unifi') return `https://${ip}:${port || 8443}/status`
  if (kind === 'proxmox') return `https://${ip}:${port || 8006}/api2/json/version`
  if (kind === 'docker') return `http://${ip}:${port || 2375}/_ping`
  if (kind === 'icmp' || kind === 'dns' || kind === 'snmp' || kind === 'netbird') return ip
  if (port) return `${ip}:${port}`
  const found = SERVICE_KIND_OPTIONS.find((o) => o.value === kind)
  if (found?.defaultPort) return `${ip}:${found.defaultPort}`
  return ip
}

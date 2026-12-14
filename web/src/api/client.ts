import { tr } from '../i18n/registry'
import type {
  Agent,
  AlertRule,
  AuditEntry,
  ConfigBackupDetail,
  ConfigBackupSummary,
  Credential,
  Dashboard,
  Device,
  DeviceMikrotikConfig,
  DeviceProxmoxConfig,
  DeviceRescanResult,
  DeviceTemplate,
  DiagnosticResult,
  DiscoveredHost,
  DiscoveredLink,
  DiscoveryScanResult,
  DudeImportResult,
  EventItem,
  ExtractSubmapResult,
  IPDetail,
  LoginResponse,
  MaintenanceWindow,
  MapData,
  MapElement,
  MapLink,
  MapSnapshotResponse,
  MapSummary,
  MapView,
  MeResponse,
  MetricSeries,
  MikrotikApplyResult,
  MikrotikCheck,
  MikrotikCheckResult,
  MikroTikLiveResponse,
  MikroTikSyncResponse,
  MikroTikTestResponse,
  Monitor,
  NetworkInterface,
  NotificationChannel,
  NotificationItem,
  OpnsenseConfig,
  OpnsenseReport,
  ProxmoxLiveResponse,
  ProxmoxNetworkSettings,
  ProxmoxSwitchDiscoverResponse,
  ProxmoxSwitchUplink,
  ProxmoxSyncResponse,
  ProxmoxTestResponse,
  ReconcileInterfacesReport,
  ReportSchedule,
  SecurityEvent,
  SecuritySummary,
  SetupStatus,
  Site,
  SuggestedLink,
  SyslogMessage,
  SystemHealth,
  TunnelsResponse,
  UserSummary,
  VPNCheckReport,
  VPNService,
  VPNServiceInput,
  SlaReport,
  VPNTrafficResponse,
  WanLiveResponse,
  WiFiCheckReport,
  WiFiController,
  WiFiControllerInput,
} from './types'

const BASE = '/api/v1'
const TOKEN_KEY = 'monitorloom.token'

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY)
}

async function request<T>(path: string, init: RequestInit = {}, authenticated = true): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const token = getToken()
  if (authenticated && token) headers.set('Authorization', `Bearer ${token}`)
  let response: Response
  try {
    response = await fetch(BASE + path, { ...init, headers })
  } catch {
    throw new ApiError(0, 'network_error', tr('No se pudo contactar al servidor'))
  }
  if (response.status === 401 && authenticated) {
    clearToken()
    window.dispatchEvent(new Event('monitorloom:unauthorized'))
  }
  if (!response.ok) {
    let code = 'request_failed'
    let message = tr('Error HTTP {status}', { status: response.status })
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } }
      code = body.error?.code ?? code
      message = body.error?.message ?? message
    } catch {
      // Keep the generic message.
    }
    throw new ApiError(response.status, code, message)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
  }
  const raw = search.toString()
  return raw ? `?${raw}` : ''
}

export const api = {
  login(email: string, password: string) {
    return request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }, false)
  },
  // Primer arranque: status y creación del administrador son públicos.
  setupStatus() {
    return request<SetupStatus>('/setup/status', {}, false)
  },
  setupAdmin(body: {
    tenant_name: string
    site_name: string
    email: string
    password: string
    display_name?: string
  }) {
    return request<LoginResponse>('/setup/admin', {
      method: 'POST',
      body: JSON.stringify(body),
    }, false)
  },
  mikrotikConfig() {
    return request<import('./types').MikrotikSavedConfig>('/setup/mikrotik/config')
  },
  deleteMikrotikConfig() {
    return request<{ deleted: number }>('/setup/mikrotik/config', { method: 'DELETE' })
  },
  mikrotikCheck(body: MikrotikCheck) {
    return request<MikrotikCheckResult>('/setup/mikrotik/check', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  mikrotikApply(body: MikrotikCheck & { confirm: boolean }) {
    return request<MikrotikApplyResult>('/setup/mikrotik/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  mikrotikCredential(body: MikrotikCheck) {
    return request<{ id: string; name: string }>('/setup/mikrotik/credential', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  // Configuración → Integraciones → OPNsense: sonda de solo lectura y
  // guardado de la configuración sellada (el secreto nunca se devuelve).
  opnsenseConfig() {
    return request<import('./types').OpnsenseSavedConfig>('/setup/opnsense/config')
  },
  deleteOpnsenseConfig() {
    return request<{ deleted: number }>('/setup/opnsense/config', { method: 'DELETE' })
  },
  opnsenseCheck(body: OpnsenseConfig) {
    return request<OpnsenseReport>('/setup/opnsense/check', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  opnsenseCredential(body: OpnsenseConfig) {
    return request<Credential>('/setup/opnsense/credential', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  setupDude(body: {
    ssh_host: string
    ssh_port?: number
    ssh_user: string
    ssh_password: string
    remote_path?: string
    map_name?: string
    preserve_map_names?: boolean
    dry_run?: boolean
  }) {
    return request<DudeImportResult>('/setup/dude', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  setupDudeUpload(file: File, opts: { dry_run?: boolean; map_name?: string; preserve_map_names?: boolean } = {}) {
    const form = new FormData()
    form.append('file', file)
    if (opts.dry_run) form.append('dry_run', 'true')
    if (opts.map_name) form.append('map_name', opts.map_name)
    form.append('preserve_map_names', opts.preserve_map_names === false ? 'false' : 'true')
    return request<DudeImportResult>('/setup/dude/upload', {
      method: 'POST',
      body: form,
    })
  },
  me() {
    return request<MeResponse>('/me')
  },
  // Configuración → Mi cuenta: el usuario cambia su propio identificador,
  // nombre y contraseña (la API exige la contraseña actual).
  updateMe(body: { email?: string; display_name?: string; current_password?: string; password?: string }) {
    return request<UserSummary>('/me', { method: 'PATCH', body: JSON.stringify(body) })
  },
  wsTicket() {
    return request<{ ticket: string; expires_at: string }>('/ws/ticket', { method: 'POST' })
  },
  dashboard() {
    return request<Dashboard>('/dashboard')
  },
  slaReport(days = 30) {
    return request<SlaReport>(`/reports/sla?days=${days}`)
  },
  systemHealth() {
    return request<SystemHealth>('/system/health')
  },
  reconcileInterfaces() {
    return request<ReconcileInterfacesReport>('/system/reconcile-interfaces', { method: 'POST' })
  },
  async downloadBackup(): Promise<void> {
    const token = getToken()
    const res = await fetch(`${BASE}/system/backup`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `monitorloom-backup-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  },
  // Túneles VPN del MikroTik guardado (solo lectura; configured=false cuando
  // todavía no hay uno almacenado).
  tunnels() {
    return request<TunnelsResponse>('/tunnels')
  },
  // Servicios VPN multi-proveedor: usuarios en línea y tráfico por usuario.
  vpnServices() {
    return request<{ items: VPNService[] }>('/vpn/services')
  },
  vpnService(id: string) {
    return request<VPNService>(`/vpn/services/${id}`)
  },
  vpnServiceTraffic(id: string, hours = 24) {
    return request<VPNTrafficResponse>(`/vpn/services/${id}/traffic${query({ hours })}`)
  },
  // Prueba de conexión sin guardar nada (botón "Probar" del formulario).
  vpnCheck(body: VPNServiceInput) {
    return request<VPNCheckReport>('/vpn/check', { method: 'POST', body: JSON.stringify(body) })
  },
  // Resuelve el endpoint de token de un IdP a partir del issuer (OpenID
  // discovery): el formulario lo rellena solo.
  vpnDiscover(body: { issuer: string; verify_tls?: boolean }) {
    return request<{
      ok: boolean
      issuer?: string
      token_endpoint?: string
      error?: string
    }>('/vpn/discover', { method: 'POST', body: JSON.stringify(body) })
  },
  createVPNService(body: VPNServiceInput) {
    return request<VPNService>('/vpn/services', { method: 'POST', body: JSON.stringify(body) })
  },
  updateVPNService(id: string, body: VPNServiceInput) {
    return request<VPNService>(`/vpn/services/${id}`, { method: 'PUT', body: JSON.stringify(body) })
  },
  deleteVPNService(id: string) {
    return request<{ deleted: boolean }>(`/vpn/services/${id}`, { method: 'DELETE' })
  },
  refreshVPNService(id: string) {
    return request<VPNCheckReport>(`/vpn/services/${id}/refresh`, { method: 'POST' })
  },
  sites() {
    return request<{ items: Site[] }>('/sites')
  },
  devices(params: { site_id?: string; status?: string; q?: string; approved?: boolean } = {}) {
    return request<{ items: Device[] }>(`/devices${query(params)}`)
  },
  device(id: string) {
    return request<Device>(`/devices/${id}`)
  },
  createDevice(body: Record<string, unknown>) {
    return request<Device>('/devices', { method: 'POST', body: JSON.stringify(body) })
  },
  patchDevice(
    id: string,
    body: {
      name?: string
      hostname?: string
      vendor?: string
      model?: string
      os?: string
      primary_ip?: string
      mac?: string
      status?: string
      security_status?: string
      parent_device_id?: string
      lat?: number
      lng?: number
      clear_geo?: boolean
      maintenance_until?: string
      clear_maintenance?: boolean
      config?: Record<string, unknown>
    },
  ) {
    return request<Device>(`/devices/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  deviceToolPing(id: string) {
    return request<DiagnosticResult>(`/devices/${id}/tools/ping`, { method: 'POST' })
  },
  deviceToolTraceroute(id: string) {
    return request<DiagnosticResult>(`/devices/${id}/tools/traceroute`, { method: 'POST' })
  },
  deviceToolSNMP(id: string, body: { community?: string; sync_interfaces?: boolean } = {}) {
    return request<DiagnosticResult>(`/devices/${id}/tools/snmp-walk`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  deviceRescan(
    id: string,
    body: { community?: string; add_missing_services?: boolean; refresh_monitors?: boolean } = {},
  ) {
    return request<DeviceRescanResult>(`/devices/${id}/rescan`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  deviceMaintenance(id: string, body: { duration_minutes?: number; clear?: boolean }) {
    return request<Device>(`/devices/${id}/maintenance`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  approveDevice(id: string) {
    return request<Device>(`/devices/${id}/approve`, { method: 'POST' })
  },
  interfaces(id: string) {
    return request<{ items: NetworkInterface[] }>(`/devices/${id}/interfaces`)
  },
  metrics(id: string, params: { interface_id?: string; minutes?: number } = {}) {
    return request<{ series: MetricSeries[] }>(`/devices/${id}/metrics${query(params)}`)
  },
  deviceSecurity(id: string, params: { kind?: string; limit?: number } = {}) {
    return request<{ items: SecurityEvent[] }>(`/devices/${id}/security-events${query(params)}`)
  },
  deviceEvents(id: string, params: { limit?: number } = {}) {
    return request<{ items: EventItem[] }>(`/devices/${id}/events${query(params)}`)
  },
  deviceMikrotikConfig(id: string) {
    return request<DeviceMikrotikConfig>(`/devices/${id}/mikrotik/config`)
  },
  saveDeviceMikrotikConfig(
    id: string,
    body: {
      host: string
      port?: number
      scheme?: 'https' | 'http'
      mode?: string
      verify_tls?: boolean
      username: string
      password?: string
    },
  ) {
    return request<DeviceMikrotikConfig>(`/devices/${id}/mikrotik/config`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },
  deleteDeviceMikrotikConfig(id: string) {
    return request<{ deleted: boolean }>(`/devices/${id}/mikrotik/config`, { method: 'DELETE' })
  },
  testDeviceMikrotik(
    id: string,
    body: {
      host?: string
      port?: number
      scheme?: 'https' | 'http'
      verify_tls?: boolean
      username?: string
      password?: string
    } = {},
  ) {
    return request<MikroTikTestResponse>(`/devices/${id}/mikrotik/test`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  syncDeviceMikrotik(
    id: string,
    body: {
      host?: string
      port?: number
      scheme?: 'https' | 'http'
      verify_tls?: boolean
      username?: string
      password?: string
    } = {},
  ) {
    return request<MikroTikSyncResponse>(`/devices/${id}/mikrotik/sync`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  deviceMikrotikLive(id: string) {
    return request<MikroTikLiveResponse>(`/devices/${id}/mikrotik/live`)
  },
  deviceProxmoxConfig(id: string) {
    return request<DeviceProxmoxConfig>(`/devices/${id}/proxmox/config`)
  },
  saveDeviceProxmoxConfig(
    id: string,
    body: {
      host: string
      port?: number
      verify_tls?: boolean
      auth_type: 'token' | 'password'
      token_id?: string
      token_secret?: string
      username?: string
      password?: string
      node?: string
    },
  ) {
    return request<DeviceProxmoxConfig>(`/devices/${id}/proxmox/config`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },
  deleteDeviceProxmoxConfig(id: string) {
    return request<{ deleted: boolean }>(`/devices/${id}/proxmox/config`, { method: 'DELETE' })
  },
  testDeviceProxmox(
    id: string,
    body: {
      host?: string
      port?: number
      verify_tls?: boolean
      auth_type?: 'token' | 'password'
      token_id?: string
      token_secret?: string
      username?: string
      password?: string
      node?: string
    } = {},
  ) {
    return request<ProxmoxTestResponse>(`/devices/${id}/proxmox/test`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  syncDeviceProxmox(
    id: string,
    body: {
      host?: string
      port?: number
      verify_tls?: boolean
      auth_type?: 'token' | 'password'
      token_id?: string
      token_secret?: string
      username?: string
      password?: string
      node?: string
      import_guests?: boolean
      sync_mode?: 'cluster' | 'node'
      map_id?: string
    } = {},
  ) {
    return request<ProxmoxSyncResponse>(`/devices/${id}/proxmox/sync`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  deviceProxmoxLive(id: string) {
    return request<ProxmoxLiveResponse>(`/devices/${id}/proxmox/live`)
  },
  saveProxmoxNetworkSettings(
    id: string,
    body: { ignore_bridge_slaves?: boolean; disabled_interfaces?: string[] },
  ) {
    return request<{ ok: boolean; device: Device; network_settings: ProxmoxNetworkSettings }>(
      `/devices/${id}/proxmox/network-settings`,
      { method: 'PUT', body: JSON.stringify(body) },
    )
  },
  discoverProxmoxSwitchPorts(id: string) {
    return request<ProxmoxSwitchDiscoverResponse>(`/devices/${id}/proxmox/discover-switch-ports`, {
      method: 'POST',
    })
  },
  discoverDeviceSwitchPorts(id: string) {
    return request<ProxmoxSwitchDiscoverResponse>(`/devices/${id}/discover-switch-ports`, {
      method: 'POST',
    })
  },
  bindProxmoxUplink(
    id: string,
    body: {
      proxmox_iface: string
      switch_device_id: string
      switch_interface_id?: string
      switch_port_name?: string
      mac?: string
      vlan?: number
      source?: string
      map_id?: string
    },
  ) {
    return request<{ ok: boolean; uplink: ProxmoxSwitchUplink; map_link_created: boolean; map_link_updated: boolean }>(
      `/devices/${id}/proxmox/bind-uplink`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },
  maps() {
    return request<{ items: MapSummary[] }>('/maps')
  },
  map(id: string) {
    return request<MapView>(`/maps/${id}`)
  },
  createMap(body: Record<string, unknown>) {
    return request<MapData>('/maps', { method: 'POST', body: JSON.stringify(body) })
  },
  updateMap(id: string, body: Record<string, unknown>) {
    return request<MapData>(`/maps/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  saveLayout(id: string, elements: Array<{ id: string; x: number; y: number }>, clientId: string) {
    return request<{ map_id: string; updated_at: string }>(`/maps/${id}/layout`, {
      method: 'PUT',
      body: JSON.stringify({ elements, client_id: clientId }),
    })
  },
  addElement(mapId: string, body: Record<string, unknown>) {
    return request<MapElement>(`/maps/${mapId}/elements`, { method: 'POST', body: JSON.stringify(body) })
  },
  patchElement(mapId: string, elementId: string, body: Record<string, unknown>) {
    return request<MapElement>(`/maps/${mapId}/elements/${elementId}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  deleteMap(id: string) {
    return request<void>(`/maps/${id}`, { method: 'DELETE' })
  },
  deleteElement(mapId: string, elementId: string) {
    return request<void>(`/maps/${mapId}/elements/${elementId}`, { method: 'DELETE' })
  },
  createLink(mapId: string, body: Record<string, unknown>) {
    return request<MapLink>(`/maps/${mapId}/links`, { method: 'POST', body: JSON.stringify(body) })
  },
  patchLink(mapId: string, linkId: string, body: Record<string, unknown>) {
    return request<MapLink>(`/maps/${mapId}/links/${linkId}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  deleteLink(mapId: string, linkId: string) {
    return request<void>(`/maps/${mapId}/links/${linkId}`, { method: 'DELETE' })
  },
  cloneMap(mapId: string, name: string) {
    return request<MapData>(`/maps/${mapId}/clone`, { method: 'POST', body: JSON.stringify({ name }) })
  },
  extractSubmap(mapId: string, name: string, elementIds: string[]) {
    return request<ExtractSubmapResult>(`/maps/${mapId}/extract-submap`, {
      method: 'POST',
      body: JSON.stringify({ name, element_ids: elementIds }),
    })
  },
  mapSnapshot(mapId: string, atIso?: string) {
    return request<MapSnapshotResponse>(`/maps/${mapId}/snapshot${query({ at: atIso })}`)
  },
  suggestMapLinks(mapId: string) {
    return request<{ items: SuggestedLink[]; scanned: number }>(`/maps/${mapId}/suggest-links`)
  },
  mapWanLive(mapId: string, interfaceIds?: string[]) {
    const ids = interfaceIds && interfaceIds.length > 0 ? interfaceIds.join(',') : undefined
    return request<WanLiveResponse>(`/maps/${mapId}/wan/live${query({ interface_ids: ids })}`)
  },
  mapLinksLive(mapId: string, interfaceIds?: string[]) {
    const ids = interfaceIds && interfaceIds.length > 0 ? interfaceIds.join(',') : undefined
    return request<WanLiveResponse>(`/maps/${mapId}/links/live${query({ interface_ids: ids })}`)
  },
  securityEvents(params: { device_id?: string; kind?: string; src_ip?: string; limit?: number; offset?: number } = {}) {
    return request<{ items: SecurityEvent[] }>(`/security/events${query(params)}`)
  },
  securitySummary() {
    return request<SecuritySummary>('/security/summary')
  },
  securityIP(ip: string) {
    return request<IPDetail>(`/security/ip${query({ ip })}`)
  },
  securityBlocks(deviceId?: string) {
    return request<{ items: Array<Record<string, unknown>> }>(`/security/blocks${query({ device_id: deviceId })}`)
  },
  events(params: { device_id?: string; limit?: number } = {}) {
    return request<{ items: EventItem[] }>(`/events${query(params)}`)
  },
  monitors() {
    return request<{ items: Monitor[] }>('/monitors')
  },
  createMonitor(body: Record<string, unknown>) {
    return request<Monitor>('/monitors', { method: 'POST', body: JSON.stringify(body) })
  },
  patchMonitor(id: string, body: Record<string, unknown>) {
    return request<Monitor>(`/monitors/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  deleteMonitor(id: string) {
    return request<void>(`/monitors/${id}`, { method: 'DELETE' })
  },
  runMonitorNow(id: string) {
    return request<Monitor>(`/monitors/${id}/run`, { method: 'POST' })
  },
  notifications() {
    return request<{ items: NotificationItem[] }>('/notifications')
  },
  notificationChannels() {
    return request<{ items: NotificationChannel[] }>('/notifications/channels')
  },
  createNotificationChannel(body: { name: string; kind: string; config: Record<string, unknown>; enabled?: boolean }) {
    return request<NotificationChannel>('/notifications/channels', { method: 'POST', body: JSON.stringify(body) })
  },
  deleteNotificationChannel(id: string) {
    return request<void>(`/notifications/channels/${id}`, { method: 'DELETE' })
  },
  testNotificationChannel(id: string) {
    return request<{ ok: boolean; detail: string }>(`/notifications/channels/${id}/test`, { method: 'POST' })
  },
  alertRules() {
    return request<{ items: AlertRule[] }>('/alerts/rules')
  },
  createAlertRule(body: {
    name: string
    severity: string
    condition: Record<string, unknown>
    channel_ids: string[]
    cooldown_seconds?: number
    enabled?: boolean
  }) {
    return request<AlertRule>('/alerts/rules', { method: 'POST', body: JSON.stringify(body) })
  },
  toggleAlertRule(id: string, enabled: boolean) {
    return request<{ ok: boolean }>(`/alerts/rules/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
  },
  deleteAlertRule(id: string) {
    return request<void>(`/alerts/rules/${id}`, { method: 'DELETE' })
  },
  discoveryScan(body: { cidr: string; snmp_community?: string; timeout_ms?: number }) {
    return request<DiscoveryScanResult>('/discovery/scan', { method: 'POST', body: JSON.stringify(body) })
  },
  discoveryApply(body: {
    site_id?: string
    map_name?: string
    create_map?: boolean
    snmp_community?: string
    hosts: DiscoveredHost[]
    links?: DiscoveredLink[]
  }) {
    return request<{
      devices_created: number
      devices_reused: number
      interfaces_created: number
      monitors_created: number
      links_created: number
      map_id?: string
      map_name?: string
    }>('/discovery/apply', { method: 'POST', body: JSON.stringify(body) })
  },
  deviceTemplates() {
    return request<{ items: DeviceTemplate[] }>('/templates')
  },
  applyDeviceTemplate(deviceId: string, templateId: string) {
    return request<{ monitors_created: number }>(`/devices/${deviceId}/template`, {
      method: 'POST',
      body: JSON.stringify({ template_id: templateId }),
    })
  },
  agents() {
    return request<{ items: Agent[] }>('/agents')
  },
  users() {
    return request<{ items: UserSummary[] }>('/users')
  },
  createUser(body: { email: string; password: string; role: string; display_name: string }) {
    return request<UserSummary>('/users', { method: 'POST', body: JSON.stringify(body) })
  },
  updateUser(id: string, body: { role?: string; display_name?: string; disabled?: boolean; password?: string }) {
    return request<UserSummary>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  },
  credentials() {
    return request<{ items: Credential[] }>('/credentials')
  },
  createCredential(body: { name: string; kind: string; site_id?: string; secret: string }) {
    return request<Credential>('/credentials', { method: 'POST', body: JSON.stringify(body) })
  },
  deleteCredential(id: string) {
    return request<{ deleted: boolean; id: string }>(`/credentials/${id}`, { method: 'DELETE' })
  },
  auditLog(params: { limit?: number; offset?: number } = {}) {
    return request<{ items: AuditEntry[] }>(`/audit-log${query(params)}`)
  },
  maintenanceWindows() {
    return request<{ items: MaintenanceWindow[] }>('/maintenance')
  },
  createMaintenanceWindow(body: {
    name: string
    scope?: 'global' | 'site' | 'device'
    device_id?: string
    duration_minutes?: number
    starts_at?: string
    ends_at?: string
    reason?: string
    suppress_alerts?: boolean
  }) {
    return request<MaintenanceWindow>('/maintenance', { method: 'POST', body: JSON.stringify(body) })
  },
  deleteMaintenanceWindow(id: string) {
    return request<{ deleted: boolean }>(`/maintenance/${id}`, { method: 'DELETE' })
  },
  syslogMessages(params: { protocol?: string; severity?: string; q?: string; limit?: number } = {}) {
    return request<{ items: SyslogMessage[] }>(`/syslog${query(params)}`)
  },
  testSyslogMessage(body: { protocol?: 'syslog' | 'snmp_trap'; severity?: string; message?: string } = {}) {
    return request<SyslogMessage>('/syslog/test', { method: 'POST', body: JSON.stringify(body) })
  },
  configBackups() {
    return request<{ items: ConfigBackupSummary[] }>('/config-backups')
  },
  configBackup(id: string) {
    return request<ConfigBackupDetail>(`/config-backups/${id}`)
  },
  runConfigBackups() {
    return request<{ created: ConfigBackupSummary[]; errors: string[] }>('/config-backups/run', { method: 'POST' })
  },
  reportSchedules() {
    return request<{ items: ReportSchedule[] }>('/reports/schedules')
  },
  createReportSchedule(body: {
    name: string
    frequency: 'daily' | 'weekly' | 'monthly'
    day_of_week?: number
    hour_utc?: number
    days_window?: number
    channel_ids: string[]
    enabled?: boolean
  }) {
    return request<ReportSchedule>('/reports/schedules', { method: 'POST', body: JSON.stringify(body) })
  },
  deleteReportSchedule(id: string) {
    return request<{ deleted: boolean }>(`/reports/schedules/${id}`, { method: 'DELETE' })
  },
  sendReportScheduleNow(id: string) {
    return request<{ sent: number; summary: string; details: string[] }>(`/reports/schedules/${id}/send-now`, {
      method: 'POST',
    })
  },
  wifiControllers() {
    return request<{ items: WiFiController[] }>('/wifi/controllers')
  },
  wifiController(id: string) {
    return request<WiFiController>(`/wifi/controllers/${id}`)
  },
  wifiCheck(body: WiFiControllerInput) {
    return request<WiFiCheckReport>('/wifi/check', { method: 'POST', body: JSON.stringify(body) })
  },
  createWiFiController(body: WiFiControllerInput) {
    return request<WiFiController>('/wifi/controllers', { method: 'POST', body: JSON.stringify(body) })
  },
  updateWiFiController(id: string, body: WiFiControllerInput) {
    return request<WiFiController>(`/wifi/controllers/${id}`, { method: 'PUT', body: JSON.stringify(body) })
  },
  deleteWiFiController(id: string) {
    return request<{ deleted: boolean }>(`/wifi/controllers/${id}`, { method: 'DELETE' })
  },
  refreshWiFiController(id: string) {
    return request<{ ok: boolean; error?: string; controller?: WiFiController }>(`/wifi/controllers/${id}/refresh`, {
      method: 'POST',
    })
  },
}

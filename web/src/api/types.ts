export type DeviceStatus = 'up' | 'down' | 'degraded' | 'unknown' | 'maintenance' | 'unreachable'
export type SecurityStatus = 'clear' | 'watch' | 'incident'
export type SecurityKind = 'scan' | 'drop' | 'block' | 'incident'

export interface User {
  id: string
  tenant_id: string
  email: string
  role: string
  display_name: string
  /** Sign-in history from /me: newest first (0 = this session). */
  last_login_at?: string | null
  previous_login_at?: string | null
}

export interface Tenant {
  id: string
  name: string
  slug: string
}

export interface Site {
  id: string
  tenant_id: string
  name: string
}

export interface Device {
  id: string
  tenant_id: string
  site_id: string
  name: string
  hostname: string
  vendor: string
  model: string
  os: string
  primary_ip: string
  mac: string
  status: DeviceStatus
  security_status: SecurityStatus
  source: string
  approved: boolean
  parent_device_id?: string | null
  lat?: number | null
  lng?: number | null
  maintenance_until?: string | null
  config?: Record<string, unknown>
  last_seen_at: string | null
  created_at: string
}

export interface NetworkInterface {
  id: string
  tenant_id: string
  device_id: string
  name: string
  if_index: number
  mac: string
  speed_bps: number
  status: string
  rx_bps: number
  tx_bps: number
  utilization: number
}

export interface MapHealth {
  up: number
  down: number
  degraded: number
  maintenance: number
  unreachable: number
  unknown: number
}

export interface MapPreviewNode {
  id: string
  x: number
  y: number
  status: string
  kind: string
}

export interface MapPreviewLink {
  source: string
  target: string
}

export interface MapPreview {
  nodes: MapPreviewNode[]
  links: MapPreviewLink[]
}

export interface MapSummary {
  id: string
  name: string
  parent_map_id: string | null
  site_id: string | null
  element_count: number
  device_count: number
  link_count: number
  health?: MapHealth
  preview?: MapPreview
  updated_at: string
}

export interface MapElementSecurity {
  last_24h: number
  incidents: number
}

export interface MapElementMonitorItem {
  id: string
  name: string
  kind: string
  status: string
  value_ms?: number | null
  error?: string
}

export interface MapElementMonitors {
  total: number
  up: number
  down: number
  items?: MapElementMonitorItem[]
}

export interface MapElement {
  id: string
  tenant_id: string
  map_id: string
  device_id: string | null
  kind: 'device' | 'note' | 'text' | 'shape' | 'image' | 'group' | 'portal' | 'network'
  label: string
  x: number
  y: number
  width: number
  height: number
  config: Record<string, unknown>
  created_at: string
  device?: Device
  metrics?: Record<string, number>
  security?: MapElementSecurity
  monitors?: MapElementMonitors
  portal_health?: MapHealth
  portal_preview?: MapPreview
}

export interface LinkMetrics {
  rx_bps: number
  tx_bps: number
  utilization: number
  capacity_bps: number
  status: string
  source: string
  recorded_at?: string
}

export interface MapLink {
  id: string
  tenant_id: string
  map_id: string
  source_element_id: string
  target_element_id: string
  physical_link_id: string | null
  source_interface_id: string | null
  target_interface_id: string | null
  source_interface_name?: string
  target_interface_name?: string
  source_handle: string
  target_handle: string
  label: string
  config?: Record<string, unknown>
  created_at: string
  metrics?: LinkMetrics
}

export interface MapData {
  id: string
  tenant_id: string
  site_id: string | null
  name: string
  parent_map_id: string | null
  background: { variant?: string; color?: string; image?: string }
  created_at: string
  updated_at: string
}

export interface MapView {
  map: MapData
  elements: MapElement[]
  links: MapLink[]
  child_maps: MapSummary[]
  parent_map?: MapSummary
}

export interface ExtractSubmapResult {
  map: MapData
  portal_element: MapElement
  moved_elements: number
  moved_links: number
  rewired_links: number
}

export interface SnapshotDeviceState {
  device_id: string
  status: DeviceStatus
  metrics: Record<string, number>
}

export interface SnapshotLinkState {
  link_id: string
  rx_bps: number
  tx_bps: number
  utilization: number
  status: string
}

export interface TimelineMarker {
  time: string
  severity: string
  message: string
  device_id?: string
}

export interface MapSnapshotResponse {
  at: string
  devices: Record<string, SnapshotDeviceState>
  links: Record<string, SnapshotLinkState>
  window_events: EventItem[]
  timeline_markers: TimelineMarker[]
}

export interface SuggestedLink {
  source_element_id: string
  target_element_id: string
  source_name: string
  target_name: string
  source_interface?: string
  protocol: string
}

export interface MetricPoint {
  t: string
  v: number
}

export interface MetricSeries {
  device_id: string
  interface_id: string | null
  metric: string
  unit: string
  source: string
  points: MetricPoint[]
}

export interface SecurityEvent {
  id: string
  tenant_id: string
  device_id: string
  device_name?: string
  source_event_id: string
  kind: SecurityKind
  severity: string
  src_ip: string
  dst_ip: string
  src_port: number | null
  dst_port: number | null
  country: string
  asn: string
  action: string
  source: string
  occurred_at: string
  payload: Record<string, unknown>
  simulated: boolean
}

export interface SourceCount {
  ip: string
  country: string
  count: number
}

export interface SecuritySummary {
  total_24h: number
  by_kind: Record<string, number>
  by_severity: Record<string, number>
  top_sources: SourceCount[] | null
  open_incidents: number
  devices_by_status: Record<string, number>
  devices_total: number
  pending_approval: number
  recent: SecurityEvent[] | null
}

export interface EventItem {
  id: number
  tenant_id: string
  device_id: string | null
  device_name?: string
  kind: string
  severity: string
  message: string
  source: string
  occurred_at: string
  payload: Record<string, unknown>
}

export interface TopTrafficEntry {
  device_id: string
  device_name: string
  device_ip: string
  interface_id?: string
  interface_name: string
  rx_bps: number
  tx_bps: number
  total_bps: number
  speed_bps: number
  utilization: number
  recorded_at: string
}

export interface TopVPNPeerEntry {
  service_id: string
  service_name: string
  service_kind: VPNKind | string
  peer_id: string
  name: string
  user?: string
  ip?: string
  endpoint?: string
  os?: string
  online: boolean
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
  rx_bps?: number
  tx_bps?: number
  has_traffic: boolean
  connected_since?: string
  last_handshake?: string
}

export interface DashboardDeviceHealth {
  id: string
  name: string
  primary_ip: string
  vendor: string
  status: string
  last_seen_at?: string | null
  latency_ms?: number | null
  cpu_percent?: number | null
}

export interface Dashboard {
  devices_total: number
  devices_by_status: Record<string, number>
  pending_approval: number
  maps: number
  monitors: number
  agents_online: number
  agents_total: number
  security: SecuritySummary
  recent_events: EventItem[] | null
  top_lan_traffic?: TopTrafficEntry[]
  top_vpn_traffic?: TopVPNPeerEntry[]
  problem_devices?: DashboardDeviceHealth[]
  top_latency_devices?: DashboardDeviceHealth[]
}

export interface Monitor {
  id: string
  tenant_id: string
  device_id: string | null
  device_name?: string
  name: string
  kind: string
  target: string
  interval_seconds: number
  timeout_ms: number
  enabled: boolean
  config: Record<string, unknown>
  last_status?: string
  last_value?: number | null
  last_error?: string
  last_checked_at?: string | null
}

export interface NotificationChannel {
  id: string
  tenant_id: string
  name: string
  kind: 'telegram' | 'smtp' | 'webhook'
  config: Record<string, unknown>
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface AlertRule {
  id: string
  tenant_id: string
  name: string
  condition: Record<string, unknown>
  severity: string
  enabled: boolean
  channel_ids: string[]
  cooldown_seconds: number
  created_at: string
}

export interface DiagnosticResult {
  tool: string
  target: string
  ok: boolean
  rtt_ms?: number
  packet_loss?: number
  output: string
  interfaces_synced?: number
  sys_descr?: string
  sys_name?: string
}

export interface RescanDetectedService {
  name: string
  kind: string
  port?: number
  target: string
  already_monitored: boolean
}

export interface DeviceRescanResult {
  reachable: boolean
  rtt_ms?: number
  mac?: string
  hostname?: string
  vendor?: string
  os?: string
  snmp_ok: boolean
  interfaces_synced: number
  detected_services: RescanDetectedService[]
  monitors_refreshed: number
  monitors_created: number
  device?: Device
  monitors?: Monitor[]
}

export interface DiscoveredHost {
  ip: string
  hostname: string
  mac: string
  vendor: string
  model: string
  os: string
  sys_descr: string
  template: string
  rtt_ms: number
  snmp_ok: boolean
  open_ports: number[]
  interfaces: Array<{ if_index: number; name: string; speed_bps: number; status: string; mac: string }>
}

export interface DiscoveredLink {
  source_ip: string
  target_ip: string
  source_iface: string
  target_iface: string
  protocol: string
}

export interface DiscoveryScanResult {
  cidr: string
  scanned: number
  duration_ms: number
  hosts: DiscoveredHost[]
  links: DiscoveredLink[]
}

export interface DeviceTemplate {
  id: string
  name: string
  vendor: string
  icon: string
  description: string
  monitors: Array<{ name: string; kind: string; port?: number; interval_seconds: number; metric?: string }>
}

export interface Agent {
  id: string
  tenant_id: string
  site_id: string
  name: string
  status: 'pending' | 'online' | 'offline'
  version: string
  last_seen_at: string | null
  created_at: string
}

export interface NotificationItem {
  id: number
  channel: string
  status: string
  attempts: number
  payload: Record<string, unknown>
  created_at: string
  sent_at: string | null
}

export interface IPDetail {
  ip: string
  country: string
  asn: string
  first_seen: string | null
  last_seen: string | null
  count: number
  by_kind: Record<string, number>
  ports: number[]
  devices: string[]
  events: SecurityEvent[]
  blocked: boolean
  block_aliases: string[]
}

export interface LoginResponse {
  token: string
  expires_at: string
  user: User
  tenant: Tenant
  sites: Site[]
}

export interface MeResponse {
  user: User
  tenant: Tenant
  sites: Site[]
}

export interface RealtimeMessage {
  type: string
  seq: number
  map_id?: string
  ts: string
  data?: unknown
}

// Phase 01: tenant administration (RBAC).

export interface UserSummary {
  id: string
  tenant_id: string
  email: string
  role: string
  display_name: string
  disabled: boolean
  created_at: string
}

export interface Credential {
  id: string
  tenant_id: string
  site_id: string | null
  name: string
  kind: string
  key_version: number
  created_at: string
}

export interface AuditEntry {
  id: number
  actor_user_id: string | null
  actor_role: string
  action: string
  target_type: string
  target_id: string
  detail: Record<string, unknown>
  ip: string
  occurred_at: string
}

// First-run setup wizard (público salvo donde se indique).

export interface SetupStatus {
  initialized: boolean
  mikrotik_configured: boolean
  opnsense_configured: boolean
  device_count: number
  map_count: number
}

export interface MikrotikCheck {
  host: string
  port: number
  scheme: 'https' | 'http'
  mode: 'rest'
  verify_tls: boolean
  username: string
  password: string
  device_id?: string
}

export interface MikrotikSavedConfig {
  configured: boolean
  host?: string
  port?: number
  scheme?: 'https' | 'http'
  mode?: 'rest'
  verify_tls: boolean
  username?: string
  has_password: boolean
  device_id?: string
  device_name?: string
  source?: 'global' | 'device' | string
  updated_at?: string | null
}

export interface OpnsenseSavedConfig {
  configured: boolean
  host?: string
  port?: number
  scheme?: 'https' | 'http'
  verify_tls: boolean
  api_key?: string
  has_secret: boolean
  device_id?: string
  device_name?: string
  updated_at?: string | null
}

export interface MikrotikCheckItem {
  id: string
  label: string
  ok: boolean
  detail: string
  fixable: boolean
}

export interface MikrotikCheckResult {
  reachable: boolean
  version: string
  checks: MikrotikCheckItem[]
  proposed_changes: Array<{ id: string; description: string }>
  error?: string
}

export interface MikrotikApplyResult {
  applied: Array<{ id: string; description: string }>
}

/** Payload of Configuración → Integraciones → OPNsense. */
export interface OpnsenseConfig {
  host: string
  port: number
  scheme: 'https' | 'http'
  verify_tls: boolean
  api_key: string
  api_secret: string
  device_id?: string
}

/** Read-only probe result: reachability and whether the key was accepted. */
export interface OpnsenseReport {
  reachable: boolean
  authorized: boolean
  version?: string
  message?: string
  error?: string
}

/** One IPsec peer of the stored MikroTik with its live phase-2 state. */
export interface Tunnel {
  id: string
  name: string
  remote: string
  local?: string
  mode?: string
  disabled: boolean
  active: boolean
  uptime?: string
  connected_since?: string | null
  source: string
}

export interface TunnelsResponse {
  items: Tunnel[]
  /** false = no MikroTik stored yet (the card explains itself). */
  configured: boolean
  device?: string
  error?: string
}

export interface DeviceMikrotikConfig {
  configured: boolean
  inherited: boolean
  host: string
  port: number
  scheme: 'https' | 'http'
  mode: string
  verify_tls: boolean
  username: string
  has_password: boolean
}

export interface MikroTikSystemInfo {
  identity: string
  board_name: string
  model: string
  version: string
  architecture: string
  firmware: string
  serial_number: string
  platform: string
  uptime: string
  cpu_load: number
  cpu_count: number
  cpu_freq_mhz: number
  cpu_model: string
  total_memory: number
  free_memory: number
  mem_percent: number
  total_hdd: number
  free_hdd: number
  hdd_percent: number
}

export interface MikroTikHealthItem {
  name: string
  value: string
  type: string
}

export interface MikroTikInterface {
  id: string
  name: string
  type: string
  mac: string
  mtu: string
  speed: string
  running: boolean
  disabled: boolean
  slave: boolean
  rx_byte: number
  tx_byte: number
  rx_packet: number
  tx_packet: number
  rx_error: number
  tx_error: number
  link_downs: number
  last_link_up?: string
  comment?: string
}

export interface MikroTikAddress {
  id: string
  address: string
  network: string
  interface: string
  dynamic: boolean
  disabled: boolean
  comment?: string
}

export interface MikroTikRoute {
  id: string
  dst: string
  gateway: string
  distance: string
  scope: string
  active: boolean
  dynamic: boolean
  disabled: boolean
  comment?: string
}

export interface MikroTikNeighbor {
  identity: string
  address: string
  mac: string
  interface: string
  platform: string
  board: string
  version: string
  uptime: string
}

export interface MikroTikARP {
  address: string
  mac: string
  interface: string
  status: string
  dynamic: boolean
  complete: boolean
  comment?: string
}

export interface MikroTikDHCPLease {
  address: string
  mac: string
  host_name: string
  server: string
  status: string
  expires_after: string
  dynamic: boolean
  comment?: string
}

export interface MikroTikWGPeer {
  interface: string
  name: string
  public_key: string
  endpoint: string
  allowed_address: string
  last_handshake: string
  rx_bytes: number
  tx_bytes: number
  disabled: boolean
  comment?: string
}

export interface MikroTikPPPSession {
  name: string
  service: string
  caller_id: string
  address: string
  uptime: string
  encoding?: string
  session_id?: string
}

export interface MikroTikFirewallInfo {
  filter_count: number
  nat_count: number
  mangle_count: number
  address_list_total: number
  address_lists: Record<string, number>
}

export interface MikroTikLogEntry {
  time: string
  topics: string
  message: string
}

export interface MikroTikLiveResponse {
  configured: boolean
  connected: boolean
  host?: string
  latency_ms?: number
  error?: string
  fetched_at: string
  system?: MikroTikSystemInfo
  health: MikroTikHealthItem[]
  interfaces: MikroTikInterface[]
  addresses: MikroTikAddress[]
  routes: MikroTikRoute[]
  neighbors: MikroTikNeighbor[]
  arp: MikroTikARP[]
  dhcp_leases: MikroTikDHCPLease[]
  ipsec: Tunnel[]
  wireguard: MikroTikWGPeer[]
  ppp_active: MikroTikPPPSession[]
  queues?: Array<{
    id: string
    name: string
    target: string
    max_limit: string
    rate: string
    bytes: string
    disabled: boolean
    comment?: string
  }>
  conntrack?: {
    enabled: string
    total_entries: number
    max_entries: number
  }
  firewall: MikroTikFirewallInfo
  logs: MikroTikLogEntry[]
}

export interface SlaReportDevice {
  device_id: string
  name: string
  primary_ip: string
  vendor: string
  status: string
  sla_pct: number
  avg_latency_ms?: number | null
  avg_cpu_pct?: number | null
  samples: number
}

export interface SlaReportBandwidth {
  device_id: string
  device_name: string
  interface_name: string
  rx_bytes: number
  tx_bytes: number
  total_bytes: number
  peak_bps: number
}

export interface SlaReportVpn {
  name: string
  kind: string
  status: string
  peers_online: number
  peers_total: number
  rx_bytes: number
  tx_bytes: number
}

export interface SlaReport {
  days: number
  generated_at: string
  devices_total: number
  devices_up: number
  devices_degraded: number
  devices_down: number
  overall_sla_pct: number
  total_rx_bytes: number
  total_tx_bytes: number
  vpn_online: number
  vpn_total: number
  security_events_total: number
  security_incidents: number
  devices: SlaReportDevice[]
  bandwidth: SlaReportBandwidth[]
  vpns: SlaReportVpn[]
}

export interface MikroTikTestResponse {
  ok: boolean
  host?: string
  latency_ms?: number
  error?: string
  hint?: string
  system?: MikroTikSystemInfo
}

export interface MikroTikSyncResponse {
  ok: boolean
  device?: Device
  system?: MikroTikSystemInfo
  interfaces_synced: number
}

export interface DeviceProxmoxConfig {
  configured: boolean
  host: string
  port: number
  verify_tls: boolean
  auth_type: 'token' | 'password'
  token_id: string
  username: string
  node: string
  has_secret: boolean
}

export interface ProxmoxClusterNode {
  name: string
  ip?: string
  online: boolean
  local: boolean
  nodeid?: number
}

export interface ProxmoxClusterInfo {
  is_cluster: boolean
  name?: string
  quorate: boolean
  total_nodes: number
  local_node?: string
  nodes: ProxmoxClusterNode[]
}

export interface ProxmoxNodeInfo {
  node: string
  ip?: string
  local?: boolean
  status: string
  version: string
  kernel: string
  cpu_model: string
  cpu_cores: number
  cpu_percent: number
  mem_used: number
  mem_total: number
  mem_percent: number
  disk_used: number
  disk_total: number
  disk_percent: number
  uptime: number
  load_avg: string[]
}

export interface ProxmoxGuest {
  vmid: number
  node: string
  kind: 'qemu' | 'lxc'
  name: string
  status: string
  cpu_percent: number
  cpus: number
  mem_used: number
  mem_total: number
  mem_percent: number
  disk_used: number
  disk_total: number
  net_in: number
  net_out: number
  net_rx_bps: number
  net_tx_bps: number
  uptime: number
  tags?: string
  ip?: string
  mac?: string
  os_type?: string
  template?: boolean
}

export interface ProxmoxStorage {
  node: string
  storage: string
  type: string
  content: string
  active: boolean
  used: number
  total: number
  used_percent: number
}

export interface ProxmoxSwitchUplink {
  proxmox_iface: string
  switch_device_id: string
  switch_name?: string
  switch_interface_id?: string
  switch_port_name?: string
  mac?: string
  vlan?: number
  source?: string
}

export interface ProxmoxNetwork {
  node: string
  iface: string
  type: string
  active: boolean
  effective_status: 'up' | 'down' | 'degraded' | 'ignored'
  underlying_down?: boolean
  status_detail?: string
  address?: string
  cidr?: string
  gateway?: string
  ports?: string
  member_ports?: string[]
  bridge_master?: string
  monitored: boolean
  comments?: string
  uplink?: ProxmoxSwitchUplink
}

export interface ProxmoxTask {
  upid: string
  node: string
  type: string
  status: string
  user: string
  start_time: number
  end_time: number
}

export interface ProxmoxNetworkSettings {
  ignore_bridge_slaves: boolean
  disabled_interfaces: string[]
  switch_uplinks: Record<string, ProxmoxSwitchUplink>
}

export interface ProxmoxLiveResponse {
  configured: boolean
  connected: boolean
  host?: string
  version?: string
  latency_ms?: number
  error?: string
  fetched_at: string
  cluster: ProxmoxClusterInfo
  local_node?: string
  network_settings: ProxmoxNetworkSettings
  nodes: ProxmoxNodeInfo[]
  vms: ProxmoxGuest[]
  lxcs: ProxmoxGuest[]
  storages: ProxmoxStorage[]
  networks: ProxmoxNetwork[]
  tasks: ProxmoxTask[]
}

export interface ProxmoxTestResponse {
  ok: boolean
  host?: string
  latency_ms?: number
  version?: string
  release?: string
  nodes?: string[]
  cluster_name?: string
  local_node?: string
  error?: string
  hint?: string
}

export interface ProxmoxSyncResponse {
  ok: boolean
  device?: Device
  version?: string
  sync_mode?: string
  cluster?: ProxmoxClusterInfo
  nodes_synced?: number
  vms_found: number
  lxcs_found: number
  interfaces_synced: number
  guests_created: number
  guests_updated: number
  map_elements_added: number
  map_links_added: number
  stale_links_removed?: number
}

export interface DiscoveredSwitchPort {
  switch_device_id: string
  switch_name: string
  switch_ip: string
  switch_interface_id?: string
  port_name: string
  if_index?: number
  port_mac_count?: number
  is_trunk?: boolean
  mac: string
  vlan?: number
  proxmox_iface?: string
  source: 'mikrotik_fdb' | 'snmp_fdb' | string
}

export interface ProxmoxSwitchDiscoverResponse {
  ok: boolean
  probed_switches: number
  host_macs: string[]
  matches: DiscoveredSwitchPort[]
}

export interface DudeImportResult {
  imported: {
    devices: number
    devices_created?: number
    devices_reused?: number
    networks?: number
    networks_created?: number
    portals?: number
    portals_created?: number
    elements: number
    links: number
    links_created?: number
    monitors?: number
    monitors_created?: number
    interfaces_created?: number
    map_id?: string
    map_name: string
    map_names?: string[]
    dry_run?: boolean
    device_names?: string[]
    network_names?: string[]
    source_links?: number
    links_dropped?: number
    links_skipped?: number
    elements_skipped?: number
    format?: string
    warnings?: string[]
  }
  source_path: string
}

/** Supported VPN control planes: NetBird, NetLoom 2.0 and WireGuard on
 * MikroTik or OPNsense. */
export type VPNKind = 'netbird' | 'netloom' | 'mikrotik_wg' | 'opnsense_wg'

/** One connected user (or site-to-site peer) as the provider reports it. */
export interface VPNPeer {
  id: string
  name: string
  user?: string
  ip?: string
  endpoint?: string
  os?: string
  online: boolean
  disabled?: boolean
  /** RFC3339; absent when the provider never reported a handshake. */
  last_handshake?: string
  /** RFC3339; start of the current online session when online. */
  connected_since?: string
  rx_bytes: number
  tx_bytes: number
  /** Instantaneous per-peer rate in bps when the provider reports byte counters. */
  rx_bps?: number
  tx_bps?: number
  /** false = the provider does not expose counters for this peer. */
  has_traffic: boolean
}

export interface VPNService {
  id: string
  tenant_id: string
  name: string
  kind: VPNKind
  /** NetBird only: 'pat' (personal access token), 'password' (dashboard user
   * and password through the IdP) or 'oauth' (client credentials). */
  auth_mode: 'pat' | 'password' | 'oauth'
  base_url: string
  device_id?: string | null
  verify_tls: boolean
  interval_seconds: number
  enabled: boolean
  last_status: 'ok' | 'error' | 'unknown'
  last_error: string
  last_checked_at?: string | null
  peers_online: number
  peers_total: number
  rx_bytes: number
  tx_bytes: number
  capabilities: Record<string, unknown>
  peers: VPNPeer[]
  created_at: string
  updated_at: string
  /** false when the sealed secret is missing (the service cannot poll). */
  has_credential: boolean
}

/** Create/update payload; the secret fields are only sent when they change. */
export interface VPNServiceInput {
  /** Optional service ID used only by /vpn/check when testing edits without re-typing secrets. */
  service_id?: string
  name: string
  kind: VPNKind
  auth_mode?: 'pat' | 'password' | 'oauth'
  base_url: string
  device_id?: string
  verify_tls: boolean
  interval_seconds: number
  enabled?: boolean
  username?: string
  password?: string
  api_key?: string
  api_secret?: string
  /** NetBird OAuth2: identity provider token endpoint. */
  token_url?: string
  client_id?: string
  client_secret?: string
}

export interface VPNCheckReport {
  ok: boolean
  error?: string
  error_code?: 'tls_error' | 'auth_error' | 'unreachable' | 'not_found' | string
  hint?: string
  online: number
  total: number
  has_traffic: boolean
  took_ms: number
  fetched_at?: string
  device?: string
  service_id?: string
  recorded: boolean
  peers_sample?: VPNPeer[]
}

export interface VPNTrafficPoint {
  t: string
  rx: number
  tx: number
  online: boolean
}

export interface VPNTrafficPeer {
  id: string
  name: string
  user?: string
  online: boolean
  rx_bytes: number
  tx_bytes: number
  has_data: boolean
  samples: VPNTrafficPoint[]
}

export interface VPNTrafficResponse {
  hours: number
  from: string
  peers: VPNTrafficPeer[]
}

export interface WanLiveSample {
  device_id: string
  interface_id: string
  status: 'up' | 'down' | 'unknown'
  rx_bps: number
  tx_bps: number
  has_rate: boolean
  in_octets?: number
  out_octets?: number
  source: string
  sampled_at: string
}

export interface InternetProbeSample {
  target: string
  ok: boolean
  latency_ms: number
  packet_loss_pct: number
  samples: number
  checked_at: string
}

export interface WanLiveResponse {
  items: WanLiveSample[]
  internet_probe?: InternetProbeSample
  sampled_at: string
}

export interface SystemHealth {
  status: string
  checked_at: string
  env: string
  db_size_bytes: number
  metric_samples_count: number
  oldest_metric_sample?: string | null
  metric_retention_days: number
  link_poll_interval_s: number
  ws_clients: number
  devices: { total: number; up: number; down: number }
  agents: { total: number; online: number }
  vpns: { total: number; ok: number }
  duplicate_dude_interfaces: number
}

export interface ReconcileInterfacesReport {
  merged_count: number
  links_moved: number
  samples_moved: number
  merged_names: string[]
}

export interface MaintenanceWindow {
  id: string
  tenant_id: string
  name: string
  scope: 'global' | 'site' | 'device'
  device_id?: string | null
  device_name?: string
  site_id?: string | null
  starts_at: string
  ends_at: string
  reason?: string
  suppress_alerts: boolean
  created_by?: string
  created_at: string
  active: boolean
}

export interface SyslogMessage {
  id: number
  tenant_id: string
  device_id?: string | null
  device_name?: string
  source_ip: string
  protocol: 'syslog' | 'snmp_trap'
  facility: string
  severity: 'critical' | 'error' | 'warning' | 'info'
  tag: string
  message: string
  received_at: string
}

export interface ConfigBackupSummary {
  id: string
  tenant_id: string
  device_id?: string | null
  device_name: string
  host: string
  vendor: string
  source: string
  sha256: string
  size_bytes: number
  changed_from_prev: boolean
  created_at: string
}

export interface ConfigBackupDetail extends ConfigBackupSummary {
  config_text: string
  prev_backup_id?: string
  prev_config_text?: string
}

export interface ReportSchedule {
  id: string
  tenant_id: string
  name: string
  frequency: 'daily' | 'weekly' | 'monthly'
  day_of_week: number
  hour_utc: number
  days_window: number
  channel_ids: string[]
  enabled: boolean
  last_sent_at?: string | null
  created_at: string
}

export type WiFiControllerKind = 'unifi' | 'omada'

export interface WiFiAccessPoint {
  mac: string
  name: string
  ip: string
  model?: string
  version?: string
  online: boolean
  clients_count: number
  rx_bytes: number
  tx_bytes: number
  rx_bps: number
  tx_bps: number
  channel_2g?: number
  channel_5g?: number
  uptime_sec?: number
  cpu_pct?: number
  mem_pct?: number
}

export interface WiFiClient {
  mac: string
  name: string
  hostname?: string
  ip?: string
  ssid?: string
  vlan?: number
  band?: string
  channel?: number
  radio_proto?: string
  rssi?: number
  signal_pct?: number
  ap_mac?: string
  ap_name?: string
  ap_ip?: string
  rx_bytes: number
  tx_bytes: number
  rx_bps: number
  tx_bps: number
  uptime_sec?: number
  connected_since?: string | null
  vendor?: string
  is_guest?: boolean
  online: boolean
}

export interface WiFiController {
  id: string
  tenant_id: string
  name: string
  kind: WiFiControllerKind
  base_url: string
  site_name: string
  verify_tls: boolean
  interval_seconds: number
  enabled: boolean
  last_status: 'ok' | 'error' | 'unknown'
  last_error: string
  last_checked_at?: string | null
  aps_online: number
  aps_total: number
  clients_online: number
  rx_bytes: number
  tx_bytes: number
  rx_bps: number
  tx_bps: number
  aps: WiFiAccessPoint[]
  clients: WiFiClient[]
  created_at: string
  updated_at: string
  has_credential: boolean
}

export interface WiFiControllerInput {
  controller_id?: string
  name: string
  kind: WiFiControllerKind
  base_url: string
  site_name?: string
  verify_tls?: boolean
  interval_seconds?: number
  enabled?: boolean
  username?: string
  password?: string
  api_key?: string
}

export interface WiFiCheckReport {
  ok: boolean
  error?: string
  took_ms?: number
  site_resolved?: string
  aps_online?: number
  aps_total?: number
  clients_online?: number
  clients_sample?: WiFiClient[]
}

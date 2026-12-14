-- Multi-provider VPN monitoring: several VPN services per tenant (NetBird,
-- NetLoom 2.0, MikroTik WireGuard, OPNsense WireGuard) with online users and
-- per-user traffic history. Secrets never live here: they stay sealed in the
-- credentials vault under kind 'vpn_service_secret', name 'vpn_service:<id>'.

create table if not exists vpn_services (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    -- Driver selector: netbird | netloom | mikrotik_wg | opnsense_wg
    kind text not null,
    -- Management API origin, e.g. https://vpn.example.com:443
    base_url text not null,
    device_id uuid references devices(id) on delete set null,
    verify_tls boolean not null default true,
    interval_seconds int not null default 60 check (interval_seconds between 15 and 3600),
    enabled boolean not null default true,
    -- Last poll outcome: ok | error | unknown
    last_status text not null default 'unknown',
    last_error text not null default '',
    last_checked_at timestamptz,
    peers_online int not null default 0,
    peers_total int not null default 0,
    rx_bytes bigint not null default 0,
    tx_bytes bigint not null default 0,
    -- Driver feature flags, e.g. {"per_user_traffic": false}
    capabilities jsonb not null default '{}'::jsonb,
    -- Latest peer snapshot so the UI can list users without a live round trip.
    peers jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (tenant_id, name)
);

create index if not exists vpn_services_tenant on vpn_services (tenant_id, created_at desc);
create index if not exists vpn_services_device on vpn_services (device_id) where device_id is not null;

-- One row per peer per poll: counters are cumulative as reported by the
-- provider, so the UI can both chart usage and derive deltas.
create table if not exists vpn_peer_samples (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    vpn_service_id uuid not null references vpn_services(id) on delete cascade,
    peer_id text not null,
    user_name text not null default '',
    peer_name text not null default '',
    online boolean not null default false,
    rx_bytes bigint,
    tx_bytes bigint,
    recorded_at timestamptz not null default now()
);

create index if not exists vpn_peer_samples_lookup
    on vpn_peer_samples (vpn_service_id, recorded_at desc);
create index if not exists vpn_peer_samples_peer
    on vpn_peer_samples (vpn_service_id, peer_id, recorded_at desc);
create index if not exists vpn_peer_samples_tenant
    on vpn_peer_samples (tenant_id, recorded_at desc);

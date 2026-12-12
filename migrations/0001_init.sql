-- MonitorLoom Phase 00 schema.
-- Identity is UUID everywhere. IP addresses are never a global key: the same
-- address may exist in two sites or tenants. Every row that belongs to a
-- customer carries tenant_id, and all queries are scoped by it.

create table if not exists tenants (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    slug text not null unique,
    created_at timestamptz not null default now()
);

create table if not exists sites (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    created_at timestamptz not null default now(),
    unique (tenant_id, name)
);

create table if not exists users (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    email text not null unique,
    password_hash text not null,
    role text not null check (role in ('super_admin','tenant_admin','noc_operator','technician','viewer','kiosk')),
    display_name text not null default '',
    disabled boolean not null default false,
    created_at timestamptz not null default now()
);

create table if not exists agents (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    site_id uuid not null references sites(id) on delete cascade,
    name text not null,
    token_hash text not null,
    status text not null default 'pending' check (status in ('pending','online','offline')),
    version text not null default '',
    last_seen_at timestamptz,
    created_at timestamptz not null default now(),
    unique (tenant_id, name)
);

create table if not exists credentials (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    site_id uuid references sites(id) on delete cascade,
    name text not null,
    kind text not null,
    ciphertext bytea not null,
    nonce bytea not null,
    key_version int not null default 1,
    created_at timestamptz not null default now(),
    unique (tenant_id, name)
);

create table if not exists devices (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    site_id uuid not null references sites(id) on delete cascade,
    name text not null,
    hostname text not null default '',
    vendor text not null default '',
    model text not null default '',
    os text not null default '',
    primary_ip inet,
    mac text not null default '',
    status text not null default 'unknown' check (status in ('up','down','degraded','unknown','maintenance')),
    security_status text not null default 'clear' check (security_status in ('clear','watch','incident')),
    source text not null default 'manual',
    approved boolean not null default true,
    last_seen_at timestamptz,
    created_at timestamptz not null default now(),
    unique (tenant_id, site_id, name)
);

create unique index if not exists devices_site_ip_uniq
    on devices (tenant_id, site_id, primary_ip) where primary_ip is not null;

create table if not exists interfaces (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid not null references devices(id) on delete cascade,
    name text not null,
    if_index int not null,
    mac text not null default '',
    speed_bps bigint not null default 0,
    status text not null default 'unknown' check (status in ('up','down','unknown')),
    created_at timestamptz not null default now(),
    unique (device_id, if_index)
);

create table if not exists maps (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    site_id uuid references sites(id) on delete set null,
    name text not null,
    parent_map_id uuid references maps(id) on delete set null,
    background jsonb not null default '{"variant":"dots"}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (tenant_id, name)
);

create table if not exists map_elements (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    map_id uuid not null references maps(id) on delete cascade,
    device_id uuid references devices(id) on delete set null,
    kind text not null check (kind in ('device','note','text','shape','image','group','portal')),
    label text not null default '',
    x double precision not null default 0,
    y double precision not null default 0,
    width double precision not null default 180,
    height double precision not null default 80,
    config jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create unique index if not exists map_elements_device_uniq
    on map_elements (map_id, device_id) where device_id is not null;

create table if not exists physical_links (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    a_interface_id uuid not null references interfaces(id) on delete cascade,
    b_interface_id uuid not null references interfaces(id) on delete cascade,
    capacity_bps bigint not null default 0,
    created_at timestamptz not null default now(),
    unique (a_interface_id, b_interface_id),
    check (a_interface_id <> b_interface_id)
);

create table if not exists map_links (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    map_id uuid not null references maps(id) on delete cascade,
    source_element_id uuid not null references map_elements(id) on delete cascade,
    target_element_id uuid not null references map_elements(id) on delete cascade,
    physical_link_id uuid references physical_links(id) on delete set null,
    source_handle text not null default '',
    target_handle text not null default '',
    label text not null default '',
    created_at timestamptz not null default now(),
    unique (map_id, source_element_id, target_element_id)
);

create table if not exists monitors (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid references devices(id) on delete cascade,
    name text not null,
    kind text not null,
    target text not null default '',
    interval_seconds int not null default 60,
    timeout_ms int not null default 5000,
    enabled boolean not null default true,
    config jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists metric_samples (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid not null references devices(id) on delete cascade,
    interface_id uuid references interfaces(id) on delete cascade,
    metric text not null,
    value double precision not null,
    unit text not null default '',
    source text not null,
    recorded_at timestamptz not null default now()
);

create index if not exists metric_samples_lookup
    on metric_samples (tenant_id, device_id, metric, recorded_at desc);
create index if not exists metric_samples_iface
    on metric_samples (interface_id, metric, recorded_at desc);

create table if not exists event_log (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid references devices(id) on delete cascade,
    kind text not null,
    severity text not null default 'info',
    message text not null,
    source text not null default 'core',
    occurred_at timestamptz not null default now(),
    payload jsonb not null default '{}'::jsonb
);

create index if not exists event_log_lookup
    on event_log (tenant_id, occurred_at desc);

create table if not exists security_events (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid not null references devices(id) on delete cascade,
    source_event_id text not null,
    kind text not null check (kind in ('scan','drop','block','incident')),
    severity text not null default 'info' check (severity in ('info','low','medium','high','critical')),
    src_ip inet,
    dst_ip inet,
    src_port int,
    dst_port int,
    country text not null default '',
    asn text not null default '',
    action text not null default 'drop',
    source text not null default 'attackmap',
    occurred_at timestamptz not null,
    payload jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    unique (tenant_id, device_id, source_event_id)
);

create index if not exists security_events_lookup
    on security_events (tenant_id, device_id, occurred_at desc);
create index if not exists security_events_ip
    on security_events (tenant_id, src_ip, occurred_at desc);

create table if not exists security_ingest_batches (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid not null references devices(id) on delete cascade,
    batch_id text not null,
    event_count int not null,
    received_at timestamptz not null default now(),
    unique (tenant_id, device_id, batch_id)
);

create table if not exists block_snapshots (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid not null references devices(id) on delete cascade,
    alias text not null default '',
    ip inet not null,
    active boolean not null default true,
    captured_at timestamptz not null default now(),
    unique (device_id, alias, ip)
);

create table if not exists alert_rules (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    condition jsonb not null default '{}'::jsonb,
    severity text not null default 'medium',
    enabled boolean not null default true,
    created_at timestamptz not null default now()
);

create table if not exists incidents (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    rule_id uuid references alert_rules(id) on delete set null,
    device_id uuid references devices(id) on delete cascade,
    status text not null default 'open' check (status in ('open','acknowledged','resolved')),
    opened_at timestamptz not null default now(),
    resolved_at timestamptz
);

create table if not exists notification_outbox (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    channel text not null,
    payload jsonb not null default '{}'::jsonb,
    status text not null default 'pending' check (status in ('pending','sent','failed')),
    attempts int not null default 0,
    next_attempt_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    sent_at timestamptz
);

-- Idempotency for agent sample batches. If the ACK is lost after the samples
-- were persisted, the agent replays the same msg_id and the core acknowledges
-- it without inserting duplicates.
create table if not exists agent_sample_batches (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    agent_id uuid not null references agents(id) on delete cascade,
    msg_id text not null,
    accepted int not null default 0,
    received_at timestamptz not null default now(),
    unique (agent_id, msg_id)
);

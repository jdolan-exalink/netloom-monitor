-- Feature 1: Maintenance windows (alert silencing & SLA exclusion)
create table if not exists maintenance_windows (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    scope text not null default 'device' check (scope in ('global', 'site', 'device')),
    device_id uuid references devices(id) on delete cascade,
    site_id uuid references sites(id) on delete cascade,
    starts_at timestamptz not null default now(),
    ends_at timestamptz not null,
    reason text not null default '',
    suppress_alerts boolean not null default true,
    created_by text not null default '',
    created_at timestamptz not null default now()
);
create index if not exists maintenance_windows_active_idx
    on maintenance_windows (tenant_id, ends_at desc);

-- Feature 3: Centralized Syslog (UDP) & SNMP Traps storage
create table if not exists syslog_messages (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid references devices(id) on delete set null,
    source_ip text not null default '',
    protocol text not null default 'syslog' check (protocol in ('syslog', 'snmp_trap')),
    facility text not null default '',
    severity text not null default 'info',
    tag text not null default '',
    message text not null,
    received_at timestamptz not null default now()
);
create index if not exists syslog_messages_lookup_idx
    on syslog_messages (tenant_id, received_at desc);
create index if not exists syslog_messages_proto_idx
    on syslog_messages (tenant_id, protocol, received_at desc);

-- Feature 4: Automated Network Config Backups (RANCID/Oxidized-style)
create table if not exists config_backups (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    device_id uuid references devices(id) on delete set null,
    device_name text not null,
    host text not null default '',
    vendor text not null default '',
    source text not null default 'mikrotik_rest',
    sha256 text not null,
    size_bytes int not null default 0,
    config_text text not null,
    changed_from_prev boolean not null default false,
    created_at timestamptz not null default now()
);
create index if not exists config_backups_lookup_idx
    on config_backups (tenant_id, device_name, created_at desc);

-- Feature 6: Scheduled Executive SLA Reports (Telegram / Email / Webhook)
create table if not exists report_schedules (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    frequency text not null default 'weekly' check (frequency in ('daily', 'weekly', 'monthly')),
    day_of_week int not null default 1,
    hour_utc int not null default 11,
    days_window int not null default 7,
    channel_ids uuid[] not null default '{}',
    enabled boolean not null default true,
    last_sent_at timestamptz,
    created_at timestamptz not null default now()
);
create index if not exists report_schedules_tenant_idx
    on report_schedules (tenant_id, created_at desc);

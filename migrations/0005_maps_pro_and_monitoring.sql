-- MonitorLoom Pro Maps, Dude Fidelity, Multi-Vendor Monitoring, Dependencies, GIS & Alerts.

-- 1. Allow 'network' (cloud / Internet / VPN) elements on maps.
alter table map_elements drop constraint if exists map_elements_kind_check;
alter table map_elements add constraint map_elements_kind_check
    check (kind in ('device','note','text','shape','image','group','portal','network'));

-- 2. Allow parallel/redundant links between the same pair of elements and store link style/capacity config.
alter table map_links drop constraint if exists map_links_map_id_source_element_id_target_element_id_key;
alter table map_links
    add column if not exists config jsonb not null default '{}'::jsonb;

-- 3. Device dependencies (root-cause), GIS coordinates, maintenance windows, and template/SNMP config.
alter table devices
    add column if not exists parent_device_id uuid references devices(id) on delete set null,
    add column if not exists lat double precision,
    add column if not exists lng double precision,
    add column if not exists maintenance_until timestamptz,
    add column if not exists config jsonb not null default '{}'::jsonb;

alter table devices drop constraint if exists devices_status_check;
alter table devices add constraint devices_status_check
    check (status in ('up','down','degraded','unknown','maintenance','unreachable'));

-- 4. Active monitor execution state + idempotent unique index per device monitor name.
alter table monitors
    add column if not exists last_status text not null default 'unknown',
    add column if not exists last_value double precision,
    add column if not exists last_error text not null default '',
    add column if not exists last_checked_at timestamptz;

create unique index if not exists monitors_tenant_device_name_uniq
    on monitors (tenant_id, device_id, name) where device_id is not null;

-- 5. Notification channels (Telegram, SMTP, Webhook) & alert rule channel links.
create table if not exists notification_channels (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    kind text not null check (kind in ('telegram','smtp','webhook')),
    config jsonb not null default '{}'::jsonb,
    enabled boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (tenant_id, name)
);

alter table alert_rules
    add column if not exists channel_ids uuid[] not null default '{}'::uuid[],
    add column if not exists cooldown_seconds int not null default 300;

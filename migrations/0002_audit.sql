-- Phase 01: audit trail for privileged actions and authorization denials.
-- PRD §13/§14 require an audit alongside tenant RBAC. Rows are tenant scoped
-- like every other customer-owned record. Secrets are never stored here: only
-- field names and identifiers belong in detail.

create table if not exists audit_log (
    id bigserial primary key,
    tenant_id uuid not null references tenants(id) on delete cascade,
    actor_user_id uuid references users(id) on delete set null,
    actor_role text not null default '',
    action text not null,
    target_type text not null default '',
    target_id text not null default '',
    detail jsonb not null default '{}'::jsonb,
    ip text not null default '',
    occurred_at timestamptz not null default now()
);

create index if not exists audit_log_lookup
    on audit_log (tenant_id, occurred_at desc);

create index if not exists audit_log_action
    on audit_log (tenant_id, action, occurred_at desc);

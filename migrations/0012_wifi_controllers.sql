-- WiFi Controllers (Ubiquiti UniFi & TP-Link Omada): connected wireless clients,
-- per-AP telemetry, live traffic rates, signal quality and SSIDs.
CREATE TABLE IF NOT EXISTS wifi_controllers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('unifi', 'omada')),
    base_url text NOT NULL,
    site_name text NOT NULL DEFAULT 'default',
    verify_tls boolean NOT NULL DEFAULT false,
    interval_seconds integer NOT NULL DEFAULT 30,
    enabled boolean NOT NULL DEFAULT true,
    last_status text NOT NULL DEFAULT 'unknown',
    last_error text NOT NULL DEFAULT '',
    last_checked_at timestamptz,
    aps_online integer NOT NULL DEFAULT 0,
    aps_total integer NOT NULL DEFAULT 0,
    clients_online integer NOT NULL DEFAULT 0,
    rx_bytes bigint NOT NULL DEFAULT 0,
    tx_bytes bigint NOT NULL DEFAULT 0,
    rx_bps double precision NOT NULL DEFAULT 0,
    tx_bps double precision NOT NULL DEFAULT 0,
    aps jsonb NOT NULL DEFAULT '[]'::jsonb,
    clients jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wifi_controllers_tenant_idx
    ON wifi_controllers (tenant_id, created_at DESC);

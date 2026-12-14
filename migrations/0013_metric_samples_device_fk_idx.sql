-- Prevent full table scans on metric_samples when cascading DELETE on devices
-- (metric_samples_lookup leads with tenant_id, so PostgreSQL cannot use it for
-- the single-column foreign key metric_samples_device_id_fkey).
create index if not exists metric_samples_device_id_idx on metric_samples (device_id);

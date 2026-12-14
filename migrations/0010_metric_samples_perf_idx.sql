-- Accelerate Dashboard Top 10 LAN traffic and Top Latency queries on large metric_samples tables.
create index if not exists metric_samples_tenant_metric_time
    on metric_samples (tenant_id, metric, recorded_at desc);

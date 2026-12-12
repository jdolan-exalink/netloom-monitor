-- Purge any legacy simulated/demo metric samples and security events so only
-- real telemetry from hardware, SNMP, ICMP/service probes, RouterOS and OPNsense remains.

delete from metric_samples
where lower(source) like '%simulat%' or lower(source) like 'sim-%';

delete from security_events
where lower(source) like '%simulat%' or lower(source) like 'sim-%';

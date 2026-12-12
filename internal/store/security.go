package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/monitorloom/monitorloom/internal/model"
)

type IngestEvent struct {
	SourceEventID string          `json:"source_event_id"`
	Kind          string          `json:"kind"`
	Severity      string          `json:"severity"`
	SrcIP         string          `json:"src_ip"`
	DstIP         string          `json:"dst_ip"`
	SrcPort       *int            `json:"src_port"`
	DstPort       *int            `json:"dst_port"`
	Country       string          `json:"country"`
	ASN           string          `json:"asn"`
	Action        string          `json:"action"`
	OccurredAt    time.Time       `json:"occurred_at"`
	Payload       json.RawMessage `json:"payload"`
}

// IngestBlock is one row of the current address-list/alias membership. The
// worker sends the full membership of each alias on every poll; `active=false`
// marks IPs that left the list so block_snapshots mirrors the device.
type IngestBlock struct {
	Alias  string `json:"alias"`
	IP     string `json:"ip"`
	Active bool   `json:"active"`
}

type IngestBatchInput struct {
	TenantID string        `json:"tenant_id"`
	DeviceID string        `json:"device_id"`
	BatchID  string        `json:"batch_id"`
	Source   string        `json:"source"`
	Events   []IngestEvent `json:"events"`
	Blocks   []IngestBlock `json:"blocks"`
}

type IngestResult struct {
	BatchID          string `json:"batch_id"`
	Accepted         int    `json:"accepted"`
	Duplicates       int    `json:"duplicates"`
	AlreadyProcessed bool   `json:"already_processed"`
	Blocks           int    `json:"blocks"`
}

var validKinds = map[string]bool{"scan": true, "drop": true, "block": true, "incident": true}
var validSeverities = map[string]bool{"info": true, "low": true, "medium": true, "high": true, "critical": true}

// IngestBatch is idempotent at batch level (security_ingest_batches) and at
// event level (unique tenant+device+source_event_id). The cursor on the worker
// may only advance after this method returns success.
func (s *Store) IngestBatch(ctx context.Context, in IngestBatchInput) (*IngestResult, error) {
	if in.TenantID == "" || in.DeviceID == "" || in.BatchID == "" {
		return nil, fmt.Errorf("tenant_id, device_id and batch_id are required")
	}
	// A batch may carry events, a block snapshot, or both (a poll with no new
	// events still updates the membership).
	if len(in.Events) == 0 && len(in.Blocks) == 0 {
		return nil, fmt.Errorf("batch has no events")
	}
	if len(in.Events) > 1000 {
		return nil, fmt.Errorf("batch exceeds 1000 events")
	}
	if len(in.Blocks) > 1000 {
		return nil, fmt.Errorf("batch exceeds 1000 blocks")
	}
	for _, block := range in.Blocks {
		if block.Alias == "" || net.ParseIP(block.IP) == nil {
			return nil, fmt.Errorf("block requires alias and a valid ip")
		}
		if len(block.Alias) > 128 {
			return nil, fmt.Errorf("block alias exceeds 128 characters")
		}
	}
	if in.Source == "" {
		in.Source = "attackmap"
	}
	if _, err := s.Device(ctx, in.TenantID, in.DeviceID); err != nil {
		return nil, err
	}

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var batchRow string
	err = tx.QueryRow(ctx, `
		insert into security_ingest_batches(tenant_id, device_id, batch_id, event_count)
		values($1::uuid,$2::uuid,$3,$4)
		on conflict (tenant_id, device_id, batch_id) do nothing
		returning id::text`, in.TenantID, in.DeviceID, in.BatchID, len(in.Events)).Scan(&batchRow)
	if errors.Is(err, pgx.ErrNoRows) {
		return &IngestResult{BatchID: in.BatchID, AlreadyProcessed: true}, tx.Commit(ctx)
	}
	if err != nil {
		return nil, err
	}

	result := &IngestResult{BatchID: in.BatchID}
	incident := false
	for _, e := range in.Events {
		if e.SourceEventID == "" || !validKinds[e.Kind] {
			return nil, fmt.Errorf("event requires source_event_id and a valid kind")
		}
		severity := e.Severity
		if !validSeverities[severity] {
			severity = "info"
		}
		action := e.Action
		if action == "" {
			action = "drop"
		}
		payload := e.Payload
		if len(payload) == 0 {
			payload = json.RawMessage(`{}`)
		}
		occurred := e.OccurredAt.UTC()
		if e.OccurredAt.IsZero() {
			occurred = utcNow()
		}
		tag, err := tx.Exec(ctx, `
			insert into security_events(tenant_id, device_id, source_event_id, kind, severity, src_ip, dst_ip,
			                            src_port, dst_port, country, asn, action, source, occurred_at, payload)
			values($1::uuid,$2::uuid,$3,$4,$5,nullif($6,'')::inet,nullif($7,'')::inet,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)
			on conflict (tenant_id, device_id, source_event_id) do nothing`,
			in.TenantID, in.DeviceID, e.SourceEventID, e.Kind, severity, e.SrcIP, e.DstIP,
			e.SrcPort, e.DstPort, e.Country, e.ASN, action, in.Source, occurred, string(payload))
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() > 0 {
			result.Accepted++
			if e.Kind == "incident" {
				incident = true
			}
		} else {
			result.Duplicates++
		}
	}

	// Block snapshot reconciliation: upsert exactly what the device currently
	// reports (active) plus explicit removals (active=false). Runs in the same
	// transaction so a replayed batch cannot half-apply.
	for _, block := range in.Blocks {
		if _, err := tx.Exec(ctx, `
			insert into block_snapshots(tenant_id, device_id, alias, ip, active, captured_at)
			values($1::uuid, $2::uuid, $3, $4::inet, $5, now())
			on conflict (device_id, alias, ip)
			do update set active=excluded.active, captured_at=now()`,
			in.TenantID, in.DeviceID, block.Alias, block.IP, block.Active); err != nil {
			return nil, err
		}
		result.Blocks++
	}

	if result.Accepted > 0 {
		status := "watch"
		if incident {
			status = "incident"
		}
		if _, err := tx.Exec(ctx, `
			update devices set security_status = case
				when $3 then 'incident'
				when security_status='incident' then security_status
				else $1 end
			where id=$2::uuid and tenant_id=$4::uuid`, status, in.DeviceID, incident, in.TenantID); err != nil {
			return nil, err
		}
		_, _ = tx.Exec(ctx, `
			insert into event_log(tenant_id, device_id, kind, severity, message, source, payload)
			values($1::uuid,$2::uuid,'security.ingest','info',$3,$4,$5::jsonb)`,
			in.TenantID, in.DeviceID,
			fmt.Sprintf("Lote de seguridad %s: %d eventos nuevos, %d duplicados", in.BatchID, result.Accepted, result.Duplicates),
			in.Source, fmt.Sprintf(`{"batch_id":%q,"accepted":%d,"duplicates":%d}`, in.BatchID, result.Accepted, result.Duplicates))
	}
	return result, tx.Commit(ctx)
}

type SecurityFilter struct {
	DeviceID string
	Kind     string
	SrcIP    string
	Limit    int
	Offset   int
}

func (s *Store) SecurityEvents(ctx context.Context, tenantID string, f SecurityFilter) ([]model.SecurityEvent, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 100
	}
	if f.Offset < 0 {
		f.Offset = 0
	}
	query := `
		select e.id::text, e.tenant_id::text, e.device_id::text, coalesce(d.name,''), e.source_event_id, e.kind, e.severity,
		       coalesce(host(e.src_ip),''), coalesce(host(e.dst_ip),''), e.src_port, e.dst_port, e.country, e.asn,
		       e.action, e.source, e.occurred_at, e.payload
		from security_events e
		left join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid`
	args := []any{tenantID}
	n := 2
	if f.DeviceID != "" {
		query += fmt.Sprintf(` and e.device_id=$%d::uuid`, n)
		args = append(args, f.DeviceID)
		n++
	}
	if f.Kind != "" {
		query += fmt.Sprintf(` and e.kind=$%d`, n)
		args = append(args, f.Kind)
		n++
	}
	if f.SrcIP != "" {
		query += fmt.Sprintf(` and e.src_ip=$%d::inet`, n)
		args = append(args, f.SrcIP)
		n++
	}
	query += fmt.Sprintf(` order by e.occurred_at desc limit %d offset %d`, f.Limit, f.Offset)
	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.SecurityEvent{}
	for rows.Next() {
		var e model.SecurityEvent
		var payload []byte
		if err := rows.Scan(&e.ID, &e.TenantID, &e.DeviceID, &e.DeviceName, &e.SourceEventID, &e.Kind, &e.Severity,
			&e.SrcIP, &e.DstIP, &e.SrcPort, &e.DstPort, &e.Country, &e.ASN, &e.Action, &e.Source, &e.OccurredAt, &payload); err != nil {
			return nil, err
		}
		e.Payload = json.RawMessage(payload)
		e.Simulated = isSimulatedSource(e.Source)
		out = append(out, e)
	}
	return out, rows.Err()
}

func isSimulatedSource(source string) bool {
	return strings.Contains(strings.ToLower(source), "simulated") || strings.Contains(strings.ToLower(source), "sim-")
}

type SecuritySummary struct {
	Total24h        int                   `json:"total_24h"`
	ByKind          map[string]int        `json:"by_kind"`
	BySeverity      map[string]int        `json:"by_severity"`
	TopSources      []SourceCount         `json:"top_sources"`
	OpenIncidents   int                   `json:"open_incidents"`
	DevicesByStatus map[string]int        `json:"devices_by_status"`
	DevicesTotal    int                   `json:"devices_total"`
	PendingApproval int                   `json:"pending_approval"`
	Recent          []model.SecurityEvent `json:"recent"`
}

type SourceCount struct {
	IP      string `json:"ip"`
	Country string `json:"country"`
	Count   int    `json:"count"`
}

func (s *Store) SecuritySummary(ctx context.Context, tenantID string) (*SecuritySummary, error) {
	out := &SecuritySummary{ByKind: map[string]int{}, BySeverity: map[string]int{}, DevicesByStatus: map[string]int{}}
	rows, err := s.Pool.Query(ctx, `
		select kind, severity, count(*) from security_events
		where tenant_id=$1::uuid and occurred_at > now() - interval '24 hours'
		group by kind, severity`, tenantID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var kind, severity string
		var count int
		if err := rows.Scan(&kind, &severity, &count); err != nil {
			rows.Close()
			return nil, err
		}
		out.ByKind[kind] += count
		out.BySeverity[severity] += count
		out.Total24h += count
	}
	rows.Close()

	rows, err = s.Pool.Query(ctx, `
		select coalesce(host(src_ip),''), country, count(*) from security_events
		where tenant_id=$1::uuid and src_ip is not null and occurred_at > now() - interval '24 hours'
		group by src_ip, country order by count(*) desc limit 8`, tenantID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var sc SourceCount
		if err := rows.Scan(&sc.IP, &sc.Country, &sc.Count); err != nil {
			rows.Close()
			return nil, err
		}
		out.TopSources = append(out.TopSources, sc)
	}
	rows.Close()

	if err := s.Pool.QueryRow(ctx, `select count(*) from incidents where tenant_id=$1::uuid and status='open'`, tenantID).Scan(&out.OpenIncidents); err != nil {
		return nil, err
	}
	rows, err = s.Pool.Query(ctx, `
		select status, count(*) from devices where tenant_id=$1::uuid group by status`, tenantID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var status string
		var count int
		if err := rows.Scan(&status, &count); err != nil {
			rows.Close()
			return nil, err
		}
		out.DevicesByStatus[status] = count
		out.DevicesTotal += count
	}
	rows.Close()
	if err := s.Pool.QueryRow(ctx, `select count(*) from devices where tenant_id=$1::uuid and approved=false`, tenantID).Scan(&out.PendingApproval); err != nil {
		return nil, err
	}
	recent, err := s.SecurityEvents(ctx, tenantID, SecurityFilter{Limit: 10})
	if err != nil {
		return nil, err
	}
	out.Recent = recent
	return out, nil
}

type IPDetail struct {
	IP           string                `json:"ip"`
	Country      string                `json:"country"`
	ASN          string                `json:"asn"`
	FirstSeen    *time.Time            `json:"first_seen"`
	LastSeen     *time.Time            `json:"last_seen"`
	Count        int                   `json:"count"`
	ByKind       map[string]int        `json:"by_kind"`
	Ports        []int                 `json:"ports"`
	Devices      []string              `json:"devices"`
	Events       []model.SecurityEvent `json:"events"`
	Blocked      bool                  `json:"blocked"`
	BlockAliases []string              `json:"block_aliases"`
}

func (s *Store) IPDetail(ctx context.Context, tenantID, ip string) (*IPDetail, error) {
	out := &IPDetail{IP: ip, ByKind: map[string]int{}, Ports: []int{}, Devices: []string{}, BlockAliases: []string{}}
	err := s.Pool.QueryRow(ctx, `
		select coalesce(max(country),''), coalesce(max(asn),''), min(occurred_at), max(occurred_at), count(*)
		from security_events where tenant_id=$1::uuid and src_ip=$2::inet`, tenantID, ip).
		Scan(&out.Country, &out.ASN, &out.FirstSeen, &out.LastSeen, &out.Count)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if out.Count == 0 {
		return nil, ErrNotFound
	}
	rows, err := s.Pool.Query(ctx, `
		select kind, count(*) from security_events
		where tenant_id=$1::uuid and src_ip=$2::inet group by kind`, tenantID, ip)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var kind string
		var count int
		if err := rows.Scan(&kind, &count); err != nil {
			rows.Close()
			return nil, err
		}
		out.ByKind[kind] = count
	}
	rows.Close()

	rows, err = s.Pool.Query(ctx, `
		select distinct dst_port from security_events
		where tenant_id=$1::uuid and src_ip=$2::inet and dst_port is not null
		order by dst_port limit 20`, tenantID, ip)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var port int
		if err := rows.Scan(&port); err != nil {
			rows.Close()
			return nil, err
		}
		out.Ports = append(out.Ports, port)
	}
	rows.Close()

	rows, err = s.Pool.Query(ctx, `
		select distinct d.name from security_events e
		join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid and e.src_ip=$2::inet`, tenantID, ip)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return nil, err
		}
		out.Devices = append(out.Devices, name)
	}
	rows.Close()

	rows, err = s.Pool.Query(ctx, `
		select distinct alias from block_snapshots
		where tenant_id=$1::uuid and ip=$2::inet and active=true`, tenantID, ip)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var alias string
		if err := rows.Scan(&alias); err != nil {
			rows.Close()
			return nil, err
		}
		out.BlockAliases = append(out.BlockAliases, alias)
	}
	rows.Close()
	out.Blocked = len(out.BlockAliases) > 0

	events, err := s.SecurityEvents(ctx, tenantID, SecurityFilter{SrcIP: ip, Limit: 50})
	if err != nil {
		return nil, err
	}
	out.Events = events
	return out, nil
}

func (s *Store) BlockSnapshots(ctx context.Context, tenantID, deviceID string) ([]map[string]any, error) {
	query := `
		select id::text, device_id::text, alias, host(ip), active, captured_at
		from block_snapshots where tenant_id=$1::uuid`
	args := []any{tenantID}
	if deviceID != "" {
		query += ` and device_id=$2::uuid`
		args = append(args, deviceID)
	}
	query += ` order by captured_at desc limit 200`
	rows, err := s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, devID, alias, ip string
		var active bool
		var at time.Time
		if err := rows.Scan(&id, &devID, &alias, &ip, &active, &at); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "device_id": devID, "alias": alias, "ip": ip, "active": active, "captured_at": at})
	}
	return out, rows.Err()
}

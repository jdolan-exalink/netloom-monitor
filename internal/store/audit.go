package store

import (
	"context"
	"encoding/json"
	"time"
)

// AuditEntry is one row of the tenant audit trail. Detail carries field names
// and identifiers only; secrets are never written.
type AuditEntry struct {
	ID          int64          `json:"id"`
	ActorUserID *string        `json:"actor_user_id"`
	ActorRole   string         `json:"actor_role"`
	Action      string         `json:"action"`
	TargetType  string         `json:"target_type"`
	TargetID    string         `json:"target_id"`
	Detail      map[string]any `json:"detail"`
	IP          string         `json:"ip"`
	OccurredAt  time.Time      `json:"occurred_at"`
}

// Audit records a privileged action or an authorization denial. It is best
// effort: a failure is returned so the caller can log it, but the audited
// action itself has already happened and must not be retried.
func (s *Store) Audit(ctx context.Context, tenantID, actorUserID, actorRole, action, targetType, targetID string, detail map[string]any, ip string) error {
	if detail == nil {
		detail = map[string]any{}
	}
	payload, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	var actor any
	if actorUserID != "" {
		actor = actorUserID
	}
	_, err = s.Pool.Exec(ctx, `
		insert into audit_log(tenant_id, actor_user_id, actor_role, action, target_type, target_id, detail, ip)
		values($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb, $8)`,
		tenantID, actor, actorRole, action, targetType, targetID, string(payload), ip)
	return err
}

// LastLogins returns the timestamps of a user's most recent sign-ins, newest
// first. It backs the "última conexión" card: index 0 is the session in
// progress, index 1 the previous connection.
func (s *Store) LastLogins(ctx context.Context, tenantID, userID string, limit int) ([]time.Time, error) {
	if limit <= 0 || limit > 20 {
		limit = 2
	}
	rows, err := s.Pool.Query(ctx, `
		select occurred_at from audit_log
		where tenant_id=$1::uuid and actor_user_id=$2::uuid and action='auth.login'
		order by occurred_at desc, id desc
		limit $3`, tenantID, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	times := make([]time.Time, 0, limit)
	for rows.Next() {
		var at time.Time
		if err := rows.Scan(&at); err != nil {
			return nil, err
		}
		times = append(times, at)
	}
	return times, rows.Err()
}

// AuditLog returns the newest entries of a tenant, newest first.
func (s *Store) AuditLog(ctx context.Context, tenantID string, limit, offset int) ([]AuditEntry, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.Pool.Query(ctx, `
		select id, actor_user_id::text, actor_role, action, target_type, target_id, detail, ip, occurred_at
		from audit_log where tenant_id=$1::uuid
		order by occurred_at desc, id desc
		limit $2 offset $3`, tenantID, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// make, not var: an empty tenant must serialise as [] and never as
	// null, or the web client crashes reading `.length`.
	items := make([]AuditEntry, 0)
	for rows.Next() {
		var e AuditEntry
		var raw []byte
		if err := rows.Scan(&e.ID, &e.ActorUserID, &e.ActorRole, &e.Action, &e.TargetType, &e.TargetID, &raw, &e.IP, &e.OccurredAt); err != nil {
			return nil, err
		}
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &e.Detail)
		}
		items = append(items, e)
	}
	return items, rows.Err()
}

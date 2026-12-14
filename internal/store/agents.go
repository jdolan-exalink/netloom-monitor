package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/monitorloom/monitorloom/internal/model"
)

func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func NewToken(bytes int) (string, error) {
	buf := make([]byte, bytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func (s *Store) Agents(ctx context.Context, tenantID string) ([]model.Agent, error) {
	rows, err := s.Pool.Query(ctx, `
		select id::text, tenant_id::text, site_id::text, name, status, version, last_seen_at, created_at
		from agents where tenant_id=$1::uuid order by name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Agent{}
	for rows.Next() {
		var a model.Agent
		if err := rows.Scan(&a.ID, &a.TenantID, &a.SiteID, &a.Name, &a.Status, &a.Version, &a.LastSeenAt, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

type EnrollResult struct {
	AgentID string `json:"agent_id"`
	Secret  string `json:"secret"`
	Name    string `json:"name"`
}

// EnrollAgent exchanges a pre-provisioned enrollment token for a rotatable
// agent secret. The enrollment token is invalidated in the same statement.
func (s *Store) EnrollAgent(ctx context.Context, token, name, version string) (*EnrollResult, error) {
	secret, err := NewToken(32)
	if err != nil {
		return nil, err
	}
	var agentID, agentName string
	err = s.Pool.QueryRow(ctx, `
		update agents set token_hash=$1, status='online', version=$2, last_seen_at=now(),
		       name=coalesce(nullif($3,''), name)
		where token_hash=$4
		returning id::text, name`, HashToken(secret), version, name, HashToken(token)).Scan(&agentID, &agentName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &EnrollResult{AgentID: agentID, Secret: secret, Name: agentName}, nil
}

// ReenrollBootstrapAgent rotates or creates an agent entry by name for a
// caller that presented the server's configured AGENT_ENROLL_TOKEN. This keeps
// bundled Docker/systemd agents self-healing if their local state volume resets.
func (s *Store) ReenrollBootstrapAgent(ctx context.Context, name, version string) (*EnrollResult, error) {
	if name == "" {
		name = "agent-datacenter"
	}
	secret, err := NewToken(32)
	if err != nil {
		return nil, err
	}
	var agentID, agentName string
	err = s.Pool.QueryRow(ctx, `
		update agents set token_hash=$1, status='online', version=$2, last_seen_at=now()
		where name=$3
		returning id::text, name`, HashToken(secret), version, name).Scan(&agentID, &agentName)
	if errors.Is(err, pgx.ErrNoRows) {
		var tenantID, siteID string
		if err := s.Pool.QueryRow(ctx, `
			select t.id::text, s.id::text
			from tenants t
			join sites s on s.tenant_id = t.id
			order by t.created_at asc, s.created_at asc
			limit 1`).Scan(&tenantID, &siteID); err != nil {
			return nil, ErrNotFound
		}
		err = s.Pool.QueryRow(ctx, `
			insert into agents(tenant_id, site_id, name, token_hash, status, version, last_seen_at)
			values($1::uuid, $2::uuid, $3, $4, 'online', $5, now())
			returning id::text, name`, tenantID, siteID, name, HashToken(secret), version).Scan(&agentID, &agentName)
	}
	if err != nil {
		return nil, err
	}
	return &EnrollResult{AgentID: agentID, Secret: secret, Name: agentName}, nil
}

type AgentIdentity struct {
	ID       string
	TenantID string
	SiteID   string
	Name     string
}

func (s *Store) AgentBySecret(ctx context.Context, secret string) (*AgentIdentity, error) {
	var a AgentIdentity
	err := s.Pool.QueryRow(ctx, `
		select id::text, tenant_id::text, site_id::text, name from agents where token_hash=$1`,
		HashToken(secret)).Scan(&a.ID, &a.TenantID, &a.SiteID, &a.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &a, err
}

func (s *Store) SetAgentPresence(ctx context.Context, agentID, status, version string) error {
	_, err := s.Pool.Exec(ctx, `
		update agents set status=$2, last_seen_at=now(),
		       version=coalesce(nullif($3,''), version)
		where id=$1::uuid`, agentID, status, version)
	return err
}

// ClaimAgentBatch returns true when this msg_id is new. A replayed batch is
// acknowledged without reprocessing.
func (s *Store) ClaimAgentBatch(ctx context.Context, tenantID, agentID, msgID string) (bool, error) {
	var id string
	err := s.Pool.QueryRow(ctx, `
		insert into agent_sample_batches(tenant_id, agent_id, msg_id)
		values($1::uuid,$2::uuid,$3)
		on conflict (agent_id, msg_id) do nothing
		returning id::text`, tenantID, agentID, msgID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) CompleteAgentBatch(ctx context.Context, agentID, msgID string, accepted int) error {
	_, err := s.Pool.Exec(ctx, `
		update agent_sample_batches set accepted=$3 where agent_id=$1::uuid and msg_id=$2`, agentID, msgID, accepted)
	return err
}

func (s *Store) ReleaseAgentBatch(ctx context.Context, agentID, msgID string) {
	_, _ = s.Pool.Exec(ctx, `delete from agent_sample_batches where agent_id=$1::uuid and msg_id=$2`, agentID, msgID)
}

type Assignment struct {
	DeviceID      string                `json:"device_id"`
	DeviceName    string                `json:"device_name"`
	PrimaryIP     string                `json:"primary_ip,omitempty"`
	SNMPCommunity string                `json:"snmp_community,omitempty"`
	Interfaces    []AssignmentInterface `json:"interfaces"`
}

type AssignmentInterface struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	IfIndex  int    `json:"if_index"`
	SpeedBps int64  `json:"speed_bps"`
}

func (s *Store) Assignments(ctx context.Context, tenantID, siteID string) ([]Assignment, error) {
	rows, err := s.Pool.Query(ctx, `
		select id::text, name, coalesce(host(primary_ip),''), coalesce(config->>'snmp_community','') from devices
		where tenant_id=$1::uuid and site_id=$2::uuid and approved=true
		  and status in ('up','degraded','unknown','down')
		order by name`, tenantID, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Assignment{}
	for rows.Next() {
		var a Assignment
		if err := rows.Scan(&a.DeviceID, &a.DeviceName, &a.PrimaryIP, &a.SNMPCommunity); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for idx := range out {
		rows, err := s.Pool.Query(ctx, `
			select id::text, name, if_index, speed_bps from interfaces
			where tenant_id=$1::uuid and device_id=$2::uuid order by if_index`, tenantID, out[idx].DeviceID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var it AssignmentInterface
			if err := rows.Scan(&it.ID, &it.Name, &it.IfIndex, &it.SpeedBps); err != nil {
				rows.Close()
				return nil, err
			}
			out[idx].Interfaces = append(out[idx].Interfaces, it)
		}
		rows.Close()
	}
	return out, nil
}

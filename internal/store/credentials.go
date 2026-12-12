package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Credential is the metadata view of a stored secret. The ciphertext and nonce
// are deliberately absent: no API response ever carries them.
type Credential struct {
	ID         string    `json:"id"`
	TenantID   string    `json:"tenant_id"`
	SiteID     *string   `json:"site_id"`
	Name       string    `json:"name"`
	Kind       string    `json:"kind"`
	KeyVersion int       `json:"key_version"`
	CreatedAt  time.Time `json:"created_at"`
}

const credentialColumns = `id::text, tenant_id::text, site_id::text, name, kind, key_version, created_at`

// Credentials lists the credential metadata of a tenant.
func (s *Store) Credentials(ctx context.Context, tenantID string) ([]Credential, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+credentialColumns+`
		from credentials where tenant_id=$1::uuid
		order by created_at desc, name`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]Credential, 0)
	for rows.Next() {
		var c Credential
		if err := rows.Scan(&c.ID, &c.TenantID, &c.SiteID, &c.Name, &c.Kind, &c.KeyVersion, &c.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, c)
	}
	return items, rows.Err()
}

// CredentialsByKind lists all credentials of a specific kind across tenants
// for internal background pollers (secrets remain encrypted until opened).
func (s *Store) CredentialsByKind(ctx context.Context, kind string) ([]Credential, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+credentialColumns+`
		from credentials where kind=$1
		order by created_at desc, name`, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]Credential, 0)
	for rows.Next() {
		var c Credential
		if err := rows.Scan(&c.ID, &c.TenantID, &c.SiteID, &c.Name, &c.Kind, &c.KeyVersion, &c.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, c)
	}
	return items, rows.Err()
}

// CreateCredential stores an already-sealed secret. The plaintext must never
// reach this function: only the AEAD output does. A duplicate name inside the
// tenant returns ErrConflict.
func (s *Store) CreateCredential(ctx context.Context, tenantID string, siteID *string, name, kind string, ciphertext, nonce []byte, keyVersion int) (*Credential, error) {
	row := s.Pool.QueryRow(ctx, `
		insert into credentials(tenant_id, site_id, name, kind, ciphertext, nonce, key_version)
		values($1::uuid, $2::uuid, $3, $4, $5, $6, $7)
		returning `+credentialColumns,
		tenantID, siteID, name, kind, ciphertext, nonce, keyVersion)
	var c Credential
	if err := row.Scan(&c.ID, &c.TenantID, &c.SiteID, &c.Name, &c.Kind, &c.KeyVersion, &c.CreatedAt); err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict
		}
		return nil, err
	}
	return &c, nil
}

// CredentialSecret returns the sealed ciphertext and nonce for internal use
// (drivers decrypt through the sealer). It is never exposed by the API.
func (s *Store) CredentialSecret(ctx context.Context, tenantID, credentialID string) (ciphertext, nonce []byte, err error) {
	err = s.Pool.QueryRow(ctx, `
		select ciphertext, nonce from credentials
		where id=$1::uuid and tenant_id=$2::uuid`, credentialID, tenantID).
		Scan(&ciphertext, &nonce)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	return ciphertext, nonce, nil
}

// DeleteCredential removes a credential inside the tenant and returns its
// metadata for the audit trail. A missing row returns ErrNotFound so
// cross-tenant probes cannot distinguish states.
func (s *Store) DeleteCredential(ctx context.Context, tenantID, credentialID string) (*Credential, error) {
	row := s.Pool.QueryRow(ctx, `
		delete from credentials where id=$1::uuid and tenant_id=$2::uuid
		returning `+credentialColumns, credentialID, tenantID)
	var c Credential
	if err := row.Scan(&c.ID, &c.TenantID, &c.SiteID, &c.Name, &c.Kind, &c.KeyVersion, &c.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &c, nil
}

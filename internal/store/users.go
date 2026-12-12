package store

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// UserSummary is the tenant-scoped user view returned by the API. It never
// contains the password hash.
type UserSummary struct {
	ID          string    `json:"id"`
	TenantID    string    `json:"tenant_id"`
	Email       string    `json:"email"`
	Role        string    `json:"role"`
	DisplayName string    `json:"display_name"`
	Disabled    bool      `json:"disabled"`
	CreatedAt   time.Time `json:"created_at"`
}

func scanUser(row pgx.Row) (*UserSummary, error) {
	var u UserSummary
	err := row.Scan(&u.ID, &u.TenantID, &u.Email, &u.Role, &u.DisplayName, &u.Disabled, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

const userSummaryColumns = `id::text, tenant_id::text, email, role, display_name, disabled, created_at`

// Users lists every user of a tenant, newest first.
func (s *Store) Users(ctx context.Context, tenantID string) ([]UserSummary, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+userSummaryColumns+`
		from users where tenant_id=$1::uuid
		order by created_at desc, email`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]UserSummary, 0)
	for rows.Next() {
		var u UserSummary
		if err := rows.Scan(&u.ID, &u.TenantID, &u.Email, &u.Role, &u.DisplayName, &u.Disabled, &u.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, u)
	}
	return items, rows.Err()
}

// User returns one user inside the tenant. Cross-tenant reads return
// ErrNotFound, never another tenant's row.
func (s *Store) User(ctx context.Context, tenantID, userID string) (*UserSummary, error) {
	return scanUser(s.Pool.QueryRow(ctx, `
		select `+userSummaryColumns+`
		from users where id=$1::uuid and tenant_id=$2::uuid`, userID, tenantID))
}

// PasswordHash returns the stored hash of one user inside the tenant. It backs
// the "confirm your current password" step when a signed-in user changes their
// own identifier or password; the hash never leaves the backend.
func (s *Store) PasswordHash(ctx context.Context, tenantID, userID string) (string, error) {
	var hash string
	err := s.Pool.QueryRow(ctx, `
		select password_hash from users
		where id=$1::uuid and tenant_id=$2::uuid`, userID, tenantID).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return hash, nil
}

// CreateUser inserts a tenant user. A duplicate email (unique globally in the
// schema) returns ErrConflict.
func (s *Store) CreateUser(ctx context.Context, tenantID, email, passwordHash, role, displayName string) (*UserSummary, error) {
	row := s.Pool.QueryRow(ctx, `
		insert into users(tenant_id, email, password_hash, role, display_name)
		values($1::uuid, lower($2), $3, $4, $5)
		returning `+userSummaryColumns, tenantID, strings.TrimSpace(email), passwordHash, role, strings.TrimSpace(displayName))
	u, err := scanUser(row)
	if err == nil {
		return u, nil
	}
	if isUniqueViolation(err) {
		return nil, ErrConflict
	}
	return nil, err
}

// UpdateUserInput carries only the fields the caller wants to change; nil
// leaves the column untouched.
type UpdateUserInput struct {
	Email        *string
	Role         *string
	DisplayName  *string
	Disabled     *bool
	PasswordHash *string
}

// UpdateUser applies a partial update inside a transaction. The tenant's user
// rows are locked first so two concurrent demotions cannot remove the last
// manage-capable administrator; if that happens the transaction rolls back
// with ErrConflict.
func (s *Store) UpdateUser(ctx context.Context, tenantID, userID string, in UpdateUserInput) (*UserSummary, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op after commit

	if _, err := tx.Exec(ctx, `select id from users where tenant_id=$1::uuid for update`, tenantID); err != nil {
		return nil, err
	}

	set := []string{}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}
	if in.Email != nil {
		// lower() keeps the stored identifier canonical exactly like
		// CreateUser does; the column is globally unique.
		set = append(set, "email=lower("+arg(*in.Email)+")")
	}
	if in.Role != nil {
		set = append(set, "role="+arg(*in.Role))
	}
	if in.DisplayName != nil {
		set = append(set, "display_name="+arg(strings.TrimSpace(*in.DisplayName)))
	}
	if in.Disabled != nil {
		set = append(set, "disabled="+arg(*in.Disabled))
	}
	if in.PasswordHash != nil {
		set = append(set, "password_hash="+arg(*in.PasswordHash))
	}
	if len(set) == 0 {
		return nil, ErrConflict
	}

	args = append(args, userID, tenantID)
	query := `update users set ` + strings.Join(set, ", ") +
		` where id=$` + strconv.Itoa(len(args)-1) + `::uuid and tenant_id=$` + strconv.Itoa(len(args)) + `::uuid
		returning ` + userSummaryColumns
	u, err := scanUser(tx.QueryRow(ctx, query, args...))
	if err != nil {
		if isUniqueViolation(err) {
			return nil, ErrConflict // the identifier belongs to another user
		}
		return nil, err
	}

	// A tenant must keep at least one enabled manage-capable user. The actor
	// normally remains one, but the row lock makes concurrent demotions safe.
	var remaining int
	if err := tx.QueryRow(ctx, `
		select count(*) from users
		where tenant_id=$1::uuid and not disabled
		  and role in ('super_admin','tenant_admin')`, tenantID).Scan(&remaining); err != nil {
		return nil, err
	}
	if remaining == 0 {
		return nil, ErrLastAdmin
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return u, nil
}

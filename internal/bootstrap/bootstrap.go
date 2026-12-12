// Package bootstrap creates the first tenant, site and administrator of a
// fresh installation so the platform can start without the demo seed. It is
// idempotent: as soon as any user exists, Run does nothing.
package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/config"
)

const (
	// Defaults mirror internal/config so a partially filled environment
	// still produces a sensible tenant and site.
	defaultTenantName = "MSP"
	defaultSiteName   = "Principal"
	defaultAdminName  = "Administrator"

	// slugBase is what slugify falls back to when the tenant name has no
	// usable characters.
	slugBase = "tenant"

	// maxSlugAttempts bounds the -2, -3... suffix search for a free
	// tenants.slug (the column is globally unique in the schema).
	maxSlugAttempts = 1000
)

// ErrAlreadyInitialized is returned by CreateAdmin when the installation
// already has users; the wizard must not create a second first admin.
var ErrAlreadyInitialized = errors.New("bootstrap: the installation is already initialized")

// AdminResult identifies the rows created for the first administrator.
type AdminResult struct {
	TenantID string
	SiteID   string
	UserID   string
}

// CreateAdmin is the shared implementation behind both the BOOTSTRAP_* env
// path (Run) and the web setup wizard. It creates the first tenant, site and
// tenant_admin when the users table is empty, and returns ErrAlreadyInitialized
// otherwise. The password never appears in any error or log.
func CreateAdmin(ctx context.Context, pool *pgxpool.Pool, tenantName, siteName, email, password, displayName string) (*AdminResult, error) {
	var count int64
	if err := pool.QueryRow(ctx, `select count(*) from users`).Scan(&count); err != nil {
		return nil, fmt.Errorf("bootstrap: count users: %w", err)
	}
	if !shouldRun(count) {
		return nil, ErrAlreadyInitialized
	}
	email = normalizeEmail(email)
	if email == "" {
		return nil, errors.New("email is required")
	}
	if len(password) < 8 {
		return nil, errors.New("password must be at least 8 characters")
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return nil, fmt.Errorf("bootstrap: hash password: %w", err)
	}
	if strings.TrimSpace(tenantName) == "" {
		tenantName = defaultTenantName
	}
	if strings.TrimSpace(siteName) == "" {
		siteName = defaultSiteName
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = defaultAdminName
	}
	return create(ctx, pool, tenantName, siteName, email, hash, slugify(tenantName), displayName)
}

// Run bootstraps the first administrator when the users table is empty and
// BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD are configured. It returns
// true when the rows were created. When users already exist it does nothing
// and returns (false, nil), so calling it on every start is safe.
//
// Errors never contain the configured password. With an empty users table but
// missing or too-short credentials Run fails with a clear configuration error
// instead of leaving an installation nobody can log in to.
func Run(ctx context.Context, pool *pgxpool.Pool, cfg config.Config) (bool, error) {
	var count int64
	if err := pool.QueryRow(ctx, `select count(*) from users`).Scan(&count); err != nil {
		return false, fmt.Errorf("bootstrap: count users: %w", err)
	}
	if !shouldRun(count) {
		return false, nil
	}

	email := normalizeEmail(cfg.BootstrapAdminEmail)
	if email == "" && cfg.BootstrapAdminPassword == "" {
		// Fresh install without environment credentials: the web setup
		// wizard creates the first administrator (ADR 0009), so the core
		// must keep running. Headless deployments that intend to bootstrap
		// set both variables; production validates them in config.Load.
		return false, nil
	}
	if err := validateCredentials(email, cfg.BootstrapAdminPassword); err != nil {
		return false, err
	}
	hash, err := auth.HashPassword(cfg.BootstrapAdminPassword)
	if err != nil {
		return false, fmt.Errorf("bootstrap: hash password: %w", err)
	}

	tenantName := cfg.BootstrapTenantName
	if strings.TrimSpace(tenantName) == "" {
		tenantName = defaultTenantName
	}
	siteName := cfg.BootstrapSiteName
	if strings.TrimSpace(siteName) == "" {
		siteName = defaultSiteName
	}

	created, err := create(ctx, pool, tenantName, siteName, email, hash, slugify(tenantName), defaultAdminName)
	if err != nil && isUniqueViolation(err) {
		// A concurrent start won the race and inserted the first users
		// between our count and this write: stay idempotent, do nothing.
		var after int64
		if cerr := pool.QueryRow(ctx, `select count(*) from users`).Scan(&after); cerr == nil && after > 0 {
			return false, nil
		}
	}
	if err != nil {
		return false, err
	}
	return created != nil, nil
}

// create writes the tenant, site and administrator in one transaction.
// Identity comes from PostgreSQL (gen_random_uuid defaults) exactly like the
// rest of the code base; no UUIDs are generated in Go here.
func create(ctx context.Context, pool *pgxpool.Pool, tenantName, siteName, email, hash, baseSlug, displayName string) (*AdminResult, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("bootstrap: begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	slug, err := freeSlug(baseSlug, func(candidate string) (bool, error) {
		var taken bool
		err := tx.QueryRow(ctx, `select exists(select 1 from tenants where slug=$1)`, candidate).Scan(&taken)
		return taken, err
	})
	if err != nil {
		return nil, fmt.Errorf("bootstrap: derive tenant slug: %w", err)
	}

	var tenantID string
	if err := tx.QueryRow(ctx, `insert into tenants(name, slug) values($1, $2) returning id::text`,
		tenantName, slug).Scan(&tenantID); err != nil {
		return nil, fmt.Errorf("bootstrap: create tenant: %w", err)
	}
	var siteID string
	if err := tx.QueryRow(ctx, `insert into sites(tenant_id, name) values($1::uuid, $2) returning id::text`,
		tenantID, siteName).Scan(&siteID); err != nil {
		return nil, fmt.Errorf("bootstrap: create site: %w", err)
	}
	var userID string
	if err := tx.QueryRow(ctx, `
		insert into users(tenant_id, email, password_hash, role, display_name)
		values($1::uuid, $2, $3, 'tenant_admin', $4)
		returning id::text`,
		tenantID, email, hash, displayName).Scan(&userID); err != nil {
		return nil, fmt.Errorf("bootstrap: create administrator: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("bootstrap: commit transaction: %w", err)
	}
	return &AdminResult{TenantID: tenantID, SiteID: siteID, UserID: userID}, nil
}

// shouldRun reports whether bootstrap may act: only on a fresh installation
// where no user exists yet. Existing installations are left untouched.
func shouldRun(userCount int64) bool {
	return userCount == 0
}

// normalizeEmail trims and lowercases the bootstrap email so the stored
// address is canonical (the users table keeps one row per address).
func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// validateCredentials checks the bootstrap credentials before anything is
// written. The messages name the environment variable and never echo the
// password itself.
func validateCredentials(email, password string) error {
	if email == "" {
		return errors.New("bootstrap: BOOTSTRAP_ADMIN_EMAIL is required to create the first administrator")
	}
	if password == "" {
		return errors.New("bootstrap: BOOTSTRAP_ADMIN_PASSWORD is required to create the first administrator")
	}
	if len(password) < 8 {
		return errors.New("bootstrap: BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters")
	}
	return nil
}

// slugify turns a tenant name into a url-safe slug: "Red Central" becomes
// "red-central". When nothing usable survives, slugBase keeps the slug valid.
func slugify(name string) string {
	var b strings.Builder
	pendingDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
			pendingDash = false
		case b.Len() > 0 && !pendingDash:
			b.WriteRune('-')
			pendingDash = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if slug == "" {
		return slugBase
	}
	return slug
}

// freeSlug returns base when it is unused and otherwise the first free
// "base-2", "base-3"... candidate. taken reports whether a slug already
// exists; the callback keeps the database access out of this unit testable
// function.
func freeSlug(base string, taken func(slug string) (bool, error)) (string, error) {
	candidate := base
	for attempt := 2; attempt <= maxSlugAttempts; attempt++ {
		used, err := taken(candidate)
		if err != nil {
			return "", err
		}
		if !used {
			return candidate, nil
		}
		candidate = fmt.Sprintf("%s-%d", base, attempt)
	}
	return "", fmt.Errorf("cannot derive a unique slug from %q after %d attempts", base, maxSlugAttempts)
}

// isUniqueViolation reports whether err is a PostgreSQL uniqueness violation
// (SQLSTATE 23505), which can only happen here when another start created
// the first rows concurrently.
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

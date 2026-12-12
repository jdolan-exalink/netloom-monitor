package integration

import (
	"context"
	"strings"
	"testing"

	"github.com/monitorloom/monitorloom/internal/auth"
	"github.com/monitorloom/monitorloom/internal/bootstrap"
	"github.com/monitorloom/monitorloom/internal/config"
	"github.com/monitorloom/monitorloom/internal/seed"
)

// TestBootstrapCreatesFirstAdministrator exercises bootstrap.Run against a
// real PostgreSQL: with an empty users table it creates the first tenant,
// site and normalized administrator; a second run is a no-op. The demo users
// are deleted for the duration of the test and restored in cleanup so the
// rest of the suite keeps its seeded logins.
func TestBootstrapCreatesFirstAdministrator(t *testing.T) {
	st := setup(t)
	_ = st
	ctx := context.Background()

	if _, err := testPool.Exec(ctx, `delete from users`); err != nil {
		t.Fatalf("clear users: %v", err)
	}
	t.Cleanup(func() {
		// seed.Run is a no-op while the demo tenant exists, so restore the
		// two demo users explicitly for the remaining tests.
		if _, err := testPool.Exec(ctx, `delete from users`); err != nil {
			t.Fatalf("cleanup users: %v", err)
		}
		hash, err := auth.HashPassword("monitorloom-dev")
		if err != nil {
			t.Fatalf("cleanup hash: %v", err)
		}
		_, err = testPool.Exec(ctx, `
			insert into users(id, tenant_id, email, password_hash, role, display_name) values
			($1::uuid, $2::uuid, 'admin@monitorloom.local', $3, 'tenant_admin', 'Operador Demo'),
			($4::uuid, $5::uuid, 'admin@acme.local', $3, 'tenant_admin', 'Operador Acme')`,
			seed.DemoUserID, seed.DemoTenantID, hash, seed.AcmeUserID, seed.AcmeTenantID)
		if err != nil {
			t.Fatalf("cleanup restore users: %v", err)
		}
	})

	cfg := config.Config{
		BootstrapTenantName:    "Lab MSP",
		BootstrapSiteName:      "Principal",
		BootstrapAdminEmail:    "  Root@Lab.Local ", // must be normalized
		BootstrapAdminPassword: "lab-password-123",
	}

	created, err := bootstrap.Run(ctx, testPool, cfg)
	if err != nil {
		t.Fatalf("bootstrap run: %v", err)
	}
	if !created {
		t.Fatal("expected bootstrap to create the first administrator")
	}

	user, err := testStore.UserByEmail(ctx, "root@lab.local")
	if err != nil {
		t.Fatalf("bootstrap user not found with normalized email: %v", err)
	}
	if user.Role != "tenant_admin" {
		t.Fatalf("expected tenant_admin role, got %q", user.Role)
	}
	if !auth.CheckPassword(user.PasswordHash, "lab-password-123") {
		t.Fatal("bootstrap password does not verify against the stored hash")
	}
	if user.TenantID == "" || user.TenantID == seed.DemoTenantID {
		t.Fatalf("bootstrap must create its own tenant, got %q", user.TenantID)
	}

	sites, err := testStore.Sites(ctx, user.TenantID)
	if err != nil {
		t.Fatalf("bootstrap sites: %v", err)
	}
	if len(sites) != 1 || sites[0].Name != "Principal" {
		t.Fatalf("expected one site named Principal, got %+v", sites)
	}

	// Idempotent: a second start must not create anything or fail.
	createdAgain, err := bootstrap.Run(ctx, testPool, cfg)
	if err != nil {
		t.Fatalf("bootstrap second run: %v", err)
	}
	if createdAgain {
		t.Fatal("bootstrap must be a no-op when users already exist")
	}

	// Missing credentials on an empty users table must fail loudly without
	// echoing the password value.
	if _, err := testPool.Exec(ctx, `delete from users where id=$1::uuid`, user.ID); err != nil {
		t.Fatal(err)
	}
	_, err = bootstrap.Run(ctx, testPool, config.Config{
		BootstrapTenantName: "X", BootstrapSiteName: "Y",
		BootstrapAdminEmail: "someone@lab.local", BootstrapAdminPassword: "short",
	})
	if err == nil {
		t.Fatal("expected a configuration error for a short password")
	}
	if strings.Contains(err.Error(), "short") {
		t.Fatalf("error must not echo the password value: %v", err)
	}
}

package bootstrap

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeEmail(t *testing.T) {
	cases := map[string]string{
		"  Admin@MonitorLoom.Local ": "admin@monitorloom.local",
		"USER@EXAMPLE.COM":           "user@example.com",
		"":                           "",
		"   ":                        "",
	}
	for in, want := range cases {
		if got := normalizeEmail(in); got != want {
			t.Fatalf("normalizeEmail(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestValidateCredentials(t *testing.T) {
	if err := validateCredentials("admin@example.com", "long-enough"); err != nil {
		t.Fatalf("valid credentials rejected: %v", err)
	}
	if err := validateCredentials("", "long-enough"); err == nil {
		t.Fatal("missing email must be rejected")
	}
	if err := validateCredentials("admin@example.com", ""); err == nil {
		t.Fatal("missing password must be rejected")
	}

	// A short password fails with a clear error that never echoes the value.
	err := validateCredentials("admin@example.com", "short")
	if err == nil {
		t.Fatal("short password must be rejected")
	}
	if !strings.Contains(err.Error(), "at least 8 characters") {
		t.Fatalf("error must explain the minimum length, got %q", err)
	}
	if strings.Contains(err.Error(), "short") {
		t.Fatalf("error must not echo the password, got %q", err)
	}
}

func TestShouldRunOnlyOnEmptyUsersTable(t *testing.T) {
	if !shouldRun(0) {
		t.Fatal("bootstrap must act when the users table is empty")
	}
	for _, count := range []int64{1, 2, 100} {
		if shouldRun(count) {
			t.Fatalf("bootstrap must not act when %d users already exist", count)
		}
	}
}

func TestSlugify(t *testing.T) {
	cases := map[string]string{
		"MSP":           "msp",
		"Red Central":   "red-central",
		"  Acme  Corp ": "acme-corp",
		"Router #2":     "router-2",
		"!!!":           "tenant",
		"":              "tenant",
	}
	for in, want := range cases {
		if got := slugify(in); got != want {
			t.Fatalf("slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFreeSlugSuffixesOnConflict(t *testing.T) {
	taken := map[string]bool{"msp": true, "msp-2": true}
	got, err := freeSlug("msp", func(slug string) (bool, error) { return taken[slug], nil })
	if err != nil {
		t.Fatal(err)
	}
	if got != "msp-3" {
		t.Fatalf("expected msp-3, got %q", got)
	}

	// The base slug is free: no suffix is added.
	got, err = freeSlug("acme", func(slug string) (bool, error) { return taken[slug], nil })
	if err != nil {
		t.Fatal(err)
	}
	if got != "acme" {
		t.Fatalf("expected acme, got %q", got)
	}
}

func TestFreeSlugPropagatesLookupError(t *testing.T) {
	boom := errors.New("database unavailable")
	if _, err := freeSlug("msp", func(string) (bool, error) { return false, boom }); !errors.Is(err, boom) {
		t.Fatalf("expected lookup error to propagate, got %v", err)
	}
}

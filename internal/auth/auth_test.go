package auth

import (
	"testing"
	"time"
)

func TestPasswordHash(t *testing.T) {
	hash, err := HashPassword("correct-horse-battery")
	if err != nil {
		t.Fatal(err)
	}
	if !CheckPassword(hash, "correct-horse-battery") {
		t.Fatal("valid password rejected")
	}
	if CheckPassword(hash, "wrong") {
		t.Fatal("invalid password accepted")
	}
	if _, err := HashPassword("short"); err == nil {
		t.Fatal("short password must be rejected")
	}
}

func TestIssueAndParse(t *testing.T) {
	issuer := NewIssuer("0123456789abcdef0123456789abcdef", time.Hour)
	token, expires, err := issuer.Issue("user-1", "tenant-1", "noc_operator", "a@b.c", "Ada")
	if err != nil {
		t.Fatal(err)
	}
	if time.Until(expires) <= 0 {
		t.Fatal("token already expired")
	}
	claims, err := issuer.Parse(token)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != "user-1" || claims.TenantID != "tenant-1" || claims.Role != "noc_operator" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
}

func TestParseRejectsTamperedToken(t *testing.T) {
	issuer := NewIssuer("0123456789abcdef0123456789abcdef", time.Hour)
	token, _, err := issuer.Issue("user-1", "tenant-1", "viewer", "a@b.c", "Ada")
	if err != nil {
		t.Fatal(err)
	}
	other := NewIssuer("ffffffffffffffffffffffffffffffff", time.Hour)
	if _, err := other.Parse(token); err == nil {
		t.Fatal("token signed with another secret must be rejected")
	}
}

func TestParseRejectsExpired(t *testing.T) {
	issuer := NewIssuer("0123456789abcdef0123456789abcdef", -time.Minute)
	token, _, err := issuer.Issue("user-1", "tenant-1", "viewer", "a@b.c", "Ada")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := issuer.Parse(token); err == nil {
		t.Fatal("expired token accepted")
	}
}

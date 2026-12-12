package spool

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSpoolAddListRemove(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Add("msg-1", []byte(`{"msg_id":"msg-1","samples":[]}`)); err != nil {
		t.Fatal(err)
	}
	if err := s.Add("msg-2", []byte(`{"msg_id":"msg-2","samples":[]}`)); err != nil {
		t.Fatal(err)
	}
	entries, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	if err := s.Remove("msg-1"); err != nil {
		t.Fatal(err)
	}
	entries, _ = s.List()
	if len(entries) != 1 || entries[0].MsgID != "msg-2" {
		t.Fatalf("unexpected entries after remove: %+v", entries)
	}
	// Removing an absent entry is not an error (ACK may arrive twice).
	if err := s.Remove("msg-1"); err != nil {
		t.Fatal(err)
	}
}

func TestSpoolRejectsTraversal(t *testing.T) {
	s, _ := New(t.TempDir())
	if err := s.Add("../escape", []byte(`{"msg_id":"../escape"}`)); err == nil {
		t.Fatal("path traversal id must be rejected")
	}
}

func TestSpoolFilePermissions(t *testing.T) {
	dir := t.TempDir()
	s, _ := New(dir)
	if err := s.Add("msg-1", []byte(`{"msg_id":"msg-1"}`)); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "msg-1.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600, got %o", info.Mode().Perm())
	}
}

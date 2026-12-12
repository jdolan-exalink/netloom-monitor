package dudeimport

import (
	"compress/gzip"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestExtractGzipExportDude(t *testing.T) {
	rawPath := writeSQLite(t, `
		create table device (id integer primary key, name text, ip text);
		insert into device values (1, 'rtr-edge', '10.0.0.1');
	`)
	rawBytes, err := os.ReadFile(rawPath)
	if err != nil {
		t.Fatal(err)
	}
	gzPath := filepath.Join(t.TempDir(), "export.dude")
	f, err := os.Create(gzPath)
	if err != nil {
		t.Fatal(err)
	}
	gw := gzip.NewWriter(f)
	if _, err := gw.Write(rawBytes); err != nil {
		t.Fatal(err)
	}
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	inv, err := Extract(context.Background(), gzPath)
	if err != nil {
		t.Fatalf("Extract gzip export.dude: %v", err)
	}
	if len(inv.Devices) != 1 || inv.Devices[0].Name != "rtr-edge" {
		t.Fatalf("unexpected devices: %+v", inv.Devices)
	}
}

func TestExtractRealDudeDB(t *testing.T) {
	realPath := filepath.Join("..", "..", "dude.db")
	if _, err := os.Stat(realPath); os.IsNotExist(err) {
		t.Skip("real dude.db not present in repo root")
	}
	inv, err := Extract(context.Background(), realPath)
	if err != nil {
		t.Fatalf("Extract real dude.db: %v", err)
	}
	t.Logf("Real dude.db -> format=%s maps=%d devices=%d networks=%d links=%d/%d (dropped=%d) ifaces=%d monitors=%d",
		inv.Format, len(inv.Maps), len(inv.Devices), len(inv.Networks),
		len(inv.Links), inv.LinkObjects, inv.LinkDropCount, len(inv.Interfaces), len(inv.Monitors))

	if len(inv.Devices) != 27 {
		t.Errorf("devices = %d, want 27", len(inv.Devices))
	}
	if len(inv.Networks) != 2 {
		t.Errorf("networks = %d, want 2 (Internet, VPNs)", len(inv.Networks))
	}
	if len(inv.Links) != 25 || inv.LinkDropCount != 0 {
		t.Errorf("links = %d (dropped %d, samples=%v), want 25 with 0 dropped", len(inv.Links), inv.LinkDropCount, inv.LinkDrops)
	}
	if len(inv.Monitors) != 85 {
		t.Errorf("monitors = %d, want 85", len(inv.Monitors))
	}
	macCount := 0
	for _, d := range inv.Devices {
		if d.MAC != "" {
			macCount++
		}
	}
	if macCount == 0 {
		t.Errorf("expected MAC addresses to be extracted from real dude.db, got 0")
	}
	netLinkCount := 0
	for _, l := range inv.Links {
		if l.TargetIsNetwork || l.SourceIsNetwork {
			netLinkCount++
		}
	}
	if netLinkCount != 2 {
		t.Errorf("network links = %d, want 2 (Mk Router <-> Internet/VPNs)", netLinkCount)
	}
}

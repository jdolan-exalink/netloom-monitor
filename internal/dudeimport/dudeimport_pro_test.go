package dudeimport

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"os"
	"path/filepath"
	"strings"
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

func TestExtractTarGzAndZipDudeBackups(t *testing.T) {
	rawPath := writeSQLite(t, `
		create table device (id integer primary key, name text, ip text);
		insert into device values (1, 'sw-core', '10.87.0.2');
	`)
	rawBytes, err := os.ReadFile(rawPath)
	if err != nil {
		t.Fatal(err)
	}

	// 1) .tgz / .tar.gz archive (MikroTik /dude export-db style with nested dude.db)
	tgzPath := filepath.Join(t.TempDir(), "dude-backup.tgz")
	f, err := os.Create(tgzPath)
	if err != nil {
		t.Fatal(err)
	}
	gw := gzip.NewWriter(f)
	tw := tar.NewWriter(gw)
	_ = tw.WriteHeader(&tar.Header{Name: "files/readme.txt", Mode: 0644, Size: 5})
	_, _ = tw.Write([]byte("hello"))
	_ = tw.WriteHeader(&tar.Header{Name: "dude/dude.db", Mode: 0644, Size: int64(len(rawBytes))})
	_, _ = tw.Write(rawBytes)
	_ = tw.Close()
	_ = gw.Close()
	_ = f.Close()

	inv, err := Extract(context.Background(), tgzPath)
	if err != nil {
		t.Fatalf("Extract .tgz dude backup failed: %v", err)
	}
	if len(inv.Devices) != 1 || inv.Devices[0].Name != "sw-core" {
		t.Fatalf("unexpected .tgz devices: %+v", inv.Devices)
	}

	// 2) .zip archive containing dude.db
	zipPath := filepath.Join(t.TempDir(), "dude-backup.zip")
	zf, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(zf)
	w, _ := zw.Create("dude.db")
	_, _ = w.Write(rawBytes)
	_ = zw.Close()
	_ = zf.Close()

	invZip, err := Extract(context.Background(), zipPath)
	if err != nil {
		t.Fatalf("Extract .zip dude backup failed: %v", err)
	}
	if len(invZip.Devices) != 1 || invZip.Devices[0].Name != "sw-core" {
		t.Fatalf("unexpected .zip devices: %+v", invZip.Devices)
	}

	// 3) Gzipped XML export gives a clear actionable hint
	xmlGz := filepath.Join(t.TempDir(), "export-xml.dude")
	xf, _ := os.Create(xmlGz)
	xgw := gzip.NewWriter(xf)
	_, _ = xgw.Write([]byte(`<?xml version="1.0"?><dude><NetworkMap/></dude>`))
	_ = xgw.Close()
	_ = xf.Close()
	if _, err := Extract(context.Background(), xmlGz); err == nil || !strings.Contains(err.Error(), "XML") {
		t.Fatalf("expected clear XML error hint, got: %v", err)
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

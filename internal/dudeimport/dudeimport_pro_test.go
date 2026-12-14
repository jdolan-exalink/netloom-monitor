package dudeimport

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/monitorloom/monitorloom/internal/db"
	"github.com/monitorloom/monitorloom/internal/store"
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

func TestInspectCustomDudeDB(t *testing.T) {
	p := os.Getenv("DUDE_INSPECT_FILE")
	if p == "" {
		t.Skip("set DUDE_INSPECT_FILE to inspect a local dude.db/.tgz archive")
	}
	inv, err := Extract(context.Background(), p)
	if err != nil {
		t.Fatalf("Extract(%q) failed: %v", p, err)
	}
	portalLinks := 0
	netLinks := 0
	for _, l := range inv.Links {
		if l.SourceIsPortal || l.TargetIsPortal {
			portalLinks++
		}
		if l.SourceIsNetwork || l.TargetIsNetwork {
			netLinks++
		}
	}
	t.Logf("SUMMARY: format=%s maps=%d devices=%d networks=%d portals=%d links=%d (portalLinks=%d netLinks=%d raw=%d dropped=%d) interfaces=%d monitors=%d",
		inv.Format, len(inv.Maps), len(inv.Devices), len(inv.Networks), len(inv.Portals),
		len(inv.Links), portalLinks, netLinks, inv.LinkObjects, inv.LinkDropCount, len(inv.Interfaces), len(inv.Monitors))

	mapDevs := map[string]int{}
	mapPortals := map[string]int{}
	mapLinks := map[string]int{}
	for _, d := range inv.Devices {
		for _, pl := range d.Placements {
			mapDevs[pl.MapName]++
		}
	}
	for _, pt := range inv.Portals {
		mapPortals[pt.MapName]++
	}
	for _, l := range inv.Links {
		mapLinks[l.MapName]++
	}
	for i, m := range inv.Maps {
		t.Logf("  MAP[%02d] %-24q parent=%-24q devs=%-3d portals=%-2d links=%-3d",
			i, m.Name, m.ParentName, mapDevs[m.Name], mapPortals[m.Name], mapLinks[m.Name])
	}
	if len(inv.LinkDrops) > 0 {
		t.Logf("DROPPED LINK SAMPLES (%d total): %v", inv.LinkDropCount, inv.LinkDrops)
	}
}

func TestImportCustomDudeDBLive(t *testing.T) {
	p := os.Getenv("DUDE_INSPECT_FILE")
	dsn := os.Getenv("DUDE_LIVE_DB_URL")
	if p == "" || dsn == "" {
		t.Skip("set DUDE_INSPECT_FILE and DUDE_LIVE_DB_URL to run live PostgreSQL import benchmark")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()

	pool, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer pool.Close()
	st := store.New(pool)

	var tenantID string
	slug := "bench-dude-" + time.Now().Format("150405000")
	err = pool.QueryRow(ctx, `insert into tenants(name, slug) values($1, $2) returning id::text`,
		slug, slug).Scan(&tenantID)
	if err != nil {
		t.Fatalf("create temp tenant: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(context.Background(), `delete from tenants where id=$1::uuid`, tenantID)
	}()

	// 1. Dry-run preview
	t0 := time.Now()
	dryRes, err := Import(ctx, st, Options{
		DBPath:           p,
		TenantID:         tenantID,
		PreserveMapNames: true,
		DryRun:           true,
	})
	if err != nil {
		t.Fatalf("DryRun Import failed: %v", err)
	}
	t.Logf("DRY-RUN (%s): maps=%d devices=%d networks=%d portals=%d elements=%d links=%d monitors=%d warnings=%d",
		time.Since(t0).Round(time.Millisecond), len(dryRes.MapNames),
		dryRes.DevicesCreated, dryRes.NetworksCreated, dryRes.PortalsCreated,
		dryRes.ElementsCreated, dryRes.LinksCreated, dryRes.MonitorsCreated, len(dryRes.Warnings))

	// 2. Real Import #1
	t1 := time.Now()
	res1, err := Import(ctx, st, Options{
		DBPath:           p,
		TenantID:         tenantID,
		PreserveMapNames: true,
	})
	if err != nil {
		t.Fatalf("Live Import #1 failed: %v", err)
	}
	t.Logf("LIVE IMPORT #1 (%s): rootMap=%q (%s) maps=%d devs=%d nets=%d portals=%d elems=%d(skip=%d) links=%d(skip=%d) mons=%d ifaces=%d warnings=%d",
		time.Since(t1).Round(time.Millisecond), res1.MapNames[0], res1.MapID, len(res1.MapNames),
		res1.DevicesCreated, res1.NetworksCreated, res1.PortalsCreated,
		res1.ElementsCreated, res1.ElementsSkipped, res1.LinksCreated, res1.LinksSkipped,
		res1.MonitorsCreated, res1.InterfacesCreated, len(res1.Warnings))
	if res1.ElementsSkipped > 0 {
		t.Errorf("unexpected ElementsSkipped = %d", res1.ElementsSkipped)
	}

	// 3. Real Import #2 (idempotency check)
	t2 := time.Now()
	res2, err := Import(ctx, st, Options{
		DBPath:           p,
		TenantID:         tenantID,
		PreserveMapNames: true,
	})
	if err != nil {
		t.Fatalf("Live Import #2 failed: %v", err)
	}
	t.Logf("LIVE IMPORT #2 idempotent (%s): devsCreated=%d reused=%d portalsCreated=%d reused=%d linksCreated=%d reused=%d elemsCreated=%d reused=%d",
		time.Since(t2).Round(time.Millisecond),
		res2.DevicesCreated, res2.DevicesReused, res2.PortalsCreated, res2.PortalsReused,
		res2.LinksCreated, res2.LinksReused, res2.ElementsCreated, res2.ElementsReused)
	if res2.DevicesCreated != 0 || res2.PortalsCreated != 0 || res2.ElementsCreated != 0 || res2.LinksCreated != 0 {
		t.Errorf("re-import was not idempotent: devs=%d portals=%d elems=%d links=%d",
			res2.DevicesCreated, res2.PortalsCreated, res2.ElementsCreated, res2.LinksCreated)
	}

	// 4. Verify store.Maps() and store.MapView() performance on 36 maps + root overview!
	t3 := time.Now()
	mapsList, err := st.Maps(ctx, tenantID)
	if err != nil {
		t.Fatalf("st.Maps: %v", err)
	}
	t.Logf("st.Maps (%s): count=%d", time.Since(t3).Round(time.Millisecond), len(mapsList))

	t4 := time.Now()
	rootView, err := st.LoadMap(ctx, tenantID, res1.MapID)
	if err != nil {
		t.Fatalf("st.LoadMap(root): %v", err)
	}
	t.Logf("st.LoadMap(root %q) (%s): elements=%d links=%d childMaps=%d",
		rootView.Map.Name, time.Since(t4).Round(time.Millisecond),
		len(rootView.Elements), len(rootView.Links), len(rootView.ChildMaps))
}

func buildNovaBlob(fields ...[]byte) []byte {
	var out []byte
	out = append(out, novaMagic...)
	cnt := make([]byte, 4)
	binary.LittleEndian.PutUint32(cnt, uint32(len(fields)))
	out = append(out, cnt...)
	for _, f := range fields {
		out = append(out, f...)
	}
	return out
}

func novaFieldU32(tag uint16, v uint32) []byte {
	b := make([]byte, 8)
	binary.LittleEndian.PutUint16(b[0:2], tag)
	b[2] = novaMarkerStd
	b[3] = tcU32
	binary.LittleEndian.PutUint32(b[4:8], v)
	return b
}

func novaFieldStr(tag uint16, s string) []byte {
	b := make([]byte, 5+len(s))
	binary.LittleEndian.PutUint16(b[0:2], tag)
	b[2] = novaMarkerAlt
	b[3] = tcStr
	b[4] = byte(len(s))
	copy(b[5:], s)
	return b
}

func novaFieldIP(tag uint16, a, b, c, d byte) []byte {
	out := make([]byte, 10)
	binary.LittleEndian.PutUint16(out[0:2], tag)
	out[2] = novaMarkerStd
	out[3] = tcU32Array
	binary.LittleEndian.PutUint16(out[4:6], 1)
	out[6], out[7], out[8], out[9] = a, b, c, d
	return out
}

func openTestSQLiteRW(path string) (*sql.DB, error) {
	return sql.Open("sqlite", "file:"+path)
}

func TestExtractNovaSubmapsAndLinkBox(t *testing.T) {
	// Build a synthetic multi-map Nova DB:
	// - Canvas 100 ("Root Map") and Canvas 200 ("Sub Map A")
	// - Device 10 ("Core") on Root Map (node 1001)
	// - Duplicate device names: Device 11 ("Cam") 10.0.0.1 on Sub Map A (node 1002),
	//   Device 12 ("Cam") 10.0.0.2 on Sub Map A (node 1003) -> disambiguated to "Cam (10.0.0.2)"!
	// - Portal node 2001 on Root Map pointing to Canvas 200 ("Sub Map A")
	// - Back-portal node 2002 on Sub Map A pointing to Canvas 100 ("Root Map")
	// - Link 3001 with missing mastering device 0x55f1=99999, pointing to link-info box 2010
	//   whose endpoints are node 1001 ("Core") and portal node 2001 ("Sub Map A")!
	p := writeSQLite(t, `create table objs (id integer primary key, obj blob);`)
	dbConn, cleanup, err := openDudeDB(p)
	if err != nil {
		t.Fatal(err)
	}
	_ = dbConn.Close()
	if cleanup != nil {
		cleanup()
	}

	// Re-open read-write to insert binary blobs
	rwDB, err := openTestSQLiteRW(p)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rwDB.Close() }()

	insertObj := func(id int, blob []byte) {
		if _, err := rwDB.Exec(`insert into objs(id, obj) values(?, ?)`, id, blob); err != nil {
			t.Fatalf("insert obj %d: %v", id, err)
		}
	}

	insertObj(100, buildNovaBlob(novaFieldU32(0x61a8, 1), novaFieldStr(tagName, "Root Map")))
	insertObj(200, buildNovaBlob(novaFieldU32(0x61a8, 1), novaFieldStr(tagName, "Sub Map A")))

	insertObj(10, buildNovaBlob(novaFieldIP(tagDeviceIP, 10, 0, 0, 254), novaFieldStr(tagName, "Core")))
	insertObj(11, buildNovaBlob(novaFieldIP(tagDeviceIP, 10, 0, 0, 1), novaFieldStr(tagName, "Cam")))
	insertObj(12, buildNovaBlob(novaFieldIP(tagDeviceIP, 10, 0, 0, 2), novaFieldStr(tagName, "Cam")))

	insertObj(1001, buildNovaBlob(novaFieldU32(tagNodeMapID, 100), novaFieldU32(tagNodeDeviceID, 10), novaFieldU32(tagNodeX, 100), novaFieldU32(tagNodeY, 100)))
	insertObj(1002, buildNovaBlob(novaFieldU32(tagNodeMapID, 200), novaFieldU32(tagNodeDeviceID, 11), novaFieldU32(tagNodeX, 120), novaFieldU32(tagNodeY, 200)))
	insertObj(1003, buildNovaBlob(novaFieldU32(tagNodeMapID, 200), novaFieldU32(tagNodeDeviceID, 12), novaFieldU32(tagNodeX, 320), novaFieldU32(tagNodeY, 200)))
	// Submap portal on Root Map -> Sub Map A
	insertObj(2001, buildNovaBlob(novaFieldU32(tagNodeMapID, 100), novaFieldU32(tagNodeDeviceID, 200), novaFieldU32(tagNodeX, 400), novaFieldU32(tagNodeY, 100)))
	// Back-portal on Sub Map A -> Root Map
	insertObj(2002, buildNovaBlob(novaFieldU32(tagNodeMapID, 200), novaFieldU32(tagNodeDeviceID, 100), novaFieldU32(tagNodeX, 50), novaFieldU32(tagNodeY, 50)))
	// Link-info box connecting Core (1001) <-> Portal Sub Map A (2001)
	insertObj(2010, buildNovaBlob(novaFieldU32(tagNodeMapID, 100), novaFieldU32(tagNodeEndpoint1, 1001), novaFieldU32(tagNodeEndpoint2, 2001)))
	// Link whose mastering device 99999 is missing, relying on link-info box 2010 endpoints!
	insertObj(3001, buildNovaBlob(novaFieldU32(tagLinkDeviceA, 99999), novaFieldU32(tagLinkMapID, 100), novaFieldU32(tagLinkSideB, 2010)))

	inv, err := Extract(context.Background(), p)
	if err != nil {
		t.Fatalf("Extract failed: %v", err)
	}
	if len(inv.Maps) != 2 || inv.Maps[0].Name != "Root Map" || inv.Maps[0].ParentName != "" || inv.Maps[1].Name != "Sub Map A" || inv.Maps[1].ParentName != "Root Map" {
		t.Fatalf("unexpected maps hierarchy: %+v", inv.Maps)
	}
	if len(inv.Portals) != 2 {
		t.Fatalf("expected 2 portals, got %+v", inv.Portals)
	}
	if len(inv.Devices) != 3 {
		t.Fatalf("expected 3 devices (disambiguated duplicate 'Cam'), got %+v", inv.Devices)
	}
	if len(inv.Links) != 1 || inv.Links[0].A != "Core" || inv.Links[0].B != "Sub Map A" || !inv.Links[0].TargetIsPortal {
		t.Fatalf("expected Core -> Sub Map A (portal) link from link-info box, got %+v", inv.Links)
	}
}

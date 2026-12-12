package dudeimport

import (
	"context"
	"database/sql"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeSQLite creates a synthetic dude.db in a temp dir and returns its path.
func writeSQLite(t *testing.T, ddl string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "dude.db")
	d, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if _, err := d.Exec(ddl); err != nil {
		_ = d.Close()
		t.Fatalf("create fixture: %v", err)
	}
	if err := d.Close(); err != nil {
		t.Fatalf("close fixture: %v", err)
	}
	return path
}

// writeObjsSQLite creates a dude.db with an objs table holding Nova blobs.
func writeObjsSQLite(t *testing.T, objs map[int64][]byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "dude.db")
	d, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if _, err := d.Exec(`create table objs (id integer primary key, obj blob)`); err != nil {
		_ = d.Close()
		t.Fatalf("create objs: %v", err)
	}
	for id, blob := range objs {
		if _, err := d.Exec(`insert into objs(id, obj) values(?, ?)`, id, blob); err != nil {
			_ = d.Close()
			t.Fatalf("insert obj %d: %v", id, err)
		}
	}
	if err := d.Close(); err != nil {
		t.Fatalf("close fixture: %v", err)
	}
	return path
}

func TestExtractRelational(t *testing.T) {
	path := writeSQLite(t, `
		create table device (
			id integer primary key,
			name text,
			address text,
			category text,
			comment text
		);
		create table link (device_a text, device_b text, port_a text, port_b text);
		create table drawing (device_id integer, x integer, y integer);
		create table map (id integer, name text);
		insert into device values (1, 'core-router', '192.168.88.1', 'MikroTik Device', 'model: CCR2004');
		insert into device values (2, 'ap-norte', '192.168.88.10', 'Ubiquiti', '');
		insert into link values ('core-router', 'ap-norte', 'ether2', 'eth0');
		insert into drawing values (1, 100, 150), (2, 400, 150);
		insert into map values (1, 'Planta');
	`)

	inv, err := Extract(context.Background(), path)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if inv.Format != FormatRelational {
		t.Fatalf("Format = %q, want %q", inv.Format, FormatRelational)
	}
	if len(inv.Devices) != 2 {
		t.Fatalf("got %d devices, want 2", len(inv.Devices))
	}
	d := inv.Devices[0] // sorted by name: ap-norte first
	if d.Name != "ap-norte" || d.IP != "192.168.88.10" || d.Category != "Ubiquiti" {
		t.Errorf("device[0] = %+v", d)
	}
	if d.X != 400 || d.Y != 150 {
		t.Errorf("device[0] position = (%v,%v), want (400,150)", d.X, d.Y)
	}
	core := inv.Devices[1]
	if core.Name != "core-router" || core.Comment != "model: CCR2004" {
		t.Errorf("device[1] = %+v", core)
	}
	if core.X != 100 || core.Y != 150 {
		t.Errorf("device[1] position = (%v,%v), want (100,150)", core.X, core.Y)
	}
	if len(inv.Links) != 1 {
		t.Fatalf("got %d links, want 1", len(inv.Links))
	}
	l := inv.Links[0]
	if l.A != "core-router" || l.B != "ap-norte" || l.PortA != "ether2" || l.PortB != "eth0" {
		t.Errorf("link = %+v", l)
	}
	if len(inv.Maps) != 1 || inv.Maps[0].Name != "Planta" {
		t.Errorf("maps = %+v", inv.Maps)
	}
}

func TestExtractRelationalTolerantNames(t *testing.T) {
	// Alternative spellings: title/address/type columns, a connections table
	// with from/to, and positions keyed by device name.
	path := writeSQLite(t, `
		create table hosts (id integer primary key, title text, ip text, type text);
		create table connections (from_device text, to_device text, src_port text, dst_port text);
		create table placements (device_name text, posx integer, pos_y integer);
		insert into hosts values (7, 'gw', '10.0.0.1', 'Router');
		insert into hosts values (8, 'nas', '10.0.0.2', 'Storage');
		insert into connections values ('gw', 'nas', 'ether5', 'eth0');
		insert into placements values ('gw', 50, 60), ('nas', 350, 60);
	`)

	inv, err := Extract(context.Background(), path)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if len(inv.Devices) != 2 {
		t.Fatalf("got %d devices, want 2", len(inv.Devices))
	}
	if inv.Devices[0].Name != "gw" || inv.Devices[0].IP != "10.0.0.1" || inv.Devices[0].Category != "Router" {
		t.Errorf("device[0] = %+v", inv.Devices[0])
	}
	if inv.Devices[0].X != 50 || inv.Devices[0].Y != 60 {
		t.Errorf("device[0] position = (%v,%v), want (50,60)", inv.Devices[0].X, inv.Devices[0].Y)
	}
	if len(inv.Links) != 1 {
		t.Fatalf("got %d links, want 1", len(inv.Links))
	}
	if inv.Links[0].PortA != "ether5" || inv.Links[0].PortB != "eth0" {
		t.Errorf("link ports = %+v", inv.Links[0])
	}
}

func TestExtractMissingDeviceTableListsTables(t *testing.T) {
	path := writeSQLite(t, `
		create table foo (a integer);
		create table bar (b text);
	`)

	_, err := Extract(context.Background(), path)
	if err == nil {
		t.Fatal("expected an error for a database without a device table")
	}
	if !errors.Is(err, ErrSchema) {
		t.Fatalf("error should wrap ErrSchema, got: %v", err)
	}
	msg := err.Error()
	for _, want := range []string{"foo", "bar", "device"} {
		if !strings.Contains(msg, want) {
			t.Errorf("error %q should mention %q", msg, want)
		}
	}
}

func TestExtractDeviceTableWithoutNameColumn(t *testing.T) {
	path := writeSQLite(t, `
		create table device (ip text, address text, score integer);
	`)

	_, err := Extract(context.Background(), path)
	if err == nil {
		t.Fatal("expected an error for a device table without a name column")
	}
	if !errors.Is(err, ErrSchema) {
		t.Fatalf("error should wrap ErrSchema, got: %v", err)
	}
	msg := err.Error()
	for _, want := range []string{"device", "name", "ip"} {
		if !strings.Contains(msg, want) {
			t.Errorf("error %q should mention %q", msg, want)
		}
	}
}

func TestExtractRejectsNonSQLiteAndGzip(t *testing.T) {
	dir := t.TempDir()

	textPath := filepath.Join(dir, "notes.db")
	if err := os.WriteFile(textPath, []byte("this is not a database"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Extract(context.Background(), textPath); err == nil || !strings.Contains(err.Error(), "not a SQLite3") {
		t.Errorf("plain file: err = %v, want a clear not-SQLite error", err)
	}

	gzPath := filepath.Join(dir, "backup.export")
	if err := os.WriteFile(gzPath, []byte{0x1f, 0x8b, 0x08, 0x00, 0x00}, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Extract(context.Background(), gzPath); err == nil || !strings.Contains(err.Error(), "gzip") {
		t.Errorf("gzip file: err = %v, want a clear gzip hint", err)
	}

	if _, err := Extract(context.Background(), filepath.Join(dir, "missing.db")); err == nil {
		t.Error("missing file: expected an error")
	}
}

// --- Nova blob fixtures ---------------------------------------------------

type novaBuilder struct {
	buf      []byte
	countPos int
	section1 int
}

func newNova() *novaBuilder {
	b := &novaBuilder{buf: append([]byte{}, novaMagic...)}
	b.countPos = len(b.buf)
	b.buf = append(b.buf, 0, 0, 0, 0)
	return b
}

func (b *novaBuilder) u16(v uint16) {
	b.buf = append(b.buf, byte(v), byte(v>>8))
}

func (b *novaBuilder) u32(v uint32) {
	b.buf = append(b.buf, byte(v), byte(v>>8), byte(v>>16), byte(v>>24))
}

func (b *novaBuilder) header(tag uint16, marker, tcode byte) {
	b.u16(tag)
	b.buf = append(b.buf, marker, tcode)
}

func (b *novaBuilder) addU32(tag uint16, v uint32) {
	b.header(tag, 0x10, 0x08)
	b.u32(v)
	b.section1++
}

func (b *novaBuilder) addU8(tag uint16, v byte) {
	b.header(tag, 0x10, 0x09)
	b.buf = append(b.buf, v)
	b.section1++
}

func (b *novaBuilder) addBool(tag uint16, v bool) {
	if v {
		b.header(tag, 0x10, 0x01)
	} else {
		b.header(tag, 0x10, 0x00)
	}
	b.section1++
}

func (b *novaBuilder) addStr(tag uint16, v string, marker byte) {
	b.header(tag, marker, 0x21)
	b.buf = append(b.buf, byte(len(v)))
	b.buf = append(b.buf, v...)
	b.section1++
}

func (b *novaBuilder) addU32Array(tag uint16, vals []uint32) {
	b.header(tag, 0x10, 0x88)
	b.u16(uint16(len(vals)))
	for _, v := range vals {
		b.u32(v)
	}
	b.section1++
}

// selfID writes the 0x0001 section separator (not part of section 1).
func (b *novaBuilder) selfID(id uint32) {
	b.header(tagSelfID, 0xfe, 0x08)
	b.u32(id)
}

// name writes the trailing 0x0010 name field.
func (b *novaBuilder) name(v string) {
	b.header(tagName, 0xfe, 0x21)
	b.buf = append(b.buf, byte(len(v)))
	b.buf = append(b.buf, v...)
}

func (b *novaBuilder) bytes() []byte {
	binary.LittleEndian.PutUint32(b.buf[b.countPos:], uint32(b.section1))
	return b.buf
}

func ipv4ToU32(ip string) uint32 {
	parts := strings.Split(ip, ".")
	if len(parts) != 4 {
		panic("bad ipv4 in fixture: " + ip)
	}
	var out uint32
	for i, p := range parts {
		var v byte
		for _, r := range p {
			v = v*10 + byte(r-'0')
		}
		out |= uint32(v) << (8 * uint(i))
	}
	return out
}

func novaDeviceBlob(id uint32, name, ip string, typeID uint32) []byte {
	b := newNova()
	ipArr := []uint32{}
	if ip != "" {
		ipArr = []uint32{ipv4ToU32(ip)}
	} else {
		ipArr = []uint32{0xffffffff}
	}
	b.addU32Array(tagDeviceIP, ipArr)
	b.addBool(0x1f49, true) // enabled
	b.addU32(tagDeviceType, typeID)
	b.selfID(id)
	b.addStr(tagDeviceComment, "", 0x10)
	b.name(name)
	return b.bytes()
}

func TestExtractNova(t *testing.T) {
	const (
		typeMikroTik = 10191
		devCore      = 10001
		devAP        = 10002
		devCred      = 10003
		devSW        = 10004
		devNameless  = 10005
		canvasMain   = 20001
		nodeCore     = 30001
		nodeAP       = 30002
	)

	// Device type object: category name.
	typeBlob := newNova()
	typeBlob.addU32Array(0x2710, nil)
	typeBlob.selfID(typeMikroTik)
	typeBlob.name("MikroTik Device")
	objs := map[int64][]byte{
		typeMikroTik: typeBlob.bytes(),
		devCore:      novaDeviceBlob(devCore, "core-router", "192.168.88.1", typeMikroTik),
		devAP:        novaDeviceBlob(devAP, "ap-norte", "192.168.88.10", 0xffffffff),
		devSW:        novaDeviceBlob(devSW, "sw-core", "192.168.88.2", 0xffffffff),
		devNameless:  novaDeviceBlob(devNameless, "", "192.168.88.9", 0xffffffff),
	}

	// A device carrying cleartext credentials: the name must still decode and
	// the secret values must not survive into any field.
	cred := newNova()
	cred.addU32Array(tagDeviceIP, []uint32{ipv4ToU32("192.168.88.3")})
	cred.addStr(tagDeviceUser, "admin", 0x10)
	cred.addStr(tagDevicePass, "s3cret-value", 0x10)
	cred.selfID(devCred)
	cred.name("cred-router")
	objs[devCred] = cred.bytes()

	// Canvas.
	canvas := newNova()
	canvas.addU32(canvasRangeLo, 1)
	canvas.selfID(canvasMain)
	canvas.name("Main")
	objs[canvasMain] = canvas.bytes()

	// Placements: x/y as u32 and as u8 (both encodings appear in the wild).
	node1 := newNova()
	node1.addU32(tagNodeMapID, canvasMain)
	node1.addU32(tagNodeDeviceID, devCore)
	node1.addU32(tagNodeX, 120)
	node1.addU32(tagNodeY, 80)
	node1.selfID(nodeCore)
	node1.name("")
	objs[nodeCore] = node1.bytes()

	node2 := newNova()
	node2.addU32(tagNodeMapID, canvasMain)
	node2.addU32(tagNodeDeviceID, devAP)
	node2.addU8(tagNodeX, 200)
	node2.addU8(tagNodeY, 90)
	node2.selfID(nodeAP)
	node2.name("")
	objs[nodeAP] = node2.bytes()

	// Decorative node (no device) must be ignored.
	deco := newNova()
	deco.addU32(tagNodeMapID, canvasMain)
	deco.addU32(tagNodeDeviceID, 0xffffffff)
	deco.addU32(tagNodeX, 5)
	deco.addU32(tagNodeY, 5)
	deco.selfID(30003)
	deco.name("")
	objs[30003] = deco.bytes()

	// Links: B side as a map-node id and as a plain device id.
	link1 := newNova()
	link1.addU8(tagLinkRangeFirst(), 0)
	link1.addU32(tagLinkDeviceA, devCore)
	link1.addU32(tagLinkMapID, canvasMain)
	link1.addU32(tagLinkSideB, nodeAP)
	link1.selfID(40001)
	link1.name("")
	objs[40001] = link1.bytes()

	link2 := newNova()
	link2.addU8(tagLinkRangeFirst(), 0)
	link2.addU32(tagLinkDeviceA, devAP)
	link2.addU32(tagLinkMapID, canvasMain)
	link2.addU32(tagLinkSideB, devSW)
	link2.selfID(40002)
	link2.name("")
	objs[40002] = link2.bytes()

	// Duplicate of link1 in the opposite direction: deduplicated.
	link3 := newNova()
	link3.addU8(tagLinkRangeFirst(), 0)
	link3.addU32(tagLinkDeviceA, devSW)
	link3.addU32(tagLinkSideB, devAP)
	link3.selfID(40003)
	link3.name("")
	objs[40003] = link3.bytes()

	// An unrelated object (probe config) must be ignored.
	probe := newNova()
	probe.addU32(0x2ee1, devCore)
	probe.selfID(50001)
	probe.name("")
	objs[50001] = probe.bytes()

	path := writeObjsSQLite(t, objs)
	inv, err := Extract(context.Background(), path)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if inv.Format != FormatNova {
		t.Fatalf("Format = %q, want %q", inv.Format, FormatNova)
	}
	if len(inv.Devices) != 4 { // nameless device dropped
		t.Fatalf("got %d devices, want 4: %+v", len(inv.Devices), inv.Devices)
	}
	byName := map[string]Device{}
	for _, d := range inv.Devices {
		byName[d.Name] = d
	}
	core, ok := byName["core-router"]
	if !ok {
		t.Fatal("core-router missing")
	}
	if core.IP != "192.168.88.1" || core.Category != "MikroTik Device" {
		t.Errorf("core-router = %+v", core)
	}
	if core.X != 120 || core.Y != 80 {
		t.Errorf("core-router position = (%v,%v), want (120,80)", core.X, core.Y)
	}
	ap := byName["ap-norte"]
	if ap.X != 200 || ap.Y != 90 {
		t.Errorf("ap-norte position = (%v,%v), want (200,90)", ap.X, ap.Y)
	}
	if _, ok := byName["cred-router"]; !ok {
		t.Error("cred-router missing: name must decode past credential fields")
	}
	if len(inv.Links) != 2 {
		t.Fatalf("got %d links, want 2 (duplicate reversed): %+v", len(inv.Links), inv.Links)
	}
	// Sorted by endpoint names: "ap-norte" < "core-router".
	if inv.Links[0].A != "ap-norte" || inv.Links[0].B != "sw-core" {
		t.Errorf("link[0] = %+v", inv.Links[0])
	}
	if inv.Links[1].A != "core-router" || inv.Links[1].B != "ap-norte" {
		t.Errorf("link[1] = %+v", inv.Links[1])
	}
	if len(inv.Maps) != 1 || inv.Maps[0].Name != "Main" {
		t.Errorf("maps = %+v", inv.Maps)
	}
}

// tagLinkRangeFirst returns a tag inside the link classification range.
func tagLinkRangeFirst() uint16 { return linkRangeLo }

func TestDecodeNovaDropsCredentialValues(t *testing.T) {
	b := newNova()
	b.addU32Array(tagDeviceIP, []uint32{ipv4ToU32("10.0.0.1")})
	b.addStr(tagDeviceUser, "admin", 0x10)
	b.addStr(tagDevicePass, "s3cret-value", 0x10)
	b.selfID(1)
	b.name("router")

	fields, err := decodeNova(b.bytes())
	if err != nil {
		t.Fatalf("decodeNova: %v", err)
	}
	if name, ok := novaStr(fields, tagName); !ok || name != "router" {
		t.Errorf("name = %q, want \"router\" (credential bytes must be consumed correctly)", name)
	}
	for _, f := range fields {
		if f.val.kind == nvStr && (f.val.s == "admin" || f.val.s == "s3cret-value") {
			t.Errorf("credential value %q survived decoding", f.val.s)
		}
	}
}

func TestDecodeNovaRejectsGarbage(t *testing.T) {
	if _, err := decodeNova([]byte("not a nova message at all")); err == nil {
		t.Error("expected an error for a non-Nova blob")
	}
	if _, err := decodeNova(novaMagic); err == nil {
		t.Error("expected an error for a truncated Nova blob")
	}
}

// --- helpers --------------------------------------------------------------

func TestGridPosition(t *testing.T) {
	if x, y := gridPosition(0); x != 80 || y != 100 {
		t.Errorf("gridPosition(0) = (%v,%v), want (80,100)", x, y)
	}
	if x, y := gridPosition(3); x != 80+3*240 || y != 100 {
		t.Errorf("gridPosition(3) = (%v,%v)", x, y)
	}
	if x, y := gridPosition(4); x != 80 || y != 100+160 {
		t.Errorf("gridPosition(4) = (%v,%v), want first column of second row", x, y)
	}
}

func TestLayoutPositionsGridFallback(t *testing.T) {
	inv := &Inventory{Devices: []Device{
		{Name: "placed", X: 120, Y: 80},
		{Name: "unplaced"},
		{Name: "unplaced2"},
	}}
	pos := layoutPositions(inv)
	if pos["placed"] != [2]float64{120, 80} {
		t.Errorf("placed = %v", pos["placed"])
	}
	if pos["unplaced"] != [2]float64{80, 100} {
		t.Errorf("unplaced = %v", pos["unplaced"])
	}
	if pos["unplaced2"] != [2]float64{320, 100} {
		t.Errorf("unplaced2 = %v", pos["unplaced2"])
	}
}

func TestSplitAddress(t *testing.T) {
	cases := []struct {
		in, ip, host string
	}{
		{"192.168.1.1", "192.168.1.1", ""},
		{" 10.0.0.5 ", "10.0.0.5", ""},
		{"10.0.0.0/24", "10.0.0.0", ""},
		{"gw.example.com", "", "gw.example.com"},
		{"", "", ""},
		{"not an address", "", ""},
	}
	for _, c := range cases {
		ip, host := splitAddress(c.in)
		if ip != c.ip || host != c.host {
			t.Errorf("splitAddress(%q) = (%q,%q), want (%q,%q)", c.in, ip, host, c.ip, c.host)
		}
	}
}

func TestDeriveVendorAndModel(t *testing.T) {
	if v := deriveVendor("MikroTik Device"); v != "MikroTik" {
		t.Errorf("deriveVendor(category) = %q", v)
	}
	if v := deriveVendor("Router", "", "core-cisco-sw"); v != "Cisco" {
		t.Errorf("deriveVendor(name fallback) = %q", v)
	}
	if v := deriveVendor("Router"); v != "" {
		t.Errorf("deriveVendor should return empty for unknown categories, got %q", v)
	}
	if m := deriveModel("location: rack 4; model: CCR2004-1G"); m != "CCR2004-1G" {
		t.Errorf("deriveModel = %q", m)
	}
	if m := deriveModel("no model here"); m != "" {
		t.Errorf("deriveModel should return empty, got %q", m)
	}
}

func TestLinkHandles(t *testing.T) {
	cases := []struct {
		a, b     [2]float64
		src, dst string
	}{
		{[2]float64{0, 0}, [2]float64{100, 10}, "right", "left"},
		{[2]float64{100, 0}, [2]float64{0, 10}, "left", "right"},
		{[2]float64{0, 0}, [2]float64{10, 100}, "bottom", "top"},
		{[2]float64{0, 100}, [2]float64{10, 0}, "top", "bottom"},
	}
	for _, c := range cases {
		src, dst := linkHandles(c.a, c.b)
		if src != c.src || dst != c.dst {
			t.Errorf("linkHandles(%v,%v) = (%q,%q), want (%q,%q)", c.a, c.b, src, dst, c.src, c.dst)
		}
	}
}

func TestElementConfigPreservesComment(t *testing.T) {
	if string(elementConfig("")) != "{}" {
		t.Errorf("empty comment config = %s", elementConfig(""))
	}
	cfg := string(elementConfig("rack 4, model: X"))
	if !strings.Contains(cfg, `"comment"`) || !strings.Contains(cfg, "rack 4") {
		t.Errorf("config = %s", cfg)
	}
}

func TestFinalizeInventoryDedup(t *testing.T) {
	inv := &Inventory{
		Devices: []Device{{Name: " b "}, {Name: "a"}, {Name: "b"}},
		Links: []Link{
			{A: "b", B: "a"},
			{A: "a", B: "b"},       // reversed duplicate
			{A: "a", B: "a"},       // self link
			{A: "a", B: "missing"}, // unknown endpoint
		},
		Maps: []Map{{Name: "M1"}, {Name: " M1 "}, {Name: ""}},
	}
	finalizeInventory(inv)
	if len(inv.Devices) != 2 || inv.Devices[0].Name != "a" || inv.Devices[1].Name != "b" {
		t.Errorf("devices = %+v", inv.Devices)
	}
	if len(inv.Links) != 1 {
		t.Fatalf("links = %+v, want only one deduplicated link", inv.Links)
	}
	if len(inv.Maps) != 1 || inv.Maps[0].Name != "M1" {
		t.Errorf("maps = %+v", inv.Maps)
	}
}

// A link record that cannot be resolved must be counted and explained, not
// dropped silently: an import that reports links=0 has to say why (the audit
// trail and the wizard surface these reasons).
func TestExtractExplainsUnresolvedLinks(t *testing.T) {
	const (
		devCore         = 10001
		devAP           = 10002
		linkOK          = 40001
		linkNoB         = 40002
		linkNoA         = 40003
		linkUnresolved  = 40004
		missingObjectID = 999999
	)

	objs := map[int64][]byte{
		devCore: novaDeviceBlob(devCore, "core-router", "192.168.88.1", 0xffffffff),
		devAP:   novaDeviceBlob(devAP, "ap-norte", "192.168.88.10", 0xffffffff),
	}

	// Resolvable: both sides are devices.
	ok := newNova()
	ok.addU8(tagLinkRangeFirst(), 0)
	ok.addU32(tagLinkDeviceA, devCore)
	ok.addU32(tagLinkSideB, devAP)
	ok.selfID(linkOK)
	ok.name("")
	objs[linkOK] = ok.bytes()

	// No B side.
	noB := newNova()
	noB.addU8(tagLinkRangeFirst(), 0)
	noB.addU32(tagLinkDeviceA, devCore)
	noB.selfID(linkNoB)
	noB.name("")
	objs[linkNoB] = noB.bytes()

	// No A side.
	noA := newNova()
	noA.addU8(tagLinkRangeFirst(), 0)
	noA.addU32(tagLinkSideB, devAP)
	noA.selfID(linkNoA)
	noA.name("")
	objs[linkNoA] = noA.bytes()

	// Both sides present but the B object does not exist.
	unresolved := newNova()
	unresolved.addU8(tagLinkRangeFirst(), 0)
	unresolved.addU32(tagLinkDeviceA, devCore)
	unresolved.addU32(tagLinkSideB, missingObjectID)
	unresolved.selfID(linkUnresolved)
	unresolved.name("")
	objs[linkUnresolved] = unresolved.bytes()

	inv, err := Extract(context.Background(), writeObjsSQLite(t, objs))
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}

	if len(inv.Links) != 1 {
		t.Fatalf("links = %+v, want only the resolvable one", inv.Links)
	}
	if inv.LinkObjects != 4 {
		t.Errorf("LinkObjects = %d, want 4 (every link record seen)", inv.LinkObjects)
	}
	if inv.LinkDropCount != 3 {
		t.Errorf("LinkDropCount = %d, want 3: %+v", inv.LinkDropCount, inv.LinkDrops)
	}
	if len(inv.LinkDrops) == 0 {
		t.Fatal("LinkDrops must carry at least one human readable reason")
	}
	for _, reason := range inv.LinkDrops {
		if strings.TrimSpace(reason) == "" {
			t.Errorf("empty drop reason in %+v", inv.LinkDrops)
		}
	}
}

// The Dude draws a link-info box on the canvas and stores that box as the
// link's B side (0x55F5). The endpoints live on the box (0x5DDB/0x5DDC), so
// the peer has to be resolved through it: without that hop every link of a
// real dude.db is dropped as "does not resolve to a device".
func TestExtractResolvesLinkThroughLinkInfoBox(t *testing.T) {
	const (
		devA   = 10001
		devB   = 10002
		canvas = 20001
		nodeA  = 30001
		nodeB  = 30002
		nodeX  = 30004 // decorative: no device, not an endpoint of anything
		boxA   = 30003
		boxB   = 30005
		linkOK = 40001
		linkNo = 40002
	)

	objs := map[int64][]byte{
		devA: novaDeviceBlob(devA, "router-a", "192.168.1.1", 0xffffffff),
		devB: novaDeviceBlob(devB, "switch-b", "192.168.1.2", 0xffffffff),
	}

	deviceNode := func(id, dev, x, y uint32) {
		b := newNova()
		b.addU32(tagNodeMapID, canvas)
		b.addU32(tagNodeDeviceID, dev)
		b.addU32(tagNodeX, x)
		b.addU32(tagNodeY, y)
		b.selfID(id)
		b.name("")
		objs[int64(id)] = b.bytes()
	}
	deviceNode(nodeA, devA, 10, 20)
	deviceNode(nodeB, devB, 200, 40)

	decorative := newNova()
	decorative.addU32(tagNodeMapID, canvas)
	decorative.addU32(tagNodeDeviceID, 0xffffffff)
	decorative.addU32(tagNodeX, 5)
	decorative.addU32(tagNodeY, 5)
	decorative.selfID(nodeX)
	decorative.name("")
	objs[nodeX] = decorative.bytes()

	linkBox := func(id, endpoint1, endpoint2 uint32) {
		b := newNova()
		b.addU32(tagNodeMapID, canvas)
		b.addU32(tagNodeDeviceID, 0xffffffff)
		b.addU32(tagNodeX, 100)
		b.addU32(tagNodeY, 30)
		b.addU32(tagNodeEndpoint1, endpoint1)
		b.addU32(tagNodeEndpoint2, endpoint2)
		b.selfID(id)
		b.name("")
		objs[int64(id)] = b.bytes()
	}
	linkBox(boxA, nodeA, nodeB) // joins router-a and switch-b
	linkBox(boxB, nodeA, nodeX) // ends on a decorative node: no device

	linkBlob := func(id, deviceA, box uint32) {
		b := newNova()
		b.addU8(tagLinkRangeFirst(), 0)
		b.addU32(tagLinkDeviceA, deviceA)
		b.addU32(tagLinkMapID, canvas)
		b.addU32(tagLinkSideB, box)
		b.selfID(id)
		b.name("")
		objs[int64(id)] = b.bytes()
	}
	linkBlob(linkOK, devA, boxA)
	linkBlob(linkNo, devA, boxB)

	inv, err := Extract(context.Background(), writeObjsSQLite(t, objs))
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}

	if len(inv.Links) != 1 {
		t.Fatalf("links = %+v, want the one that joins two devices", inv.Links)
	}
	if inv.Links[0].A != "router-a" || inv.Links[0].B != "switch-b" {
		t.Errorf("link = %+v, want router-a <-> switch-b", inv.Links[0])
	}
	if inv.LinkObjects != 2 {
		t.Errorf("LinkObjects = %d, want 2", inv.LinkObjects)
	}
	if inv.LinkDropCount != 1 || len(inv.LinkDrops) == 0 {
		t.Errorf("dropped = %d (%v), want 1 with a reason", inv.LinkDropCount, inv.LinkDrops)
	}
}

package dudeimport

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"

	_ "modernc.org/sqlite"
)

// Placement records where a device or network node sits on a specific Dude map.
type Placement struct {
	MapName string
	X       float64
	Y       float64
}

// Device is one inventory item as seen in the source database. X/Y are the
// placement on the primary Dude canvas in pixels; exactly (0,0) means "no
// position" and the import assigns a grid slot instead.
type Device struct {
	Name         string
	IP           string
	Hostname     string
	MAC          string
	Vendor       string
	Model        string
	Comment      string
	Category     string
	SNMPEnabled  bool
	RouterOS     bool
	Agent        bool
	PollInterval int
	X            float64
	Y            float64
	Placements   []Placement
}

// Network is a Dude network/cloud object (e.g. "Internet", "VPNs") placed on a
// canvas so topology links terminating in clouds are preserved 100%.
type Network struct {
	Name    string
	Subnet  string
	MapName string
	X       float64
	Y       float64
}

// Portal is a Dude submap element placed on a map canvas that navigates into
// TargetMap (another Dude canvas).
type Portal struct {
	MapName   string
	TargetMap string
	X         float64
	Y         float64
}

// Link is a connection between two elements (device, network, or portal),
// identified by name. PortA and PortB are optional port names; LocalIface is
// the interface on side A reconstructed from the Dude tx monitor;
// MediaType/SpeedBps/LineStyle come from the Dude link type object
// (0x55F6 -> 0x59D8..0x59DB).
type Link struct {
	A               string
	B               string
	MapName         string
	PortA           string
	PortB           string
	LocalIface      string
	TypeName        string
	MediaType       string
	SpeedBps        int64
	LineStyle       string
	Thickness       int
	SourceIsNetwork bool
	TargetIsNetwork bool
	SourceIsPortal  bool
	TargetIsPortal  bool
}

// ServiceMonitor is a probe/service attached to a device in The Dude (e.g.
// ping, http, ssh, dns, printer, cpu, memory).
type ServiceMonitor struct {
	Device          string
	Name            string
	Kind            string // icmp, tcp, http, dns, snmp
	Port            int
	IntervalSeconds int
	Enabled         bool
	Metric          string // for snmp monitors (e.g. cpu_percent, mem_percent)
}

// Iface is one monitored interface reconstructed from the source monitors:
// The Dude names them "<interface> (<id>) @ <device> tx|rx", which is enough
// to rebuild the inventory and to bind links to their interface.
type Iface struct {
	Device string // device name in the source
	Name   string // interface name, e.g. "gigabitEthernet 1/0/3"
	DudeID int    // the Dude's interface id (0 when the monitor omits it)
	Speed  int64  // line rate in bps (from link type or inferred from name)
}

// Map is a map canvas found in the source database.
type Map struct {
	Name       string
	ParentName string
}

// Inventory is the extracted content of a dude.db file.
type Inventory struct {
	// Format is "nova" (objs blobs, the real Dude layout) or "relational"
	// (table-based fallback).
	Format     string
	Devices    []Device
	Networks   []Network
	Portals    []Portal
	Links      []Link
	Maps       []Map
	Interfaces []Iface
	Monitors   []ServiceMonitor
	// LinkObjects counts the link records found in the source, before any
	// endpoint is validated: LinkObjects > 0 with Links == 0 means the file
	// had links that could not be carried over (see LinkDrops).
	LinkObjects int
	// LinkDropCount is exact; LinkDrops keeps a bounded sample of reasons so
	// an import can explain a zero-link result instead of failing silently.
	LinkDropCount int
	LinkDrops     []string
}

// inferIfaceSpeed guesses the line rate from the interface name. The Dude
// does not store it, but utilization is meaningless without a capacity: the
// naming conventions are stable enough (gigabitEthernet, ether, fastEthernet,
// TenGigabit) to be safe, and the agent overwrites it with the real speed as
// soon as it samples the device.
func inferIfaceSpeed(name string) int64 {
	lower := strings.ToLower(name)
	switch {
	case strings.Contains(lower, "10g") || strings.Contains(lower, "ten-gig") ||
		strings.Contains(lower, "xgig") || strings.Contains(lower, "10000"):
		return 10_000_000_000
	case strings.Contains(lower, "fasteth") || strings.HasPrefix(lower, "fa-") ||
		strings.Contains(lower, "100base"):
		return 100_000_000
	case strings.Contains(lower, "40g") || strings.Contains(lower, "40000"):
		return 40_000_000_000
	default:
		// ether*, eth*, gigabitEthernet* and anything else on this gear.
		return 1_000_000_000
	}
}

// maxLinkDropSamples bounds the reasons kept for reporting.
const maxLinkDropSamples = 5

// dropLink records one source link that was not carried over.
func (inv *Inventory) dropLink(reason string) {
	if inv == nil {
		return
	}
	inv.LinkDropCount++
	if len(inv.LinkDrops) < maxLinkDropSamples {
		inv.LinkDrops = append(inv.LinkDrops, reason)
	}
}

// FormatNova and FormatRelational label which extraction path produced an
// inventory.
const (
	FormatNova       = "nova"
	FormatRelational = "relational"
)

// ErrSchema reports that the source database does not expose a layout this
// package understands. The message always lists what was found so the
// mapping in doc.go can be adjusted against the real file.
var ErrSchema = errors.New("unrecognized dude.db schema")

// SchemaError is returned when a required table or column is missing. It
// carries the discovered tables/columns so callers can print an actionable
// message (and errors.Is(err, ErrSchema) works).
type SchemaError struct {
	Reason  string
	Tables  []string
	Columns []string
}

func (e *SchemaError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "dudeimport: %s", e.Reason)
	if len(e.Tables) > 0 {
		fmt.Fprintf(&b, "; tables found: %s", strings.Join(e.Tables, ", "))
	}
	if len(e.Columns) > 0 {
		fmt.Fprintf(&b, "; columns found: %s", strings.Join(e.Columns, ", "))
	}
	return b.String()
}

func (e *SchemaError) Unwrap() error { return ErrSchema }

// Extract opens path read-only, inspects sqlite_master and returns the
// devices, links, positions and maps it can understand. It never writes to
// the file.
func Extract(ctx context.Context, path string) (*Inventory, error) {
	db, cleanup, err := openDudeDB(path)
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = db.Close()
		if cleanup != nil {
			cleanup()
		}
	}()

	tables, err := tableNames(ctx, db)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: read schema of %s: %w", filepath.Base(path), err)
	}

	var inv *Inventory
	if hasTable(tables, "objs") {
		inv, err = extractNova(ctx, db)
	} else {
		inv, err = extractRelational(ctx, db, tables)
	}
	if err != nil {
		return nil, err
	}
	finalizeInventory(inv)
	return inv, nil
}

// openDudeDB validates the file header (transparently extracting SQLite3 from
// raw dude.db, gzipped dude.db, .tgz/.tar.gz MikroTik /dude export-db archives,
// .tar archives, and .zip archives) and opens it read-only.
func openDudeDB(path string) (*sql.DB, func(), error) {
	if strings.TrimSpace(path) == "" {
		return nil, nil, errors.New("dudeimport: database path is required")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, nil, fmt.Errorf("dudeimport: resolve %q: %w", path, err)
	}
	head := make([]byte, 512)
	f, err := os.Open(abs)
	if err != nil {
		return nil, nil, fmt.Errorf("dudeimport: open %q: %w", path, err)
	}
	n, readErr := f.Read(head)
	if closeErr := f.Close(); closeErr != nil {
		return nil, nil, fmt.Errorf("dudeimport: close %q: %w", path, closeErr)
	}
	if readErr != nil && n == 0 {
		return nil, nil, fmt.Errorf("dudeimport: read %q: %w", path, readErr)
	}
	var cleanup func()
	openPath := abs
	switch {
	case isSQLiteHeader(head[:n]):
		// Direct raw SQLite3 database file (dude.db)
	case n >= 2 && head[0] == 0x1f && head[1] == 0x8b:
		tmpPath, err := extractSQLiteFromGzip(abs)
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: %q is a gzip archive that could not be extracted to SQLite3: %w", filepath.Base(path), err)
		}
		openPath = tmpPath
		cleanup = func() { _ = os.Remove(tmpPath) }
	case n >= 4 && head[0] == 'P' && head[1] == 'K' && head[2] == 0x03 && head[3] == 0x04:
		tmpPath, err := extractSQLiteFromZip(abs)
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: %q is a zip archive that could not be extracted to SQLite3: %w", filepath.Base(path), err)
		}
		openPath = tmpPath
		cleanup = func() { _ = os.Remove(tmpPath) }
	case isTarHeader(head[:n]):
		tf, err := os.Open(abs)
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: open tar %q: %w", path, err)
		}
		tmpPath, err := extractSQLiteFromTar(tf)
		_ = tf.Close()
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: %q is a tar archive that could not be extracted to SQLite3: %w", filepath.Base(path), err)
		}
		openPath = tmpPath
		cleanup = func() { _ = os.Remove(tmpPath) }
	default:
		return nil, nil, fmt.Errorf("dudeimport: %q is not a SQLite3 database file", filepath.Base(path))
	}

	dsn := (&url.URL{Scheme: "file", Path: openPath}).String() + "?mode=ro"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		if cleanup != nil {
			cleanup()
		}
		return nil, nil, fmt.Errorf("dudeimport: open %q: %w", path, err)
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		if cleanup != nil {
			cleanup()
		}
		return nil, nil, fmt.Errorf("dudeimport: open %q: %w", path, err)
	}
	return db, cleanup, nil
}

const maxGzipDecompressBytes = 512 << 20 // 512 MiB safety cap
const sqliteMagic = "SQLite format 3\x00"

func isSQLiteHeader(b []byte) bool {
	return len(b) >= 16 && string(b[:16]) == sqliteMagic
}

func isTarHeader(b []byte) bool {
	return len(b) >= 263 && (string(b[257:262]) == "ustar" || string(b[257:263]) == "ustar\x00")
}

func extractSQLiteFromGzip(srcPath string) (string, error) {
	f, err := os.Open(srcPath)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return "", err
	}
	defer func() { _ = gz.Close() }()

	// Peek first 512 bytes to classify decompressed payload: raw SQLite3, TAR (.tgz/.tar.gz), SQL dump, or XML.
	peek := make([]byte, 512)
	pn, readErr := io.ReadFull(gz, peek)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return "", readErr
	}
	if pn == 0 {
		return "", errors.New("empty gzip stream")
	}
	peek = peek[:pn]
	stream := io.MultiReader(bytes.NewReader(peek), gz)

	// 1) Raw gzipped SQLite3 database (e.g. dude.db.gz)
	if isSQLiteHeader(peek) {
		return writeStreamToTempSQLite(stream)
	}

	// 2) Gzipped TAR archive (.tgz / .tar.gz — standard MikroTik /dude export-db backup!)
	if isTarHeader(peek) {
		return extractSQLiteFromTar(stream)
	}

	// 3) Fallback: try reading as TAR anyway (older GNU/v7 tar without "ustar" magic)
	// First spool to a temp file so we can inspect/re-read cleanly.
	tmpAll, err := os.CreateTemp("", "monitorloom-dude-gz-*")
	if err != nil {
		return "", err
	}
	tmpAllPath := tmpAll.Name()
	defer func() { _ = os.Remove(tmpAllPath) }()
	n, err := io.Copy(tmpAll, io.LimitReader(stream, maxGzipDecompressBytes+1))
	_ = tmpAll.Close()
	if err != nil || n == 0 || n > maxGzipDecompressBytes {
		if err != nil {
			return "", err
		}
		return "", errors.New("empty or oversized gzip stream")
	}
	if tf, err := os.Open(tmpAllPath); err == nil {
		extracted, tarErr := extractSQLiteFromTar(tf)
		_ = tf.Close()
		if tarErr == nil {
			return extracted, nil
		}
	}

	// 4) Detect ZIP nested inside gzip
	if len(peek) >= 4 && peek[0] == 'P' && peek[1] == 'K' && peek[2] == 0x03 && peek[3] == 0x04 {
		return extractSQLiteFromZip(tmpAllPath)
	}

	// 5) Detect MikroTik The Dude XML export (<dude> / <?xml) and return an actionable hint
	trimmed := bytes.TrimSpace(peek)
	if bytes.HasPrefix(trimmed, []byte("<?xml")) || bytes.HasPrefix(trimmed, []byte("<dude")) {
		return "", errors.New("el archivo subido es un export XML de The Dude (<dude>), no la base SQLite dude.db; copiá el archivo dude.db desde Files en MikroTik o exportá con /dude export-db (archivo .tgz/.db)")
	}

	// 6) Detect SQLite SQL text dump (BEGIN TRANSACTION / PRAGMA / CREATE TABLE)
	upper := strings.ToUpper(string(trimmed))
	if strings.HasPrefix(upper, "PRAGMA ") || strings.HasPrefix(upper, "BEGIN ") || strings.HasPrefix(upper, "CREATE TABLE") {
		return buildSQLiteFromSQLDump(tmpAllPath)
	}

	return "", errors.New("decompressed gzip content is not a SQLite3 database (ni un backup .tgz/.tar.gz con dude.db)")
}

func writeStreamToTempSQLite(r io.Reader) (string, error) {
	tmp, err := os.CreateTemp("", "monitorloom-dude-*.db")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	n, err := io.Copy(tmp, io.LimitReader(r, maxGzipDecompressBytes+1))
	if closeErr := tmp.Close(); closeErr != nil && err == nil {
		err = closeErr
	}
	if err != nil || n == 0 || n > maxGzipDecompressBytes {
		_ = os.Remove(tmpPath)
		if err != nil {
			return "", err
		}
		return "", errors.New("empty or oversized SQLite stream")
	}
	return tmpPath, nil
}

func extractSQLiteFromTar(r io.Reader) (string, error) {
	tr := tar.NewReader(io.LimitReader(r, maxGzipDecompressBytes+1))
	var bestPath string
	var bestPriority int // 2 = dude.db, 1 = any other SQLite3 file
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if bestPath != "" {
				return bestPath, nil
			}
			return "", err
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			continue
		}
		if hdr.Size < 16 || hdr.Size > maxGzipDecompressBytes {
			continue
		}
		magic := make([]byte, 16)
		if _, err := io.ReadFull(tr, magic); err != nil {
			continue
		}
		if !isSQLiteHeader(magic) {
			continue
		}
		prio := 1
		if strings.EqualFold(filepath.Base(hdr.Name), "dude.db") {
			prio = 2
		}
		if prio <= bestPriority {
			continue
		}
		tmpPath, err := writeStreamToTempSQLite(io.MultiReader(bytes.NewReader(magic), tr))
		if err != nil {
			continue
		}
		if bestPath != "" {
			_ = os.Remove(bestPath)
		}
		bestPath = tmpPath
		bestPriority = prio
		if bestPriority == 2 {
			return bestPath, nil
		}
	}
	if bestPath != "" {
		return bestPath, nil
	}
	return "", errors.New("tar archive does not contain a SQLite3 dude.db file")
}

func extractSQLiteFromZip(zipPath string) (string, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return "", err
	}
	defer func() { _ = zr.Close() }()

	var bestPath string
	var bestPriority int
	for _, f := range zr.File {
		if f.FileInfo().IsDir() || f.UncompressedSize64 < 16 || f.UncompressedSize64 > maxGzipDecompressBytes {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			continue
		}
		magic := make([]byte, 16)
		_, readErr := io.ReadFull(rc, magic)
		if readErr != nil || !isSQLiteHeader(magic) {
			_ = rc.Close()
			continue
		}
		prio := 1
		if strings.EqualFold(filepath.Base(f.Name), "dude.db") {
			prio = 2
		}
		if prio <= bestPriority {
			_ = rc.Close()
			continue
		}
		tmpPath, err := writeStreamToTempSQLite(io.MultiReader(bytes.NewReader(magic), rc))
		_ = rc.Close()
		if err != nil {
			continue
		}
		if bestPath != "" {
			_ = os.Remove(bestPath)
		}
		bestPath = tmpPath
		bestPriority = prio
		if bestPriority == 2 {
			return bestPath, nil
		}
	}
	if bestPath != "" {
		return bestPath, nil
	}
	return "", errors.New("zip archive does not contain a SQLite3 dude.db file")
}

func buildSQLiteFromSQLDump(sqlPath string) (string, error) {
	raw, err := os.ReadFile(sqlPath)
	if err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp("", "monitorloom-dude-sql-*.db")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: tmpPath}).String())
	if err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(string(raw)); err != nil {
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("failed to load SQLite SQL dump: %w", err)
	}
	return tmpPath, nil
}

// tableNames lists user tables from sqlite_master, excluding SQLite internals.
func tableNames(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx,
		`select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

func hasTable(tables []string, name string) bool {
	for _, t := range tables {
		if strings.EqualFold(t, name) {
			return true
		}
	}
	return false
}

// findTable returns the first table whose normalized name matches one of the
// candidates.
func findTable(tables []string, candidates ...string) (string, bool) {
	for _, cand := range candidates {
		for _, t := range tables {
			if normalizeName(t) == cand {
				return t, true
			}
		}
	}
	return "", false
}

// normalizeName lowercases and strips spaces, underscores, dashes and dots so
// "device_id", "Device ID" and "deviceId" compare equal.
func normalizeName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '_', '-', '.':
			return -1
		}
		return r
	}, s)
}

func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// tableColumns returns the column names of a table via PRAGMA table_info.
func tableColumns(ctx context.Context, db *sql.DB, table string) ([]string, error) {
	rows, err := db.QueryContext(ctx, "PRAGMA table_info("+quoteIdent(table)+")")
	if err != nil {
		return nil, fmt.Errorf("dudeimport: read columns of table %q: %w", table, err)
	}
	defer func() { _ = rows.Close() }()
	out := []string{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, colType string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// findColumn returns the original column name whose normalized form matches
// the first present candidate.
func findColumn(cols []string, candidates ...string) (string, bool) {
	normalized := make(map[string]string, len(cols))
	for _, c := range cols {
		normalized[normalizeName(c)] = c
	}
	for _, cand := range candidates {
		if original, ok := normalized[cand]; ok {
			return original, true
		}
	}
	return "", false
}

// Candidate tables and columns for the relational fallback path. See doc.go
// for the full rationale; adjust here when the real dude.db disagrees.
var (
	deviceTableCandidates = []string{"device", "devices", "dev", "dudedevice", "host", "hosts"}
	linkTableCandidates   = []string{"link", "links", "connection", "connections", "edge", "edges",
		"topology", "maplink", "maplinks", "topologylink", "topologylinks", "objlinks"}
	positionTableCandidates = []string{"drawing", "drawings", "position", "positions", "placement",
		"placements", "mapelement", "mapelements", "node", "nodes", "element", "elements",
		"layout", "layouts", "map", "maps"}
	mapTableCandidates = []string{"map", "maps", "canvas", "canvases", "netmap", "networkmap"}

	nameColumnCandidates     = []string{"name", "title", "label", "devicename", "caption", "displayname", "hostname"}
	ipColumnCandidates       = []string{"ip", "address", "addr", "ipaddress", "ipv4", "primaryip", "hostip", "ipaddr"}
	idColumnCandidates       = []string{"id", "deviceid", "objid", "objectid", "uid"}
	vendorColumnCandidates   = []string{"vendor", "manufacturer", "make", "brand", "vendorname"}
	modelColumnCandidates    = []string{"model", "devicemodel", "hwmodel", "modelnumber"}
	commentColumnCandidates  = []string{"comment", "comments", "notes", "note", "description", "desc", "remark", "info"}
	categoryColumnCandidates = []string{"category", "type", "typename", "devicetype", "group", "groupname", "class", "classification"}
	xColumnCandidates        = []string{"x", "posx", "xpx", "xcoord", "xcoordinate", "left", "cx"}
	yColumnCandidates        = []string{"y", "posy", "ypx", "ycoord", "ycoordinate", "top", "cy"}
	refColumnCandidates      = []string{"deviceid", "device", "devref", "ref", "objectid", "objid", "targetid",
		"nodeid", "elementid", "devicename", "name", "label", "id"}
	linkAColumnCandidates = []string{"a", "from", "src", "source", "devicea", "device1", "fromdevice",
		"sourcedevice", "left", "nodea", "endpointa", "srcdevice"}
	linkBColumnCandidates = []string{"b", "to", "dst", "target", "deviceb", "device2", "todevice",
		"targetdevice", "right", "nodeb", "endpointb", "dstdevice"}
	portAColumnCandidates = []string{"porta", "fromport", "srcport", "aport", "sourceport",
		"interfacea", "ifa", "srciface", "sourceinterface"}
	portBColumnCandidates = []string{"portb", "toport", "dstport", "bport", "targetport",
		"interfaceb", "ifb", "dstiface", "targetinterface"}
)

// extractRelational reads devices, positions, links and maps from plain
// tables using the tolerant name mapping above.
func extractRelational(ctx context.Context, db *sql.DB, tables []string) (*Inventory, error) {
	devTable, ok := findTable(tables, deviceTableCandidates...)
	if !ok {
		return nil, &SchemaError{
			Reason: "no device table found (expected a table named like \"device\" or \"devices\"; " +
				"if the file has an objs table it should be handled by the Nova path)",
			Tables: tables,
		}
	}
	devCols, err := tableColumns(ctx, db, devTable)
	if err != nil {
		return nil, err
	}
	nameCol, ok := findColumn(devCols, nameColumnCandidates...)
	if !ok {
		return nil, &SchemaError{
			Reason:  fmt.Sprintf("table %q has no recognizable device name column", devTable),
			Tables:  tables,
			Columns: devCols,
		}
	}

	idCol, hasID := findColumn(devCols, idColumnCandidates...)
	ipCol, hasIP := findColumn(devCols, ipColumnCandidates...)
	vendorCol, hasVendor := findColumn(devCols, vendorColumnCandidates...)
	modelCol, hasModel := findColumn(devCols, modelColumnCandidates...)
	commentCol, hasComment := findColumn(devCols, commentColumnCandidates...)
	categoryCol, hasCategory := findColumn(devCols, categoryColumnCandidates...)
	xCol, hasDeviceX := findColumn(devCols, xColumnCandidates...)
	yCol, hasDeviceY := findColumn(devCols, yColumnCandidates...)
	hasDeviceXY := hasDeviceX && hasDeviceY

	sel := []string{quoteIdent(nameCol)}
	nameIdx := 0
	addCol := func(col string, present bool) int {
		if !present {
			return -1
		}
		sel = append(sel, quoteIdent(col))
		return len(sel) - 1
	}
	idIdx := addCol(idCol, hasID)
	ipIdx := addCol(ipCol, hasIP)
	vendorIdx := addCol(vendorCol, hasVendor)
	modelIdx := addCol(modelCol, hasModel)
	commentIdx := addCol(commentCol, hasComment)
	categoryIdx := addCol(categoryCol, hasCategory)
	xIdx := addCol(xCol, hasDeviceXY)
	yIdx := addCol(yCol, hasDeviceXY)

	query := "select " + strings.Join(sel, ", ") + " from " + quoteIdent(devTable)
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: read table %q: %w", devTable, err)
	}
	devices := []Device{}
	nameToIdx := map[string]int{}
	idToName := map[string]string{}
	var scanErr error
	for rows.Next() {
		targets := make([]any, len(sel))
		var name sql.NullString
		targets[nameIdx] = &name
		var idV, ipV, vendorV, modelV, commentV, categoryV sql.NullString
		var xV, yV sql.NullFloat64
		assign := func(idx int, target any) {
			if idx >= 0 {
				targets[idx] = target
			}
		}
		assign(idIdx, &idV)
		assign(ipIdx, &ipV)
		assign(vendorIdx, &vendorV)
		assign(modelIdx, &modelV)
		assign(commentIdx, &commentV)
		assign(categoryIdx, &categoryV)
		assign(xIdx, &xV)
		assign(yIdx, &yV)
		if err := rows.Scan(targets...); err != nil {
			scanErr = fmt.Errorf("dudeimport: scan table %q: %w", devTable, err)
			break
		}
		d := Device{Name: strings.TrimSpace(name.String)}
		if d.Name == "" {
			continue
		}
		if hasIP {
			d.IP = strings.TrimSpace(ipV.String)
		}
		if hasVendor {
			d.Vendor = strings.TrimSpace(vendorV.String)
		}
		if hasModel {
			d.Model = strings.TrimSpace(modelV.String)
		}
		if hasComment {
			d.Comment = strings.TrimSpace(commentV.String)
		}
		if hasCategory {
			d.Category = strings.TrimSpace(categoryV.String)
		}
		if hasDeviceXY && xV.Valid && yV.Valid {
			d.X, d.Y = xV.Float64, yV.Float64
		}
		if hasID && idV.Valid {
			idToName[strings.TrimSpace(idV.String)] = d.Name
		}
		if _, dup := nameToIdx[d.Name]; !dup {
			nameToIdx[d.Name] = len(devices)
			devices = append(devices, d)
		}
	}
	_ = rows.Close()
	if scanErr != nil {
		return nil, scanErr
	}

	// Positions from a separate drawing/position table fill (or override)
	// placements; when the device row itself already carries x/y the position
	// table still wins for rows that resolve and are not the unset (0,0)
	// placeholder.
	if err := applyPositionTable(ctx, db, tables, devices, nameToIdx, idToName); err != nil {
		return nil, err
	}

	linkRes, err := extractRelationalLinks(ctx, db, tables, nameToIdx, idToName)
	if err != nil {
		return nil, err
	}
	maps, err := extractRelationalMaps(ctx, db, tables)
	if err != nil {
		return nil, err
	}
	return &Inventory{
		Format:        FormatRelational,
		Devices:       devices,
		Links:         linkRes.Links,
		Maps:          maps,
		LinkObjects:   linkRes.Objects,
		LinkDropCount: linkRes.DropCount,
		LinkDrops:     linkRes.Drops,
	}, nil
}

// applyPositionTable reads x/y from the first table that looks like a
// placement table (has x and y plus a device reference column). Missing or
// unresolvable rows are skipped; the grid layout covers the gaps.
func applyPositionTable(ctx context.Context, db *sql.DB, tables []string, devices []Device,
	nameToIdx map[string]int, idToName map[string]string) error {
	posTable, ok := findTable(tables, positionTableCandidates...)
	if !ok {
		return nil
	}
	cols, err := tableColumns(ctx, db, posTable)
	if err != nil {
		return err
	}
	xCol, okX := findColumn(cols, xColumnCandidates...)
	if !okX {
		return nil
	}
	yCol, okY := findColumn(cols, yColumnCandidates...)
	if !okY {
		return nil
	}
	refCol, okRef := findColumn(cols, refColumnCandidates...)
	if !okRef {
		return nil
	}

	query := "select " + quoteIdent(refCol) + ", " + quoteIdent(xCol) + ", " + quoteIdent(yCol) +
		" from " + quoteIdent(posTable)
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return fmt.Errorf("dudeimport: read table %q: %w", posTable, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var ref sql.NullString
		var x, y sql.NullFloat64
		if err := rows.Scan(&ref, &x, &y); err != nil {
			return fmt.Errorf("dudeimport: scan table %q: %w", posTable, err)
		}
		if !ref.Valid || !x.Valid || !y.Valid {
			continue
		}
		if x.Float64 == 0 && y.Float64 == 0 {
			continue // (0,0) is the "unset" placeholder
		}
		key := strings.TrimSpace(ref.String)
		idx, found := nameToIdx[key]
		if !found {
			if name, ok := idToName[key]; ok {
				idx, found = nameToIdx[name]
			}
		}
		if !found {
			continue
		}
		devices[idx].X = x.Float64
		devices[idx].Y = y.Float64
	}
	return rows.Err()
}

// linkExtraction is what the relational path found: the links that resolve
// plus the accounting needed to explain a zero-link import.
type linkExtraction struct {
	Links     []Link
	Objects   int
	DropCount int
	Drops     []string
}

func (l *linkExtraction) drop(reason string) {
	l.DropCount++
	if len(l.Drops) < maxLinkDropSamples {
		l.Drops = append(l.Drops, reason)
	}
}

// extractRelationalLinks reads endpoint pairs (device id or name) and
// optional port names from the link table.
func extractRelationalLinks(ctx context.Context, db *sql.DB, tables []string,
	nameToIdx map[string]int, idToName map[string]string) (*linkExtraction, error) {
	out := &linkExtraction{}
	linkTable, ok := findTable(tables, linkTableCandidates...)
	if !ok {
		out.drop("no link table found (looked for: " + strings.Join(linkTableCandidates, ", ") + ")")
		return out, nil
	}
	cols, err := tableColumns(ctx, db, linkTable)
	if err != nil {
		return nil, err
	}
	aCol, okA := findColumn(cols, linkAColumnCandidates...)
	if !okA {
		out.drop(fmt.Sprintf("table %q has no A-side column (looked for: %s)",
			linkTable, strings.Join(linkAColumnCandidates, ", ")))
		return out, nil
	}
	bCol, okB := findColumn(cols, linkBColumnCandidates...)
	if !okB {
		out.drop(fmt.Sprintf("table %q has no B-side column (looked for: %s)",
			linkTable, strings.Join(linkBColumnCandidates, ", ")))
		return out, nil
	}
	portACol, hasPortA := findColumn(cols, portAColumnCandidates...)
	portBCol, hasPortB := findColumn(cols, portBColumnCandidates...)

	sel := []string{quoteIdent(aCol), quoteIdent(bCol)}
	if hasPortA {
		sel = append(sel, quoteIdent(portACol))
	}
	if hasPortB {
		sel = append(sel, quoteIdent(portBCol))
	}
	query := "select " + strings.Join(sel, ", ") + " from " + quoteIdent(linkTable)
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: read table %q: %w", linkTable, err)
	}
	defer func() { _ = rows.Close() }()

	resolve := func(raw string) (string, bool) {
		key := strings.TrimSpace(raw)
		if key == "" {
			return "", false
		}
		// nameToIdx is keyed by device name, idToName maps source ids.
		if _, ok := nameToIdx[key]; ok {
			return key, true
		}
		if name, ok := idToName[key]; ok {
			return name, true
		}
		return "", false
	}

	for rows.Next() {
		out.Objects++
		var a, b sql.NullString
		var portA, portB sql.NullString
		targets := []any{&a, &b}
		if hasPortA {
			targets = append(targets, &portA)
		}
		if hasPortB {
			targets = append(targets, &portB)
		}
		if err := rows.Scan(targets...); err != nil {
			return nil, fmt.Errorf("dudeimport: scan table %q: %w", linkTable, err)
		}
		if !a.Valid || !b.Valid {
			out.drop("link row with an empty endpoint")
			continue
		}
		nameA, okA := resolve(a.String)
		if !okA {
			out.drop(fmt.Sprintf("endpoint %q is not an extracted device", strings.TrimSpace(a.String)))
			continue
		}
		nameB, okB := resolve(b.String)
		if !okB {
			out.drop(fmt.Sprintf("endpoint %q is not an extracted device", strings.TrimSpace(b.String)))
			continue
		}
		if nameA == nameB {
			out.drop("link with the same device on both sides")
			continue
		}
		out.Links = append(out.Links, Link{
			A:     nameA,
			B:     nameB,
			PortA: strings.TrimSpace(portA.String),
			PortB: strings.TrimSpace(portB.String),
		})
	}
	return out, rows.Err()
}

// extractRelationalMaps reads map canvas names when a map-like table with a
// name column (and no x/y) exists.
func extractRelationalMaps(ctx context.Context, db *sql.DB, tables []string) ([]Map, error) {
	for _, cand := range mapTableCandidates {
		var table string
		found := false
		for _, t := range tables {
			if normalizeName(t) == cand {
				table, found = t, true
				break
			}
		}
		if !found {
			continue
		}
		cols, err := tableColumns(ctx, db, table)
		if err != nil {
			return nil, err
		}
		xOK := hasColumn(cols, xColumnCandidates)
		yOK := hasColumn(cols, yColumnCandidates)
		if xOK && yOK {
			continue // this is a placement table, not a canvas list
		}
		nameCol, ok := findColumn(cols, nameColumnCandidates...)
		if !ok {
			continue
		}
		rows, err := db.QueryContext(ctx, "select "+quoteIdent(nameCol)+" from "+quoteIdent(table))
		if err != nil {
			return nil, fmt.Errorf("dudeimport: read table %q: %w", table, err)
		}
		out := []Map{}
		for rows.Next() {
			var name sql.NullString
			if err := rows.Scan(&name); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("dudeimport: scan table %q: %w", table, err)
			}
			if name.Valid && strings.TrimSpace(name.String) != "" {
				out = append(out, Map{Name: strings.TrimSpace(name.String)})
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
		return out, nil
	}
	return nil, nil
}

func hasColumn(cols []string, candidates []string) bool {
	_, ok := findColumn(cols, candidates...)
	return ok
}

// finalizeInventory trims and deduplicates the extracted data: devices by
// exact name (first wins), links by unordered endpoint pair with endpoints
// that must resolve to known devices and differ from each other, maps by
// name. Everything is sorted so repeated runs over the same file produce the
// same import order.
func finalizeInventory(inv *Inventory) {
	seenDev := make(map[string]bool, len(inv.Devices))
	devices := make([]Device, 0, len(inv.Devices))
	for _, d := range inv.Devices {
		d.Name = strings.TrimSpace(d.Name)
		d.IP = strings.TrimSpace(d.IP)
		if d.Name == "" || seenDev[d.Name] {
			continue
		}
		seenDev[d.Name] = true
		devices = append(devices, d)
	}
	sort.Slice(devices, func(i, j int) bool { return devices[i].Name < devices[j].Name })

	seenNet := make(map[string]bool, len(inv.Networks))
	networks := make([]Network, 0, len(inv.Networks))
	for _, n := range inv.Networks {
		n.Name = strings.TrimSpace(n.Name)
		key := n.MapName + "\x00" + n.Name
		if n.Name == "" || seenNet[key] {
			continue
		}
		seenNet[key] = true
		networks = append(networks, n)
	}
	sort.Slice(networks, func(i, j int) bool {
		if networks[i].MapName != networks[j].MapName {
			return networks[i].MapName < networks[j].MapName
		}
		return networks[i].Name < networks[j].Name
	})
	netNames := make(map[string]bool, len(networks))
	for _, n := range networks {
		netNames[n.Name] = true
	}

	seenMap := make(map[string]bool, len(inv.Maps))
	maps := make([]Map, 0, len(inv.Maps))
	for _, m := range inv.Maps {
		m.Name = strings.TrimSpace(m.Name)
		m.ParentName = strings.TrimSpace(m.ParentName)
		if m.ParentName == m.Name {
			m.ParentName = ""
		}
		if m.Name == "" || seenMap[m.Name] {
			continue
		}
		seenMap[m.Name] = true
		maps = append(maps, m)
	}
	// Count children per map so root overview maps sort first (opening the root
	// map immediately after import instead of an arbitrary alphabetical child).
	childCount := make(map[string]int, len(maps))
	for _, m := range maps {
		if m.ParentName != "" && seenMap[m.ParentName] {
			childCount[m.ParentName]++
		}
	}
	sort.Slice(maps, func(i, j int) bool {
		iRoot := maps[i].ParentName == ""
		jRoot := maps[j].ParentName == ""
		if iRoot != jRoot {
			return iRoot
		}
		if childCount[maps[i].Name] != childCount[maps[j].Name] {
			return childCount[maps[i].Name] > childCount[maps[j].Name]
		}
		return maps[i].Name < maps[j].Name
	})

	seenPortal := make(map[string]bool, len(inv.Portals))
	portals := make([]Portal, 0, len(inv.Portals))
	portalTargets := make(map[string]bool, len(inv.Portals))
	for _, p := range inv.Portals {
		p.MapName = strings.TrimSpace(p.MapName)
		p.TargetMap = strings.TrimSpace(p.TargetMap)
		if p.MapName == "" || p.TargetMap == "" || p.MapName == p.TargetMap {
			continue
		}
		if !seenMap[p.MapName] || !seenMap[p.TargetMap] {
			continue
		}
		key := p.MapName + "\x00" + p.TargetMap
		if seenPortal[key] {
			continue
		}
		seenPortal[key] = true
		portalTargets[p.TargetMap] = true
		portals = append(portals, p)
	}
	sort.Slice(portals, func(i, j int) bool {
		if portals[i].MapName != portals[j].MapName {
			return portals[i].MapName < portals[j].MapName
		}
		return portals[i].TargetMap < portals[j].TargetMap
	})

	seenLink := make(map[string]bool, len(inv.Links))
	links := make([]Link, 0, len(inv.Links))
	for _, l := range inv.Links {
		l.A, l.B = strings.TrimSpace(l.A), strings.TrimSpace(l.B)
		l.PortA, l.PortB = strings.TrimSpace(l.PortA), strings.TrimSpace(l.PortB)
		if l.A == "" || l.B == "" || (l.A == l.B && l.SourceIsNetwork == l.TargetIsNetwork && l.SourceIsPortal == l.TargetIsPortal) {
			inv.dropLink("link with an empty or repeated endpoint")
			continue
		}
		okA := (l.SourceIsPortal && portalTargets[l.A]) || (l.SourceIsNetwork && netNames[l.A]) || (!l.SourceIsPortal && !l.SourceIsNetwork && seenDev[l.A])
		if !okA {
			inv.dropLink(fmt.Sprintf("endpoint %q is not an extracted device", l.A))
			continue // endpoint is not an extracted device, network, or portal
		}
		okB := (l.TargetIsPortal && portalTargets[l.B]) || (l.TargetIsNetwork && netNames[l.B]) || (!l.TargetIsPortal && !l.TargetIsNetwork && seenDev[l.B])
		if !okB {
			inv.dropLink(fmt.Sprintf("endpoint %q is not an extracted device", l.B))
			continue
		}
		ea := l.A + "\x00" + l.PortA
		eb := l.B + "\x00" + l.PortB
		if l.SourceIsNetwork {
			ea = "net:" + ea
		} else if l.SourceIsPortal {
			ea = "portal:" + ea
		}
		if l.TargetIsNetwork {
			eb = "net:" + eb
		} else if l.TargetIsPortal {
			eb = "portal:" + eb
		}
		if ea > eb {
			ea, eb = eb, ea
		}
		mapKey := ""
		if len(inv.Maps) > 1 {
			mapKey = l.MapName
		}
		key := mapKey + "\x02" + ea + "\x01" + eb + "\x03" + l.LocalIface
		if seenLink[key] {
			continue
		}
		seenLink[key] = true
		links = append(links, l)
	}
	sort.Slice(links, func(i, j int) bool {
		if links[i].MapName != links[j].MapName {
			return links[i].MapName < links[j].MapName
		}
		if links[i].A != links[j].A {
			return links[i].A < links[j].A
		}
		if links[i].B != links[j].B {
			return links[i].B < links[j].B
		}
		return links[i].PortA+links[i].PortB+links[i].LocalIface < links[j].PortA+links[j].PortB+links[j].LocalIface
	})

	seenMon := make(map[string]bool, len(inv.Monitors))
	monitors := make([]ServiceMonitor, 0, len(inv.Monitors))
	for _, m := range inv.Monitors {
		m.Device = strings.TrimSpace(m.Device)
		m.Name = strings.TrimSpace(m.Name)
		if m.Device == "" || m.Name == "" || !seenDev[m.Device] {
			continue
		}
		key := m.Device + "\x00" + strings.ToLower(m.Name)
		if seenMon[key] {
			continue
		}
		seenMon[key] = true
		monitors = append(monitors, m)
	}
	sort.Slice(monitors, func(i, j int) bool {
		if monitors[i].Device != monitors[j].Device {
			return monitors[i].Device < monitors[j].Device
		}
		return monitors[i].Name < monitors[j].Name
	})

	inv.Devices = devices
	inv.Networks = networks
	inv.Portals = portals
	inv.Links = links
	inv.Monitors = monitors
	inv.Maps = maps
}

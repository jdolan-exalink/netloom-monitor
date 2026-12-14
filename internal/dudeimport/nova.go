package dudeimport

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Nova Message (nv::message) TLV decoding for the blobs stored in the objs
// table of a real dude.db. The format facts are documented in doc.go; this is
// an original implementation, tolerant of truncation: a blob that stops making
// sense mid-way yields the fields decoded so far instead of an error, because
// the fields this importer needs (name last, classification tags first) are
// usually reached even in partially understood blobs.

// novaMagic prefixes every Nova Message blob.
var novaMagic = []byte{0x4d, 0x32, 0x01, 0x00, 0xff, 0x88, 0x01, 0x00}

// Marker bytes of a field header.
const (
	novaMarkerStd     = 0x10 // value width comes from the type code
	novaMarkerCompact = 0x11 // value is always one byte
	novaMarkerAlt     = 0xfe // alternate standard; section separator and name
)

// Type codes and their payload widths.
const (
	tcBoolFalse = 0x00 // 0 bytes
	tcBoolTrue  = 0x01 // 0 bytes, NOT 1
	tcU32       = 0x08 // 4 bytes LE
	tcU8        = 0x09 // 1 byte
	tcU64       = 0x10 // 8 bytes LE
	tcBytes16   = 0x18 // fixed 16 bytes
	tcBytes4    = 0x20 // fixed 4 bytes
	tcStr       = 0x21 // u8 length + bytes
	tcBytes     = 0x31 // u8 length + bytes
	tcU32Array  = 0x88 // u16 count + count*4 bytes
	tcCompound  = 0xa0 // u16 count + nested fields (or string array)
)

// Well-known tags used by this importer.
const (
	tagSelfID        = 0x0001
	tagName          = 0x0010
	tagDeviceIP      = 0x1f40
	tagDeviceDNSList = 0x1f41 // string array; must not be parsed as nested TLVs
	tagDevicePoll    = 0x1f43 // polling interval (seconds)
	tagDeviceMAC     = 0x1f44 // 6 raw MAC bytes
	tagDeviceUser    = 0x1f46 // credentials: value dropped, bytes consumed
	tagDevicePass    = 0x1f47
	tagDeviceROS     = 0x1f49 // RouterOS enabled
	tagDeviceAgent   = 0x1f4a // Dude agent flag
	tagDeviceSNMP    = 0x1f4b // SNMP enabled
	tagDeviceType    = 0x1f4c
	tagDeviceComment = 0x1f58 // Dude "CustomField1", used as a comment
	tagDeviceCustom2 = 0x1f59 // Dude "CustomField2"
	tagDeviceCustom3 = 0x1f5a // Dude "CustomField3"
	// Network/cloud objects (e.g. "Internet", "VPNs")
	tagNetworkSubnets = 0x2af8 // u32[] (ip, mask pairs)
	tagNetworkMapID   = 0x2af9
	tagNetworkNodeID  = 0x2afa
	// Service objects attached to a device
	tagServiceEnabled  = 0x2ee0
	tagServiceDeviceID = 0x2ee1
	tagServiceProbeID  = 0x2ee3
	tagServiceInterval = 0x2ef0
	// Probe definitions (ping, http, ssh, dns, printer, cpu, memory...)
	tagProbePort = 0x36c4
	// Map nodes
	tagNodeMapID    = 0x5dc0
	tagNodeDeviceID = 0x5dc4
	tagNodeX        = 0x5dc5
	tagNodeY        = 0x5dc6
	// A link-info box (the label The Dude draws on the canvas for a link)
	// carries the two canvas nodes it joins instead of a device id.
	tagNodeEndpoint1 = 0x5ddb
	tagNodeEndpoint2 = 0x5ddc
	// Links & Link types
	tagLinkDeviceA   = 0x55f1
	tagLinkMapID     = 0x55f4
	tagLinkSideB     = 0x55f5
	tagLinkTypeID    = 0x55f6
	tagLinkMonitorTx = 0x55f8 // tx monitor: names the local interface
	tagLinkTypeStyle = 0x59d8 // 0=solid, 1=vlan/dashed, 2=p2p, 3=wireless/dotted
	tagLinkTypeWidth = 0x59d9 // pixel thickness hint
	tagLinkTypeSpeed = 0x59db // capacity in bps (u64/u32)
)

// sentinelU32 is The Dude's "no reference" value.
const sentinelU32 = 0xffffffff

// Object classification ranges (inclusive).
const (
	deviceRangeLo, deviceRangeHi             = 0x1f40, 0x1f5a
	deviceTypeRangeLo, deviceTypeRangeHi     = 0x2710, 0x271f
	networkRangeLo, networkRangeHi           = 0x2af8, 0x2afa
	serviceRangeLo, serviceRangeHi           = 0x2ee0, 0x2ef4
	probeRangeLo, probeRangeHi               = 0x36c0, 0x36df
	linkRangeLo, linkRangeHi                 = 0x55f0, 0x55f9
	linkTypeRangeLo, linkTypeRangeHi         = 0x59d8, 0x59df
	nodeRangeLo, nodeRangeHi                 = 0x5dc0, 0x5ddf
	canvasRangeLo, canvasRangeHi             = 0x61a8, 0x61fa
	monitorRangeLo, monitorRangeHi           = 0xbf68, 0xbf71 // traffic monitors
	snmpRangeLo, snmpRangeHi                 = 0x3c68, 0x3c72 // secrets: dropped
	notificationRangeLo, notificationRangeHi = 0x3e80, 0x3e9b // may hold tokens
)

type novaKind uint8

const (
	nvBool novaKind = iota
	nvU8
	nvU64
	nvStr
	nvBytes
	nvU32Slice
	nvStrSlice
	nvCompound // consumed, nested content not retained
	nvRedacted // credential-ish tag: bytes consumed, value dropped
)

type novaValue struct {
	kind novaKind
	b    bool
	u    uint64
	s    string
	raw  []byte
	u32s []uint32
	strs []string
}

type novaField struct {
	tag uint16
	val novaValue
}

// novaClass is the object type identified from the field tags.
type novaClass uint8

const (
	classOther novaClass = iota
	classDevice
	classDeviceType
	classNetwork
	classService
	classProbe
	classNode
	classLink
	classLinkType
	classCanvas
	classMonitor
)

// The Dude names its traffic monitors "<interface> (<id>) @ <device> tx|rx".
// The id is optional (some builds omit it), so both shapes are accepted.
var (
	monitorNameWithID = regexp.MustCompile(`^(.+?) \((\d+)\) @ (.+?) (tx|rx)$`)
	monitorNamePlain  = regexp.MustCompile(`^(.+?) @ (.+?) (tx|rx)$`)
)

// isSensitiveTag reports whether a tag carries credentials or tokens; those
// values are dropped during decode and can never reach results or logs.
func isSensitiveTag(tag uint16) bool {
	switch tag {
	case tagDeviceUser, tagDevicePass:
		return true
	}
	return (tag >= snmpRangeLo && tag <= snmpRangeHi) ||
		(tag >= notificationRangeLo && tag <= notificationRangeHi)
}

type novaCursor struct {
	buf []byte
	pos int
}

func (c *novaCursor) left() int { return len(c.buf) - c.pos }

func (c *novaCursor) u8() (uint64, error) {
	if c.left() < 1 {
		return 0, errNovaTruncated
	}
	v := uint64(c.buf[c.pos])
	c.pos++
	return v, nil
}

func (c *novaCursor) u16() (uint64, error) {
	if c.left() < 2 {
		return 0, errNovaTruncated
	}
	v := uint64(c.buf[c.pos]) | uint64(c.buf[c.pos+1])<<8
	c.pos += 2
	return v, nil
}

func (c *novaCursor) u32() (uint64, error) {
	if c.left() < 4 {
		return 0, errNovaTruncated
	}
	b := c.buf[c.pos:]
	v := uint64(b[0]) | uint64(b[1])<<8 | uint64(b[2])<<16 | uint64(b[3])<<24
	c.pos += 4
	return v, nil
}

func (c *novaCursor) u64() (uint64, error) {
	lo, err := c.u32()
	if err != nil {
		return 0, err
	}
	hi, err := c.u32()
	if err != nil {
		return 0, err
	}
	return lo | hi<<32, nil
}

func (c *novaCursor) bytes(n int) ([]byte, error) {
	if c.left() < n {
		return nil, errNovaTruncated
	}
	out := c.buf[c.pos : c.pos+n]
	c.pos += n
	return out, nil
}

var errNovaTruncated = errors.New("nova message truncated")

// decodeNova parses a blob into fields. It returns an error only when the
// magic is wrong or not a single field could be read; anything else is a
// best-effort partial decode.
func decodeNova(blob []byte) ([]novaField, error) {
	if len(blob) < len(novaMagic)+4 {
		return nil, fmt.Errorf("nova message too short (%d bytes)", len(blob))
	}
	for i, b := range novaMagic {
		if blob[i] != b {
			return nil, errors.New("nova message magic mismatch")
		}
	}
	cur := &novaCursor{buf: blob, pos: len(novaMagic)}
	if _, err := cur.u32(); err != nil { // section-1 field count, parsed past it
		return nil, err
	}

	fields := []novaField{}
	for cur.left() >= 4 {
		tag, err := cur.u16()
		if err != nil {
			break
		}
		marker, err := cur.u8()
		if err != nil {
			break
		}
		tcode, err := cur.u8()
		if err != nil {
			break
		}
		if marker != novaMarkerStd && marker != novaMarkerCompact && marker != novaMarkerAlt {
			break // not a field header anymore
		}
		v, err := readNovaValue(cur, marker, uint8(tcode), uint16(tag))
		if err != nil {
			break // unknown type code or truncated: keep what we have
		}
		if isSensitiveTag(uint16(tag)) {
			// Bytes already consumed above; drop the value on purpose.
			fields = append(fields, novaField{tag: uint16(tag), val: novaValue{kind: nvRedacted}})
			continue
		}
		fields = append(fields, novaField{tag: uint16(tag), val: v})
	}
	if len(fields) == 0 {
		return nil, errors.New("nova message has no decodable fields")
	}
	return fields, nil
}

func readNovaValue(cur *novaCursor, marker uint64, tcode uint8, tag uint16) (novaValue, error) {
	if marker == novaMarkerCompact {
		v, err := cur.u8()
		return novaValue{kind: nvU8, u: v}, err
	}
	switch tcode {
	case tcBoolFalse:
		return novaValue{kind: nvBool, b: false}, nil
	case tcBoolTrue:
		return novaValue{kind: nvBool, b: true}, nil
	case tcU32:
		v, err := cur.u32()
		return novaValue{kind: nvU64, u: v}, err
	case tcU8:
		v, err := cur.u8()
		return novaValue{kind: nvU8, u: v}, err
	case tcU64:
		v, err := cur.u64()
		return novaValue{kind: nvU64, u: v}, err
	case tcBytes16:
		raw, err := cur.bytes(16)
		return novaValue{kind: nvBytes, raw: raw}, err
	case tcBytes4:
		raw, err := cur.bytes(4)
		return novaValue{kind: nvBytes, raw: raw}, err
	case tcStr:
		n, err := cur.u8()
		if err != nil {
			return novaValue{}, err
		}
		raw, err := cur.bytes(int(n))
		return novaValue{kind: nvStr, s: string(raw)}, err
	case tcBytes:
		n, err := cur.u8()
		if err != nil {
			return novaValue{}, err
		}
		raw, err := cur.bytes(int(n))
		return novaValue{kind: nvBytes, raw: raw}, err
	case tcU32Array:
		count, err := cur.u16()
		if err != nil {
			return novaValue{}, err
		}
		arr := make([]uint32, 0, count)
		for i := uint64(0); i < count; i++ {
			v, err := cur.u32()
			if err != nil {
				return novaValue{}, err
			}
			arr = append(arr, uint32(v))
		}
		return novaValue{kind: nvU32Slice, u32s: arr}, nil
	case tcCompound:
		return readNovaCompound(cur, tag)
	default:
		return novaValue{}, fmt.Errorf("unknown nova type code 0x%02x", tcode)
	}
}

// readNovaCompound consumes a compound payload. Tag 0x1F41 is a string array
// (u16 length prefixes); everything else is nested TLV fields. Both parses
// validate that a plausible field header (or the end of the blob) follows, and
// fall back to the other interpretation when it does not, so a misparse cannot
// silently swallow the trailing name field.
func readNovaCompound(cur *novaCursor, tag uint16) (novaValue, error) {
	start := cur.pos

	tryStringArray := func() ([]string, bool) {
		cur.pos = start
		count, err := cur.u16()
		if err != nil {
			return nil, false
		}
		out := make([]string, 0, count)
		for i := uint64(0); i < count; i++ {
			n, err := cur.u16()
			if err != nil {
				return nil, false
			}
			raw, err := cur.bytes(int(n))
			if err != nil {
				return nil, false
			}
			out = append(out, string(raw))
		}
		return out, novaHeaderFollows(cur)
	}

	tryNested := func() bool {
		cur.pos = start
		count, err := cur.u16()
		if err != nil {
			return false
		}
		for i := uint64(0); i < count; i++ {
			if cur.left() < 4 {
				return false
			}
			if _, err := cur.u16(); err != nil {
				return false
			}
			marker, err := cur.u8()
			if err != nil {
				return false
			}
			tcode, err := cur.u8()
			if err != nil {
				return false
			}
			if marker != novaMarkerStd && marker != novaMarkerCompact && marker != novaMarkerAlt {
				return false
			}
			if _, err := readNovaValue(cur, marker, uint8(tcode), 0); err != nil {
				return false
			}
		}
		return novaHeaderFollows(cur)
	}

	if tag == tagDeviceDNSList {
		if strs, ok := tryStringArray(); ok {
			return novaValue{kind: nvStrSlice, strs: strs}, nil
		}
	}
	if tryNested() {
		return novaValue{kind: nvCompound}, nil
	}
	if tag != tagDeviceDNSList {
		if strs, ok := tryStringArray(); ok {
			return novaValue{kind: nvStrSlice, strs: strs}, nil
		}
	}
	cur.pos = start
	return novaValue{}, errors.New("unparseable nova compound")
}

// novaHeaderFollows reports whether the cursor is at the end of the blob or at
// a plausible next field header.
func novaHeaderFollows(cur *novaCursor) bool {
	if cur.left() == 0 {
		return true
	}
	if cur.left() < 4 {
		return false
	}
	marker := cur.buf[cur.pos+2]
	return marker == novaMarkerStd || marker == novaMarkerCompact || marker == novaMarkerAlt
}

func classifyNova(fields []novaField) novaClass {
	for _, f := range fields {
		switch {
		case f.tag >= deviceRangeLo && f.tag <= deviceRangeHi:
			return classDevice
		case f.tag >= deviceTypeRangeLo && f.tag <= deviceTypeRangeHi:
			return classDeviceType
		case f.tag >= networkRangeLo && f.tag <= networkRangeHi:
			return classNetwork
		case f.tag >= serviceRangeLo && f.tag <= serviceRangeHi:
			return classService
		case f.tag >= probeRangeLo && f.tag <= probeRangeHi:
			return classProbe
		case f.tag >= nodeRangeLo && f.tag <= nodeRangeHi:
			return classNode
		case f.tag >= linkRangeLo && f.tag <= linkRangeHi:
			return classLink
		case f.tag >= linkTypeRangeLo && f.tag <= linkTypeRangeHi:
			return classLinkType
		case f.tag >= canvasRangeLo && f.tag <= canvasRangeHi:
			return classCanvas
		case f.tag >= monitorRangeLo && f.tag <= monitorRangeHi:
			return classMonitor
		}
	}
	return classOther
}

// Field accessors. Missing or wrongly typed fields yield the zero value plus
// false so callers can distinguish "absent" from "empty".

func novaStr(fields []novaField, tag uint16) (string, bool) {
	for _, f := range fields {
		if f.tag == tag && f.val.kind == nvStr {
			return f.val.s, true
		}
	}
	return "", false
}

func novaUint(fields []novaField, tag uint16) (uint64, bool) {
	for _, f := range fields {
		if f.tag != tag {
			continue
		}
		switch f.val.kind {
		case nvU8, nvU64:
			return f.val.u, true
		}
	}
	return 0, false
}

// novaIPv4 returns the first usable address of an IPv4 array field. The
// sentinel 0xFFFFFFFF and an empty array mean "no address" (DNS-mode device).
func novaIPv4(fields []novaField, tag uint16) string {
	for _, f := range fields {
		if f.tag != tag || f.val.kind != nvU32Slice {
			continue
		}
		for _, v := range f.val.u32s {
			if v == 0xffffffff {
				continue
			}
			return fmt.Sprintf("%d.%d.%d.%d", byte(v), byte(v>>8), byte(v>>16), byte(v>>24))
		}
		return ""
	}
	return ""
}

func novaBool(fields []novaField, tag uint16) (bool, bool) {
	for _, f := range fields {
		if f.tag == tag && f.val.kind == nvBool {
			return f.val.b, true
		}
	}
	return false, false
}

func novaBytes(fields []novaField, tag uint16) ([]byte, bool) {
	for _, f := range fields {
		if f.tag == tag && f.val.kind == nvBytes {
			return f.val.raw, true
		}
	}
	return nil, false
}

func novaStrSlice(fields []novaField, tag uint16) ([]string, bool) {
	for _, f := range fields {
		if f.tag == tag && f.val.kind == nvStrSlice {
			return f.val.strs, true
		}
	}
	return nil, false
}

func novaMAC(fields []novaField, tag uint16) string {
	raw, ok := novaBytes(fields, tag)
	if !ok || len(raw) != 6 {
		return ""
	}
	allZero := true
	for _, b := range raw {
		if b != 0 {
			allZero = false
			break
		}
	}
	if allZero {
		return ""
	}
	return fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x", raw[0], raw[1], raw[2], raw[3], raw[4], raw[5])
}

func novaSubnet(fields []novaField, tag uint16) string {
	for _, f := range fields {
		if f.tag != tag || f.val.kind != nvU32Slice || len(f.val.u32s) < 2 {
			continue
		}
		ip, mask := f.val.u32s[0], f.val.u32s[1]
		if ip == 0 && mask == 0 {
			return "0.0.0.0/0"
		}
		ones := 0
		for b := 0; b < 32; b++ {
			if (mask>>b)&1 == 1 {
				ones++
			}
		}
		return fmt.Sprintf("%d.%d.%d.%d/%d", byte(ip), byte(ip>>8), byte(ip>>16), byte(ip>>24), ones)
	}
	return ""
}

type novaNode struct {
	mapID    uint32
	deviceID uint32
	x, y     float64
	// endpoint1/endpoint2 are set on link-info boxes: the two canvas nodes
	// the link joins (device nodes or network nodes).
	endpoint1, endpoint2 uint32
	hasEndpoint          bool
}

type novaLink struct {
	deviceA   uint32
	hasA      bool
	mapID     uint32
	sideB     uint32
	hasB      bool
	typeID    uint32
	monitorTx uint32
}

type novaLinkType struct {
	name      string
	style     uint64
	thickness int
	speedBps  int64
}

type novaNetwork struct {
	name   string
	subnet string
	mapID  uint32
	nodeID uint32
}

type novaService struct {
	deviceID uint32
	probeID  uint32
	enabled  bool
	interval int
}

type novaProbe struct {
	name string
	port int
}

func mapDudeProbe(probeName string, probePort int) (kind string, port int, metric string) {
	lower := strings.ToLower(strings.TrimSpace(probeName))
	switch {
	case lower == "ping" || strings.Contains(lower, "icmp"):
		return "icmp", 0, ""
	case lower == "http" || strings.HasPrefix(lower, "http "):
		if probePort <= 0 {
			probePort = 80
		}
		return "http", probePort, ""
	case lower == "https" || strings.HasPrefix(lower, "https "):
		if probePort <= 0 {
			probePort = 443
		}
		return "http", probePort, ""
	case lower == "dns":
		if probePort <= 0 {
			probePort = 53
		}
		return "dns", probePort, ""
	case lower == "ssh":
		if probePort <= 0 {
			probePort = 22
		}
		return "tcp", probePort, ""
	case lower == "telnet":
		if probePort <= 0 {
			probePort = 23
		}
		return "tcp", probePort, ""
	case lower == "ftp":
		if probePort <= 0 {
			probePort = 21
		}
		return "tcp", probePort, ""
	case lower == "smtp":
		if probePort <= 0 {
			probePort = 25
		}
		return "tcp", probePort, ""
	case strings.Contains(lower, "printer") || strings.Contains(lower, "jetdirect"):
		if probePort <= 0 {
			probePort = 9100
		}
		return "tcp", probePort, ""
	case strings.Contains(lower, "netbios") || strings.Contains(lower, "smb"):
		if probePort <= 0 {
			probePort = 445
		}
		return "tcp", probePort, ""
	case strings.Contains(lower, "routeros") || strings.Contains(lower, "winbox"):
		if probePort <= 0 {
			probePort = 8291
		}
		return "tcp", probePort, ""
	case lower == "cpu" || strings.Contains(lower, "cpu"):
		return "snmp", 161, "cpu_percent"
	case lower == "memory" || strings.Contains(lower, "mem"):
		return "snmp", 161, "mem_percent"
	case lower == "disk" || strings.Contains(lower, "storage"):
		return "snmp", 161, "disk_percent"
	default:
		if probePort > 0 {
			return "tcp", probePort, ""
		}
		return "tcp", 0, ""
	}
}

func linkTypeStyleName(style uint64, name string) (mediaType, lineStyle string) {
	lower := strings.ToLower(name)
	switch {
	case style == 3 || strings.Contains(lower, "wireless") || strings.Contains(lower, "wifi") || strings.Contains(lower, "radio"):
		return "wireless", "dotted"
	case style == 1 || strings.Contains(lower, "vlan"):
		return "vlan", "dashed"
	case style == 2 || strings.Contains(lower, "point to point") || strings.Contains(lower, "vpn"):
		return "p2p", "dashed"
	case strings.Contains(lower, "10g") || strings.Contains(lower, "fiber") || strings.Contains(lower, "sfp"):
		return "fiber", "solid"
	default:
		return "ethernet", "solid"
	}
}

// extractNova reads devices, device types (categories), networks (clouds),
// placements, links, link types, services/probes and canvases from the objs
// table of a real dude.db. Rows are processed in id order so first-wins
// choices are stable across runs.
func extractNova(ctx context.Context, db *sql.DB) (*Inventory, error) {
	rows, err := db.QueryContext(ctx, `select id, obj from objs order by id`)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: read objs table: %w", err)
	}
	defer func() { _ = rows.Close() }()

	type devRec struct {
		name         string
		ip           string
		hostname     string
		mac          string
		comment      string
		typeID       uint32
		hasType      bool
		snmp         bool
		routerOS     bool
		agent        bool
		pollInterval int
	}
	devices := map[uint32]*devRec{}
	order := []uint32{}
	typeNames := map[uint32]string{}
	networks := map[uint32]*novaNetwork{}
	networkOrder := []uint32{}
	services := []novaService{}
	probes := map[uint32]novaProbe{}
	linkTypes := map[uint32]novaLinkType{}
	nodesByID := map[uint32]novaNode{}
	nodesByDev := map[uint32][]novaNode{}
	links := []novaLink{}
	canvasNames := map[uint32]string{}
	canvasOrder := []uint32{}
	linkObjects := 0
	drops := &linkExtraction{}

	// monitorRec is one traffic monitor: enough to rebuild the interface it
	// measures and to bind the link that owns it.
	type monitorRec struct {
		iface  string
		device string
		dir    string
		dudeID int
	}
	monitors := map[uint32]monitorRec{}

	for rows.Next() {
		var id int64
		var blob []byte
		if err := rows.Scan(&id, &blob); err != nil {
			return nil, fmt.Errorf("dudeimport: scan objs row: %w", err)
		}
		fields, err := decodeNova(blob)
		if err != nil {
			continue // undecodable blob: skip, never fail the whole import
		}
		// References between objects point at objs.id, so the row id is the
		// canonical object key (the embedded self-id matches it in practice).
		objID := uint32(id)
		switch classifyNova(fields) {
		case classDevice:
			name, _ := novaStr(fields, tagName)
			name = strings.TrimSpace(name)
			if name == "" {
				continue // a device without a name cannot be imported
			}
			if _, dup := devices[objID]; dup {
				continue
			}
			comments := []string{}
			for _, ct := range []uint16{tagDeviceComment, tagDeviceCustom2, tagDeviceCustom3} {
				if v := strings.TrimSpace(mustStr(fields, ct)); v != "" {
					comments = append(comments, v)
				}
			}
			hostname := ""
			if dns, ok := novaStrSlice(fields, tagDeviceDNSList); ok {
				for _, h := range dns {
					if h = strings.TrimSpace(h); h != "" {
						hostname = h
						break
					}
				}
			}
			ros, _ := novaBool(fields, tagDeviceROS)
			ag, _ := novaBool(fields, tagDeviceAgent)
			snmpOn, _ := novaBool(fields, tagDeviceSNMP)
			pollInt, _ := novaUint(fields, tagDevicePoll)
			pollSec := int(int32(pollInt))
			if pollSec < 10 || pollSec > 86400 {
				pollSec = 0
			}
			rec := &devRec{
				name:         name,
				ip:           novaIPv4(fields, tagDeviceIP),
				hostname:     hostname,
				mac:          novaMAC(fields, tagDeviceMAC),
				comment:      strings.Join(comments, " · "),
				snmp:         snmpOn,
				routerOS:     ros,
				agent:        ag,
				pollInterval: pollSec,
			}
			if tid, ok := novaUint(fields, tagDeviceType); ok && tid != 0xffffffff {
				rec.typeID, rec.hasType = uint32(tid), true
			}
			devices[objID] = rec
			order = append(order, objID)
		case classDeviceType:
			if name, ok := novaStr(fields, tagName); ok {
				if n := strings.TrimSpace(name); n != "" {
					typeNames[objID] = n
				}
			}
		case classNetwork:
			name, _ := novaStr(fields, tagName)
			name = strings.TrimSpace(name)
			if name == "" {
				continue
			}
			mapID, _ := novaUint(fields, tagNetworkMapID)
			nodeID, _ := novaUint(fields, tagNetworkNodeID)
			networks[objID] = &novaNetwork{
				name:   name,
				subnet: novaSubnet(fields, tagNetworkSubnets),
				mapID:  uint32(mapID),
				nodeID: uint32(nodeID),
			}
			networkOrder = append(networkOrder, objID)
		case classService:
			devID, okDev := novaUint(fields, tagServiceDeviceID)
			probeID, okProbe := novaUint(fields, tagServiceProbeID)
			if !okDev || !okProbe || devID == sentinelU32 || probeID == sentinelU32 {
				continue
			}
			enabled := true
			if en, ok := novaBool(fields, tagServiceEnabled); ok {
				enabled = en
			}
			interval, _ := novaUint(fields, tagServiceInterval)
			intSec := int(int32(interval))
			if intSec < 10 || intSec > 86400 {
				intSec = 0
			}
			services = append(services, novaService{
				deviceID: uint32(devID),
				probeID:  uint32(probeID),
				enabled:  enabled,
				interval: intSec,
			})
		case classProbe:
			name, _ := novaStr(fields, tagName)
			name = strings.TrimSpace(name)
			if name == "" {
				continue
			}
			port, _ := novaUint(fields, tagProbePort)
			portInt := int(int32(port))
			if portInt < 0 || portInt > 65535 {
				portInt = 0
			}
			probes[objID] = novaProbe{name: name, port: portInt}
		case classLinkType:
			name, _ := novaStr(fields, tagName)
			style, _ := novaUint(fields, tagLinkTypeStyle)
			width, _ := novaUint(fields, tagLinkTypeWidth)
			speed, _ := novaUint(fields, tagLinkTypeSpeed)
			wInt := int(int32(width))
			if wInt < 0 || wInt > 20 {
				wInt = 0
			}
			linkTypes[objID] = novaLinkType{
				name:      strings.TrimSpace(name),
				style:     style,
				thickness: wInt,
				speedBps:  int64(speed),
			}
		case classNode:
			x, _ := novaUint(fields, tagNodeX)
			y, _ := novaUint(fields, tagNodeY)
			mapID, _ := novaUint(fields, tagNodeMapID)
			node := novaNode{mapID: uint32(mapID), x: float64(int32(x)), y: float64(int32(y))}
			// Link-info boxes have no device of their own: they point at the
			// two nodes the link joins, which is where the endpoints live.
			if e1, ok := novaUint(fields, tagNodeEndpoint1); ok && e1 != sentinelU32 {
				node.endpoint1, node.hasEndpoint = uint32(e1), true
			}
			if e2, ok := novaUint(fields, tagNodeEndpoint2); ok && e2 != sentinelU32 {
				node.endpoint2, node.hasEndpoint = uint32(e2), true
			}
			devID, okDev := novaUint(fields, tagNodeDeviceID)
			if !okDev || devID == sentinelU32 {
				if !node.hasEndpoint {
					continue // decorative node (shape, note, image)
				}
				// Registered without a device: only the endpoints matter.
				if _, dup := nodesByID[objID]; !dup {
					nodesByID[objID] = node
				}
				continue
			}
			node.deviceID = uint32(devID)
			if _, dup := nodesByID[objID]; !dup {
				nodesByID[objID] = node
			}
			nodesByDev[uint32(devID)] = append(nodesByDev[uint32(devID)], node)
		case classLink:
			linkObjects++
			a, okA := novaUint(fields, tagLinkDeviceA)
			mapID, _ := novaUint(fields, tagLinkMapID)
			link := novaLink{
				deviceA: uint32(a),
				hasA:    okA && a != 0 && a != sentinelU32,
				mapID:   uint32(mapID),
			}
			// The B side is a link-info box node id (0x55F5) in current versions
			// (which carries both true canvas endpoints in 0x5DDB/0x5DDC) and a
			// plain device id in some others (0x55F4/0x55F5); both are stored
			// and resolved after all objects are known.
			if b, ok := novaUint(fields, tagLinkSideB); ok && b != sentinelU32 {
				link.sideB, link.hasB = uint32(b), true
			} else if b, ok := novaUint(fields, tagLinkMapID); ok && b != sentinelU32 {
				link.sideB, link.hasB = uint32(b), true
			}
			if !link.hasA && !link.hasB {
				drops.drop("link without endpoints (tags 0x55f1/0x55f5)")
				continue
			}
			if !link.hasB {
				drops.drop("link without a B-side id (tags 0x55f4/0x55f5)")
				continue
			}
			if tid, ok := novaUint(fields, tagLinkTypeID); ok && tid != sentinelU32 {
				link.typeID = uint32(tid)
			}
			if tx, ok := novaUint(fields, tagLinkMonitorTx); ok && tx != 0 {
				link.monitorTx = uint32(tx)
			}
			links = append(links, link)
		case classMonitor:
			raw, _ := novaStr(fields, tagName)
			raw = strings.TrimSpace(raw)
			if m := monitorNameWithID.FindStringSubmatch(raw); m != nil {
				id, _ := strconv.Atoi(m[2])
				monitors[objID] = monitorRec{
					iface: strings.TrimSpace(m[1]), dudeID: id,
					device: strings.TrimSpace(m[3]), dir: m[4],
				}
			} else if m := monitorNamePlain.FindStringSubmatch(raw); m != nil {
				monitors[objID] = monitorRec{
					iface:  strings.TrimSpace(m[1]),
					device: strings.TrimSpace(m[2]), dir: m[3],
				}
			}
		case classCanvas:
			if name, ok := novaStr(fields, tagName); ok {
				if n := strings.TrimSpace(name); n != "" {
					if _, dup := canvasNames[objID]; !dup {
						canvasNames[objID] = n
						canvasOrder = append(canvasOrder, objID)
					}
				}
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("dudeimport: read objs table: %w", err)
	}

	// Disambiguate duplicate device names across different Dude device IDs:
	// - If two Dude objects share the same name AND same IP, merge their
	//   canvas placements so the physical device appears on every map without
	//   violating unique IP constraints.
	// - If two Dude objects share the same name but have DIFFERENT IPs, keep
	//   both by appending " (<ip>)" (or map/sequence suffix) to the duplicate.
	mergedInto := map[uint32]uint32{}
	primaryByName := map[string]uint32{}
	usedDevNames := map[string]bool{}
	for _, id := range order {
		rec := devices[id]
		if prevID, exists := primaryByName[rec.name]; !exists {
			primaryByName[rec.name] = id
			usedDevNames[rec.name] = true
		} else {
			prev := devices[prevID]
			if prev.ip == rec.ip {
				// Same physical device duplicated in Dude: merge placements.
				nodesByDev[prevID] = append(nodesByDev[prevID], nodesByDev[id]...)
				mergedInto[id] = prevID
			} else {
				base := rec.name
				cand := ""
				if rec.ip != "" {
					c := fmt.Sprintf("%s (%s)", base, rec.ip)
					if !usedDevNames[c] {
						cand = c
					}
				}
				if cand == "" {
					if placed := nodesByDev[id]; len(placed) > 0 {
						if mn := canvasNames[placed[0].mapID]; mn != "" {
							c := fmt.Sprintf("%s (%s)", base, mn)
							if !usedDevNames[c] {
								cand = c
							}
						}
					}
				}
				if cand == "" {
					for seq := 2; ; seq++ {
						c := fmt.Sprintf("%s (#%d)", base, seq)
						if !usedDevNames[c] {
							cand = c
							break
						}
					}
				}
				rec.name = cand
				usedDevNames[cand] = true
				primaryByName[cand] = id
			}
		}
	}

	// Extract Submap Portal nodes (classNode whose tagNodeDeviceID points to a
	// canvas id) and infer the parent-child map hierarchy via BFS from the root.
	nodeIDs := make([]uint32, 0, len(nodesByID))
	for nid := range nodesByID {
		nodeIDs = append(nodeIDs, nid)
	}
	sort.Slice(nodeIDs, func(i, j int) bool { return nodeIDs[i] < nodeIDs[j] })

	outPortals := []Portal{}
	submapEdges := map[uint32][]uint32{}
	submapEdgeSeen := map[[2]uint32]bool{}
	for _, nid := range nodeIDs {
		node := nodesByID[nid]
		if node.deviceID == 0 || node.deviceID == sentinelU32 {
			continue
		}
		targetMapName, isCanvas := canvasNames[node.deviceID]
		if !isCanvas {
			continue
		}
		srcMapName := canvasNames[node.mapID]
		if srcMapName == "" || node.mapID == node.deviceID {
			continue
		}
		outPortals = append(outPortals, Portal{
			MapName:   srcMapName,
			TargetMap: targetMapName,
			X:         node.x,
			Y:         node.y,
		})
		edge := [2]uint32{node.mapID, node.deviceID}
		if !submapEdgeSeen[edge] {
			submapEdgeSeen[edge] = true
			submapEdges[node.mapID] = append(submapEdges[node.mapID], node.deviceID)
		}
	}

	parentMapID := map[uint32]uint32{}
	if len(submapEdges) > 0 && len(canvasOrder) > 1 {
		// Pick the root overview canvas: highest outgoing submap portal count
		// (tie-break: earliest canvas in objs.id order).
		rootID := canvasOrder[0]
		bestOut := -1
		for _, cid := range canvasOrder {
			deg := len(submapEdges[cid])
			if deg > bestOut {
				bestOut = deg
				rootID = cid
			}
		}
		visited := map[uint32]bool{rootID: true}
		queue := []uint32{rootID}
		for len(queue) > 0 {
			u := queue[0]
			queue = queue[1:]
			for _, v := range submapEdges[u] {
				if !visited[v] {
					visited[v] = true
					parentMapID[v] = u
					queue = append(queue, v)
				}
			}
		}
		// Any unvisited submap that has a back-portal pointing to a visited map
		// (e.g. a submap created without a forward icon on the overview canvas)
		// attaches cleanly under that target map.
		for _, cid := range canvasOrder {
			if visited[cid] {
				continue
			}
			for _, target := range submapEdges[cid] {
				if visited[target] {
					parentMapID[cid] = target
					visited[cid] = true
					break
				}
			}
		}
	}

	// Second pass: resolve ids (devices, networks/clouds, AND submap portals) to names.
	type endpointKind uint8
	const (
		epDevice endpointKind = iota
		epNetwork
		epPortal
	)
	type endpointRef struct {
		name string
		kind endpointKind
	}
	resolveID := func(id uint32) (endpointRef, bool) {
		if id == 0 || id == sentinelU32 {
			return endpointRef{}, false
		}
		if primary, ok := mergedInto[id]; ok {
			id = primary
		}
		if rec, ok := devices[id]; ok {
			return endpointRef{name: rec.name, kind: epDevice}, true
		}
		if netRec, ok := networks[id]; ok {
			return endpointRef{name: netRec.name, kind: epNetwork}, true
		}
		if cname, ok := canvasNames[id]; ok {
			return endpointRef{name: cname, kind: epPortal}, true
		}
		if node, ok := nodesByID[id]; ok {
			target := node.deviceID
			if primary, ok := mergedInto[target]; ok {
				target = primary
			}
			if rec, ok := devices[target]; ok {
				return endpointRef{name: rec.name, kind: epDevice}, true
			}
			if netRec, ok := networks[target]; ok {
				return endpointRef{name: netRec.name, kind: epNetwork}, true
			}
			if cname, ok := canvasNames[target]; ok {
				return endpointRef{name: cname, kind: epPortal}, true
			}
		}
		return endpointRef{}, false
	}
	// otherEndpoint resolves the B side when a link-info box only resolves one
	// side directly and pairs it with the link's deviceA.
	otherEndpoint := func(boxID uint32, refA endpointRef) (endpointRef, bool) {
		box, ok := nodesByID[boxID]
		if !ok || !box.hasEndpoint {
			return endpointRef{}, false
		}
		for _, endpoint := range []uint32{box.endpoint1, box.endpoint2} {
			if ref, ok := resolveID(endpoint); ok && ref != refA {
				return ref, true
			}
		}
		return endpointRef{}, false
	}

	out := make([]Device, 0, len(order))
	for _, id := range order {
		if _, merged := mergedInto[id]; merged {
			continue
		}
		rec := devices[id]
		d := Device{
			Name:         rec.name,
			IP:           rec.ip,
			Hostname:     rec.hostname,
			MAC:          rec.mac,
			Comment:      rec.comment,
			SNMPEnabled:  rec.snmp,
			RouterOS:     rec.routerOS,
			Agent:        rec.agent,
			PollInterval: rec.pollInterval,
		}
		if rec.hasType {
			d.Category = typeNames[rec.typeID]
		}
		if placed := nodesByDev[id]; len(placed) > 0 {
			d.X, d.Y = placed[0].x, placed[0].y
			seenMapPlace := map[string]bool{}
			for _, n := range placed {
				mn := canvasNames[n.mapID]
				if mn != "" && seenMapPlace[mn] {
					continue
				}
				if mn != "" {
					seenMapPlace[mn] = true
				}
				d.Placements = append(d.Placements, Placement{
					MapName: mn,
					X:       n.x,
					Y:       n.y,
				})
			}
		}
		out = append(out, d)
	}

	outNets := make([]Network, 0, len(networkOrder))
	for _, id := range networkOrder {
		nr := networks[id]
		n := Network{
			Name:    nr.name,
			Subnet:  nr.subnet,
			MapName: canvasNames[nr.mapID],
		}
		if node, ok := nodesByID[nr.nodeID]; ok {
			n.X, n.Y = node.x, node.y
			if n.MapName == "" {
				n.MapName = canvasNames[node.mapID]
			}
		} else if placed := nodesByDev[id]; len(placed) > 0 {
			n.X, n.Y = placed[0].x, placed[0].y
			if n.MapName == "" {
				n.MapName = canvasNames[placed[0].mapID]
			}
		}
		outNets = append(outNets, n)
	}

	// Track explicit link speeds per monitor so interfaces get exact speeds
	// from Dude's link type (0x59DB) when available.
	speedByMonitor := map[uint32]int64{}
	for _, l := range links {
		if l.monitorTx != 0 && l.typeID != 0 {
			if lt, ok := linkTypes[l.typeID]; ok && lt.speedBps > 0 {
				speedByMonitor[l.monitorTx] = lt.speedBps
			}
		}
	}

	// Interfaces reconstructed from the traffic monitors: one row per
	// (device, interface), using Dude link-type speed when known or inferring from name.
	type ifaceKey struct{ device, name string }
	ifacePos := map[ifaceKey]int{}
	monitorKey := map[uint32]ifaceKey{}
	var ifaces []Iface
	for monitorID, m := range monitors {
		if m.device == "" || m.iface == "" {
			continue
		}
		key := ifaceKey{device: m.device, name: m.iface}
		monitorKey[monitorID] = key
		speed := speedByMonitor[monitorID]
		if speed <= 0 {
			speed = inferIfaceSpeed(m.iface)
		}
		if pos, ok := ifacePos[key]; ok {
			if ifaces[pos].DudeID == 0 && m.dudeID != 0 {
				ifaces[pos].DudeID = m.dudeID
			}
			if speedByMonitor[monitorID] > 0 {
				ifaces[pos].Speed = speedByMonitor[monitorID]
			}
			continue
		}
		ifacePos[key] = len(ifaces)
		ifaces = append(ifaces, Iface{
			Device: m.device, Name: m.iface, DudeID: m.dudeID,
			Speed: speed,
		})
	}
	sort.Slice(ifaces, func(i, j int) bool {
		if ifaces[i].Device != ifaces[j].Device {
			return ifaces[i].Device < ifaces[j].Device
		}
		return ifaces[i].Name < ifaces[j].Name
	})
	// ifaceForMonitor returns the interface name measured by monitorID only when
	// it belongs to sideA (preventing a remote mastering device's interface from
	// being misbound to a different endpoint).
	ifaceForMonitor := func(monitorID uint32, sideADevice string) string {
		if monitorID == 0 {
			return ""
		}
		key, ok := monitorKey[monitorID]
		if !ok {
			return ""
		}
		if sideADevice != "" && key.device != "" && key.device != sideADevice {
			return ""
		}
		return key.name
	}

	resolvedLinks := make([]Link, 0, len(links))
	for _, l := range links {
		var refA, refB endpointRef
		var okA, okB bool
		linkMapName := canvasNames[l.mapID]

		// Prefer the link-info box's exact canvas endpoints (0x5DDB / 0x5DDC)
		// because 0x55F1 is The Dude's SNMP mastering device, which may differ
		// from (or be missing relative to) the two visual endpoints on the map.
		if l.hasB {
			if box, isBox := nodesByID[l.sideB]; isBox && box.hasEndpoint {
				if linkMapName == "" {
					linkMapName = canvasNames[box.mapID]
				}
				r1, o1 := resolveID(box.endpoint1)
				r2, o2 := resolveID(box.endpoint2)
				if o1 && o2 {
					refA, okA = r1, true
					refB, okB = r2, true
					// Orient so the mastering device (0x55F1) sits on side A when it
					// matches endpoint2, allowing LocalIface to bind cleanly.
					if l.hasA {
						if masterRef, okM := resolveID(l.deviceA); okM && masterRef == refB {
							refA, refB = refB, refA
						}
					}
				}
			}
		}

		// Fallback for direct links (no link-info box) or partial boxes.
		if !okA || !okB {
			if l.hasA {
				refA, okA = resolveID(l.deviceA)
			}
			if !okA {
				drops.drop(fmt.Sprintf("link A side (object %d) does not resolve to an element", l.deviceA))
				continue
			}
			if l.hasB {
				refB, okB = resolveID(l.sideB)
				if !okB {
					refB, okB = otherEndpoint(l.sideB, refA)
				}
			}
			if !okB {
				drops.drop(fmt.Sprintf("link B side (object %d) does not resolve to an element", l.sideB))
				continue
			}
		}

		if refA == refB {
			drops.drop(fmt.Sprintf("link %q has the same element on both sides", refA.name))
			continue
		}

		localIface := ""
		if refA.kind == epDevice {
			localIface = ifaceForMonitor(l.monitorTx, refA.name)
		}
		if localIface == "" && refB.kind == epDevice {
			if alt := ifaceForMonitor(l.monitorTx, refB.name); alt != "" {
				refA, refB = refB, refA
				localIface = alt
			}
		}

		rl := Link{
			A:               refA.name,
			B:               refB.name,
			MapName:         linkMapName,
			LocalIface:      localIface,
			SourceIsNetwork: refA.kind == epNetwork,
			TargetIsNetwork: refB.kind == epNetwork,
			SourceIsPortal:  refA.kind == epPortal,
			TargetIsPortal:  refB.kind == epPortal,
		}
		if lt, ok := linkTypes[l.typeID]; ok {
			rl.TypeName = lt.name
			rl.SpeedBps = lt.speedBps
			rl.Thickness = lt.thickness
			rl.MediaType, rl.LineStyle = linkTypeStyleName(lt.style, lt.name)
		}
		resolvedLinks = append(resolvedLinks, rl)
	}

	// Reconstruct ServiceMonitors from Dude device services + probes.
	outMonitors := make([]ServiceMonitor, 0, len(services))
	for _, svc := range services {
		devID := svc.deviceID
		if primary, ok := mergedInto[devID]; ok {
			devID = primary
		}
		dev, okDev := devices[devID]
		prb, okPrb := probes[svc.probeID]
		if !okDev || !okPrb {
			continue
		}
		kind, port, metric := mapDudeProbe(prb.name, prb.port)
		interval := svc.interval
		if interval <= 0 {
			interval = dev.pollInterval
		}
		if interval <= 0 {
			interval = 60
		}
		outMonitors = append(outMonitors, ServiceMonitor{
			Device:          dev.name,
			Name:            prb.name,
			Kind:            kind,
			Port:            port,
			IntervalSeconds: interval,
			Enabled:         svc.enabled,
			Metric:          metric,
		})
	}

	maps := make([]Map, 0, len(canvasOrder))
	for _, cid := range canvasOrder {
		maps = append(maps, Map{
			Name:       canvasNames[cid],
			ParentName: canvasNames[parentMapID[cid]],
		})
	}
	return &Inventory{
		Format:        FormatNova,
		Devices:       out,
		Networks:      outNets,
		Portals:       outPortals,
		Links:         resolvedLinks,
		Maps:          maps,
		Interfaces:    ifaces,
		Monitors:      outMonitors,
		LinkObjects:   linkObjects,
		LinkDropCount: drops.DropCount,
		LinkDrops:     drops.Drops,
	}, nil
}

func mustStr(fields []novaField, tag uint16) string {
	s, _ := novaStr(fields, tag)
	return s
}

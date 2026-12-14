// Package snmp implements a lightweight, zero-dependency SNMP v1/v2c client
// over UDP (BER/ASN.1 encoding) for multi-vendor network monitoring and
// discovery (sysDescr, CPU/RAM, ifTable/ifXTable, LLDP/CDP/ARP).
package snmp

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	Version1  = 0
	Version2c = 1

	pduGetRequest     = 0xa0
	pduGetNextRequest = 0xa1
	pduGetResponse    = 0xa2

	tagInteger     = 0x02
	tagOctetString = 0x04
	tagNull        = 0x05
	tagOID         = 0x06
	tagSequence    = 0x30
	tagIPAddress   = 0x40
	tagCounter32   = 0x41
	tagGauge32     = 0x42
	tagTimeTicks   = 0x43
	tagCounter64   = 0x46
	tagNoSuchObj   = 0x80
	tagNoSuchInst  = 0x81
	tagEndOfMib    = 0x82
)

// VarBind is one OID + decoded value from an SNMP response.
type VarBind struct {
	OID   string
	Tag   byte
	Int   int64
	Uint  uint64
	Str   string
	Bytes []byte
}

// Client talks SNMP v1/v2c to one target host.
type Client struct {
	Target    string
	Port      int
	Community string
	Version   int
	Timeout   time.Duration
}

// New creates an SNMP v2c client with sensible defaults.
func New(host, community string, timeout time.Duration) *Client {
	if strings.TrimSpace(community) == "" {
		community = "public"
	}
	if timeout <= 0 {
		timeout = 2 * time.Second
	}
	return &Client{
		Target:    strings.TrimSpace(host),
		Port:      161,
		Community: community,
		Version:   Version2c,
		Timeout:   timeout,
	}
}

func (c *Client) addr() string {
	p := c.Port
	if p <= 0 {
		p = 161
	}
	return net.JoinHostPort(c.Target, strconv.Itoa(p))
}

// Get fetches one or more exact OIDs in a single SNMP GET PDU.
func (c *Client) Get(ctx context.Context, oids ...string) ([]VarBind, error) {
	return c.do(ctx, pduGetRequest, oids)
}

// GetNext fetches the lexicographically next OID after oid.
func (c *Client) GetNext(ctx context.Context, oid string) (VarBind, error) {
	vbs, err := c.do(ctx, pduGetNextRequest, []string{oid})
	if err != nil {
		return VarBind{}, err
	}
	if len(vbs) == 0 {
		return VarBind{}, errors.New("snmp: empty response")
	}
	return vbs[0], nil
}

// Walk traverses an OID subtree using GetNext up to maxRows entries.
func (c *Client) Walk(ctx context.Context, rootOID string, maxRows int) ([]VarBind, error) {
	if maxRows <= 0 {
		maxRows = 256
	}
	root := strings.TrimPrefix(rootOID, ".")
	prefix := root + "."
	cur := root
	out := []VarBind{}
	for i := 0; i < maxRows; i++ {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		vb, err := c.GetNext(ctx, cur)
		if err != nil {
			if len(out) > 0 {
				return out, nil
			}
			return nil, err
		}
		if vb.Tag == tagEndOfMib || vb.Tag == tagNoSuchObj || vb.Tag == tagNoSuchInst {
			break
		}
		if vb.OID == cur || !strings.HasPrefix(vb.OID, prefix) {
			break
		}
		out = append(out, vb)
		cur = vb.OID
	}
	return out, nil
}

func (c *Client) do(ctx context.Context, pduTag byte, oids []string) ([]VarBind, error) {
	reqID := int32(rand.Int31n(1<<30) + 1)
	pkt, err := buildPacket(c.Version, c.Community, pduTag, reqID, oids)
	if err != nil {
		return nil, err
	}
	d := net.Dialer{Timeout: c.Timeout}
	conn, err := d.DialContext(ctx, "udp", c.addr())
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()

	deadline := time.Now().Add(c.Timeout)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = conn.SetDeadline(deadline)

	if _, err := conn.Write(pkt); err != nil {
		return nil, err
	}
	buf := make([]byte, 65535)
	n, err := conn.Read(buf)
	if err != nil {
		return nil, err
	}
	return parseResponse(buf[:n], reqID)
}

// --- High-level multi-vendor polling helpers ---

type SystemInfo struct {
	SysDescr         string
	SysObjectID      string
	SysName          string
	SysUpTimeSeconds float64
	Vendor           string
}

type InterfaceInfo struct {
	IfIndex   int
	Name      string
	MAC       string
	SpeedBps  int64
	Status    string // up | down | unknown
	InOctets  uint64
	OutOctets uint64
}

type ResourceInfo struct {
	CPUPercent *float64
	MemPercent *float64
}

type NeighborInfo struct {
	Protocol   string // lldp | cdp | arp
	LocalPort  string
	RemoteName string
	RemoteIP   string
	RemoteMAC  string
	RemotePort string
}

func (c *Client) PollSystem(ctx context.Context) (*SystemInfo, error) {
	vbs, err := c.Get(ctx,
		"1.3.6.1.2.1.1.1.0", // sysDescr
		"1.3.6.1.2.1.1.2.0", // sysObjectID
		"1.3.6.1.2.1.1.3.0", // sysUpTime
		"1.3.6.1.2.1.1.5.0", // sysName
	)
	if err != nil {
		return nil, err
	}
	info := &SystemInfo{}
	for _, vb := range vbs {
		switch vb.OID {
		case "1.3.6.1.2.1.1.1.0":
			info.SysDescr = strings.TrimSpace(vb.Str)
		case "1.3.6.1.2.1.1.2.0":
			info.SysObjectID = strings.TrimSpace(vb.Str)
		case "1.3.6.1.2.1.1.3.0":
			info.SysUpTimeSeconds = float64(vb.Uint) / 100.0
		case "1.3.6.1.2.1.1.5.0":
			info.SysName = strings.TrimSpace(vb.Str)
		}
	}
	info.Vendor = VendorFromOIDOrDescr(info.SysObjectID, info.SysDescr)
	return info, nil
}

func (c *Client) PollResources(ctx context.Context) (*ResourceInfo, error) {
	res := &ResourceInfo{}
	// hrProcessorLoad: 1.3.6.1.2.1.25.3.3.1.2
	if cpus, err := c.Walk(ctx, "1.3.6.1.2.1.25.3.3.1.2", 64); err == nil && len(cpus) > 0 {
		var sum float64
		for _, v := range cpus {
			sum += float64(v.Int)
		}
		avg := sum / float64(len(cpus))
		res.CPUPercent = &avg
	}
	// hrStorageTable: find RAM entry (hrStorageRam = 1.3.6.1.2.1.25.2.1.2)
	types, err := c.Walk(ctx, "1.3.6.1.2.1.25.2.3.1.2", 64)
	if err == nil && len(types) > 0 {
		ramIdx := ""
		for _, t := range types {
			if t.Str == "1.3.6.1.2.1.25.2.1.2" {
				parts := strings.Split(t.OID, ".")
				ramIdx = parts[len(parts)-1]
				break
			}
		}
		if ramIdx != "" {
			vbs, err := c.Get(ctx,
				"1.3.6.1.2.1.25.2.3.1.5."+ramIdx, // hrStorageSize
				"1.3.6.1.2.1.25.2.3.1.6."+ramIdx, // hrStorageUsed
			)
			if err == nil && len(vbs) == 2 && vbs[0].Int > 0 {
				pct := float64(vbs[1].Int) / float64(vbs[0].Int) * 100.0
				if pct < 0 {
					pct = 0
				}
				if pct > 100 {
					pct = 100
				}
				res.MemPercent = &pct
			}
		}
	}
	return res, nil
}

func (c *Client) PollInterfaces(ctx context.Context) ([]InterfaceInfo, error) {
	descrs, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.2", 256)
	if err != nil {
		return nil, err
	}
	byIdx := map[int]*InterfaceInfo{}
	order := []int{}
	idxOf := func(oid string) (int, bool) {
		i := strings.LastIndexByte(oid, '.')
		if i < 0 {
			return 0, false
		}
		n, err := strconv.Atoi(oid[i+1:])
		return n, err == nil
	}
	for _, vb := range descrs {
		idx, ok := idxOf(vb.OID)
		if !ok {
			continue
		}
		byIdx[idx] = &InterfaceInfo{IfIndex: idx, Name: strings.TrimSpace(vb.Str), Status: "unknown"}
		order = append(order, idx)
	}
	// Prefer ifName (ifXTable) when available
	if names, err := c.Walk(ctx, "1.3.6.1.2.1.31.1.1.1.1", 256); err == nil {
		for _, vb := range names {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists && strings.TrimSpace(vb.Str) != "" {
					it.Name = strings.TrimSpace(vb.Str)
				}
			}
		}
	}
	if speeds, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.5", 256); err == nil {
		for _, vb := range speeds {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					it.SpeedBps = int64(vb.Uint)
				}
			}
		}
	}
	// ifHighSpeed (Mbps) overrides 32-bit ifSpeed for 10G+ interfaces
	if hspeeds, err := c.Walk(ctx, "1.3.6.1.2.1.31.1.1.1.15", 256); err == nil {
		for _, vb := range hspeeds {
			if idx, ok := idxOf(vb.OID); ok && vb.Uint > 0 {
				if it, exists := byIdx[idx]; exists {
					it.SpeedBps = int64(vb.Uint) * 1_000_000
				}
			}
		}
	}
	if macs, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.6", 256); err == nil {
		for _, vb := range macs {
			if idx, ok := idxOf(vb.OID); ok && len(vb.Bytes) == 6 {
				if it, exists := byIdx[idx]; exists {
					it.MAC = fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x",
						vb.Bytes[0], vb.Bytes[1], vb.Bytes[2], vb.Bytes[3], vb.Bytes[4], vb.Bytes[5])
				}
			}
		}
	}
	if stats, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.8", 256); err == nil {
		for _, vb := range stats {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					if vb.Int == 1 {
						it.Status = "up"
					} else if vb.Int == 2 {
						it.Status = "down"
					}
				}
			}
		}
	}
	// 64-bit counters first, fallback to 32-bit
	hcIn, _ := c.Walk(ctx, "1.3.6.1.2.1.31.1.1.1.6", 256)
	hcOut, _ := c.Walk(ctx, "1.3.6.1.2.1.31.1.1.1.10", 256)
	if len(hcIn) > 0 {
		for _, vb := range hcIn {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					it.InOctets = vb.Uint
				}
			}
		}
	} else if in32, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.10", 256); err == nil {
		for _, vb := range in32 {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					it.InOctets = vb.Uint
				}
			}
		}
	}
	if len(hcOut) > 0 {
		for _, vb := range hcOut {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					it.OutOctets = vb.Uint
				}
			}
		}
	} else if out32, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.16", 256); err == nil {
		for _, vb := range out32 {
			if idx, ok := idxOf(vb.OID); ok {
				if it, exists := byIdx[idx]; exists {
					it.OutOctets = vb.Uint
				}
			}
		}
	}

	out := make([]InterfaceInfo, 0, len(order))
	for _, idx := range order {
		out = append(out, *byIdx[idx])
	}
	return out, nil
}

// InterfaceCounter holds the lightweight single-interface telemetry read by
// PollInterfaceCounter (one UDP SNMP GET PDU instead of walking ifTable).
type InterfaceCounter struct {
	IfIndex   int
	Status    string // up | down | unknown
	InOctets  uint64
	OutOctets uint64
	Counter64 bool
}

// PollInterfaceCounter reads live octet counters and operStatus for a single
// interface index in a single SNMP GET request (64-bit ifXTable counters with
// automatic 32-bit ifTable fallback). Designed for 1-second real-time WAN polling.
func (c *Client) PollInterfaceCounter(ctx context.Context, ifIndex int) (InterfaceCounter, error) {
	if ifIndex <= 0 {
		return InterfaceCounter{}, errors.New("snmp: invalid ifIndex")
	}
	idx := strconv.Itoa(ifIndex)
	oidHCIn := "1.3.6.1.2.1.31.1.1.1.6." + idx
	oidHCOut := "1.3.6.1.2.1.31.1.1.1.10." + idx
	oidStatus := "1.3.6.1.2.1.2.2.1.8." + idx

	vbs, err := c.Get(ctx, oidHCIn, oidHCOut, oidStatus)
	if err != nil {
		return InterfaceCounter{}, err
	}

	res := InterfaceCounter{IfIndex: ifIndex, Status: "unknown"}
	var haveHCIn, haveHCOut bool
	for _, vb := range vbs {
		valid := vb.Tag != tagNoSuchObj && vb.Tag != tagNoSuchInst && vb.Tag != tagEndOfMib && vb.Tag != tagNull
		if !valid {
			continue
		}
		switch vb.OID {
		case oidHCIn:
			res.InOctets = vb.Uint
			haveHCIn = true
		case oidHCOut:
			res.OutOctets = vb.Uint
			haveHCOut = true
		case oidStatus:
			if vb.Int == 1 {
				res.Status = "up"
			} else if vb.Int == 2 {
				res.Status = "down"
			}
		}
	}
	if haveHCIn && haveHCOut {
		res.Counter64 = true
		return res, nil
	}

	// Fallback to 32-bit counters for legacy devices without ifXTable.
	oidIn32 := "1.3.6.1.2.1.2.2.1.10." + idx
	oidOut32 := "1.3.6.1.2.1.2.2.1.16." + idx
	vbs32, err := c.Get(ctx, oidIn32, oidOut32)
	if err != nil {
		if haveHCIn || haveHCOut {
			res.Counter64 = true
			return res, nil
		}
		return InterfaceCounter{}, err
	}
	var have32In, have32Out bool
	for _, vb := range vbs32 {
		valid := vb.Tag != tagNoSuchObj && vb.Tag != tagNoSuchInst && vb.Tag != tagEndOfMib && vb.Tag != tagNull
		if !valid {
			continue
		}
		switch vb.OID {
		case oidIn32:
			res.InOctets = vb.Uint
			have32In = true
		case oidOut32:
			res.OutOctets = vb.Uint
			have32Out = true
		}
	}
	if !have32In && !have32Out && !haveHCIn && !haveHCOut {
		return InterfaceCounter{}, errors.New("snmp: interface counters unavailable")
	}
	return res, nil
}

// ResolveInterfaceIndex walks ifName (then ifDescr) once to map an interface
// name to its SNMP ifIndex when the inventory row does not have one cached.
func (c *Client) ResolveInterfaceIndex(ctx context.Context, name string) (int, error) {
	want := normalizeSNMPIfaceName(name)
	if want == "" {
		return 0, errors.New("snmp: empty interface name")
	}
	for _, root := range []string{"1.3.6.1.2.1.31.1.1.1.1", "1.3.6.1.2.1.2.2.1.2"} {
		vbs, err := c.Walk(ctx, root, 256)
		if err != nil {
			continue
		}
		for _, vb := range vbs {
			if normalizeSNMPIfaceName(vb.Str) != want {
				continue
			}
			i := strings.LastIndexByte(vb.OID, '.')
			if i < 0 {
				continue
			}
			if idx, err := strconv.Atoi(vb.OID[i+1:]); err == nil && idx > 0 {
				return idx, nil
			}
		}
	}
	return 0, fmt.Errorf("snmp: interface %q not found", name)
}

func normalizeSNMPIfaceName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '_', '-', '.', '/':
			return -1
		}
		return r
	}, s)
}

// PollNeighbors walks LLDP remote systems and ARP tables for topology hints.
func (c *Client) PollNeighbors(ctx context.Context) []NeighborInfo {
	out := []NeighborInfo{}
	// LLDP lldpRemSysName: 1.0.8802.1.1.2.1.4.1.1.9
	if lldp, err := c.Walk(ctx, "1.0.8802.1.1.2.1.4.1.1.9", 64); err == nil {
		for _, vb := range lldp {
			if name := strings.TrimSpace(vb.Str); name != "" {
				out = append(out, NeighborInfo{Protocol: "lldp", RemoteName: name})
			}
		}
	}
	// CDP cdpCacheDeviceId: 1.3.6.1.4.1.9.9.23.1.2.1.1.6
	if cdp, err := c.Walk(ctx, "1.3.6.1.4.1.9.9.23.1.2.1.1.6", 64); err == nil {
		for _, vb := range cdp {
			if name := strings.TrimSpace(vb.Str); name != "" {
				out = append(out, NeighborInfo{Protocol: "cdp", RemoteName: name})
			}
		}
	}
	return out
}

// VendorFromOIDOrDescr identifies common networking vendors from sysObjectID
// enterprise numbers or sysDescr text.
func VendorFromOIDOrDescr(oid, descr string) string {
	entMap := map[string]string{
		"1.3.6.1.4.1.14988": "MikroTik",
		"1.3.6.1.4.1.9":     "Cisco",
		"1.3.6.1.4.1.11":    "HP",
		"1.3.6.1.4.1.41112": "Ubiquiti",
		"1.3.6.1.4.1.10002": "Ubiquiti",
		"1.3.6.1.4.1.2636":  "Juniper",
		"1.3.6.1.4.1.2011":  "Huawei",
		"1.3.6.1.4.1.12356": "Fortinet",
		"1.3.6.1.4.1.6574":  "Synology",
		"1.3.6.1.4.1.2435":  "Brother",
		"1.3.6.1.4.1.11863": "TP-Link",
		"1.3.6.1.4.1.311":   "Microsoft",
		"1.3.6.1.4.1.25506": "HPE / H3C",
		"1.3.6.1.4.1.674":   "Dell",
		"1.3.6.1.4.1.14823": "Aruba",
	}
	clean := strings.TrimPrefix(oid, ".")
	for prefix, vendor := range entMap {
		if clean == prefix || strings.HasPrefix(clean, prefix+".") {
			return vendor
		}
	}
	low := strings.ToLower(descr)
	switch {
	case strings.Contains(low, "mikrotik") || strings.Contains(low, "routeros"):
		return "MikroTik"
	case strings.Contains(low, "cisco"):
		return "Cisco"
	case strings.Contains(low, "ubiquiti") || strings.Contains(low, "unifi"):
		return "Ubiquiti"
	case strings.Contains(low, "tp-link"):
		return "TP-Link"
	case strings.Contains(low, "brother"):
		return "Brother"
	case strings.Contains(low, "hp ") || strings.Contains(low, "hewlett") || strings.Contains(low, "laserjet"):
		return "HP"
	case strings.Contains(low, "opnsense"):
		return "OPNsense"
	case strings.Contains(low, "pfsense"):
		return "pfSense"
	case strings.Contains(low, "windows"):
		return "Microsoft"
	case strings.Contains(low, "linux"):
		return "Linux"
	}
	return ""
}

// --- Minimal ASN.1/BER Encoder & Decoder ---

func encodeLength(n int) []byte {
	if n < 0x80 {
		return []byte{byte(n)}
	}
	var lenBytes []byte
	for v := n; v > 0; v >>= 8 {
		lenBytes = append([]byte{byte(v & 0xff)}, lenBytes...)
	}
	return append([]byte{byte(0x80 | len(lenBytes))}, lenBytes...)
}

func encodeTLV(tag byte, payload []byte) []byte {
	out := []byte{tag}
	out = append(out, encodeLength(len(payload))...)
	out = append(out, payload...)
	return out
}

func encodeInt(v int64) []byte {
	if v == 0 {
		return encodeTLV(tagInteger, []byte{0})
	}
	var b []byte
	for i := 7; i >= 0; i-- {
		shift := uint(i * 8)
		octet := byte((v >> shift) & 0xff)
		if len(b) == 0 && octet == 0 {
			continue
		}
		b = append(b, octet)
	}
	if len(b) == 0 {
		b = []byte{0}
	}
	if b[0]&0x80 != 0 {
		b = append([]byte{0}, b...)
	}
	return encodeTLV(tagInteger, b)
}

func encodeOID(oid string) ([]byte, error) {
	parts := strings.Split(strings.TrimPrefix(strings.TrimSpace(oid), "."), ".")
	if len(parts) < 2 {
		return nil, fmt.Errorf("invalid oid %q", oid)
	}
	nums := make([]uint64, len(parts))
	for i, p := range parts {
		v, err := strconv.ParseUint(p, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("invalid oid component %q", p)
		}
		nums[i] = v
	}
	payload := []byte{byte(nums[0]*40 + nums[1])}
	for _, v := range nums[2:] {
		if v < 0x80 {
			payload = append(payload, byte(v))
			continue
		}
		var enc []byte
		for v > 0 {
			enc = append([]byte{byte(v & 0x7f)}, enc...)
			v >>= 7
		}
		for i := 0; i < len(enc)-1; i++ {
			enc[i] |= 0x80
		}
		payload = append(payload, enc...)
	}
	return encodeTLV(tagOID, payload), nil
}

func buildPacket(version int, community string, pduTag byte, reqID int32, oids []string) ([]byte, error) {
	var varBinds []byte
	for _, oid := range oids {
		eo, err := encodeOID(oid)
		if err != nil {
			return nil, err
		}
		vb := append(eo, encodeTLV(tagNull, nil)...)
		varBinds = append(varBinds, encodeTLV(tagSequence, vb)...)
	}
	var pduPayload []byte
	pduPayload = append(pduPayload, encodeInt(int64(reqID))...)
	pduPayload = append(pduPayload, encodeInt(0)...) // error-status
	pduPayload = append(pduPayload, encodeInt(0)...) // error-index
	pduPayload = append(pduPayload, encodeTLV(tagSequence, varBinds)...)

	var msg []byte
	msg = append(msg, encodeInt(int64(version))...)
	msg = append(msg, encodeTLV(tagOctetString, []byte(community))...)
	msg = append(msg, encodeTLV(pduTag, pduPayload)...)
	return encodeTLV(tagSequence, msg), nil
}

func readTLV(buf []byte, pos int) (tag byte, payload []byte, next int, err error) {
	if pos >= len(buf) {
		return 0, nil, pos, errors.New("ber: unexpected EOF")
	}
	tag = buf[pos]
	pos++
	if pos >= len(buf) {
		return 0, nil, pos, errors.New("ber: missing length")
	}
	lb := buf[pos]
	pos++
	length := 0
	if lb < 0x80 {
		length = int(lb)
	} else {
		n := int(lb & 0x7f)
		if n == 0 || n > 4 || pos+n > len(buf) {
			return 0, nil, pos, errors.New("ber: invalid length")
		}
		for i := 0; i < n; i++ {
			length = (length << 8) | int(buf[pos])
			pos++
		}
	}
	if pos+length > len(buf) {
		return 0, nil, pos, errors.New("ber: truncated payload")
	}
	return tag, buf[pos : pos+length], pos + length, nil
}

func decodeInt(b []byte) int64 {
	if len(b) == 0 {
		return 0
	}
	var v int64
	if b[0]&0x80 != 0 {
		v = -1
	}
	for _, octet := range b {
		v = (v << 8) | int64(octet)
	}
	return v
}

func decodeUint(b []byte) uint64 {
	var v uint64
	for _, octet := range b {
		v = (v << 8) | uint64(octet)
	}
	return v
}

func decodeOID(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	parts := []string{
		strconv.Itoa(int(b[0] / 40)),
		strconv.Itoa(int(b[0] % 40)),
	}
	var cur uint64
	for _, octet := range b[1:] {
		cur = (cur << 7) | uint64(octet&0x7f)
		if octet&0x80 == 0 {
			parts = append(parts, strconv.FormatUint(cur, 10))
			cur = 0
		}
	}
	return strings.Join(parts, ".")
}

func parseResponse(buf []byte, expectedReqID int32) ([]VarBind, error) {
	tag, msg, _, err := readTLV(buf, 0)
	if err != nil || tag != tagSequence {
		return nil, errors.New("snmp: invalid outer sequence")
	}
	pos := 0
	_, _, pos, err = readTLV(msg, pos) // version
	if err != nil {
		return nil, err
	}
	_, _, pos, err = readTLV(msg, pos) // community
	if err != nil {
		return nil, err
	}
	pduTag, pdu, _, err := readTLV(msg, pos)
	if err != nil || pduTag != pduGetResponse {
		return nil, fmt.Errorf("snmp: unexpected pdu tag 0x%02x", pduTag)
	}
	ppos := 0
	_, reqBytes, ppos, err := readTLV(pdu, ppos)
	if err != nil {
		return nil, err
	}
	if int32(decodeInt(reqBytes)) != expectedReqID {
		return nil, errors.New("snmp: request id mismatch")
	}
	_, errStatusB, ppos, err := readTLV(pdu, ppos)
	if err != nil {
		return nil, err
	}
	if errStatus := decodeInt(errStatusB); errStatus != 0 {
		return nil, fmt.Errorf("snmp: agent error status %d", errStatus)
	}
	_, _, ppos, err = readTLV(pdu, ppos) // error-index
	if err != nil {
		return nil, err
	}
	_, vbList, _, err := readTLV(pdu, ppos)
	if err != nil {
		return nil, err
	}
	out := []VarBind{}
	vpos := 0
	for vpos < len(vbList) {
		var vbSeq []byte
		_, vbSeq, vpos, err = readTLV(vbList, vpos)
		if err != nil {
			return nil, err
		}
		_, oidBytes, kpos, err := readTLV(vbSeq, 0)
		if err != nil {
			return nil, err
		}
		vtag, valBytes, _, err := readTLV(vbSeq, kpos)
		if err != nil {
			return nil, err
		}
		vb := VarBind{OID: decodeOID(oidBytes), Tag: vtag, Bytes: valBytes}
		switch vtag {
		case tagInteger:
			vb.Int = decodeInt(valBytes)
			if vb.Int >= 0 {
				vb.Uint = uint64(vb.Int)
			}
		case tagCounter32, tagGauge32, tagTimeTicks, tagCounter64:
			vb.Uint = decodeUint(valBytes)
			vb.Int = int64(vb.Uint)
		case tagOctetString:
			vb.Str = string(valBytes)
		case tagOID:
			vb.Str = decodeOID(valBytes)
		case tagIPAddress:
			if len(valBytes) == 4 {
				vb.Str = net.IP(valBytes).String()
			}
		}
		out = append(out, vb)
	}
	return out, nil
}

// BridgeFDBEntry represents one learned MAC address on a switch port from
// Q-BRIDGE-MIB (dot1qTpFdbPort) or BRIDGE-MIB (dot1dTpFdbPort).
type BridgeFDBEntry struct {
	MAC          string `json:"mac"`
	VLAN         int    `json:"vlan,omitempty"`
	BridgePort   int    `json:"bridge_port"`
	IfIndex      int    `json:"if_index"`
	PortName     string `json:"port_name"`
	PortMACCount int    `json:"port_mac_count"`
}

// PollBridgeFDB walks the switch forwarding database (FDB) via Q-BRIDGE-MIB
// and BRIDGE-MIB and resolves bridge port numbers to real interface names
// (merging ifDescr + ifName + TP-Link/Cisco trailing-port fallback) and counts
// how many MACs live on each port so callers can distinguish access ports from trunks.
func (c *Client) PollBridgeFDB(ctx context.Context) ([]BridgeFDBEntry, error) {
	// 1. Bridge port -> ifIndex mapping (dot1dBasePortIfIndex).
	bpToIfIdx := map[int]int{}
	if rows, err := c.Walk(ctx, "1.3.6.1.2.1.17.1.4.1.2", 512); err == nil {
		for _, vb := range rows {
			if bp, ok := lastOIDInt(vb.OID); ok && vb.Int > 0 {
				bpToIfIdx[bp] = int(vb.Int)
			}
		}
	}

	// 2. ifIndex -> port name: load ifDescr first, then override with non-empty ifName.
	ifNames := map[int]string{}
	if rows, err := c.Walk(ctx, "1.3.6.1.2.1.2.2.1.2", 512); err == nil {
		for _, vb := range rows {
			if idx, ok := lastOIDInt(vb.OID); ok && strings.TrimSpace(vb.Str) != "" {
				ifNames[idx] = strings.TrimSpace(vb.Str)
			}
		}
	}
	if rows, err := c.Walk(ctx, "1.3.6.1.2.1.31.1.1.1.1", 512); err == nil {
		for _, vb := range rows {
			if idx, ok := lastOIDInt(vb.OID); ok && strings.TrimSpace(vb.Str) != "" {
				ifNames[idx] = strings.TrimSpace(vb.Str)
			}
		}
	}

	// Build trailing port-number lookup (e.g. "gigabitEthernet 1/0/17" -> 17)
	// for switches (TP-Link JetStream, D-Link, etc.) where dot1dBasePortIfIndex is absent
	// or uses an offset like 49152+port.
	byTrailingPort := map[int]struct {
		ifIdx int
		name  string
	}{}
	for idx, nm := range ifNames {
		low := strings.ToLower(nm)
		if strings.Contains(low, "vlan") || strings.Contains(low, "loopback") || strings.Contains(low, "null") {
			continue
		}
		if num, ok := trailingPortNumber(nm); ok && num > 0 {
			if _, exists := byTrailingPort[num]; !exists {
				byTrailingPort[num] = struct {
					ifIdx int
					name  string
				}{ifIdx: idx, name: nm}
			}
		}
	}

	seen := map[string]bool{}
	out := []BridgeFDBEntry{}
	portMACSets := map[int]map[string]bool{}

	addEntry := func(mac string, vlan, bp int) {
		if mac == "" || bp <= 0 {
			return
		}
		ifIdx := bpToIfIdx[bp]
		pname := ""
		if ifIdx > 0 {
			pname = ifNames[ifIdx]
		}
		if pname == "" {
			if direct, ok := ifNames[bp]; ok {
				ifIdx = bp
				pname = direct
			} else if match, ok := byTrailingPort[bp]; ok {
				ifIdx = match.ifIdx
				pname = match.name
			} else {
				if ifIdx == 0 {
					ifIdx = bp
				}
				pname = fmt.Sprintf("port-%d", bp)
			}
		}
		if portMACSets[bp] == nil {
			portMACSets[bp] = map[string]bool{}
		}
		portMACSets[bp][mac] = true

		key := fmt.Sprintf("%s|%d|%d", mac, vlan, ifIdx)
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, BridgeFDBEntry{
			MAC:        mac,
			VLAN:       vlan,
			BridgePort: bp,
			IfIndex:    ifIdx,
			PortName:   pname,
		})
	}

	// 3. Q-BRIDGE-MIB dot1qTpFdbPort: 1.3.6.1.2.1.17.7.1.2.2.1.2.<vlan>.<m1>.<m2>.<m3>.<m4>.<m5>.<m6>
	const qPrefix = "1.3.6.1.2.1.17.7.1.2.2.1.2."
	if rows, err := c.Walk(ctx, "1.3.6.1.2.1.17.7.1.2.2.1.2", 2048); err == nil {
		for _, vb := range rows {
			if !strings.HasPrefix(vb.OID, qPrefix) || vb.Int <= 0 {
				continue
			}
			parts := strings.Split(strings.TrimPrefix(vb.OID, qPrefix), ".")
			if len(parts) < 7 {
				continue
			}
			vlan, _ := strconv.Atoi(parts[0])
			if mac, ok := parseOIDMAC(parts[len(parts)-6:]); ok {
				addEntry(mac, vlan, int(vb.Int))
			}
		}
	}

	// 4. Standard BRIDGE-MIB dot1dTpFdbPort: 1.3.6.1.2.1.17.4.3.1.2.<m1>.<m2>.<m3>.<m4>.<m5>.<m6>
	if len(out) == 0 {
		const dPrefix = "1.3.6.1.2.1.17.4.3.1.2."
		if rows, err := c.Walk(ctx, "1.3.6.1.2.1.17.4.3.1.2", 2048); err == nil {
			for _, vb := range rows {
				if !strings.HasPrefix(vb.OID, dPrefix) || vb.Int <= 0 {
					continue
				}
				parts := strings.Split(strings.TrimPrefix(vb.OID, dPrefix), ".")
				if len(parts) < 6 {
					continue
				}
				if mac, ok := parseOIDMAC(parts[len(parts)-6:]); ok {
					addEntry(mac, 0, int(vb.Int))
				}
			}
		}
	}

	for i := range out {
		out[i].PortMACCount = len(portMACSets[out[i].BridgePort])
	}

	if len(out) == 0 && len(ifNames) == 0 {
		return nil, errors.New("snmp: switch FDB unavailable")
	}
	return out, nil
}

// PollARPTable walks ipNetToMediaPhysAddress (1.3.6.1.2.1.4.22.1.2) and returns
// an IPv4 -> lowercase MAC map so hosts without a stored MAC can be resolved
// from routers and L3 switches automatically.
func (c *Client) PollARPTable(ctx context.Context) (map[string]string, error) {
	const prefix = "1.3.6.1.2.1.4.22.1.2."
	rows, err := c.Walk(ctx, "1.3.6.1.2.1.4.22.1.2", 1024)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, vb := range rows {
		if !strings.HasPrefix(vb.OID, prefix) || len(vb.Bytes) != 6 {
			continue
		}
		parts := strings.Split(strings.TrimPrefix(vb.OID, prefix), ".")
		if len(parts) < 5 {
			continue
		}
		ip := strings.Join(parts[len(parts)-4:], ".")
		mac := fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x",
			vb.Bytes[0], vb.Bytes[1], vb.Bytes[2], vb.Bytes[3], vb.Bytes[4], vb.Bytes[5])
		if mac != "00:00:00:00:00:00" {
			out[ip] = mac
		}
	}
	return out, nil
}

func trailingPortNumber(name string) (int, bool) {
	s := strings.TrimSpace(name)
	end := len(s)
	start := end
	for start > 0 && s[start-1] >= '0' && s[start-1] <= '9' {
		start--
	}
	if start == end {
		return 0, false
	}
	n, err := strconv.Atoi(s[start:end])
	return n, err == nil
}

func lastOIDInt(oid string) (int, bool) {
	idx := strings.LastIndexByte(oid, '.')
	if idx < 0 || idx+1 >= len(oid) {
		return 0, false
	}
	n, err := strconv.Atoi(oid[idx+1:])
	if err != nil {
		return 0, false
	}
	return n, true
}

func parseOIDMAC(octets []string) (string, bool) {
	if len(octets) != 6 {
		return "", false
	}
	parts := make([]string, 6)
	for i, s := range octets {
		v, err := strconv.Atoi(s)
		if err != nil || v < 0 || v > 255 {
			return "", false
		}
		parts[i] = fmt.Sprintf("%02x", v)
	}
	return strings.Join(parts, ":"), true
}

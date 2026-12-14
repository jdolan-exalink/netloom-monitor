package syslog

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/monitorloom/monitorloom/internal/alerts"
	"github.com/monitorloom/monitorloom/internal/realtime"
	"github.com/monitorloom/monitorloom/internal/store"
)

var priRegex = regexp.MustCompile(`^<(\d{1,3})>(.*)$`)

var facilityNames = []string{
	"kern", "user", "mail", "daemon", "auth", "syslog", "lpr", "news",
	"uucp", "cron", "authpriv", "ftp", "ntp", "audit", "alert", "clock",
	"local0", "local1", "local2", "local3", "local4", "local5", "local6", "local7",
}

func severityFromCode(code int) string {
	switch code {
	case 0, 1, 2:
		return "critical"
	case 3:
		return "error"
	case 4:
		return "warning"
	default:
		return "info"
	}
}

// ParseSyslog decodes RFC3164 / RFC5424 UDP payloads into facility, severity, tag and message.
func ParseSyslog(raw string) (facility, severity, tag, message string) {
	text := strings.TrimSpace(raw)
	facility = "user"
	severity = "info"
	if m := priRegex.FindStringSubmatch(text); len(m) == 3 {
		if pri, err := strconv.Atoi(m[1]); err == nil && pri >= 0 {
			facIdx := pri / 8
			sevIdx := pri % 8
			if facIdx >= 0 && facIdx < len(facilityNames) {
				facility = facilityNames[facIdx]
			}
			severity = severityFromCode(sevIdx)
		}
		text = strings.TrimSpace(m[2])
	}
	if idx := strings.Index(text, ": "); idx > 0 && idx < 64 {
		prefix := strings.TrimSpace(text[:idx])
		fields := strings.Fields(prefix)
		if len(fields) > 0 {
			tag = fields[len(fields)-1]
		}
		message = strings.TrimSpace(text[idx+2:])
	} else {
		message = text
	}
	if len(message) > 2000 {
		message = message[:2000]
	}
	return facility, severity, tag, message
}

// ParseSNMPTrap decodes a raw SNMP v1 (PDU 0xA4) or SNMP v2c (PDU 0xA7) UDP datagram
// into a severity, trap tag (e.g. "linkDown") and human-readable summary.
func ParseSNMPTrap(pkt []byte) (severity, tag, message string) {
	severity = "info"
	tag = "snmpTrap"

	seqTag, seqVal, _, err := readTLV(pkt)
	if err != nil || seqTag != 0x30 {
		return severity, tag, fmt.Sprintf("SNMP trap packet (%d bytes)", len(pkt))
	}
	// Version (INTEGER)
	vTag, vBytes, rest, err := readTLV(seqVal)
	if err != nil || vTag != 0x02 {
		return severity, tag, fmt.Sprintf("SNMP trap packet (%d bytes)", len(pkt))
	}
	ver := decodeInt(vBytes)
	verName := "v1"
	if ver == 1 {
		verName = "v2c"
	}
	// Community (OCTET STRING)
	_, _, rest, err = readTLV(rest)
	if err != nil {
		return severity, tag, fmt.Sprintf("SNMP %s trap", verName)
	}
	// PDU
	pduTag, pduVal, _, err := readTLV(rest)
	if err != nil {
		return severity, tag, fmt.Sprintf("SNMP %s trap", verName)
	}

	var varbindSeq []byte
	var parts []string

	switch pduTag {
	case 0xA4: // SNMPv1 Trap-PDU: enterprise OID, agent-addr, generic-trap, specific-trap, time-stamp, varbinds
		var entBytes, genBytes, specBytes []byte
		var r2 []byte
		_, entBytes, r2, err = readTLV(pduVal)
		if err == nil {
			entOID := decodeOID(entBytes)
			if entOID != "" {
				parts = append(parts, "enterprise="+entOID)
			}
			_, _, r2, err = readTLV(r2) // agent-addr
		}
		if err == nil {
			_, genBytes, r2, err = readTLV(r2) // generic-trap
			if err == nil {
				g := decodeInt(genBytes)
				tag = v1GenericTrapName(g)
				if g == 2 || g == 4 { // linkDown or authenticationFailure
					severity = "critical"
				}
			}
		}
		if err == nil {
			_, specBytes, r2, err = readTLV(r2) // specific-trap
			if err == nil && len(specBytes) > 0 {
				parts = append(parts, fmt.Sprintf("specific=%d", decodeInt(specBytes)))
			}
		}
		if err == nil {
			_, _, r2, err = readTLV(r2) // time-stamp
		}
		if err == nil {
			_, varbindSeq, _, _ = readTLV(r2)
		}
	case 0xA7, 0xA6: // SNMPv2c Trap / InformRequest: request-id, error-status, error-index, varbinds
		r2 := pduVal
		for i := 0; i < 3; i++ {
			_, _, r2, err = readTLV(r2)
			if err != nil {
				break
			}
		}
		if err == nil {
			_, varbindSeq, _, _ = readTLV(r2)
		}
	}

	// Parse varbinds SEQUENCE OF SEQUENCE { OID, value }
	for len(varbindSeq) > 0 {
		vbTag, vbVal, next, err := readTLV(varbindSeq)
		if err != nil {
			break
		}
		varbindSeq = next
		if vbTag != 0x30 {
			continue
		}
		oTag, oBytes, vRest, err := readTLV(vbVal)
		if err != nil || oTag != 0x06 {
			continue
		}
		oid := decodeOID(oBytes)
		valTag, valBytes, _, err := readTLV(vRest)
		if err != nil {
			continue
		}
		valStr := formatBERValue(valTag, valBytes)
		if oid == "1.3.6.1.6.3.1.1.4.1.0" {
			tag = friendlyTrapOID(valStr)
			low := strings.ToLower(tag)
			if strings.Contains(low, "down") || strings.Contains(low, "battery") || strings.Contains(low, "fail") || strings.Contains(low, "auth") {
				severity = "critical"
			}
		}
		parts = append(parts, fmt.Sprintf("%s=%s", oid, valStr))
	}

	if len(parts) == 0 {
		message = fmt.Sprintf("SNMP %s trap (%s)", verName, tag)
	} else {
		message = strings.Join(parts, " · ")
	}
	if len(message) > 2000 {
		message = message[:2000]
	}
	return severity, tag, message
}

type Receiver struct {
	store  *store.Store
	hub    *realtime.Hub
	alerts *alerts.Engine
	log    *slog.Logger
}

func NewReceiver(st *store.Store, hub *realtime.Hub, al *alerts.Engine, log *slog.Logger) *Receiver {
	return &Receiver{store: st, hub: hub, alerts: al, log: log}
}

// StartSyslogUDP listens for incoming UDP Syslog packets (default :5514).
func (r *Receiver) StartSyslogUDP(ctx context.Context, addr string) {
	if strings.TrimSpace(addr) == "" {
		addr = ":5514"
	}
	pc, err := net.ListenPacket("udp", addr)
	if err != nil {
		r.log.Warn("syslog UDP listener unavailable", "addr", addr, "error", err)
		return
	}
	r.log.Info("syslog UDP receiver listening", "addr", addr)
	go func() {
		<-ctx.Done()
		_ = pc.Close()
	}()

	buf := make([]byte, 8192)
	for {
		n, remote, err := pc.ReadFrom(buf)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			continue
		}
		if n <= 0 {
			continue
		}
		srcIP := extractIP(remote)
		fac, sev, tag, msg := ParseSyslog(string(buf[:n]))
		if msg == "" {
			continue
		}
		r.ingest(ctx, srcIP, "syslog", fac, sev, tag, msg)
	}
}

// StartSNMPTrapUDP listens for incoming SNMP v1/v2c Traps (default :5162).
func (r *Receiver) StartSNMPTrapUDP(ctx context.Context, addr string) {
	if strings.TrimSpace(addr) == "" {
		addr = ":5162"
	}
	pc, err := net.ListenPacket("udp", addr)
	if err != nil {
		r.log.Warn("SNMP trap UDP listener unavailable", "addr", addr, "error", err)
		return
	}
	r.log.Info("SNMP trap UDP receiver listening", "addr", addr)
	go func() {
		<-ctx.Done()
		_ = pc.Close()
	}()

	buf := make([]byte, 8192)
	for {
		n, remote, err := pc.ReadFrom(buf)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			continue
		}
		if n <= 0 {
			continue
		}
		srcIP := extractIP(remote)
		sev, tag, msg := ParseSNMPTrap(buf[:n])
		r.ingest(ctx, srcIP, "snmp_trap", "snmp", sev, tag, msg)
	}
}

func (r *Receiver) ingest(ctx context.Context, srcIP, protocol, facility, severity, tag, message string) {
	ictx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	tenantID, devID, devName, err := r.store.ResolveDeviceBySourceIP(ictx, srcIP)
	if err != nil || tenantID == "" {
		return
	}
	saved, err := r.store.InsertSyslogMessage(ictx, store.SyslogMessage{
		TenantID:   tenantID,
		DeviceID:   devID,
		DeviceName: devName,
		SourceIP:   srcIP,
		Protocol:   protocol,
		Facility:   facility,
		Severity:   severity,
		Tag:        tag,
		Message:    message,
		ReceivedAt: time.Now().UTC(),
	})
	if err != nil {
		return
	}
	saved.DeviceName = devName
	if r.hub != nil {
		r.hub.Broadcast(tenantID, "", "syslog.message", saved)
	}
	if r.alerts != nil && (severity == "critical" || severity == "error") {
		dID := ""
		if devID != nil {
			dID = *devID
		}
		label := devName
		if label == "" {
			label = srcIP
		}
		r.alerts.Evaluate(ictx, tenantID, dID, label, protocol, severity, fmt.Sprintf("[%s] %s", tag, message))
	}
}

func extractIP(addr net.Addr) string {
	if addr == nil {
		return ""
	}
	if udp, ok := addr.(*net.UDPAddr); ok && udp.IP != nil {
		return udp.IP.String()
	}
	host, _, err := net.SplitHostPort(addr.String())
	if err == nil {
		return host
	}
	return addr.String()
}

/* ----------------------------------------------------- Minimal ASN.1 BER */

func readTLV(data []byte) (tag byte, value []byte, rest []byte, err error) {
	if len(data) < 2 {
		return 0, nil, nil, fmt.Errorf("short ber")
	}
	tag = data[0]
	l := int(data[1])
	pos := 2
	if l&0x80 != 0 {
		numBytes := l & 0x7F
		if numBytes == 0 || numBytes > 4 || len(data) < 2+numBytes {
			return 0, nil, nil, fmt.Errorf("invalid ber length")
		}
		l = 0
		for i := 0; i < numBytes; i++ {
			l = (l << 8) | int(data[2+i])
		}
		pos = 2 + numBytes
	}
	if len(data) < pos+l {
		return 0, nil, nil, fmt.Errorf("truncated ber value")
	}
	return tag, data[pos : pos+l], data[pos+l:], nil
}

func decodeInt(b []byte) int64 {
	if len(b) == 0 {
		return 0
	}
	var v int64
	if b[0]&0x80 != 0 {
		v = -1
	}
	for _, x := range b {
		v = (v << 8) | int64(x)
	}
	return v
}

func decodeUint(b []byte) uint64 {
	var v uint64
	for _, x := range b {
		v = (v << 8) | uint64(x)
	}
	return v
}

func decodeOID(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	arcs := make([]string, 0, len(b)+1)
	arcs = append(arcs, strconv.Itoa(int(b[0]/40)), strconv.Itoa(int(b[0]%40)))
	var val uint64
	for i := 1; i < len(b); i++ {
		val = (val << 7) | uint64(b[i]&0x7F)
		if b[i]&0x80 == 0 {
			arcs = append(arcs, strconv.FormatUint(val, 10))
			val = 0
		}
	}
	return strings.Join(arcs, ".")
}

func formatBERValue(tag byte, b []byte) string {
	switch tag {
	case 0x02: // INTEGER
		return strconv.FormatInt(decodeInt(b), 10)
	case 0x04: // OCTET STRING
		if utf8.Valid(b) {
			s := strings.TrimSpace(string(b))
			printable := true
			for _, r := range s {
				if r < 32 && r != '\t' && r != '\n' {
					printable = false
					break
				}
			}
			if printable && s != "" {
				return s
			}
		}
		return fmt.Sprintf("0x%x", b)
	case 0x05: // NULL
		return "null"
	case 0x06: // OID
		return decodeOID(b)
	case 0x40: // IpAddress
		if len(b) == 4 {
			return net.IP(b).String()
		}
		return fmt.Sprintf("0x%x", b)
	case 0x41, 0x42, 0x43, 0x46: // Counter32, Gauge32, TimeTicks, Counter64
		if len(b) == 4 && tag == 0x43 {
			return fmt.Sprintf("%ds", binary.BigEndian.Uint32(b)/100)
		}
		return strconv.FormatUint(decodeUint(b), 10)
	default:
		return fmt.Sprintf("0x%x", b)
	}
}

func v1GenericTrapName(code int64) string {
	switch code {
	case 0:
		return "coldStart"
	case 1:
		return "warmStart"
	case 2:
		return "linkDown"
	case 3:
		return "linkUp"
	case 4:
		return "authenticationFailure"
	case 5:
		return "egpNeighborLoss"
	default:
		return "enterpriseSpecific"
	}
}

func friendlyTrapOID(raw string) string {
	oid := strings.TrimPrefix(strings.TrimSpace(raw), ".")
	switch oid {
	case "1.3.6.1.6.3.1.1.5.1":
		return "coldStart"
	case "1.3.6.1.6.3.1.1.5.2":
		return "warmStart"
	case "1.3.6.1.6.3.1.1.5.3":
		return "linkDown"
	case "1.3.6.1.6.3.1.1.5.4":
		return "linkUp"
	case "1.3.6.1.6.3.1.1.5.5":
		return "authenticationFailure"
	default:
		if oid == "" {
			return "snmpTrap"
		}
		return oid
	}
}

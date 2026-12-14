package syslog

import (
	"strings"
	"testing"
)

func TestParseSyslogRFC3164(t *testing.T) {
	fac, sev, tag, msg := ParseSyslog("<131>Dec 14 02:10:00 mk-router interface,info: ether1 link down")
	if fac != "local0" {
		t.Fatalf("expected facility local0, got %q", fac)
	}
	if sev != "error" {
		t.Fatalf("expected severity error, got %q", sev)
	}
	if tag != "interface,info" {
		t.Fatalf("expected tag interface,info, got %q", tag)
	}
	if msg != "ether1 link down" {
		t.Fatalf("expected message 'ether1 link down', got %q", msg)
	}
}

func TestParseSyslogCriticalAndPlain(t *testing.T) {
	fac, sev, tag, msg := ParseSyslog("<10>firewall: syn flood detected")
	if fac != "user" || sev != "critical" || tag != "firewall" || msg != "syn flood detected" {
		t.Fatalf("unexpected parse result: fac=%q sev=%q tag=%q msg=%q", fac, sev, tag, msg)
	}
	fac2, sev2, _, msg2 := ParseSyslog("plain log line without priority")
	if fac2 != "user" || sev2 != "info" || msg2 != "plain log line without priority" {
		t.Fatalf("unexpected plain parse: fac=%q sev=%q msg=%q", fac2, sev2, msg2)
	}
}

func TestFriendlyTrapOID(t *testing.T) {
	if got := friendlyTrapOID(".1.3.6.1.6.3.1.1.5.3"); got != "linkDown" {
		t.Fatalf("expected linkDown, got %q", got)
	}
	if got := friendlyTrapOID("1.3.6.1.6.3.1.1.5.4"); got != "linkUp" {
		t.Fatalf("expected linkUp, got %q", got)
	}
	if got := friendlyTrapOID(""); got != "snmpTrap" {
		t.Fatalf("expected snmpTrap, got %q", got)
	}
}

func TestParseSNMPv2cLinkDownTrap(t *testing.T) {
	// Minimal valid SNMPv2c Trap-PDU carrying snmpTrapOID.0 = linkDown (1.3.6.1.6.3.1.1.5.3)
	// OID 1.3.6.1.6.3.1.1.4.1.0 => 2b 06 01 06 03 01 01 04 01 00
	// OID 1.3.6.1.6.3.1.1.5.3   => 2b 06 01 06 03 01 01 05 03
	vb := []byte{
		0x30, 0x17,
		0x06, 0x0a, 0x2b, 0x06, 0x01, 0x06, 0x03, 0x01, 0x01, 0x04, 0x01, 0x00,
		0x06, 0x09, 0x2b, 0x06, 0x01, 0x06, 0x03, 0x01, 0x01, 0x05, 0x03,
	}
	varbinds := append([]byte{0x30, byte(len(vb))}, vb...)
	pduBody := append([]byte{
		0x02, 0x01, 0x01, // req id
		0x02, 0x01, 0x00, // err status
		0x02, 0x01, 0x00, // err index
	}, varbinds...)
	pdu := append([]byte{0xA7, byte(len(pduBody))}, pduBody...)
	msgBody := append([]byte{
		0x02, 0x01, 0x01, // version v2c (1)
		0x04, 0x06, 'p', 'u', 'b', 'l', 'i', 'c',
	}, pdu...)
	pkt := append([]byte{0x30, byte(len(msgBody))}, msgBody...)

	sev, tag, msg := ParseSNMPTrap(pkt)
	if sev != "critical" {
		t.Fatalf("expected critical severity for linkDown, got %q", sev)
	}
	if tag != "linkDown" {
		t.Fatalf("expected tag linkDown, got %q", tag)
	}
	if !strings.Contains(msg, "1.3.6.1.6.3.1.1.5.3") {
		t.Fatalf("expected linkDown OID in message, got %q", msg)
	}
}

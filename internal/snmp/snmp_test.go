package snmp

import (
	"context"
	"net"
	"testing"
	"time"
)

func TestBEREncodeDecodeOID(t *testing.T) {
	oids := []string{
		"1.3.6.1.2.1.1.1.0",
		"1.3.6.1.4.1.14988.1.1.3.10.0",
		"1.0.8802.1.1.2.1.4.1.1.9",
	}
	for _, oid := range oids {
		enc, err := encodeOID(oid)
		if err != nil {
			t.Fatalf("encodeOID(%s): %v", oid, err)
		}
		tag, payload, _, err := readTLV(enc, 0)
		if err != nil || tag != tagOID {
			t.Fatalf("readTLV(%s): tag=0x%02x err=%v", oid, tag, err)
		}
		if got := decodeOID(payload); got != oid {
			t.Errorf("roundtrip %s -> %s", oid, got)
		}
	}
}

func TestSNMPGetAgainstMockUDPResponder(t *testing.T) {
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = pc.Close() }()

	go func() {
		buf := make([]byte, 2048)
		n, addr, err := pc.ReadFrom(buf)
		if err != nil {
			return
		}
		// Extract request ID from incoming packet and reply with sysDescr.
		_, msg, _, _ := readTLV(buf[:n], 0)
		_, _, pos, _ := readTLV(msg, 0)
		_, _, pos, _ = readTLV(msg, pos)
		_, pdu, _, _ := readTLV(msg, pos)
		_, reqB, _, _ := readTLV(pdu, 0)
		reqID := decodeInt(reqB)

		oidEnc, _ := encodeOID("1.3.6.1.2.1.1.1.0")
		vb := encodeTLV(tagSequence, append(oidEnc, encodeTLV(tagOctetString, []byte("RouterOS CCR2004"))...))
		var pduPay []byte
		pduPay = append(pduPay, encodeInt(reqID)...)
		pduPay = append(pduPay, encodeInt(0)...)
		pduPay = append(pduPay, encodeInt(0)...)
		pduPay = append(pduPay, encodeTLV(tagSequence, vb)...)
		var out []byte
		out = append(out, encodeInt(Version2c)...)
		out = append(out, encodeTLV(tagOctetString, []byte("public"))...)
		out = append(out, encodeTLV(pduGetResponse, pduPay)...)
		_, _ = pc.WriteTo(encodeTLV(tagSequence, out), addr)
	}()

	udpAddr := pc.LocalAddr().(*net.UDPAddr)
	c := &Client{Target: "127.0.0.1", Port: udpAddr.Port, Community: "public", Version: Version2c, Timeout: time.Second}
	vbs, err := c.Get(context.Background(), "1.3.6.1.2.1.1.1.0")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if len(vbs) != 1 || vbs[0].Str != "RouterOS CCR2004" {
		t.Fatalf("unexpected varbinds: %+v", vbs)
	}
	if v := VendorFromOIDOrDescr("1.3.6.1.4.1.14988.1", vbs[0].Str); v != "MikroTik" {
		t.Errorf("vendor = %q, want MikroTik", v)
	}
}

package dudefetch

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

// The two dialects of an SCP source (-f) transfer. Both were seen in the
// field: OpenSSH writes the record straight after the client ack, RouterOS
// writes a \x00 status byte first. Reading a fixed status byte swallowed the
// 'C' and failed with `unexpected scp header: "0644 10629120 dude.db"` — the
// exact report these tests pin down.

func TestReadSCPHeaderWithoutStatusByte(t *testing.T) {
	// RouterOS dialect: the record starts immediately.
	in := bytes.NewReader([]byte("C0644 10629120 dude.db\n"))
	header, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if header.kind != 'C' || header.mode != "0644" || header.size != 10629120 || header.name != "dude.db" {
		t.Fatalf("header: %+v", header)
	}
}

func TestReadSCPHeaderWithStatusByte(t *testing.T) {
	// OpenSSH dialect: \x00 first, then the record.
	in := bytes.NewReader(append([]byte{0}, []byte("C0644 10629120 dude.db\n")...))
	header, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if header.kind != 'C' || header.size != 10629120 || header.name != "dude.db" {
		t.Fatalf("header: %+v", header)
	}
}

func TestReadSCPHeaderSkipsStrayStatusBytes(t *testing.T) {
	in := bytes.NewReader(append([]byte{0, 0, 0}, []byte("C0600 42 backup.db\n")...))
	header, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if header.kind != 'C' || header.size != 42 || header.name != "backup.db" {
		t.Fatalf("header: %+v", header)
	}
}

func TestReadSCPHeaderTimeRecordThenFile(t *testing.T) {
	// A 'T' record can precede the file record.
	in := bytes.NewReader([]byte("T1700000000 0 1700000000 0\nC0644 7 dude.db\n"))
	first, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse T: %v", err)
	}
	if first.kind != 'T' {
		t.Fatalf("first header: %+v", first)
	}
	second, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse C: %v", err)
	}
	if second.kind != 'C' || second.size != 7 {
		t.Fatalf("second header: %+v", second)
	}
}

func TestReadSCPHeaderErrorRecord(t *testing.T) {
	// scp -f reports "no such file" as \x01 + message on the channel.
	in := bytes.NewReader(append([]byte{1}, []byte("scp: /dude/dude.db: No such file\n")...))
	header, err := readSCPHeader(in)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if header.kind != 1 {
		t.Fatalf("kind: %d", header.kind)
	}
	if !strings.Contains(header.message, "No such file") {
		t.Fatalf("message: %q", header.message)
	}
}

func TestReadSCPHeaderRejectsGarbage(t *testing.T) {
	in := bytes.NewReader([]byte("not an scp record at all\n"))
	if _, err := readSCPHeader(in); err == nil {
		t.Fatal("garbage must be rejected")
	} else if !strings.Contains(err.Error(), "unexpected scp header") {
		t.Fatalf("error: %v", err)
	}
}

// The Dude database lives in the device's /dude directory on RouterOS; that
// path must be probed first so a MikroTik works without typing it.
func TestDefaultCandidatesIncludeRouterOSPath(t *testing.T) {
	if DefaultCandidates[0] != "/dude/dude.db" {
		t.Fatalf("first candidate = %q, want /dude/dude.db", DefaultCandidates[0])
	}
	found := false
	for _, candidate := range DefaultCandidates {
		if candidate == "/dudr/dude.db" {
			found = true
		}
	}
	if !found {
		t.Fatal("the reported /dudr/dude.db variant must stay in the probe list")
	}
}

func TestDownloadTimeoutGivesTheTransferRoom(t *testing.T) {
	if got := downloadTimeout(20 * time.Second); got != 5*time.Minute {
		t.Fatalf("downloadTimeout(20s) = %v", got)
	}
	if got := downloadTimeout(10 * time.Minute); got != 30*time.Minute {
		t.Fatalf("downloadTimeout(10m) = %v", got)
	}
}

func TestShellQuote(t *testing.T) {
	if got := shellQuote("/dude/dude.db"); got != "/dude/dude.db" {
		t.Fatalf("plain path: %q", got)
	}
	if got := shellQuote("/my dir/dude.db"); got != "'/my dir/dude.db'" {
		t.Fatalf("spaced path: %q", got)
	}
}

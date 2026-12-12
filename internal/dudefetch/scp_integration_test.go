package dudefetch

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// The reported production failure was `unexpected scp header:
// "0644 10629120 dude.db"`: a RouterOS source writes the record straight
// after the client ack, so a fixed status-byte read swallowed the 'C'. These
// tests run Fetch end to end against a real SSH server speaking each
// dialect, which is the only way to pin the protocol down.

type scpDialect int

const (
	// dialectNoStatus writes the record immediately after the ack (RouterOS).
	dialectNoStatus scpDialect = iota
	// dialectStatus writes a \x00 before the record (other implementations).
	dialectStatus
)

// startSCPServer runs an SSH server that answers `scp -f -- <path>` for the
// served path and an error record for anything else.
func startSCPServer(t *testing.T, dialect scpDialect, served string, payload []byte) (string, int) {
	t.Helper()

	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	config := &ssh.ServerConfig{
		PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) {
			return &ssh.Permissions{}, nil
		},
	}
	config.AddHostKey(signer)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })

	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go serveSSH(conn, config, dialect, served, payload)
		}
	}()

	host, portText, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	return host, port
}

func serveSSH(conn net.Conn, config *ssh.ServerConfig, dialect scpDialect, served string, payload []byte) {
	serverConn, chans, requests, err := ssh.NewServerConn(conn, config)
	if err != nil {
		return
	}
	go ssh.DiscardRequests(requests)
	defer serverConn.Close()

	for newChannel := range chans {
		if newChannel.ChannelType() != "session" {
			_ = newChannel.Reject(ssh.UnknownChannelType, "only session channels")
			continue
		}
		channel, channelRequests, err := newChannel.Accept()
		if err != nil {
			continue
		}
		go func() {
			defer channel.Close()
			for request := range channelRequests {
				if request.Type != "exec" {
					_ = request.Reply(false, nil)
					continue
				}
				var exec struct {
					Value string
				}
				_ = ssh.Unmarshal(request.Payload, &exec)
				_ = request.Reply(true, nil)
				speakSCP(channel, dialect, exec.Value, served, payload)
				// Real scp reports its exit status before closing; the
				// client's Wait() needs it.
				_, _ = channel.SendRequest("exit-status", false,
					ssh.Marshal(struct{ Status uint32 }{0}))
				return
			}
		}()
	}
}

// speakSCP plays the source side of one transfer.
func speakSCP(channel ssh.Channel, dialect scpDialect, command, served string, payload []byte) {
	ack := make([]byte, 1)
	if _, err := io.ReadFull(channel, ack); err != nil { // client ready
		return
	}
	path := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(command), "scp -f --"))
	if path != served {
		// scp -f reports "not found" as an error record on the channel.
		_, _ = channel.Write(append([]byte{1}, []byte("scp: "+path+": No such file\n")...))
		_, _ = io.ReadFull(channel, ack)
		return
	}
	if dialect == dialectStatus {
		_, _ = channel.Write([]byte{0})
	}
	if _, err := fmt.Fprintf(channel, "C%04o %d dude.db\n", 0o644, len(payload)); err != nil {
		return
	}
	if _, err := io.ReadFull(channel, ack); err != nil { // ready for data
		return
	}
	_, _ = channel.Write(payload)
	_, _ = channel.Write([]byte{0}) // trailer
	_, _ = io.ReadFull(channel, ack)
}

func fetch(t *testing.T, host string, port int, remotePath string) (*Result, error) {
	t.Helper()
	return Fetch(context.Background(), Options{
		Host: host, Port: port, User: "admin", Password: "secret",
		RemotePath: remotePath, Timeout: 5 * time.Second,
	})
}

func TestFetchWithoutStatusByteDialect(t *testing.T) {
	payload := bytes.Repeat([]byte("dude-db-block-"), 400)
	host, port := startSCPServer(t, dialectNoStatus, "/dude/dude.db", payload)

	result, err := fetch(t, host, port, "/dude/dude.db")
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	defer os.Remove(result.LocalPath)

	got, err := os.ReadFile(result.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("payload mismatch: got %d bytes, want %d", len(got), len(payload))
	}
	if result.SourcePath != "/dude/dude.db" {
		t.Fatalf("source path: %q", result.SourcePath)
	}
	if result.HostKeyFingerprint == "" {
		t.Fatal("the host key fingerprint must be surfaced for verification")
	}
}

func TestFetchWithStatusByteDialect(t *testing.T) {
	payload := bytes.Repeat([]byte("x"), 1024)
	host, port := startSCPServer(t, dialectStatus, "/dude/dude.db", payload)

	result, err := fetch(t, host, port, "/dude/dude.db")
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	defer os.Remove(result.LocalPath)

	got, err := os.ReadFile(result.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("payload mismatch: %d bytes", len(got))
	}
}

// Without an explicit path the candidate list must reach the RouterOS
// location on the first probe — that probe used to report "not found" for a
// file that exists.
func TestFetchFindsRouterOSCandidate(t *testing.T) {
	payload := bytes.Repeat([]byte("y"), 2048)
	host, port := startSCPServer(t, dialectNoStatus, "/dude/dude.db", payload)

	result, err := fetch(t, host, port, "")
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	defer os.Remove(result.LocalPath)
	if result.SourcePath != "/dude/dude.db" {
		t.Fatalf("source path: %q", result.SourcePath)
	}
	got, err := os.ReadFile(result.LocalPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("payload mismatch: %d bytes", len(got))
	}
}

func TestFetchReportsMissingDatabase(t *testing.T) {
	host, port := startSCPServer(t, dialectNoStatus, "/somewhere-else.db", []byte("nope"))

	_, err := fetch(t, host, port, "/dude/dude.db")
	if err == nil {
		t.Fatal("a missing database must fail")
	}
	if !strings.Contains(err.Error(), "dude.db not found") {
		t.Fatalf("error: %v", err)
	}
	// The error must list the probed path so the operator can fix it.
	if !strings.Contains(err.Error(), "/dude/dude.db") {
		t.Fatalf("error must name the path: %v", err)
	}
}

func TestFetchRejectsIncompleteOptions(t *testing.T) {
	if _, err := Fetch(context.Background(), Options{}); err == nil {
		t.Fatal("missing options must be rejected")
	}
}

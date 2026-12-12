// Package dudefetch retrieves The Dude's SQLite database over SSH/SCP for
// the setup wizard's import step. The SSH password lives only in the request
// that carried it: this package never writes it to disk, logs or errors, and
// the downloaded database is deleted by the caller right after the import.
package dudefetch

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// Options describe the SSH target and (optionally) the remote path.
type Options struct {
	Host       string
	Port       int
	User       string
	Password   string
	RemotePath string // optional; when empty the candidate list is probed
	Timeout    time.Duration
}

// DefaultCandidates are the well-known locations of dude.db: The Dude on a
// Linux host, in Docker, and the file uploaded to RouterOS (scp serves the
// device's root as "/"). RouterOS with the The Dude package keeps the
// database in the device's /dude directory — that path must stay first: it
// is the one an operator hits on a MikroTik.
var DefaultCandidates = []string{
	"/dude/dude.db",
	"/dudr/dude.db",
	"dude.db",
	"/dude.db",
	"~/dude.db",
	"/data/dude.db",
	"/opt/thedude/dude.db",
	"/var/lib/thedude/dude.db",
	"/home/thedude/dude.db",
}

// Result of a successful fetch.
type Result struct {
	// LocalPath is a temporary file the caller must remove.
	LocalPath string
	// SourcePath is the remote path that contained the database (shown in
	// the wizard so the operator knows what was imported).
	SourcePath string
	// HostKeyFingerprint is the SSH host key fingerprint (SHA256), returned
	// for the operator to verify on first use (trust on first display).
	HostKeyFingerprint string
}

// Fetch connects with password authentication, locates dude.db and SCPs it
// to a local temporary file. It never logs the password.
func Fetch(ctx context.Context, opts Options) (*Result, error) {
	if opts.Host == "" || opts.User == "" || opts.Password == "" {
		return nil, fmt.Errorf("ssh host, user and password are required")
	}
	if opts.Port == 0 {
		opts.Port = 22
	}
	if opts.Timeout == 0 {
		opts.Timeout = 20 * time.Second
	}

	var fingerprint string
	config := &ssh.ClientConfig{
		User: opts.User,
		Auth: []ssh.AuthMethod{ssh.Password(opts.Password)},
		// Trust-on-first-display: the fingerprint is surfaced to the
		// operator in the wizard response instead of being silently
		// ignored. Production deployments should pin host keys.
		HostKeyCallback: func(hostname string, remote net.Addr, key ssh.PublicKey) error {
			fingerprint = ssh.FingerprintSHA256(key)
			return nil
		},
		Timeout: opts.Timeout,
	}
	dialer := net.Dialer{Timeout: opts.Timeout}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(opts.Host, strconv.Itoa(opts.Port)))
	if err != nil {
		return nil, fmt.Errorf("ssh connect: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(opts.Timeout))
	sshConn, chans, reqs, err := ssh.NewClientConn(conn, opts.Host, config)
	if err != nil {
		return nil, fmt.Errorf("ssh handshake: %w", err)
	}
	client := ssh.NewClient(sshConn, chans, reqs)
	defer client.Close()

	candidates := []string{}
	if opts.RemotePath != "" {
		candidates = append(candidates, opts.RemotePath)
	} else {
		candidates = append(candidates, DefaultCandidates...)
	}

	var source string
	for _, candidate := range candidates {
		ok, err := remoteFileExists(client, candidate)
		if err != nil {
			continue
		}
		if ok {
			source = candidate
			break
		}
	}
	if source == "" {
		return nil, fmt.Errorf("dude.db not found on %s (looked in: %s); set the path explicitly",
			opts.Host, strings.Join(candidates, ", "))
	}

	local, err := os.CreateTemp("", "dude-*.db")
	if err != nil {
		return nil, fmt.Errorf("local temp file: %w", err)
	}
	localPath := local.Name()
	local.Close()
	// The connect timeout is deliberately short; a 10 MB dude.db over a slow
	// link needs room, so the transfer gets its own (generous) deadline.
	_ = conn.SetDeadline(time.Now().Add(downloadTimeout(opts.Timeout)))
	if err := scpDownload(client, source, localPath); err != nil {
		_ = os.Remove(localPath)
		return nil, fmt.Errorf("scp %s: %w", source, err)
	}
	info, err := os.Stat(localPath)
	if err != nil || info.Size() == 0 {
		_ = os.Remove(localPath)
		return nil, fmt.Errorf("downloaded database is empty")
	}
	return &Result{
		LocalPath:          localPath,
		SourcePath:         source,
		HostKeyFingerprint: fingerprint,
	}, nil
}

// downloadTimeout is the deadline used while the file transfers: the
// connect timeout stays short, but a 10 MB dude.db on a slow link needs room.
func downloadTimeout(connect time.Duration) time.Duration {
	if connect > 5*time.Minute {
		return connect * 3
	}
	return 5 * time.Minute
}

// remoteFileExists probes a candidate path. RouterOS has no shell that can
// answer test -f, so it starts an SCP source transfer and inspects the first
// record: a "C" record means the file exists, an error record (\x01/\x02)
// means it does not (scp -f reports errors on the protocol channel, not on
// stderr).
func remoteFileExists(client *ssh.Client, path string) (bool, error) {
	session, err := client.NewSession()
	if err != nil {
		return false, err
	}
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return false, err
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		return false, err
	}
	if err := session.Start("scp -f -- " + shellQuote(path)); err != nil {
		return false, err
	}
	if _, err := stdin.Write([]byte{0}); err != nil { // initial ack
		return false, err
	}
	header, err := readSCPHeader(stdout)
	if err != nil {
		return false, err
	}
	if header.kind != 'C' && header.kind != 'T' {
		// Error record: the message was consumed by the parser; just
		// acknowledge so the remote can finish.
		_, _ = stdin.Write([]byte{0})
		_ = session.Wait()
		return false, nil
	}
	// The file exists; abort before any data flows.
	_, _ = stdin.Write([]byte{0})
	_ = session.Close()
	return true, nil
}

// scpHeader is one parsed record of an SCP source (-f) transfer.
type scpHeader struct {
	kind    byte   // 'C' file record, 'T' time record, 1/2 error record
	mode    string // "0644"
	size    int64
	name    string
	message string // error records only
	raw     []byte // full record, for error messages
}

// readSCPHeader reads the next record of an SCP source transfer.
//
// Implementations disagree about a leading status byte: OpenSSH's source
// waits for the client ack and then writes "C<mode> <size> <name>\n"
// directly, while others (RouterOS among them) write a \x00 first. Reading a
// fixed status byte therefore swallows the 'C' and the rest of the line no
// longer looks like a header — the reported failure
// `unexpected scp header: "0644 10629120 dude.db"` is exactly that. Both
// dialects are accepted here, and the same parser backs the existence probe
// and the download so they cannot drift apart again.
func readSCPHeader(r io.Reader) (*scpHeader, error) {
	var line []byte
	for {
		first := make([]byte, 1)
		if _, err := io.ReadFull(r, first); err != nil {
			return nil, fmt.Errorf("read scp header: %w", err)
		}
		// Status bytes (and stray newlines) only announce the record; skip
		// them one at a time so a run of them cannot be swallowed by the
		// line reader.
		if first[0] == 0 || first[0] == '\n' {
			continue
		}
		rest, err := readLine(r)
		if err != nil {
			return nil, err
		}
		line = append([]byte{first[0]}, rest...)
		break
	}

	switch line[0] {
	case 1, 2:
		return &scpHeader{kind: line[0], message: strings.TrimSpace(string(line[1:])), raw: line}, nil
	case 'T', 'D':
		// Time (or directory) record: the file record comes next.
		return &scpHeader{kind: line[0], raw: line}, nil
	case 'C':
		fields := strings.Fields(string(line))
		if len(fields) < 3 {
			return nil, fmt.Errorf("unexpected scp header: %q", string(line))
		}
		size, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("invalid scp size in header %q: %w", string(line), err)
		}
		return &scpHeader{
			kind: 'C', mode: strings.TrimPrefix(fields[0], "C"),
			size: size, name: fields[2], raw: line,
		}, nil
	default:
		return nil, fmt.Errorf("unexpected scp header: %q", string(line))
	}
}

// scpDownload performs an SCP source (-f) download of one file.
func scpDownload(client *ssh.Client, remote, local string) error {
	session, err := client.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()

	stdin, err := session.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := session.StderrPipe()
	if err != nil {
		return err
	}
	if err := session.Start("scp -f -- " + shellQuote(remote)); err != nil {
		return err
	}

	if _, err := stdin.Write([]byte{0}); err != nil {
		return err
	}
	header, err := readSCPHeader(stdout)
	if err != nil {
		return err
	}
	// A 'T' record (timestamps) may precede the file record.
	for header.kind == 'T' || header.kind == 'D' {
		header, err = readSCPHeader(stdout)
		if err != nil {
			return err
		}
	}
	if header.kind == 1 || header.kind == 2 {
		message := header.message
		if message == "" {
			msg, _ := io.ReadAll(io.LimitReader(stderr, 1024))
			message = strings.TrimSpace(string(msg))
		}
		return fmt.Errorf("remote error: %s", message)
	}
	if header.kind != 'C' {
		return fmt.Errorf("unexpected scp header: %q", string(header.raw))
	}
	if _, err := stdin.Write([]byte{0}); err != nil { // ready for data
		return err
	}
	out, err := os.OpenFile(local, os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.CopyN(out, stdout, header.size); err != nil {
		return fmt.Errorf("read file data: %w", err)
	}
	trailer := make([]byte, 1)
	if _, err := io.ReadFull(stdout, trailer); err != nil {
		return fmt.Errorf("read scp trailer: %w", err)
	}
	if _, err := stdin.Write([]byte{0}); err != nil { // ack
		return err
	}
	if err := session.Wait(); err != nil {
		return err
	}
	return nil
}

func readLine(r io.Reader) ([]byte, error) {
	var line []byte
	one := make([]byte, 1)
	for {
		if _, err := io.ReadFull(r, one); err != nil {
			return nil, err
		}
		if one[0] == '\n' {
			return line, nil
		}
		line = append(line, one[0])
		if len(line) > 512 {
			return nil, fmt.Errorf("scp header too long")
		}
	}
}

// shellQuote keeps remote paths with spaces safe for the scp invocation.
func shellQuote(path string) string {
	if path == "" {
		return "''"
	}
	if strings.ContainsAny(path, " \t\n'\"\\$`|&;<>()*?[]{}!") {
		return "'" + strings.ReplaceAll(path, "'", `'\''`) + "'"
	}
	return path
}

// TempName returns the base name of a fetched file (for import messages).
func TempName(path string) string {
	return filepath.Base(path)
}

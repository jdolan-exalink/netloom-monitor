package monitoring

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/monitorloom/monitorloom/internal/model"
)

func TestExtendedProbes_MySQL_Postgres_SSH_FTP_Redis_IIS_UniFi(t *testing.T) {
	ctx := context.Background()

	// 1. MySQL greeting server
	mysqlLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer mysqlLn.Close()
	go func() {
		for {
			c, err := mysqlLn.Accept()
			if err != nil {
				return
			}
			// 4-byte header + proto(10) + "10.11.6-MariaDB\0"
			pkt := append([]byte{0x15, 0x00, 0x00, 0x00, 0x0a}, []byte("10.11.6-MariaDB\x00")...)
			_, _ = c.Write(pkt)
			_ = c.Close()
		}
	}()
	res := ExecuteMonitor(ctx, model.Monitor{Kind: "mysql", Target: mysqlLn.Addr().String(), TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected mysql OK, got %+v", res)
	}

	// 2. PostgreSQL SSLRequest responder
	pgLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer pgLn.Close()
	go func() {
		for {
			c, err := pgLn.Accept()
			if err != nil {
				return
			}
			buf := make([]byte, 8)
			_, _ = c.Read(buf)
			_, _ = c.Write([]byte{'S'})
			_ = c.Close()
		}
	}()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "postgresql", Target: pgLn.Addr().String(), TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected postgresql OK, got %+v", res)
	}

	// 3. SSH banner responder
	sshLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer sshLn.Close()
	go func() {
		for {
			c, err := sshLn.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("SSH-2.0-OpenSSH_9.6p1\r\n"))
			_ = c.Close()
		}
	}()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "ssh", Target: sshLn.Addr().String(), TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected ssh OK, got %+v", res)
	}

	// 4. FTP banner responder
	ftpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ftpLn.Close()
	go func() {
		for {
			c, err := ftpLn.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("220 vsFTPd 3.0.5 ready\r\n"))
			_ = c.Close()
		}
	}()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "ftp", Target: ftpLn.Addr().String(), TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected ftp OK, got %+v", res)
	}

	// 5. Redis PING -> +PONG responder
	redisLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer redisLn.Close()
	go func() {
		for {
			c, err := redisLn.Accept()
			if err != nil {
				return
			}
			buf := make([]byte, 16)
			_, _ = c.Read(buf)
			_, _ = c.Write([]byte("+PONG\r\n"))
			_ = c.Close()
		}
	}()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "redis", Target: redisLn.Addr().String(), TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected redis OK, got %+v", res)
	}

	// 6. IIS HTTP server (including 401 Windows Auth!)
	iisSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Server", "Microsoft-IIS/10.0")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer iisSrv.Close()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "iis", Target: iisSrv.URL, TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected iis OK, got %+v", res)
	}

	// 7. UniFi Controller /status HTTPS server
	unifiSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"meta":{"rc":"ok","server_version":"8.4.59"}}`))
	}))
	defer unifiSrv.Close()
	res = ExecuteMonitor(ctx, model.Monitor{Kind: "unifi", Target: unifiSrv.URL, TimeoutMS: 2000})
	if !res.OK {
		t.Fatalf("expected unifi OK, got %+v", res)
	}

	// 8. Validate IsValidMonitorKind for key requested protocols
	for _, k := range []string{"mysql", "postgresql", "iis", "https", "http", "ssh", "telnet", "ftp", "unifi", "netbird", "wireguard", "smtp", "imap", "pop3", "rdp", "smb", "ldap", "redis", "mssql", "mongodb", "ntp"} {
		if !IsValidMonitorKind(k) {
			t.Fatalf("expected kind %q to be valid", k)
		}
	}
}

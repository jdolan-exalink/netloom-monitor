package monitoring

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/monitorloom/monitorloom/internal/model"
)

func TestExecuteMonitorTCPAndHTTP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	tcpRes := ExecuteMonitor(context.Background(), model.Monitor{
		Kind: "tcp", Target: ln.Addr().String(), TimeoutMS: 1000,
	})
	if !tcpRes.OK || tcpRes.Metric != "latency_ms" {
		t.Fatalf("TCP probe failed: %+v", tcpRes)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	httpRes := ExecuteMonitor(context.Background(), model.Monitor{
		Kind: "http", Target: srv.URL, TimeoutMS: 1000,
	})
	if !httpRes.OK {
		t.Fatalf("HTTP probe failed: %+v", httpRes)
	}
}

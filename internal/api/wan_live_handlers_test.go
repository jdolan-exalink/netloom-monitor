package api

import (
	"context"
	"net"
	"testing"
	"time"

	"github.com/monitorloom/monitorloom/internal/store"
)

func TestWanLiveSamplerEmptyIP(t *testing.T) {
	s := newWanLiveSampler("public")
	got := s.sampleOne(context.Background(), store.LinkTrafficTarget{
		TenantID:      "t1",
		DeviceID:      "d1",
		InterfaceID:   "if1",
		InterfaceName: "ether6-WAN",
		IfIndex:       6,
	})
	if got.HasRate || got.Source != "unavailable" || got.Status != "unknown" {
		t.Fatalf("unexpected sample for empty IP: %+v", got)
	}
}

func TestWanLiveSamplerCacheCoalescing(t *testing.T) {
	s := newWanLiveSampler("public")
	now := time.Now().UTC()
	s.cache["if1"] = wanLiveCached{
		sample: WanLiveSample{
			DeviceID:    "d1",
			InterfaceID: "if1",
			Status:      "up",
			RxBps:       125_000_000,
			TxBps:       42_000_000,
			HasRate:     true,
			Source:      "snmp_live",
			SampledAt:   now,
		},
		fetchedAt: now,
	}

	got := s.sampleOne(context.Background(), store.LinkTrafficTarget{
		TenantID:    "t1",
		DeviceID:    "d1",
		PrimaryIP:   "192.0.2.1",
		InterfaceID: "if1",
		IfIndex:     6,
	})
	if !got.HasRate || got.RxBps != 125_000_000 || got.TxBps != 42_000_000 || got.Status != "up" {
		t.Fatalf("expected cached live reading, got: %+v", got)
	}

	// Ensure unreachable port gracefully falls back to cached sample within 10s.
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_ = pc.Close()
	s.cache["if1"] = wanLiveCached{
		sample:    got,
		fetchedAt: now.Add(-2 * time.Second),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	fallback := s.sampleOne(ctx, store.LinkTrafficTarget{
		TenantID:    "t1",
		DeviceID:    "d1",
		PrimaryIP:   "127.0.0.1",
		InterfaceID: "if1",
		IfIndex:     6,
	})
	if fallback.Source != "cached" || fallback.RxBps != 125_000_000 {
		t.Fatalf("expected cached fallback on SNMP timeout, got: %+v", fallback)
	}

	// Second call while inside negative backoff must return instantly (< 25ms)
	// without re-waiting on SNMP timeout.
	t0 := time.Now()
	fast := s.sampleOne(context.Background(), store.LinkTrafficTarget{
		TenantID:    "t1",
		DeviceID:    "d1",
		PrimaryIP:   "127.0.0.1",
		InterfaceID: "if1",
		IfIndex:     6,
	})
	if elapsed := time.Since(t0); elapsed > 25*time.Millisecond {
		t.Fatalf("expected negative backoff to short-circuit, took %v", elapsed)
	}
	if fast.Source != "cached" {
		t.Fatalf("expected cached sample during backoff, got %+v", fast)
	}
}

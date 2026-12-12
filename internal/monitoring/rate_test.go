package monitoring

import (
	"math"
	"testing"
	"time"
)

func TestRateCalculatorNormal(t *testing.T) {
	c := NewRateCalculator()
	at := time.Now().UTC()
	if _, ok := c.Derive("t", "i", "if_in_octets", 1000, at, math.MaxUint64); ok {
		t.Fatal("first sample must not derive a rate")
	}
	bps, ok := c.Derive("t", "i", "if_in_octets", 1000+1_000_000, at.Add(time.Second), math.MaxUint64)
	if !ok {
		t.Fatal("second sample should derive a rate")
	}
	if bps != 8_000_000 {
		t.Fatalf("expected 8 Mbps, got %f", bps)
	}
}

func TestRateCalculatorResetDoesNotSpike(t *testing.T) {
	c := NewRateCalculator()
	at := time.Now().UTC()
	c.Derive("t", "i", "if_in_octets", 5_000_000_000, at, math.MaxUint64)
	if bps, ok := c.Derive("t", "i", "if_in_octets", 0, at.Add(time.Second), math.MaxUint64); ok {
		t.Fatalf("reset must not derive a rate, got %f", bps)
	}
	if bps, ok := c.Derive("t", "i", "if_in_octets", 1_000_000, at.Add(2*time.Second), math.MaxUint64); !ok || bps != 8_000_000 {
		t.Fatalf("expected recovery rate 8 Mbps, got %f ok=%v", bps, ok)
	}
}

func TestRateCalculatorWrap32(t *testing.T) {
	c := NewRateCalculator()
	at := time.Now().UTC()
	max32 := float64(1 << 32)
	c.Derive("t", "i", "if_in_octets", max32-1, at, max32)
	bps, ok := c.Derive("t", "i", "if_in_octets", 100, at.Add(time.Second), max32)
	if !ok {
		t.Fatal("wrap should derive a rate")
	}
	// delta = (max - (max-1)) + 100 + 1 = 102 bytes => 816 bps
	if bps != 816 {
		t.Fatalf("expected 816 bps after wrap, got %f", bps)
	}
}

func TestRateCalculatorStaleGap(t *testing.T) {
	c := NewRateCalculator()
	at := time.Now().UTC()
	c.Derive("t", "i", "if_in_octets", 1000, at, math.MaxUint64)
	if bps, ok := c.Derive("t", "i", "if_in_octets", 2000, at.Add(11*time.Minute), math.MaxUint64); ok {
		t.Fatalf("stale gap must not derive a rate, got %f", bps)
	}
}

func TestRateCalculatorTenantIsolation(t *testing.T) {
	c := NewRateCalculator()
	at := time.Now().UTC()
	c.Derive("tenant-a", "i", "if_in_octets", 0, at, math.MaxUint64)
	if bps, ok := c.Derive("tenant-b", "i", "if_in_octets", 1_000_000, at.Add(time.Second), math.MaxUint64); ok {
		t.Fatalf("rate state must be scoped by tenant, got %f", bps)
	}
}

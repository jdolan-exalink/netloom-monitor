package api

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/snmp"
	"github.com/monitorloom/monitorloom/internal/store"
)

const (
	wanCounter64Max    = 18446744073709551615.0
	wanCounter32Max    = 4294967295.0
	wanLiveCacheTTL    = 750 * time.Millisecond
	wanSNMPTimeout     = 500 * time.Millisecond
	wanFailCooldown    = 30 * time.Second
	wanMaxConcurrency  = 24
)

// WanLiveSample is one 1-second real-time reading for a router/switch link interface.
// It is computed strictly in memory from live SNMP counter deltas so 1-second
// UI polling never bloats metric_samples or interferes with the 15s LinkPoller.
type WanLiveSample struct {
	DeviceID    string    `json:"device_id"`
	InterfaceID string    `json:"interface_id"`
	Status      string    `json:"status"`
	RxBps       float64   `json:"rx_bps"`
	TxBps       float64   `json:"tx_bps"`
	HasRate     bool      `json:"has_rate"`
	InOctets    uint64    `json:"in_octets,omitempty"`
	OutOctets   uint64    `json:"out_octets,omitempty"`
	Source      string    `json:"source"`
	SampledAt   time.Time `json:"sampled_at"`
}

// InternetProbeSample reports real WAN internet reachability, RTT latency,
// and rolling packet loss percentage measured against public resolvers.
type InternetProbeSample struct {
	Target        string    `json:"target"`
	OK            bool      `json:"ok"`
	LatencyMs     float64   `json:"latency_ms"`
	PacketLossPct float64   `json:"packet_loss_pct"`
	Samples       int       `json:"samples"`
	CheckedAt     time.Time `json:"checked_at"`
}

type wanLiveCached struct {
	sample    WanLiveSample
	fetchedAt time.Time
}

type wanLiveSampler struct {
	defaultCommunity string
	rates            *monitoring.RateCalculator

	mu        sync.Mutex
	cache     map[string]wanLiveCached
	ifIdxHint map[string]int
	failUntil map[string]time.Time
	ifaceMu   map[string]*sync.Mutex

	probeMu      sync.Mutex
	probeCache   *InternetProbeSample
	probeHistory []bool
}

func newWanLiveSampler(defaultCommunity string) *wanLiveSampler {
	comm := strings.TrimSpace(defaultCommunity)
	if comm == "" {
		comm = "public"
	}
	return &wanLiveSampler{
		defaultCommunity: comm,
		rates:            monitoring.NewRateCalculator(),
		cache:            map[string]wanLiveCached{},
		ifIdxHint:        map[string]int{},
		failUntil:        map[string]time.Time{},
		ifaceMu:          map[string]*sync.Mutex{},
	}
}

// probeInternet measures live TCP RTT & rolling loss (last 20 probes, cached 3s)
// against 1.1.1.1:443 (with 8.8.8.8:443 fallback) so WAN latency & micro-drops
// are visible right inside the WAN widget even if the router port stays UP.
func (s *wanLiveSampler) probeInternet(ctx context.Context) InternetProbeSample {
	now := time.Now().UTC()
	s.probeMu.Lock()
	if s.probeCache != nil && now.Sub(s.probeCache.CheckedAt) < 3*time.Second {
		out := *s.probeCache
		s.probeMu.Unlock()
		return out
	}
	s.probeMu.Unlock()

	target := "1.1.1.1"
	ok := false
	var latencyMs float64
	dialer := net.Dialer{Timeout: 900 * time.Millisecond}
	for _, host := range []string{"1.1.1.1:443", "8.8.8.8:443"} {
		t0 := time.Now()
		conn, err := dialer.DialContext(ctx, "tcp", host)
		if err == nil {
			latencyMs = float64(time.Since(t0).Microseconds()) / 1000.0
			_ = conn.Close()
			target = strings.Split(host, ":")[0]
			ok = true
			break
		}
	}

	checkedAt := time.Now().UTC()
	s.probeMu.Lock()
	s.probeHistory = append(s.probeHistory, ok)
	if len(s.probeHistory) > 20 {
		s.probeHistory = s.probeHistory[len(s.probeHistory)-20:]
	}
	lost := 0
	for _, v := range s.probeHistory {
		if !v {
			lost++
		}
	}
	lossPct := 0.0
	if len(s.probeHistory) > 0 {
		lossPct = (float64(lost) / float64(len(s.probeHistory))) * 100.0
	}
	res := InternetProbeSample{
		Target:        target,
		OK:            ok,
		LatencyMs:     latencyMs,
		PacketLossPct: lossPct,
		Samples:       len(s.probeHistory),
		CheckedAt:     checkedAt,
	}
	s.probeCache = &res
	s.probeMu.Unlock()
	return res
}

func (s *wanLiveSampler) lockFor(ifaceID string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.ifaceMu[ifaceID]
	if m == nil {
		m = &sync.Mutex{}
		s.ifaceMu[ifaceID] = m
	}
	return m
}

func (s *wanLiveSampler) sampleOne(ctx context.Context, t store.LinkTrafficTarget) WanLiveSample {
	// Serialize polls per interface so simultaneous requests coalesce onto the
	// 750ms cache instead of hitting the router twice in the same millisecond.
	imu := s.lockFor(t.InterfaceID)
	imu.Lock()
	defer imu.Unlock()

	now := time.Now().UTC()

	s.mu.Lock()
	if cached, ok := s.cache[t.InterfaceID]; ok && now.Sub(cached.fetchedAt) < wanLiveCacheTTL {
		s.mu.Unlock()
		return cached.sample
	}
	// Negative backoff: skip devices that recently failed SNMP so a single
	// non-SNMP or down host never stalls the entire 1-second map batch.
	if until, failed := s.failUntil[t.InterfaceID]; failed && now.Before(until) {
		var fallback WanLiveSample
		if cached, ok := s.cache[t.InterfaceID]; ok && now.Sub(cached.fetchedAt) < 10*time.Second {
			fallback = cached.sample
			fallback.Source = "cached"
		} else {
			fallback = WanLiveSample{
				DeviceID:    t.DeviceID,
				InterfaceID: t.InterfaceID,
				Status:      "unknown",
				Source:      "unavailable",
				SampledAt:   now,
			}
		}
		s.mu.Unlock()
		return fallback
	}
	hintIdx := s.ifIdxHint[t.InterfaceID]
	s.mu.Unlock()

	sample := WanLiveSample{
		DeviceID:    t.DeviceID,
		InterfaceID: t.InterfaceID,
		Status:      "unknown",
		Source:      "unavailable",
		SampledAt:   now,
	}

	ip := strings.TrimSpace(t.PrimaryIP)
	if ip == "" {
		return sample
	}
	comm := strings.TrimSpace(t.SNMPCommunity)
	if comm == "" {
		comm = s.defaultCommunity
	}

	client := snmp.New(ip, comm, wanSNMPTimeout)
	ifIndex := t.IfIndex
	if hintIdx > 0 {
		ifIndex = hintIdx
	}

	var (
		ctr snmp.InterfaceCounter
		err error
	)
	if ifIndex > 0 {
		ctr, err = client.PollInterfaceCounter(ctx, ifIndex)
	} else {
		err = context.Canceled // trigger name resolution below
	}

	// If the stored if_index is missing or stale/synthetic (e.g. imported from
	// The Dude with if_index=100003 instead of real SNMP ifIndex=10), resolve
	// the real SNMP ifIndex by interface name once and cache it in memory.
	if err != nil && strings.TrimSpace(t.InterfaceName) != "" {
		resolveCtx, resolveCancel := context.WithTimeout(ctx, 1500*time.Millisecond)
		resolved, rerr := client.ResolveInterfaceIndex(resolveCtx, t.InterfaceName)
		resolveCancel()
		if rerr == nil && resolved > 0 && resolved != ifIndex {
			ifIndex = resolved
			s.mu.Lock()
			s.ifIdxHint[t.InterfaceID] = resolved
			s.mu.Unlock()
			ctr, err = client.PollInterfaceCounter(ctx, resolved)
		}
	}

	if err != nil {
		s.mu.Lock()
		s.failUntil[t.InterfaceID] = time.Now().UTC().Add(wanFailCooldown)
		if cached, ok := s.cache[t.InterfaceID]; ok && now.Sub(cached.fetchedAt) < 10*time.Second {
			out := cached.sample
			out.Source = "cached"
			s.mu.Unlock()
			return out
		}
		s.mu.Unlock()
		return sample
	}

	sampledAt := time.Now().UTC()
	maxCounter := wanCounter32Max
	if ctr.Counter64 {
		maxCounter = wanCounter64Max
	}
	rxBps, rxOK := s.rates.Derive(t.TenantID, t.InterfaceID, "if_in_octets", float64(ctr.InOctets), sampledAt, maxCounter)
	txBps, txOK := s.rates.Derive(t.TenantID, t.InterfaceID, "if_out_octets", float64(ctr.OutOctets), sampledAt, maxCounter)

	sample = WanLiveSample{
		DeviceID:    t.DeviceID,
		InterfaceID: t.InterfaceID,
		Status:      ctr.Status,
		RxBps:       rxBps,
		TxBps:       txBps,
		HasRate:     rxOK || txOK,
		InOctets:    ctr.InOctets,
		OutOctets:   ctr.OutOctets,
		Source:      "snmp_live",
		SampledAt:   sampledAt,
	}

	s.mu.Lock()
	delete(s.failUntil, t.InterfaceID)
	s.cache[t.InterfaceID] = wanLiveCached{sample: sample, fetchedAt: sampledAt}
	s.mu.Unlock()
	return sample
}

func (a *API) handleMapLiveLinks(w http.ResponseWriter, r *http.Request, wanOnly bool) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}

	var ifaceIDs []string
	if raw := strings.TrimSpace(r.URL.Query().Get("interface_ids")); raw != "" {
		for _, part := range strings.Split(raw, ",") {
			id := strings.TrimSpace(part)
			if id == "" {
				continue
			}
			if !requireUUID(w, id) {
				return
			}
			ifaceIDs = append(ifaceIDs, id)
		}
	}

	ctx, cancel := contextWithTimeout(r, 3*time.Second)
	defer cancel()

	var (
		targets []store.LinkTrafficTarget
		err     error
	)
	if wanOnly {
		targets, err = a.store.MapWanLiveTargets(ctx, p.TenantID, mapID, ifaceIDs)
	} else {
		targets, err = a.store.MapLinkLiveTargets(ctx, p.TenantID, mapID, ifaceIDs)
	}
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	items := make([]WanLiveSample, len(targets))
	var probe InternetProbeSample
	sem := make(chan struct{}, wanMaxConcurrency)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		probe = a.wanLive.probeInternet(ctx)
	}()
	for i, target := range targets {
		wg.Add(1)
		sem <- struct{}{}
		go func(idx int, tgt store.LinkTrafficTarget) {
			defer wg.Done()
			defer func() { <-sem }()
			items[idx] = a.wanLive.sampleOne(ctx, tgt)
		}(i, target)
	}
	wg.Wait()

	writeJSON(w, http.StatusOK, map[string]any{
		"items":          items,
		"internet_probe": probe,
		"sampled_at":     time.Now().UTC(),
	})
}

// mapWanLive performs a lightweight parallel SNMP GET on WAN interfaces of the map.
func (a *API) mapWanLive(w http.ResponseWriter, r *http.Request) {
	a.handleMapLiveLinks(w, r, true)
}

// mapLinksLive performs a lightweight parallel SNMP GET on every bound link
// interface of the map (WAN + inter-device links) for 1-second real-time meters.
func (a *API) mapLinksLive(w http.ResponseWriter, r *http.Request) {
	a.handleMapLiveLinks(w, r, false)
}

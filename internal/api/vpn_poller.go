package api

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/store"
	"github.com/monitorloom/monitorloom/internal/vpn"
)

// vpnSampleRetention keeps the per-user history bounded: thirty days of
// one-minute samples is plenty for monthly usage reports.
const vpnSampleRetention = 30 * 24 * time.Hour

// StartVPNPoller visits every enabled VPN service on a timer, stores the
// peer snapshot and appends the traffic samples the charts read. Services
// are polled concurrently but each fetch has its own deadline so one slow
// provider never stalls the loop.
func (a *API) StartVPNPoller(ctx context.Context) {
	if a.sealer == nil {
		a.log.Warn("vpn poller disabled: CREDENTIAL_ENCRYPTION_KEY is not configured")
		return
	}
	a.log.Info("vpn services poller started", "interval", "15s")

	select {
	case <-ctx.Done():
		return
	case <-time.After(10 * time.Second):
	}

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		a.pollAllVPNServicesOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *API) pollAllVPNServicesOnce(ctx context.Context) {
	services, err := a.store.EnabledVPNServices(ctx)
	if err != nil {
		a.log.Warn("vpn poller could not list services", "error", err)
		return
	}
	now := time.Now().UTC()
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for i := range services {
		svc := services[i]
		if !svc.HasCredential {
			continue
		}
		// Each service carries its own cadence; the ticker only decides how
		// often we look at the list.
		if svc.IntervalSeconds > 0 && svc.LastCheckedAt != nil &&
			now.Sub(*svc.LastCheckedAt) < time.Duration(svc.IntervalSeconds)*time.Second {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			pctx, cancel := context.WithTimeout(ctx, 25*time.Second)
			defer cancel()
			result, _ := a.pollVPNService(pctx, &svc)
			if result == nil {
				return
			}
			if err := a.store.RecordVPNPoll(pctx, svc.TenantID, svc.ID, *result); err != nil {
				a.log.Warn("vpn poller could not persist result", "service", svc.Name, "error", err)
				return
			}
			a.hub.Broadcast(svc.TenantID, "", "vpn.service", map[string]any{
				"service_id": svc.ID,
				"name":       svc.Name,
				"kind":       svc.Kind,
				"status":     result.Status,
				"error":      result.Error,
				"online":     result.Online,
				"total":      result.Total,
				"rx_bytes":   result.RXBytes,
				"tx_bytes":   result.TXBytes,
				"checked_at": result.CheckedAt,
			})
			if a.alerts != nil {
				alertKey := "vpn|" + svc.ID
				if result.Status == "error" {
					msg := "Servicio VPN con error"
					if result.Error != "" {
						msg = msg + ": " + result.Error
					}
					a.alerts.EvaluateHysteresis(pctx, svc.TenantID, alertKey, svc.ID, svc.Name, "vpn_down", "critical", msg, 2)
				} else if result.Status == "ok" {
					a.alerts.Resolve(pctx, svc.TenantID, alertKey, svc.ID, svc.Name, "vpn_down", "Servicio VPN operativo nuevamente.")
				}
			}
		}()
	}
	wg.Wait()

	if purged, err := a.store.PurgeVPNSamples(ctx, time.Now().UTC().Add(-vpnSampleRetention)); err == nil && purged > 0 {
		a.log.Info("vpn sample retention", "purged", purged)
	}
}

// pollVPNService performs one read against a service and returns both the
// record to persist and the report for the caller (HTTP refresh or poller).
func (a *API) pollVPNService(ctx context.Context, svc *store.VPNService) (*store.VPNPollResult, vpnCheckReport) {
	now := time.Now().UTC()
	cfg, err := a.vpnServiceConfig(ctx, svc)
	if err != nil {
		return &store.VPNPollResult{
			Status: "error", Error: err.Error(), CheckedAt: now,
			Peers: svc.Peers, Capabilities: svc.Capabilities,
		}, vpnCheckReport{OK: false, Error: err.Error(), Device: svc.BaseURL, ServiceID: svc.ID}
	}
	// Windowed providers (NetBird events) report the span since the last
	// check so overlapping polls never double count.
	if svc.LastCheckedAt != nil {
		cfg.Since = *svc.LastCheckedAt
	}

	started := time.Now()
	snapshot, fetchErr := vpn.Check(ctx, cfg)
	report := vpnCheckReport{
		OK:        fetchErr == nil,
		TookMs:    time.Since(started).Milliseconds(),
		Device:    svc.BaseURL,
		ServiceID: svc.ID,
		FetchedAt: snapshot.FetchedAt,
	}
	if fetchErr != nil {
		report.Error = fetchErr.Error()
		report.ErrorCode, report.Hint = vpn.ClassifyError(svc.Kind, fetchErr)
		storedErr := report.Error
		if report.Hint != "" {
			storedErr = report.Hint
		}
		return &store.VPNPollResult{
			Status: "error", Error: storedErr, CheckedAt: now,
			Peers: svc.Peers, Capabilities: svc.Capabilities,
		}, report
	}

	peers := snapshot.Peers
	if !snapshot.Cumulative {
		peers = accumulateVPNPeers(ctx, a.store, svc.ID, peers)
	}
	enrichVPNPeerSessions(svc.Peers, svc.LastCheckedAt, now, peers)

	samples := make([]store.VPNSample, 0, len(peers))
	var totalRX, totalTX int64
	for i := range peers {
		peer := &peers[i]
		if peer.HasTraffic {
			totalRX += peer.RXBytes
			totalTX += peer.TXBytes
		}
		sample := store.VPNSample{
			TenantID: svc.TenantID, ServiceID: svc.ID, PeerID: peer.ID,
			UserName: peer.User, PeerName: peer.Name, Online: peer.Online,
			RecordedAt: now,
		}
		if peer.HasTraffic {
			rx, tx := peer.RXBytes, peer.TXBytes
			sample.RXBytes, sample.TXBytes = &rx, &tx
		}
		samples = append(samples, sample)
	}
	if err := a.store.InsertVPNSamples(ctx, samples); err != nil {
		a.log.Warn("vpn poller could not store samples", "service", svc.Name, "error", err)
	}

	encoded, err := json.Marshal(peers)
	if err != nil {
		encoded = []byte("[]")
	}
	report.Online = snapshot.Online
	report.Total = len(peers)
	report.HasTraffic = snapshot.HasTraffic
	if len(peers) > 5 {
		report.PeersSample = peers[:5]
	} else {
		report.PeersSample = peers
	}
	caps := vpn.Capabilities(svc.Kind, snapshot.HasTraffic)
	var rxBps, txBps float64
	hasBandwidth := false
	if snapshot.HasTraffic && svc.LastCheckedAt != nil {
		if elapsed := now.Sub(*svc.LastCheckedAt).Seconds(); elapsed >= 5 {
			if deltaRX := totalRX - svc.RXBytes; deltaRX >= 0 {
				rxBps = float64(deltaRX*8) / elapsed
				hasBandwidth = true
			}
			if deltaTX := totalTX - svc.TXBytes; deltaTX >= 0 {
				txBps = float64(deltaTX*8) / elapsed
				hasBandwidth = true
			}
		}
	}
	if !hasBandwidth {
		if devRX, devTX, ok := a.store.LatestVPNBandwidth(ctx, svc.TenantID, svc.DeviceID, svc.Kind); ok {
			rxBps, txBps = devRX, devTX
			hasBandwidth = true
			caps["bandwidth_source"] = "gateway_interface"
		}
	} else {
		caps["bandwidth_source"] = "vpn_counters"
	}
	if hasBandwidth {
		caps["has_bandwidth"] = true
		caps["rx_bps"] = rxBps
		caps["tx_bps"] = txBps
	}

	return &store.VPNPollResult{
		Status: "ok", Error: "", Online: snapshot.Online, Total: len(peers),
		RXBytes: totalRX, TXBytes: totalTX,
		Capabilities: json.RawMessage(mustJSON(caps)),
		Peers:        json.RawMessage(encoded),
		CheckedAt:    now,
	}, report
}

// accumulateVPNPeers turns windowed byte counters into cumulative ones by
// adding them to the newest stored sample of each peer. Providers that reset
// their counters start a fresh series instead of going backwards.
func accumulateVPNPeers(ctx context.Context, st *store.Store, serviceID string, peers []vpn.Peer) []vpn.Peer {
	previous, err := st.LastVPNSamples(ctx, serviceID)
	if err != nil || len(previous) == 0 {
		return peers
	}
	for i := range peers {
		base, ok := previous[peers[i].ID]
		if !ok {
			continue
		}
		if base.RXBytes != nil && *base.RXBytes >= 0 {
			peers[i].RXBytes += *base.RXBytes
		}
		if base.TXBytes != nil && *base.TXBytes >= 0 {
			peers[i].TXBytes += *base.TXBytes
		}
	}
	return peers
}

// enrichVPNPeerSessions preserves each online peer's session start time across
// polls (so the UI can display accurate "connected duration") and computes live
// per-peer RX/TX bitrates from counter deltas when available.
func enrichVPNPeerSessions(prevRaw json.RawMessage, prevCheckedAt *time.Time, now time.Time, peers []vpn.Peer) {
	prevByID := map[string]vpn.Peer{}
	if len(prevRaw) > 0 {
		var prevPeers []vpn.Peer
		if err := json.Unmarshal(prevRaw, &prevPeers); err == nil {
			for _, p := range prevPeers {
				if p.ID != "" {
					prevByID[p.ID] = p
				}
			}
		}
	}

	elapsed := 0.0
	if prevCheckedAt != nil {
		elapsed = now.Sub(*prevCheckedAt).Seconds()
	}

	for i := range peers {
		p := &peers[i]
		prev, hasPrev := prevByID[p.ID]

		if p.Online {
			if hasPrev && prev.Online && prev.ConnectedSince != nil && !prev.ConnectedSince.IsZero() {
				t := prev.ConnectedSince.UTC()
				p.ConnectedSince = &t
			} else if p.ConnectedSince == nil {
				started := now
				if hasPrev && prev.Online && prevCheckedAt != nil && !prevCheckedAt.IsZero() {
					started = prevCheckedAt.UTC()
				}
				p.ConnectedSince = &started
			}
		} else {
			p.ConnectedSince = nil
		}

		if p.HasTraffic && hasPrev && prev.HasTraffic && elapsed >= 5 {
			if deltaRX := p.RXBytes - prev.RXBytes; deltaRX >= 0 {
				p.RXBps = float64(deltaRX*8) / elapsed
			}
			if deltaTX := p.TXBytes - prev.TXBytes; deltaTX >= 0 {
				p.TXBps = float64(deltaTX*8) / elapsed
			}
		}
	}
}

func mustJSON(value any) []byte {
	encoded, err := json.Marshal(value)
	if err != nil {
		return []byte("{}")
	}
	return encoded
}

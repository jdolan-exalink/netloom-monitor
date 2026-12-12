package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/routeros"
	"github.com/monitorloom/monitorloom/internal/snmp"
)

func (a *API) extractSubmap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	var req struct {
		Name       string   `json:"name"`
		ElementIDs []string `json:"element_ids"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len(req.Name) > 100 {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required (1..100 chars)")
		return
	}
	if len(req.ElementIDs) == 0 {
		writeError(w, http.StatusBadRequest, "validation_error", "element_ids must not be empty")
		return
	}
	for _, eid := range req.ElementIDs {
		if !requireUUID(w, eid) {
			return
		}
	}

	res, err := a.store.ExtractSubmap(r.Context(), p.TenantID, mapID, req.Name, req.ElementIDs)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "map.submap_extracted", "map", res.Map.ID,
		map[string]any{"parent_map_id": mapID, "name": req.Name, "moved_elements": res.MovedElements}, clientIP(r))
	a.hub.Broadcast(p.TenantID, mapID, "map.updated", map[string]any{"map_id": mapID})
	writeJSON(w, http.StatusCreated, res)
}

func (a *API) mapSnapshot(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	at := time.Now().UTC()
	if raw := strings.TrimSpace(r.URL.Query().Get("at")); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "validation_error", "at must be RFC3339 timestamp")
			return
		}
		at = parsed.UTC()
	}
	snap, err := a.store.MapSnapshot(r.Context(), p.TenantID, mapID, at)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

type SuggestedLink struct {
	SourceElementID string `json:"source_element_id"`
	TargetElementID string `json:"target_element_id"`
	SourceName      string `json:"source_name"`
	TargetName      string `json:"target_name"`
	SourceInterface string `json:"source_interface,omitempty"`
	Protocol        string `json:"protocol"`
}

// suggestMapLinks polls live MikroTik MNDP/LLDP neighbors and SNMP LLDP/CDP
// tables on devices present in the map, matching discovered neighbors against
// other map elements and returning physical links not yet drawn.
func (a *API) suggestMapLinks(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	view, err := a.store.LoadMap(r.Context(), p.TenantID, mapID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}

	// Build lookup tables for all devices on this map.
	byIP := map[string]model.MapElement{}
	byMAC := map[string]model.MapElement{}
	byName := map[string]model.MapElement{}
	devElements := make([]model.MapElement, 0)
	for _, el := range view.Elements {
		if el.Kind != "device" || el.Device == nil {
			continue
		}
		devElements = append(devElements, el)
		if el.Device.PrimaryIP != "" {
			byIP[strings.ToLower(strings.TrimSpace(el.Device.PrimaryIP))] = el
		}
		if el.Device.MAC != "" {
			byMAC[strings.ToLower(strings.TrimSpace(el.Device.MAC))] = el
		}
		if el.Device.Hostname != "" {
			byName[strings.ToLower(strings.TrimSpace(el.Device.Hostname))] = el
		}
		if el.Device.Name != "" {
			byName[strings.ToLower(strings.TrimSpace(el.Device.Name))] = el
		}
	}

	existing := map[string]bool{}
	pairKey := func(aID, bID string) string {
		if aID < bID {
			return aID + "|" + bID
		}
		return bID + "|" + aID
	}
	for _, l := range view.Links {
		existing[pairKey(l.SourceElementID, l.TargetElementID)] = true
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	var (
		mu          sync.Mutex
		suggestions = []SuggestedLink{}
		seen        = map[string]bool{}
		wg          sync.WaitGroup
		sem         = make(chan struct{}, 10)
	)

	addSuggestion := func(src model.MapElement, dst model.MapElement, iface, proto string) {
		if src.ID == dst.ID {
			return
		}
		k := pairKey(src.ID, dst.ID)
		mu.Lock()
		defer mu.Unlock()
		if existing[k] || seen[k] {
			return
		}
		seen[k] = true
		suggestions = append(suggestions, SuggestedLink{
			SourceElementID: src.ID,
			TargetElementID: dst.ID,
			SourceName:      src.Device.Name,
			TargetName:      dst.Device.Name,
			SourceInterface: iface,
			Protocol:        proto,
		})
	}

	matchTarget := func(ip, mac, name string) (model.MapElement, bool) {
		if ip = strings.ToLower(strings.TrimSpace(ip)); ip != "" {
			if el, ok := byIP[ip]; ok {
				return el, true
			}
		}
		if mac = strings.ToLower(strings.TrimSpace(mac)); mac != "" {
			if el, ok := byMAC[mac]; ok {
				return el, true
			}
		}
		if name = strings.ToLower(strings.TrimSpace(name)); name != "" {
			if el, ok := byName[name]; ok {
				return el, true
			}
		}
		return model.MapElement{}, false
	}

	for _, el := range devElements {
		el := el
		if el.Device.PrimaryIP == "" {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()

			// 1. Try MikroTik REST /ip/neighbor if credentials exist for this device.
			if cfg, _, err := a.loadDeviceMikrotikConfig(ctx, p.TenantID, el.Device); err == nil && cfg != nil {
				client := routeros.New(cfg.Host, cfg.Port, cfg.Scheme, cfg.Username, cfg.Password, cfg.VerifyTLS)
				if neighs, err := client.Get(ctx, "/ip/neighbor"); err == nil {
					for _, row := range neighs {
						ip := stringField(row, "address", "address4")
						mac := stringField(row, "mac-address")
						ident := stringField(row, "identity")
						iface := stringField(row, "interface", "interface-name")
						if target, ok := matchTarget(ip, mac, ident); ok {
							addSuggestion(el, target, iface, "MNDP/LLDP")
						}
					}
					return
				}
			}

			// 2. Fallback: SNMP LLDP/CDP neighbor poll.
			community := nonEmpty(a.cfg.DefaultSNMPCommunity, "public")
			if len(el.Device.Config) > 0 {
				var cfg map[string]any
				if json.Unmarshal(el.Device.Config, &cfg) == nil {
					if c, ok := cfg["snmp_community"].(string); ok && strings.TrimSpace(c) != "" {
						community = strings.TrimSpace(c)
					}
				}
			}
			c := snmp.New(el.Device.PrimaryIP, community, 2*time.Second)
			for _, n := range c.PollNeighbors(ctx) {
				if target, ok := matchTarget("", "", n.RemoteName); ok {
					addSuggestion(el, target, n.LocalPort, strings.ToUpper(nonEmpty(n.Protocol, "LLDP")))
				}
			}
		}()
	}
	wg.Wait()

	writeJSON(w, http.StatusOK, map[string]any{
		"items":   suggestions,
		"scanned": len(devElements),
	})
}

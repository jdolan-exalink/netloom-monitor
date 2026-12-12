package api

import (
	"crypto/subtle"
	"net"
	"net/http"
	"strings"

	"github.com/monitorloom/monitorloom/internal/store"
)

func (a *API) ingestSecurity(w http.ResponseWriter, r *http.Request) {
	provided := r.Header.Get("X-Worker-Token")
	if provided == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(a.cfg.WorkerToken)) != 1 {
		writeError(w, http.StatusUnauthorized, "unauthorized", "invalid worker token")
		return
	}
	var req store.IngestBatchInput
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if !requireUUID(w, req.TenantID, req.DeviceID) {
		return
	}
	for _, event := range req.Events {
		if event.SrcIP != "" && net.ParseIP(event.SrcIP) == nil {
			writeError(w, http.StatusBadRequest, "validation_error", "invalid src_ip")
			return
		}
		if event.DstIP != "" && net.ParseIP(event.DstIP) == nil {
			writeError(w, http.StatusBadRequest, "validation_error", "invalid dst_ip")
			return
		}
	}
	for _, block := range req.Blocks {
		if block.Alias == "" || net.ParseIP(block.IP) == nil {
			writeError(w, http.StatusBadRequest, "validation_error", "block requires alias and a valid ip")
			return
		}
	}
	result, err := a.store.IngestBatch(r.Context(), req)
	if err != nil {
		if err == store.ErrNotFound {
			writeError(w, http.StatusNotFound, "not_found", "tenant or device not found")
			return
		}
		if strings.Contains(err.Error(), "required") || strings.Contains(err.Error(), "valid") || strings.Contains(err.Error(), "exceeds") || strings.Contains(err.Error(), "no events") {
			writeError(w, http.StatusBadRequest, "validation_error", err.Error())
			return
		}
		a.handleStoreError(w, err)
		return
	}
	if result.Accepted > 0 {
		a.hub.Broadcast(req.TenantID, "", "security.batch", map[string]any{
			"device_id": req.DeviceID, "batch_id": result.BatchID,
			"accepted": result.Accepted, "duplicates": result.Duplicates,
		})
	}
	writeJSON(w, http.StatusOK, result)
}

func (a *API) listSecurityEvents(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	deviceID := r.URL.Query().Get("device_id")
	if deviceID != "" && !requireUUID(w, deviceID) {
		return
	}
	srcIP := strings.TrimSpace(r.URL.Query().Get("src_ip"))
	if srcIP != "" && net.ParseIP(srcIP) == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid src_ip")
		return
	}
	events, err := a.store.SecurityEvents(r.Context(), p.TenantID, store.SecurityFilter{
		DeviceID: deviceID,
		Kind:     r.URL.Query().Get("kind"),
		SrcIP:    srcIP,
		Limit:    parseLimit(r, 100),
		Offset:   parseOffset(r),
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": events})
}

func (a *API) securitySummary(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	summary, err := a.store.SecuritySummary(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (a *API) securityIP(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	ip := strings.TrimSpace(r.URL.Query().Get("ip"))
	if ip == "" || net.ParseIP(ip) == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "a valid ip query parameter is required")
		return
	}
	detail, err := a.store.IPDetail(r.Context(), p.TenantID, ip)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (a *API) securityBlocks(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	deviceID := r.URL.Query().Get("device_id")
	if deviceID != "" && !requireUUID(w, deviceID) {
		return
	}
	items, err := a.store.BlockSnapshots(r.Context(), p.TenantID, deviceID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

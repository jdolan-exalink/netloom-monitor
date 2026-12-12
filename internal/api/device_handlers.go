package api

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/store"
)

type createDeviceRequest struct {
	SiteID    string `json:"site_id"`
	Name      string `json:"name"`
	Hostname  string `json:"hostname"`
	Vendor    string `json:"vendor"`
	Model     string `json:"model"`
	OS        string `json:"os"`
	PrimaryIP string `json:"primary_ip"`
	MAC       string `json:"mac"`
	Source    string `json:"source"`
	Approved  *bool  `json:"approved"`
}

func (a *API) listDevices(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	filter := store.DeviceFilter{
		SiteID:   r.URL.Query().Get("site_id"),
		Status:   r.URL.Query().Get("status"),
		Query:    strings.TrimSpace(r.URL.Query().Get("q")),
		Approved: parseApproved(r),
	}
	if filter.SiteID != "" && !requireUUID(w, filter.SiteID) {
		return
	}
	devices, err := a.store.Devices(r.Context(), p.TenantID, filter)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": devices})
}

func (a *API) getDevice(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	device, err := a.store.Device(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, device)
}

func (a *API) createDevice(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req createDeviceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required")
		return
	}
	if !requireUUID(w, req.SiteID) {
		return
	}
	okSite, err := a.store.SiteBelongsToTenant(r.Context(), p.TenantID, req.SiteID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	if !okSite {
		writeError(w, http.StatusBadRequest, "validation_error", "site not found")
		return
	}
	if req.PrimaryIP != "" && net.ParseIP(req.PrimaryIP) == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "primary_ip is not a valid IP address")
		return
	}
	source := strings.TrimSpace(req.Source)
	if source == "" {
		source = "manual"
	}
	switch source {
	case "manual", "discovered", "agent":
	default:
		writeError(w, http.StatusBadRequest, "validation_error", "invalid source")
		return
	}
	approved := true
	if req.Approved != nil {
		approved = *req.Approved
	} else if source == "discovered" {
		approved = false
	}
	device, err := a.store.CreateDevice(r.Context(), p.TenantID, store.CreateDeviceInput{
		SiteID: req.SiteID, Name: req.Name, Hostname: req.Hostname, Vendor: req.Vendor,
		Model: req.Model, OS: req.OS, PrimaryIP: req.PrimaryIP, MAC: req.MAC,
		Source: source, Approved: approved,
	})
	if err != nil {
		if err == store.ErrConflict {
			writeError(w, http.StatusConflict, "conflict", "a device with that name or IP already exists in the site")
			return
		}
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.AddEvent(r.Context(), p.TenantID, &device.ID, "inventory.device.created", "info",
		fmt.Sprintf("Dispositivo %s creado", device.Name), "core")
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "device.created", "device", device.ID,
		map[string]any{"name": device.Name, "ip": device.PrimaryIP, "source": source}, clientIP(r))
	a.hub.Broadcast(p.TenantID, "", "device.created", device)
	writeJSON(w, http.StatusCreated, device)
}

type patchDeviceRequest struct {
	Name             *string         `json:"name"`
	Hostname         *string         `json:"hostname"`
	Vendor           *string         `json:"vendor"`
	Model            *string         `json:"model"`
	OS               *string         `json:"os"`
	PrimaryIP        *string         `json:"primary_ip"`
	MAC              *string         `json:"mac"`
	Status           string          `json:"status"`
	SecurityStatus   string          `json:"security_status"`
	ParentDeviceID   *string         `json:"parent_device_id"`
	Lat              *float64        `json:"lat"`
	Lng              *float64        `json:"lng"`
	ClearGeo         bool            `json:"clear_geo"`
	MaintenanceUntil *time.Time      `json:"maintenance_until"`
	ClearMaintenance bool            `json:"clear_maintenance"`
	Config           json.RawMessage `json:"config"`
}

func (a *API) patchDevice(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	var req patchDeviceRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	hasField := req.Status != "" || req.SecurityStatus != "" || req.Name != nil || req.Hostname != nil ||
		req.Vendor != nil || req.Model != nil || req.OS != nil || req.PrimaryIP != nil || req.MAC != nil ||
		req.ParentDeviceID != nil || req.Lat != nil || req.Lng != nil || req.ClearGeo ||
		req.MaintenanceUntil != nil || req.ClearMaintenance || len(req.Config) > 0
	if !hasField {
		writeError(w, http.StatusBadRequest, "validation_error", "nothing to update")
		return
	}
	if req.Status != "" && !store.IsValidStatus(req.Status) {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid status")
		return
	}
	if req.SecurityStatus != "" {
		switch req.SecurityStatus {
		case "clear", "watch", "incident":
		default:
			writeError(w, http.StatusBadRequest, "validation_error", "invalid security_status")
			return
		}
	}
	if req.PrimaryIP != nil && strings.TrimSpace(*req.PrimaryIP) != "" && net.ParseIP(strings.TrimSpace(*req.PrimaryIP)) == nil {
		writeError(w, http.StatusBadRequest, "validation_error", "primary_ip is not a valid IP address")
		return
	}
	if req.ParentDeviceID != nil && *req.ParentDeviceID != "" && !requireUUID(w, *req.ParentDeviceID) {
		return
	}
	in := store.UpdateDeviceInput{
		Name: req.Name, Hostname: req.Hostname, Vendor: req.Vendor, Model: req.Model,
		OS: req.OS, PrimaryIP: req.PrimaryIP, MAC: req.MAC,
		ParentDeviceID: req.ParentDeviceID, Lat: req.Lat, Lng: req.Lng, ClearGeo: req.ClearGeo,
		MaintenanceUntil: req.MaintenanceUntil, ClearMaintenance: req.ClearMaintenance, Config: req.Config,
	}
	if req.Status != "" {
		in.Status = &req.Status
	}
	if req.SecurityStatus != "" {
		in.SecurityStatus = &req.SecurityStatus
	}
	device, err := a.store.UpdateDevice(r.Context(), p.TenantID, id, in)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.hub.Broadcast(p.TenantID, "", "device.status", map[string]any{
		"device_id": device.ID, "status": device.Status, "security_status": device.SecurityStatus,
	})
	writeJSON(w, http.StatusOK, device)
}

func (a *API) approveDevice(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	device, err := a.store.ApproveDevice(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.AddEvent(r.Context(), p.TenantID, &device.ID, "inventory.device.approved", "info",
		fmt.Sprintf("Dispositivo %s aprobado", device.Name), "core")
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "device.approved", "device", device.ID,
		map[string]any{"name": device.Name}, clientIP(r))
	a.hub.Broadcast(p.TenantID, "", "device.status", map[string]any{
		"device_id": device.ID, "status": device.Status, "approved": true,
	})
	writeJSON(w, http.StatusOK, device)
}

func (a *API) deviceInterfaces(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	if _, err := a.store.Device(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	items, err := a.store.Interfaces(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) deviceMetrics(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	interfaceID := r.URL.Query().Get("interface_id")
	if interfaceID != "" && !requireUUID(w, interfaceID) {
		return
	}
	if _, err := a.store.Device(r.Context(), p.TenantID, id); err != nil {
		a.handleStoreError(w, err)
		return
	}
	series, err := a.store.MetricSeries(r.Context(), p.TenantID, id, interfaceID, parseMinutes(r, 30))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"series": series})
}

func (a *API) deviceSecurityEvents(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	events, err := a.store.SecurityEvents(r.Context(), p.TenantID, store.SecurityFilter{
		DeviceID: id, Kind: r.URL.Query().Get("kind"), Limit: parseLimit(r, 50),
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": events})
}

func (a *API) deviceEvents(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "deviceID")
	if !requireUUID(w, id) {
		return
	}
	events, err := a.store.Events(r.Context(), p.TenantID, id, parseLimit(r, 50))
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": events})
}

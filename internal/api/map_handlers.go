package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/monitorloom/monitorloom/internal/store"
)

type createMapRequest struct {
	Name        string          `json:"name"`
	SiteID      string          `json:"site_id"`
	ParentMapID string          `json:"parent_map_id"`
	Background  json.RawMessage `json:"background"`
}

func (a *API) listMaps(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	maps, err := a.store.Maps(r.Context(), p.TenantID)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": maps})
}

func (a *API) getMap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "mapID")
	if !requireUUID(w, id) {
		return
	}
	view, err := a.store.LoadMap(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (a *API) createMap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	var req createMapRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required")
		return
	}
	if req.SiteID != "" && !requireUUID(w, req.SiteID) {
		return
	}
	if req.ParentMapID != "" && !requireUUID(w, req.ParentMapID) {
		return
	}
	m, err := a.store.CreateMap(r.Context(), p.TenantID, store.CreateMapInput{
		Name: req.Name, SiteID: req.SiteID, ParentMapID: req.ParentMapID, Background: req.Background,
	})
	if err != nil {
		if err == store.ErrConflict {
			writeError(w, http.StatusConflict, "conflict", "a map with that name already exists")
			return
		}
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

type patchMapRequest struct {
	Name       string          `json:"name"`
	Background json.RawMessage `json:"background"`
}

func (a *API) patchMap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "mapID")
	if !requireUUID(w, id) {
		return
	}
	var req patchMapRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	m, err := a.store.UpdateMap(r.Context(), p.TenantID, id, strings.TrimSpace(req.Name), req.Background)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, id)
	writeJSON(w, http.StatusOK, m)
}

type layoutRequest struct {
	Elements []store.LayoutUpdate `json:"elements"`
	ClientID string               `json:"client_id"`
}

func (a *API) saveLayout(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "mapID")
	if !requireUUID(w, id) {
		return
	}
	var req layoutRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if len(req.Elements) == 0 {
		writeError(w, http.StatusBadRequest, "validation_error", "elements are required")
		return
	}
	if len(req.Elements) > 1000 {
		writeError(w, http.StatusBadRequest, "validation_error", "too many elements in one batch")
		return
	}
	for _, el := range req.Elements {
		if !isUUID(el.ID) {
			writeError(w, http.StatusBadRequest, "validation_error", "invalid element id")
			return
		}
	}
	if err := a.store.SaveLayout(r.Context(), p.TenantID, id, req.Elements); err != nil {
		a.handleStoreError(w, err)
		return
	}
	summary, err := a.store.MapSummary(r.Context(), p.TenantID, id)
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.hub.Broadcast(p.TenantID, id, "map.updated", map[string]any{
		"map_id": id, "updated_at": summary.UpdatedAt, "origin": req.ClientID, "reason": "layout",
	})
	writeJSON(w, http.StatusOK, map[string]any{"map_id": id, "updated_at": summary.UpdatedAt})
}

type addElementRequest struct {
	Kind     string          `json:"kind"`
	DeviceID string          `json:"device_id"`
	Label    string          `json:"label"`
	X        float64         `json:"x"`
	Y        float64         `json:"y"`
	Width    float64         `json:"width"`
	Height   float64         `json:"height"`
	Config   json.RawMessage `json:"config"`
}

func (a *API) addElement(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	var req addElementRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	switch req.Kind {
	case "device", "note", "text", "shape", "image", "group", "portal", "network":
	default:
		writeError(w, http.StatusBadRequest, "validation_error", "invalid element kind")
		return
	}
	if req.DeviceID != "" && !requireUUID(w, req.DeviceID) {
		return
	}
	element, err := a.store.AddElement(r.Context(), p.TenantID, mapID, store.AddElementInput{
		Kind: req.Kind, DeviceID: req.DeviceID, Label: req.Label, X: req.X, Y: req.Y,
		Width: req.Width, Height: req.Height, Config: req.Config,
	})
	if err != nil {
		if err == store.ErrConflict {
			writeError(w, http.StatusConflict, "conflict", "that device is already on this map")
			return
		}
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusCreated, element)
}

func (a *API) deleteElement(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	elementID := chi.URLParam(r, "elementID")
	if !requireUUID(w, mapID, elementID) {
		return
	}
	if err := a.store.DeleteElement(r.Context(), p.TenantID, mapID, elementID); err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusNoContent, nil)
}

type patchElementRequest struct {
	Label  *string         `json:"label"`
	X      *float64        `json:"x"`
	Y      *float64        `json:"y"`
	Width  *float64        `json:"width"`
	Height *float64        `json:"height"`
	Config json.RawMessage `json:"config"`
}

func (a *API) patchElement(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	elementID := chi.URLParam(r, "elementID")
	if !requireUUID(w, mapID, elementID) {
		return
	}
	var req patchElementRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.Label == nil && req.X == nil && req.Y == nil && req.Width == nil && req.Height == nil && len(req.Config) == 0 {
		writeError(w, http.StatusBadRequest, "validation_error", "no fields to update")
		return
	}
	element, err := a.store.UpdateElement(r.Context(), p.TenantID, mapID, elementID, store.UpdateElementInput{
		Label: req.Label, X: req.X, Y: req.Y, Width: req.Width, Height: req.Height, Config: req.Config,
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusOK, element)
}

func (a *API) deleteMap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "mapID")
	if !requireUUID(w, id) {
		return
	}
	err := a.store.DeleteMap(r.Context(), p.TenantID, id)
	if err != nil {
		if errors.Is(err, store.ErrMapInUse) {
			writeError(w, http.StatusConflict, "map_in_use", err.Error())
			return
		}
		a.handleStoreError(w, err)
		return
	}
	_ = a.store.Audit(r.Context(), p.TenantID, p.UserID, p.Role, "map.deleted", "map", id, nil, clientIP(r))
	a.hub.Broadcast(p.TenantID, id, "map.updated", map[string]any{"map_id": id, "deleted": true})
	writeJSON(w, http.StatusNoContent, nil)
}

type createLinkRequest struct {
	SourceElementID   string          `json:"source_element_id"`
	TargetElementID   string          `json:"target_element_id"`
	SourceInterfaceID string          `json:"source_interface_id"`
	TargetInterfaceID string          `json:"target_interface_id"`
	SourceHandle      string          `json:"source_handle"`
	TargetHandle      string          `json:"target_handle"`
	Label             string          `json:"label"`
	Config            json.RawMessage `json:"config"`
}

func (a *API) createLink(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	var req createLinkRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if !requireUUID(w, req.SourceElementID, req.TargetElementID) {
		return
	}
	if req.SourceInterfaceID != "" && !requireUUID(w, req.SourceInterfaceID) {
		return
	}
	if req.TargetInterfaceID != "" && !requireUUID(w, req.TargetInterfaceID) {
		return
	}
	link, err := a.store.CreateLink(r.Context(), p.TenantID, mapID, store.CreateLinkInput{
		SourceElementID: req.SourceElementID, TargetElementID: req.TargetElementID,
		SourceInterfaceID: req.SourceInterfaceID, TargetInterfaceID: req.TargetInterfaceID,
		SourceHandle: req.SourceHandle, TargetHandle: req.TargetHandle, Label: req.Label, Config: req.Config,
	})
	if err != nil {
		if err == store.ErrConflict {
			writeError(w, http.StatusConflict, "conflict", "that link already exists")
			return
		}
		if err == store.ErrNotFound {
			a.handleStoreError(w, err)
			return
		}
		writeError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusCreated, link)
}

type patchLinkRequest struct {
	SourceInterfaceID *string         `json:"source_interface_id"`
	TargetInterfaceID *string         `json:"target_interface_id"`
	SourceHandle      *string         `json:"source_handle"`
	TargetHandle      *string         `json:"target_handle"`
	Label             *string         `json:"label"`
	Config            json.RawMessage `json:"config"`
}

func (a *API) patchLink(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	linkID := chi.URLParam(r, "linkID")
	if !requireUUID(w, mapID, linkID) {
		return
	}
	var req patchLinkRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if req.SourceInterfaceID != nil && *req.SourceInterfaceID != "" && !requireUUID(w, *req.SourceInterfaceID) {
		return
	}
	if req.TargetInterfaceID != nil && *req.TargetInterfaceID != "" && !requireUUID(w, *req.TargetInterfaceID) {
		return
	}
	link, err := a.store.UpdateLink(r.Context(), p.TenantID, mapID, linkID, store.UpdateLinkInput{
		SourceInterfaceID: req.SourceInterfaceID,
		TargetInterfaceID: req.TargetInterfaceID,
		SourceHandle:      req.SourceHandle,
		TargetHandle:      req.TargetHandle,
		Label:             req.Label,
		Config:            req.Config,
	})
	if err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusOK, link)
}

func (a *API) cloneMap(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	if !requireUUID(w, mapID) {
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "name is required")
		return
	}
	m, err := a.store.CloneMap(r.Context(), p.TenantID, mapID, req.Name)
	if err != nil {
		if err == store.ErrConflict {
			writeError(w, http.StatusConflict, "conflict", "a map with that name already exists")
			return
		}
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

func (a *API) deleteLink(w http.ResponseWriter, r *http.Request) {
	p, ok := a.requirePrincipal(w, r)
	if !ok {
		return
	}
	mapID := chi.URLParam(r, "mapID")
	linkID := chi.URLParam(r, "linkID")
	if !requireUUID(w, mapID, linkID) {
		return
	}
	if err := a.store.DeleteLink(r.Context(), p.TenantID, mapID, linkID); err != nil {
		a.handleStoreError(w, err)
		return
	}
	a.broadcastMapUpdated(p.TenantID, mapID)
	writeJSON(w, http.StatusNoContent, nil)
}

func (a *API) broadcastMapUpdated(tenantID, mapID string) {
	summary, err := a.store.MapSummary(context.Background(), tenantID, mapID)
	if err != nil {
		a.hub.Broadcast(tenantID, mapID, "map.updated", map[string]any{"map_id": mapID})
		return
	}
	a.hub.Broadcast(tenantID, mapID, "map.updated", map[string]any{
		"map_id": mapID, "updated_at": summary.UpdatedAt,
	})
}

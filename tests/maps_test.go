package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/monitorloom/monitorloom/internal/store"
)

// TestElementPatchAndMapDeletion covers the Phase 02 editor contract: element
// attributes are patched inside the tenant scope, invalid input is rejected
// before touching the database, and a map that still has submaps or portals
// cannot be deleted.
func TestElementPatchAndMapDeletion(t *testing.T) {
	st := setup(t)
	ctx := context.Background()

	note, err := st.AddElement(ctx, demoTenant, demoMap, store.AddElementInput{
		Kind: "note", Label: "nota inicial", X: 10, Y: 20,
		Config: json.RawMessage(`{"text":"hola"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if note.ID == "" {
		t.Fatal("note element has no id")
	}

	label := "nota editada"
	width, height := 320.0, 140.0
	patched, err := st.UpdateElement(ctx, demoTenant, demoMap, note.ID, store.UpdateElementInput{
		Label: &label, Width: &width, Height: &height,
		Config: json.RawMessage(`{"text":"edited","color":"#ff0000"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Label != label || patched.Width != width || patched.Height != height {
		t.Fatalf("patch not applied: %+v", patched)
	}
	if !bytes.Contains(patched.Config, []byte("edited")) {
		t.Fatalf("config not applied: %s", patched.Config)
	}

	// Cross-tenant patches must not reach the element.
	if _, err := st.UpdateElement(ctx, acmeTenant, demoMap, note.ID, store.UpdateElementInput{Label: &label}); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("cross-tenant element patch must return ErrNotFound, got %v", err)
	}
	// An element id from another map must not be reachable either.
	if _, err := st.UpdateElement(ctx, demoTenant, subMap, note.ID, store.UpdateElementInput{Label: &label}); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("element patch outside its map must return ErrNotFound, got %v", err)
	}

	// Rejected before any write.
	long := strings.Repeat("x", 500)
	if _, err := st.UpdateElement(ctx, demoTenant, demoMap, note.ID, store.UpdateElementInput{Label: &long}); !errors.Is(err, store.ErrInvalid) {
		t.Fatalf("oversized label must return ErrInvalid, got %v", err)
	}
	badWidth := 0.0
	if _, err := st.UpdateElement(ctx, demoTenant, demoMap, note.ID, store.UpdateElementInput{Width: &badWidth, Height: &height}); !errors.Is(err, store.ErrInvalid) {
		t.Fatalf("zero width must return ErrInvalid, got %v", err)
	}

	// Portal targets are re-validated on every config change.
	portalTarget, err := st.CreateMap(ctx, demoTenant, store.CreateMapInput{Name: "portal target " + note.ID[:8]})
	if err != nil {
		t.Fatal(err)
	}
	portalFrom, err := st.CreateMap(ctx, demoTenant, store.CreateMapInput{Name: "portal source " + note.ID[:8]})
	if err != nil {
		t.Fatal(err)
	}
	portalEl, err := st.AddElement(ctx, demoTenant, portalFrom.ID, store.AddElementInput{
		Kind: "portal", Label: "ir", Config: json.RawMessage(`{"target_map_id":"` + portalTarget.ID + `"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	for name, config := range map[string]string{
		"malformed":    `{"target_map_id":"not-a-uuid"}`,
		"missing":      `{}`,
		"cross-tenant": `{"target_map_id":"` + acmeMap + `"}`,
	} {
		if _, err := st.UpdateElement(ctx, demoTenant, portalFrom.ID, portalEl.ID, store.UpdateElementInput{
			Config: json.RawMessage(config),
		}); !errors.Is(err, store.ErrInvalid) {
			t.Fatalf("%s portal target must return ErrInvalid, got %v", name, err)
		}
	}

	// Unchanged reload still works and returns the same element.
	same, err := st.UpdateElement(ctx, demoTenant, demoMap, note.ID, store.UpdateElementInput{})
	if err != nil {
		t.Fatal(err)
	}
	if same.ID != note.ID {
		t.Fatalf("empty patch must be a no-op reload, got %s", same.ID)
	}

	// Map deletion: a fresh map goes away with its elements and links.
	temp, err := st.CreateMap(ctx, demoTenant, store.CreateMapInput{Name: "mapa temporal " + note.ID[:8]})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddElement(ctx, demoTenant, temp.ID, store.AddElementInput{Kind: "note", Label: "x"}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMap(ctx, demoTenant, temp.ID); err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if _, err := st.Map(ctx, demoTenant, temp.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted map must be gone, got %v", err)
	}

	// The demo map has a submap, so it must be protected.
	if err := st.DeleteMap(ctx, demoTenant, demoMap); !errors.Is(err, store.ErrMapInUse) {
		t.Fatalf("map with submaps must return ErrMapInUse, got %v", err)
	}
	// Cross-tenant deletion of a live map must not be possible.
	if err := st.DeleteMap(ctx, acmeTenant, demoMap); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("cross-tenant delete must return ErrNotFound, got %v", err)
	}

	// A portal target blocks deletion too.
	if err := st.DeleteMap(ctx, demoTenant, portalTarget.ID); !errors.Is(err, store.ErrMapInUse) {
		t.Fatalf("map targeted by a portal must return ErrMapInUse, got %v", err)
	}
	// Removing the portal releases the map.
	if err := st.DeleteElement(ctx, demoTenant, portalFrom.ID, portalEl.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMap(ctx, demoTenant, portalTarget.ID); err != nil {
		t.Fatalf("delete after releasing the portal failed: %v", err)
	}
	// The source map still exists, so deleting it must work now.
	if err := st.DeleteMap(ctx, demoTenant, portalFrom.ID); err != nil {
		t.Fatalf("portal source delete failed: %v", err)
	}
	// Leave the seed map as it was found.
	if err := st.DeleteElement(ctx, demoTenant, demoMap, note.ID); err != nil {
		t.Fatalf("cleanup failed: %v", err)
	}
}

// TestMapEditorAPIContract exercises the HTTP surface added for the editor:
// write permission, validation codes and the map-in-use conflict.
func TestMapEditorAPIContract(t *testing.T) {
	server := newAPIServer(t)
	defer server.Close()
	base := server.URL + "/api/v1"

	admin := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")
	viewerBody, _ := json.Marshal(map[string]string{
		"email": "editor-viewer@monitorloom.test", "password": "viewer-pass-123",
		"role": "viewer", "display_name": "viewer",
	})
	if status, body := requestBody(t, http.MethodPost, base+"/users", admin, viewerBody); status != http.StatusCreated {
		t.Fatalf("create viewer: %d %s", status, body)
	}
	viewer := login(t, server.URL, "editor-viewer@monitorloom.test", "viewer-pass-123")

	// Create a note through the API.
	payload, _ := json.Marshal(map[string]any{"kind": "text", "label": "texto", "x": 5, "y": 5, "width": 240, "height": 60})
	status, body := requestBody(t, http.MethodPost, server.URL+"/api/v1/maps/"+demoMap+"/elements", admin, payload)
	if status != http.StatusCreated {
		t.Fatalf("create element failed: %d %s", status, body)
	}
	var element struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &element); err != nil || element.ID == "" {
		t.Fatalf("invalid element response: %s", body)
	}

	// A viewer may read but never patch or delete.
	status, _ = requestBody(t, http.MethodPatch, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, viewer, payload)
	if status != http.StatusForbidden {
		t.Fatalf("viewer element patch must be 403, got %d", status)
	}
	status, _ = requestBody(t, http.MethodDelete, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, viewer, nil)
	if status != http.StatusForbidden {
		t.Fatalf("viewer element delete must be 403, got %d", status)
	}
	status, _ = requestBody(t, http.MethodDelete, server.URL+"/api/v1/maps/"+demoMap, viewer, nil)
	if status != http.StatusForbidden {
		t.Fatalf("viewer map delete must be 403, got %d", status)
	}

	// Empty patch bodies are rejected instead of silently ignored.
	status, _ = requestBody(t, http.MethodPatch, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, admin, []byte(`{}`))
	if status != http.StatusBadRequest {
		t.Fatalf("empty element patch must be 400, got %d", status)
	}
	// Unknown fields are rejected by the decoder.
	status, _ = requestBody(t, http.MethodPatch, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, admin, []byte(`{"nope":1}`))
	if status != http.StatusBadRequest {
		t.Fatalf("unknown field must be 400, got %d", status)
	}

	// Successful patch returns the updated element and keeps it in the map.
	patch, _ := json.Marshal(map[string]any{"label": "texto editado", "width": 300, "height": 90})
	status, body = requestBody(t, http.MethodPatch, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, admin, patch)
	if status != http.StatusOK {
		t.Fatalf("element patch failed: %d %s", status, body)
	}
	if !bytes.Contains(body, []byte("texto editado")) {
		t.Fatalf("patch response missing label: %s", body)
	}

	// The demo map has a submap, so deletion is a 409 with a clear code.
	status, body = requestBody(t, http.MethodDelete, server.URL+"/api/v1/maps/"+demoMap, admin, nil)
	if status != http.StatusConflict {
		t.Fatalf("map with submaps must be 409, got %d %s", status, body)
	}
	if !bytes.Contains(body, []byte("map_in_use")) {
		t.Fatalf("expected map_in_use error code, got %s", body)
	}

	// Cleanup: the note must be removable.
	status, _ = requestBody(t, http.MethodDelete, server.URL+"/api/v1/maps/"+demoMap+"/elements/"+element.ID, admin, nil)
	if status != http.StatusNoContent {
		t.Fatalf("element delete failed: %d", status)
	}
}

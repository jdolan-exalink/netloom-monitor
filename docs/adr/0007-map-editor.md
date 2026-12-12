# ADR 0007 — Map editor: element patching, decorative nodes and safe deletion

- Status: accepted
- Date: 2026-12-09
- Phase: 02 (PRD §4, §20)

## Context

Phase 00 shipped a canvas that could place devices, notes and portals and save
positions. Phase 02 completes the editor scope of PRD §4: text, figures,
images and groups on the canvas, an inspector that edits them, copy/paste and
duplicate, alignment plus distribution, grid and magnetic snap, map-level
background settings, and deletion of a map. Three constraints shaped the
design:

1. **Nothing outside the tenant.** Every editor operation must stay inside the
   tenant scope enforced in Phase 01 (`requirePermission` + tenant-scoped SQL).
2. **Arbitrary markup is attacker-controlled.** PRD §4.1 asks for custom SVG
   import; the audit flagged it as "sanitizar y desarrollar".
3. **The topology must not be orphaned.** Deleting a map that submaps or
   portals still point at would leave broken navigation.

## Decision

1. **Element patching is a first-class endpoint.**
   `PATCH /maps/{mapID}/elements/{elementID}` (write scope) accepts any subset
   of `label`, `x`, `y`, `width`, `height`, `config`; an empty body is a `400`
   instead of a silent no-op, and unknown fields are rejected by the decoder.
   Validation runs **before** any write and returns `400 validation_error`:
   label ≤ 200 runes, extents in 1–20000, config ≤ 64 KiB, and a `portal`
   config must carry a syntactically valid `target_map_id` that exists in the
   tenant (`store.ErrInvalid`, ADR-visible as `400`). The response reloads the
   element through the map view, so it carries the same device/metrics shape as
   `GET /maps/{id}`.

2. **Decorative elements are plain rows, not a second store.** `text`, `shape`,
   `image`, `group` (and the existing `note`/`portal`) live in `map_elements`
   with a `config` JSONB. Rendering is a single `DecorNode` in
   `web/src/flow/DecorNode.tsx`; groups are rendered with `zIndex: -1` so
   devices stay readable.

3. **Groups are soft containers.** A group is an element whose members record
   `config.group_id`. Dragging the group appends position changes for its
   members to the same React Flow batch (atomic), and the drag-stop snapshot
   taken in `onNodeDragStart` persists group **and** members in one
   `PUT /layout` call. Grouping is applied by patching the selected elements;
   ungrouping clears `group_id` and deletes the container. Membership is not
   enforced by the schema: a member can still be dragged out, which simply
   leaves it outside the box.

4. **Images never execute.** `safeImageSrc` allows only `http(s)` URLs and
   `data:image/…;base64` payloads; inline SVG is validated (`svgDataUrl`
   rejects `<script>`, `on*=` handlers, `<foreignObject>` and friends) and
   rendered through `<img>`, which does not run scripts or fetch external
   references. The same allow-list guards the map background image and the
   inspector preview, so a stored `javascript:` URL cannot reach the DOM or
   CSS.

5. **Deletion is guarded, not cascaded blindly.** `DELETE /maps/{mapID}`
   (write scope) runs in one transaction: if the map has child maps or portal
   elements pointing at it, it answers `409 map_in_use` with the counts;
   otherwise elements and links cascade with the map. Physical links and
   inventory are untouched. The action is audited as `map.deleted` and
   broadcast as `map.updated {deleted:true}` so other sessions drop the view.

6. **Clipboard is in-memory.** Copy/paste/duplicate (`Ctrl+C/V/D`) serialises
   the selection and its internal links into a module-level payload inside the
   tab; nothing is written to `localStorage` or the OS clipboard.
   `planPaste` re-applies an offset, creates groups before their members so
   `group_id` can be remapped, reuses the element already on the map for a
   device that is already present (the schema allows one element per device per
   map) and rebuilds links whose two ends resolve.

7. **Undo covers layout, not CRUD.** The history stack snapshots positions on
   drag start and on align/distribute, so `Ctrl+Z` restores the pre-drag
   layout. Creating, patching and deleting elements are separate API calls and
   are not undoable; they are reloaded from the server instead.

8. **Grid and snap are preferences, not map data.** `showGrid` and
   `snapEnabled` live in `localStorage` (`monitorloom.mapprefs`) and only the
   background (variant, colour, image) and the name are persisted per map
   through `PATCH /maps/{mapID}`.

## Consequences

- The editor contract grew two endpoints; `docs/openapi.yaml` is now
  `0.3.0-phase02` and every mutating operation still documents `403`.
- Element edits broadcast `map.updated`, so a second open tab reloads the map
  (the origin client skips its own echo). Concurrent edits last-writer-wins;
  there is no per-element versioning yet.
- Soft groups mean a member's `group_id` can outlive its group if the group
  row is deleted by another path; the UI clears membership first, and a stale
  id is rendered as a normal node.
- Undo cannot revert an element deletion. Destructive operations therefore
  confirm in the UI, and the smoke test verifies the guarded paths (400/403/409)
  instead.
- E2E browser coverage still stops at "the canvas renders"; the new editing
  interactions are covered by unit/component tests and the HTTP smoke test,
  not by a scripted browser session.

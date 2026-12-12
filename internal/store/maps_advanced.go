package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/monitorloom/monitorloom/internal/model"
)

type ExtractSubmapResult struct {
	Map           *model.Map        `json:"map"`
	PortalElement *model.MapElement `json:"portal_element"`
	MovedElements int               `json:"moved_elements"`
	MovedLinks    int               `json:"moved_links"`
	RewiredLinks  int               `json:"rewired_links"`
}

// ExtractSubmap creates a child map under parentMapID, moves the selected
// elements (plus any members of selected groups) and their internal links into
// the new submap, inserts a portal node at their centroid in the parent map,
// and rewires external links to connect through the portal.
func (s *Store) ExtractSubmap(ctx context.Context, tenantID, parentMapID, name string, elementIDs []string) (*ExtractSubmapResult, error) {
	parent, err := s.Map(ctx, tenantID, parentMapID)
	if err != nil {
		return nil, err
	}
	if len(elementIDs) == 0 {
		return nil, fmt.Errorf("at least one element is required")
	}

	view, err := s.LoadMap(ctx, tenantID, parentMapID)
	if err != nil {
		return nil, err
	}

	selected := map[string]bool{}
	for _, id := range elementIDs {
		selected[id] = true
	}
	// Expand selected groups to include all their member elements.
	changed := true
	for changed {
		changed = false
		for _, el := range view.Elements {
			if selected[el.ID] || len(el.Config) == 0 {
				continue
			}
			var cfg struct {
				GroupID string `json:"group_id"`
			}
			if json.Unmarshal(el.Config, &cfg) == nil && cfg.GroupID != "" && selected[cfg.GroupID] {
				selected[el.ID] = true
				changed = true
			}
		}
	}

	movedEls := make([]model.MapElement, 0, len(selected))
	var sumX, sumY float64
	minX, minY := math.Inf(1), math.Inf(1)
	for _, el := range view.Elements {
		if !selected[el.ID] {
			continue
		}
		movedEls = append(movedEls, el)
		sumX += el.X
		sumY += el.Y
		if el.X < minX {
			minX = el.X
		}
		if el.Y < minY {
			minY = el.Y
		}
	}
	if len(movedEls) == 0 {
		return nil, ErrNotFound
	}
	centroidX := math.Round(sumX / float64(len(movedEls)))
	centroidY := math.Round(sumY / float64(len(movedEls)))
	shiftX := minX - 80
	shiftY := minY - 80

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// 1. Create the child map inheriting parent's site and background.
	var siteID string
	if parent.SiteID != nil {
		siteID = *parent.SiteID
	}
	bg := parent.Background
	if len(bg) == 0 {
		bg = json.RawMessage(`{"variant":"dots"}`)
	}
	var newMapID string
	if err := tx.QueryRow(ctx, `
		insert into maps(tenant_id, site_id, name, parent_map_id, background)
		values($1::uuid, nullif($2,'')::uuid, $3, $4::uuid, $5::jsonb)
		returning id::text`,
		tenantID, siteID, name, parentMapID, string(bg)).Scan(&newMapID); err != nil {
		return nil, err
	}

	// 2. Create the portal element in the parent map at the centroid.
	portalCfg, _ := json.Marshal(map[string]any{"target_map_id": newMapID})
	var portalID string
	if err := tx.QueryRow(ctx, `
		insert into map_elements(tenant_id, map_id, kind, label, x, y, width, height, config)
		values($1::uuid, $2::uuid, 'portal', $3, $4, $5, 196, 128, $6::jsonb)
		returning id::text`,
		tenantID, parentMapID, name, centroidX, centroidY, string(portalCfg)).Scan(&portalID); err != nil {
		return nil, err
	}

	// 3. Rewire links before moving elements (internal -> move to submap; boundary -> attach to portal).
	movedLinks := 0
	rewiredLinks := 0
	seenBoundary := map[string]bool{}
	for _, link := range view.Links {
		srcIn := selected[link.SourceElementID]
		dstIn := selected[link.TargetElementID]
		if srcIn && dstIn {
			if _, err := tx.Exec(ctx, `
				update map_links set map_id=$1::uuid where id=$2::uuid and tenant_id=$3::uuid`,
				newMapID, link.ID, tenantID); err != nil {
				return nil, err
			}
			movedLinks++
		} else if srcIn || dstIn {
			outsideID := link.TargetElementID
			if dstIn {
				outsideID = link.SourceElementID
			}
			if seenBoundary[outsideID] {
				// Avoid cluttering the parent map with duplicate links to the same portal.
				if _, err := tx.Exec(ctx, `delete from map_links where id=$1::uuid and tenant_id=$2::uuid`, link.ID, tenantID); err != nil {
					return nil, err
				}
				continue
			}
			seenBoundary[outsideID] = true
			if srcIn {
				if _, err := tx.Exec(ctx, `
					update map_links set source_element_id=$1::uuid where id=$2::uuid and tenant_id=$3::uuid`,
					portalID, link.ID, tenantID); err != nil {
					return nil, err
				}
			} else {
				if _, err := tx.Exec(ctx, `
					update map_links set target_element_id=$1::uuid where id=$2::uuid and tenant_id=$3::uuid`,
					portalID, link.ID, tenantID); err != nil {
					return nil, err
				}
			}
			rewiredLinks++
		}
	}

	// 4. Move the selected elements into the new submap, normalized neatly near (80, 80).
	for _, el := range movedEls {
		nx := math.Round(el.X - shiftX)
		ny := math.Round(el.Y - shiftY)
		if _, err := tx.Exec(ctx, `
			update map_elements set map_id=$1::uuid, x=$2, y=$3
			where id=$4::uuid and tenant_id=$5::uuid`,
			newMapID, nx, ny, el.ID, tenantID); err != nil {
			return nil, err
		}
	}

	_, _ = tx.Exec(ctx, `update maps set updated_at=now() where id in ($1::uuid, $2::uuid) and tenant_id=$3::uuid`,
		parentMapID, newMapID, tenantID)

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	childMap, err := s.Map(ctx, tenantID, newMapID)
	if err != nil {
		return nil, err
	}
	portalEl, err := s.elementByID(ctx, tenantID, parentMapID, portalID)
	if err != nil {
		return nil, err
	}
	return &ExtractSubmapResult{
		Map:           childMap,
		PortalElement: portalEl,
		MovedElements: len(movedEls),
		MovedLinks:    movedLinks,
		RewiredLinks:  rewiredLinks,
	}, nil
}

type SnapshotDeviceState struct {
	DeviceID string             `json:"device_id"`
	Status   string             `json:"status"`
	Metrics  map[string]float64 `json:"metrics"`
}

type SnapshotLinkState struct {
	LinkID      string  `json:"link_id"`
	RxBps       float64 `json:"rx_bps"`
	TxBps       float64 `json:"tx_bps"`
	Utilization float64 `json:"utilization"`
	Status      string  `json:"status"`
}

type TimelineMarker struct {
	Time     time.Time `json:"time"`
	Severity string    `json:"severity"`
	Message  string    `json:"message"`
	DeviceID string    `json:"device_id,omitempty"`
}

type MapSnapshotResponse struct {
	At              time.Time                      `json:"at"`
	Devices         map[string]SnapshotDeviceState `json:"devices"`
	Links           map[string]SnapshotLinkState   `json:"links"`
	WindowEvents    []model.Event                  `json:"window_events"`
	TimelineMarkers []TimelineMarker               `json:"timeline_markers"`
}

// MapSnapshot reconstructs historical device/link state at a past timestamp
// using real persisted metric_samples and events from PostgreSQL.
func (s *Store) MapSnapshot(ctx context.Context, tenantID, mapID string, at time.Time) (*MapSnapshotResponse, error) {
	view, err := s.LoadMap(ctx, tenantID, mapID)
	if err != nil {
		return nil, err
	}
	deviceIDs := make([]string, 0)
	for _, el := range view.Elements {
		if el.Kind == "device" && el.Device != nil {
			deviceIDs = append(deviceIDs, el.Device.ID)
		}
	}

	out := &MapSnapshotResponse{
		At:              at.UTC(),
		Devices:         map[string]SnapshotDeviceState{},
		Links:           map[string]SnapshotLinkState{},
		WindowEvents:    []model.Event{},
		TimelineMarkers: []TimelineMarker{},
	}
	if len(deviceIDs) == 0 {
		return out, nil
	}

	windowStart := at.Add(-15 * time.Minute)
	// Latest device metrics in [at-15m, at].
	rows, err := s.Pool.Query(ctx, `
		select distinct on (device_id, metric) device_id::text, metric, value
		from metric_samples
		where tenant_id=$1::uuid and device_id::text = any($2) and interface_id is null
		  and recorded_at <= $3 and recorded_at >= $4
		order by device_id, metric, recorded_at desc`,
		tenantID, deviceIDs, at, windowStart)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var devID, metric string
			var val float64
			if rows.Scan(&devID, &metric, &val) == nil {
				st := out.Devices[devID]
				if st.Metrics == nil {
					st = SnapshotDeviceState{DeviceID: devID, Status: "up", Metrics: map[string]float64{}}
				}
				st.Metrics[metric] = val
				out.Devices[devID] = st
			}
		}
	}

	// Infer device status at `at` from latest status-changing event <= at (within 24h).
	evRows, err := s.Pool.Query(ctx, `
		select distinct on (device_id) device_id::text, kind, severity, message
		from events
		where tenant_id=$1::uuid and device_id::text = any($2)
		  and occurred_at <= $3 and occurred_at >= $4
		order by device_id, occurred_at desc`,
		tenantID, deviceIDs, at, at.Add(-24*time.Hour))
	if err == nil {
		defer evRows.Close()
		for evRows.Next() {
			var devID, kind, sev, msg string
			if evRows.Scan(&devID, &kind, &sev, &msg) == nil {
				st := out.Devices[devID]
				if st.Metrics == nil {
					st = SnapshotDeviceState{DeviceID: devID, Status: "unknown", Metrics: map[string]float64{}}
				}
				lower := strings.ToLower(kind + " " + msg)
				switch {
				case strings.Contains(lower, "down") || strings.Contains(lower, "caído") || strings.Contains(lower, "caido") || sev == "critical":
					st.Status = "down"
				case strings.Contains(lower, "unreachable") || strings.Contains(lower, "inalcanzable"):
					st.Status = "unreachable"
				case strings.Contains(lower, "degraded") || strings.Contains(lower, "degradado") || sev == "warning":
					st.Status = "degraded"
				case strings.Contains(lower, "up") || strings.Contains(lower, "operativo") || strings.Contains(lower, "recuper"):
					st.Status = "up"
				}
				out.Devices[devID] = st
			}
		}
	}

	// Fill any device with no metrics/events in window as unknown.
	for _, devID := range deviceIDs {
		if _, ok := out.Devices[devID]; !ok {
			out.Devices[devID] = SnapshotDeviceState{DeviceID: devID, Status: "unknown", Metrics: map[string]float64{}}
		}
	}

	// Link interface metrics at `at`.
	ifaceIDs := make([]string, 0)
	for _, l := range view.Links {
		if l.SourceInterfaceID != nil && *l.SourceInterfaceID != "" {
			ifaceIDs = append(ifaceIDs, *l.SourceInterfaceID)
		}
		if l.TargetInterfaceID != nil && *l.TargetInterfaceID != "" {
			ifaceIDs = append(ifaceIDs, *l.TargetInterfaceID)
		}
	}
	if len(ifaceIDs) > 0 {
		ifaceVals := map[string]map[string]float64{}
		irows, ierr := s.Pool.Query(ctx, `
			select distinct on (interface_id, metric) interface_id::text, metric, value
			from metric_samples
			where tenant_id=$1::uuid and interface_id::text = any($2)
			  and metric in ('rx_bps','tx_bps','utilization')
			  and recorded_at <= $3 and recorded_at >= $4
			order by interface_id, metric, recorded_at desc`,
			tenantID, ifaceIDs, at, windowStart)
		if ierr == nil {
			defer irows.Close()
			for irows.Next() {
				var ifID, metric string
				var val float64
				if irows.Scan(&ifID, &metric, &val) == nil {
					if ifaceVals[ifID] == nil {
						ifaceVals[ifID] = map[string]float64{}
					}
					ifaceVals[ifID][metric] = val
				}
			}
		}
		for _, l := range view.Links {
			var m map[string]float64
			if l.SourceInterfaceID != nil {
				m = ifaceVals[*l.SourceInterfaceID]
			}
			if m == nil && l.TargetInterfaceID != nil {
				m = ifaceVals[*l.TargetInterfaceID]
			}
			if m != nil {
				out.Links[l.ID] = SnapshotLinkState{
					LinkID:      l.ID,
					RxBps:       m["rx_bps"],
					TxBps:       m["tx_bps"],
					Utilization: m["utilization"],
					Status:      "up",
				}
			}
		}
	}

	// Events inside [at-15m, at+2m] so operators see what happened right then.
	wRows, wErr := s.Pool.Query(ctx, `
		select e.id, e.tenant_id::text, coalesce(e.device_id::text,''), coalesce(d.name,''),
		       e.kind, e.severity, e.message, e.source, e.occurred_at, e.payload
		from events e
		left join devices d on d.id=e.device_id and d.tenant_id=e.tenant_id
		where e.tenant_id=$1::uuid and (e.device_id is null or e.device_id::text = any($2))
		  and e.occurred_at between $3 and $4
		order by e.occurred_at desc
		limit 25`, tenantID, deviceIDs, at.Add(-15*time.Minute), at.Add(2*time.Minute))
	if wErr == nil {
		defer wRows.Close()
		for wRows.Next() {
			var ev model.Event
			var devID string
			if wRows.Scan(&ev.ID, &ev.TenantID, &devID, &ev.DeviceName, &ev.Kind, &ev.Severity,
				&ev.Message, &ev.Source, &ev.OccurredAt, &ev.Payload) == nil {
				if devID != "" {
					ev.DeviceID = &devID
				}
				out.WindowEvents = append(out.WindowEvents, ev)
			}
		}
	}

	// Timeline markers for the last 24h so the scrubber highlights real incident peaks.
	mRows, mErr := s.Pool.Query(ctx, `
		select occurred_at, severity, message, coalesce(device_id::text,'')
		from events
		where tenant_id=$1::uuid and (device_id is null or device_id::text = any($2))
		  and severity in ('warning','high','critical','error')
		  and occurred_at >= now() - interval '24 hours'
		order by occurred_at desc
		limit 80`, tenantID, deviceIDs)
	if mErr == nil {
		defer mRows.Close()
		for mRows.Next() {
			var mk TimelineMarker
			if mRows.Scan(&mk.Time, &mk.Severity, &mk.Message, &mk.DeviceID) == nil {
				out.TimelineMarkers = append(out.TimelineMarkers, mk)
			}
		}
	}

	return out, nil
}

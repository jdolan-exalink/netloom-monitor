package dudeimport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/monitorloom/monitorloom/internal/store"
)

// Defaults used when the caller does not override them.
const (
	DefaultMapName  = "The Dude"
	DefaultSiteName = "Importado Dude"
	// DeviceSource marks inventory rows that came from a Dude import so they
	// can be told apart from discovered or manually created devices.
	DeviceSource = "dude"

	// Element geometry mirrors the demo seed so imported nodes look like the
	// ones created by internal/seed.
	// Compact device nodes (icon + name), matching the map's default size.
	elementWidth  = 132
	elementHeight = 64
	networkWidth  = 148
	networkHeight = 68
	portalWidth   = 176
	portalHeight  = 104

	// Grid fallback for devices without a Dude position.
	gridColumns  = 4
	gridStartX   = 80.0
	gridStartY   = 100.0
	gridSpacingX = 240.0
	gridSpacingY = 160.0
)

// Options configures one import run.
type Options struct {
	// DBPath is the dude.db file to read (required).
	DBPath string
	// TenantID is the target tenant UUID (required).
	TenantID string
	// SiteID optionally pins the target site. When empty the import uses or
	// creates the DefaultSiteName site inside the tenant.
	SiteID string
	// MapName is the target map; it is created or reused by name so repeated
	// imports are idempotent. Defaults to DefaultMapName.
	MapName string
	// PreserveMapNames creates one MonitorLoom map per Dude canvas when true
	// and MapName is empty (ideal for multi-map Dude exports).
	PreserveMapNames bool
	// DryRun reports what would happen without writing anything.
	DryRun bool
}

// Result summarizes an import run. Counts are devices/elements/links created
// versus reused (already present with the same name in the same scope).
type Result struct {
	Format            string
	SourceDevices     int
	SourceNetworks    int
	SourcePortals     int
	SourceLinks       int
	SourceMonitors    int
	SourceMaps        int
	SiteID            string
	SiteCreated       bool
	MapID             string
	MapCreated        bool
	MapNames          []string
	DevicesCreated    int
	DevicesReused     int
	NetworksCreated   int
	NetworksReused    int
	PortalsCreated    int
	PortalsReused     int
	ElementsCreated   int
	ElementsReused    int
	ElementsSkipped   int
	LinksCreated      int
	LinksReused       int
	LinksSkipped      int
	MonitorsCreated   int
	MonitorsReused    int
	InterfacesBound   int
	DryRun            bool
	InterfacesCreated int
	InterfacesReused  int
	SourceLinkObjects int
	LinksDropped      int
	LinkDropSamples   []string
	Warnings          []string
	// Preview carries bounded sample lists for DryRun UI confirmation.
	DeviceNames  []string
	NetworkNames []string
}

var modelFromComment = regexp.MustCompile(`(?i)\bmodel\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9._/-]*)`)

// Import extracts opts.DBPath and writes the inventory into the tenant's
// schema using store.Store. It is idempotent: devices are reused by
// (tenant, site, name), the map by (tenant, name), map elements by device and
// links by endpoint pair, so running it twice does not duplicate anything.
// With DryRun it performs the same reads and reports the counts it would
// produce, without writing.
func Import(ctx context.Context, s *store.Store, opts Options) (*Result, error) {
	if s == nil || s.Pool == nil {
		return nil, errors.New("dudeimport: store is required")
	}
	if strings.TrimSpace(opts.DBPath) == "" {
		return nil, errors.New("dudeimport: database path is required")
	}
	if err := validateUUID("tenant", opts.TenantID); err != nil {
		return nil, err
	}
	if opts.SiteID != "" {
		if err := validateUUID("site", opts.SiteID); err != nil {
			return nil, err
		}
	}
	if opts.MapName == "" && !opts.PreserveMapNames {
		opts.MapName = DefaultMapName
	}

	inv, err := Extract(ctx, opts.DBPath)
	if err != nil {
		return nil, err
	}

	res := &Result{
		Format:            inv.Format,
		SourceDevices:     len(inv.Devices),
		SourceNetworks:    len(inv.Networks),
		SourcePortals:     len(inv.Portals),
		SourceLinks:       len(inv.Links),
		SourceMonitors:    len(inv.Monitors),
		SourceMaps:        len(inv.Maps),
		DryRun:            opts.DryRun,
		SourceLinkObjects: inv.LinkObjects,
		LinksDropped:      inv.LinkDropCount,
		LinkDropSamples:   inv.LinkDrops,
	}
	for i, d := range inv.Devices {
		if i < 50 {
			res.DeviceNames = append(res.DeviceNames, d.Name)
		}
	}
	for _, n := range inv.Networks {
		res.NetworkNames = append(res.NetworkNames, n.Name)
	}
	// Surface why source links did not make it: the caller shows these next
	// to the counts, so a zero is always explained.
	for i, sample := range inv.LinkDrops {
		if i >= 3 {
			break
		}
		res.Warnings = append(res.Warnings, "enlace no importado: "+sample)
	}

	if _, err := s.Tenant(ctx, opts.TenantID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, fmt.Errorf("dudeimport: tenant %s not found", opts.TenantID)
		}
		return nil, fmt.Errorf("dudeimport: load tenant: %w", err)
	}

	siteID, siteCreated, err := resolveSite(ctx, s, opts)
	if err != nil {
		return nil, err
	}
	res.SiteID, res.SiteCreated = siteID, siteCreated

	devInfo, err := importDevices(ctx, s, opts, inv, siteID, res)
	if err != nil {
		return nil, err
	}
	if err := importInterfaces(ctx, s, opts, inv, devInfo, res); err != nil {
		return nil, err
	}
	if err := importMonitors(ctx, s, opts, inv, devInfo, res); err != nil {
		return nil, err
	}

	// Determine target maps: multi-map when PreserveMapNames is enabled and
	// Dude defines multiple canvases, otherwise a single target map.
	targetCanvases := []string{}
	parentByCanvas := map[string]string{}
	if opts.PreserveMapNames && opts.MapName == "" && len(inv.Maps) > 0 {
		for _, m := range inv.Maps {
			targetCanvases = append(targetCanvases, m.Name)
			if m.ParentName != "" {
				parentByCanvas[m.Name] = m.ParentName
			}
		}
	} else {
		name := opts.MapName
		if name == "" {
			if len(inv.Maps) == 1 {
				name = inv.Maps[0].Name
			} else {
				name = DefaultMapName
			}
		}
		targetCanvases = append(targetCanvases, name)
	}
	multiMap := len(targetCanvases) > 1

	// Phase A: resolve/create all target maps first so parent_map_id and
	// portal target_map_id references resolve across every map in one pass.
	mapIDByName := make(map[string]string, len(targetCanvases))
	for idx, canvasName := range targetCanvases {
		mapOpts := opts
		mapOpts.MapName = canvasName
		mapID, mapCreated, err := resolveMap(ctx, s, mapOpts, siteID)
		if err != nil {
			return nil, err
		}
		mapIDByName[canvasName] = mapID
		res.MapNames = append(res.MapNames, canvasName)
		if idx == 0 {
			res.MapID, res.MapCreated = mapID, mapCreated
		}
	}
	if !opts.DryRun && multiMap {
		for _, canvasName := range targetCanvases {
			parentName := parentByCanvas[canvasName]
			if parentName == "" {
				continue
			}
			childID := mapIDByName[canvasName]
			parentID := mapIDByName[parentName]
			if childID != "" && parentID != "" && childID != parentID {
				_, _ = s.Pool.Exec(ctx, `
					update maps set parent_map_id = $2::uuid
					where id = $1::uuid and tenant_id = $3::uuid and parent_map_id is null`,
					childID, parentID, opts.TenantID)
			}
		}
	}

	// Hoist interface lookup once across all maps (avoids N redundant queries).
	ifaces, err := interfaceIDsByDevice(ctx, s, opts, inv, devInfo)
	if err != nil {
		return nil, err
	}

	// Phase B: populate elements (devices, networks, portals) and links per map.
	for _, canvasName := range targetCanvases {
		mapOpts := opts
		mapOpts.MapName = canvasName
		mapID := mapIDByName[canvasName]
		canvasFilter := ""
		if multiMap {
			canvasFilter = canvasName
		}
		netElemIDs, portalElemIDs, err := importElements(ctx, s, mapOpts, inv, mapID, canvasFilter, devInfo, mapIDByName, res)
		if err != nil {
			return nil, err
		}
		if err := importLinks(ctx, s, mapOpts, inv, mapID, canvasFilter, devInfo, ifaces, netElemIDs, portalElemIDs, res); err != nil {
			return nil, err
		}
	}
	return res, nil
}

func validateUUID(flag, value string) error {
	if _, err := uuid.Parse(value); err != nil {
		return fmt.Errorf("dudeimport: --%s must be a UUID", flag)
	}
	return nil
}

// resolveSite returns the target site id, creating DefaultSiteName when the
// caller did not pin one. In a dry run a missing site reports SiteCreated
// with an empty id because nothing is written.
func resolveSite(ctx context.Context, s *store.Store, opts Options) (string, bool, error) {
	if opts.SiteID != "" {
		ok, err := s.SiteBelongsToTenant(ctx, opts.TenantID, opts.SiteID)
		if err != nil {
			return "", false, fmt.Errorf("dudeimport: check site: %w", err)
		}
		if !ok {
			return "", false, fmt.Errorf("dudeimport: site %s does not belong to tenant %s", opts.SiteID, opts.TenantID)
		}
		return opts.SiteID, false, nil
	}

	var id string
	err := s.Pool.QueryRow(ctx,
		`select id::text from sites where tenant_id=$1::uuid and name=$2`,
		opts.TenantID, DefaultSiteName).Scan(&id)
	if err == nil {
		return id, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", false, fmt.Errorf("dudeimport: find site %q: %w", DefaultSiteName, err)
	}
	if opts.DryRun {
		return "", true, nil
	}
	err = s.Pool.QueryRow(ctx, `
		insert into sites(tenant_id, name) values($1::uuid, $2)
		on conflict (tenant_id, name) do nothing
		returning id::text`, opts.TenantID, DefaultSiteName).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		// Raced with a concurrent import: the site exists now.
		if err2 := s.Pool.QueryRow(ctx,
			`select id::text from sites where tenant_id=$1::uuid and name=$2`,
			opts.TenantID, DefaultSiteName).Scan(&id); err2 != nil {
			return "", false, fmt.Errorf("dudeimport: find site %q: %w", DefaultSiteName, err2)
		}
		return id, false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("dudeimport: create site %q: %w", DefaultSiteName, err)
	}
	return id, true, nil
}

// resolveMap finds the target map by name (upsert semantics) so re-imports
// land on the same canvas.
func resolveMap(ctx context.Context, s *store.Store, opts Options, siteID string) (string, bool, error) {
	var id string
	err := s.Pool.QueryRow(ctx,
		`select id::text from maps where tenant_id=$1::uuid and name=$2`,
		opts.TenantID, opts.MapName).Scan(&id)
	if err == nil {
		return id, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", false, fmt.Errorf("dudeimport: find map %q: %w", opts.MapName, err)
	}
	if opts.DryRun {
		return "", true, nil
	}
	err = s.Pool.QueryRow(ctx, `
		insert into maps(tenant_id, site_id, name) values($1::uuid, nullif($2,'')::uuid, $3)
		on conflict (tenant_id, name) do nothing
		returning id::text`, opts.TenantID, siteID, opts.MapName).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		if err2 := s.Pool.QueryRow(ctx,
			`select id::text from maps where tenant_id=$1::uuid and name=$2`,
			opts.TenantID, opts.MapName).Scan(&id); err2 != nil {
			return "", false, fmt.Errorf("dudeimport: find map %q: %w", opts.MapName, err2)
		}
		return id, false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("dudeimport: create map %q: %w", opts.MapName, err)
	}
	return id, true, nil
}

// existingDevice holds what the target tenant already knows about a name.
type existingDevice struct {
	id       string
	approved bool
}

// importDevices creates or reuses one device per extracted name inside the
// target site. Reused devices keep their data except for approval: a device
// that came from a Dude import is by definition approved. It returns what is
// known about every extracted name afterwards, which later phases reuse
// instead of querying again.
func importDevices(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	siteID string, res *Result) (map[string]existingDevice, error) {
	names := make([]string, 0, len(inv.Devices))
	for _, d := range inv.Devices {
		names = append(names, d.Name)
	}
	existing := map[string]existingDevice{}
	if siteID != "" && len(names) > 0 {
		rows, err := s.Pool.Query(ctx, `
			select name, id::text, approved from devices
			where tenant_id=$1::uuid and site_id=$2::uuid and name = any($3)`,
			opts.TenantID, siteID, names)
		if err != nil {
			return nil, fmt.Errorf("dudeimport: list existing devices: %w", err)
		}
		for rows.Next() {
			var name, id string
			var approved bool
			if err := rows.Scan(&name, &id, &approved); err != nil {
				rows.Close()
				return nil, fmt.Errorf("dudeimport: scan existing device: %w", err)
			}
			existing[name] = existingDevice{id: id, approved: approved}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("dudeimport: list existing devices: %w", err)
		}
		rows.Close()
	}

	for _, d := range inv.Devices {
		if cur, ok := existing[d.Name]; ok {
			res.DevicesReused++
			if !opts.DryRun {
				if !cur.approved {
					if _, err := s.Pool.Exec(ctx,
						`update devices set approved=true where id=$1::uuid and tenant_id=$2::uuid`,
						cur.id, opts.TenantID); err != nil {
						return nil, fmt.Errorf("dudeimport: approve device %q: %w", d.Name, err)
					}
					cur.approved = true
					existing[d.Name] = cur
				}
				if d.MAC != "" {
					_, _ = s.Pool.Exec(ctx,
						`update devices set mac=$3 where id=$1::uuid and tenant_id=$2::uuid and mac=''`,
						cur.id, opts.TenantID, d.MAC)
				}
			}
			continue
		}
		if opts.DryRun {
			res.DevicesCreated++
			continue
		}
		ip, hostname := splitAddress(d.IP)
		if hostname == "" && d.Hostname != "" {
			hostname = d.Hostname
		}
		vendor := d.Vendor
		if vendor == "" {
			vendor = deriveVendor(d.Category, d.Comment, d.Name)
		}
		model := d.Model
		if model == "" {
			model = deriveModel(d.Comment)
		}
		devCfg := deviceConfigJSON(d)
		in := store.CreateDeviceInput{
			SiteID:    siteID,
			Name:      d.Name,
			Hostname:  hostname,
			Vendor:    vendor,
			Model:     model,
			PrimaryIP: ip,
			MAC:       d.MAC,
			Source:    DeviceSource,
			Approved:  true,
			Config:    devCfg,
		}
		dev, err := s.CreateDevice(ctx, opts.TenantID, in)
		switch {
		case err == nil:
			res.DevicesCreated++
			existing[d.Name] = existingDevice{id: dev.ID, approved: true}
		case errors.Is(err, store.ErrConflict):
			// A conflict is either the name already being present (reuse it)
			// or another device in the site holding this address, because
			// devices_site_ip_uniq makes (site, primary_ip) unique.
			cur, found, qErr := findDeviceByName(ctx, s, opts, siteID, d.Name)
			if qErr != nil {
				return nil, qErr
			}
			if found {
				res.DevicesReused++
				if !cur.approved {
					if _, uErr := s.Pool.Exec(ctx,
						`update devices set approved=true where id=$1::uuid and tenant_id=$2::uuid`,
						cur.id, opts.TenantID); uErr != nil {
						return nil, fmt.Errorf("dudeimport: approve device %q: %w", d.Name, uErr)
					}
					cur.approved = true
				}
				existing[d.Name] = cur
				continue
			}
			if in.PrimaryIP == "" {
				return nil, fmt.Errorf("dudeimport: create device %q: %w", d.Name, err)
			}
			// The address belongs to a different device in this site; import
			// without it rather than failing or mis-reusing another row.
			res.Warnings = append(res.Warnings,
				fmt.Sprintf("device %q imported without its IP: the address is already used by another device in this site", d.Name))
			in.PrimaryIP = ""
			dev, err = s.CreateDevice(ctx, opts.TenantID, in)
			if errors.Is(err, store.ErrConflict) {
				// The name raced in meanwhile: reuse whatever won.
				cur, found, qErr := findDeviceByName(ctx, s, opts, siteID, d.Name)
				if qErr != nil {
					return nil, qErr
				}
				if !found {
					return nil, fmt.Errorf("dudeimport: create device %q: %w", d.Name, err)
				}
				res.DevicesReused++
				existing[d.Name] = cur
				continue
			}
			if err != nil {
				return nil, fmt.Errorf("dudeimport: create device %q: %w", d.Name, err)
			}
			res.DevicesCreated++
			existing[d.Name] = existingDevice{id: dev.ID, approved: true}
		default:
			return nil, fmt.Errorf("dudeimport: create device %q: %w", d.Name, err)
		}
	}
	return existing, nil
}

// findDeviceByName looks up one device by its per-site name.
func findDeviceByName(ctx context.Context, s *store.Store, opts Options, siteID, name string) (existingDevice, bool, error) {
	if siteID == "" {
		return existingDevice{}, false, nil
	}
	var id string
	var approved bool
	err := s.Pool.QueryRow(ctx, `
		select id::text, approved from devices
		where tenant_id=$1::uuid and site_id=$2::uuid and name=$3`,
		opts.TenantID, siteID, name).Scan(&id, &approved)
	if errors.Is(err, pgx.ErrNoRows) {
		return existingDevice{}, false, nil
	}
	if err != nil {
		return existingDevice{}, false, fmt.Errorf("dudeimport: find device %q: %w", name, err)
	}
	return existingDevice{id: id, approved: approved}, true, nil
}

// importInterfaces creates the interfaces the source monitors describe, so
// map links can bind to them and show traffic. Idempotent on
// (device, if_index); the speed is inferred from the interface name until the
// agent reports the real one.
func importInterfaces(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	devInfo map[string]existingDevice, res *Result) error {
	if len(inv.Interfaces) == 0 {
		return nil
	}
	// Some Dude builds omit the interface id in the monitor name; those get
	// an index far away from the real ids so no collision can occur.
	unknown := map[string]int{}
	for _, iface := range inv.Interfaces {
		dev, ok := devInfo[iface.Device]
		if opts.DryRun {
			if ok && dev.id != "" {
				res.InterfacesReused++
			} else {
				res.InterfacesCreated++
			}
			continue
		}
		if !ok || dev.id == "" {
			continue
		}
		index := iface.DudeID
		if index <= 0 {
			unknown[dev.id]++
			index = 100000 + unknown[dev.id]
		}
		var inserted bool
		err := s.Pool.QueryRow(ctx, `
			insert into interfaces(tenant_id, device_id, name, if_index, speed_bps, status)
			values($1::uuid, $2::uuid, $3, $4, $5, 'unknown')
			on conflict (device_id, if_index) do update
			  set name = excluded.name, speed_bps = excluded.speed_bps
			returning (xmax = 0) as inserted`,
			opts.TenantID, dev.id, iface.Name, index, iface.Speed).Scan(&inserted)
		if err != nil {
			return fmt.Errorf("dudeimport: interface %q on %q: %w", iface.Name, iface.Device, err)
		}
		if inserted {
			res.InterfacesCreated++
		} else {
			res.InterfacesReused++
		}
	}
	return nil
}

func deviceConfigJSON(d Device) json.RawMessage {
	m := map[string]any{}
	if d.Category != "" {
		m["dude_category"] = d.Category
	}
	if d.Comment != "" {
		m["comment"] = d.Comment
	}
	if d.SNMPEnabled {
		m["snmp_enabled"] = true
	}
	if d.RouterOS {
		m["routeros"] = true
	}
	if d.PollInterval > 0 {
		m["poll_interval"] = d.PollInterval
	}
	if len(m) == 0 {
		return json.RawMessage(`{}`)
	}
	raw, _ := json.Marshal(m)
	return raw
}

// importMonitors creates or updates active monitors reconstructed from The
// Dude's device services (ping, http, ssh, dns, printer, cpu, memory...).
func importMonitors(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	devInfo map[string]existingDevice, res *Result) error {
	if len(inv.Monitors) == 0 {
		return nil
	}
	ipByName := map[string]string{}
	for _, d := range inv.Devices {
		ip, host := splitAddress(d.IP)
		if ip != "" {
			ipByName[d.Name] = ip
		} else if host != "" {
			ipByName[d.Name] = host
		} else if d.Hostname != "" {
			ipByName[d.Name] = d.Hostname
		}
	}
	for _, mon := range inv.Monitors {
		dev, ok := devInfo[mon.Device]
		if opts.DryRun {
			res.MonitorsCreated++
			continue
		}
		if !ok || dev.id == "" {
			continue
		}
		intervalSec := mon.IntervalSeconds
		if intervalSec < 10 || intervalSec > 86400 {
			intervalSec = 60
		}
		target := ipByName[mon.Device]
		if mon.Kind == "tcp" && mon.Port > 0 && target != "" {
			target = fmt.Sprintf("%s:%d", target, mon.Port)
		} else if mon.Kind == "http" && target != "" {
			scheme := "http"
			if mon.Port == 443 {
				scheme = "https"
			}
			target = fmt.Sprintf("%s://%s", scheme, target)
		}
		cfgMap := map[string]any{"source": "dude"}
		if mon.Port > 0 {
			cfgMap["port"] = mon.Port
		}
		if mon.Metric != "" {
			cfgMap["metric"] = mon.Metric
		}
		cfgRaw, _ := json.Marshal(cfgMap)
		inserted, err := s.UpsertDeviceMonitor(ctx, opts.TenantID, store.CreateMonitorInput{
			DeviceID:        dev.id,
			Name:            mon.Name,
			Kind:            mon.Kind,
			Target:          target,
			IntervalSeconds: intervalSec,
			TimeoutMS:       3000,
			Enabled:         mon.Enabled,
			Config:          cfgRaw,
		})
		if err != nil {
			return fmt.Errorf("dudeimport: monitor %q on %q: %w", mon.Name, mon.Device, err)
		}
		if inserted {
			res.MonitorsCreated++
		} else {
			res.MonitorsReused++
		}
	}
	return nil
}

// importElements places one kind=device element per device, one kind=network
// element per Dude cloud/network, and one kind=portal element per submap link
// on the target map, returning network and portal element IDs keyed by name so
// importLinks can connect clouds and submap portals too.
func importElements(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	mapID, canvasFilter string, devInfo map[string]existingDevice, mapIDByName map[string]string, res *Result) (map[string]string, map[string]string, error) {
	// Existing elements by device id, existing network elements by label, and
	// existing portal elements by target_map_id (or label).
	elemByDevice := map[string]string{}
	elemByNetwork := map[string]string{}
	elemByPortalTargetID := map[string]string{}
	elemByPortalLabel := map[string]string{}
	if mapID != "" {
		rows, err := s.Pool.Query(ctx, `
			select kind, coalesce(device_id::text,''), label, coalesce(config->>'target_map_id',''), id::text from map_elements
			where tenant_id=$1::uuid and map_id=$2::uuid and kind in ('device','network','portal')`,
			opts.TenantID, mapID)
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: list map elements: %w", err)
		}
		for rows.Next() {
			var kind, deviceID, label, targetMapID, elementID string
			if err := rows.Scan(&kind, &deviceID, &label, &targetMapID, &elementID); err != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("dudeimport: scan map element: %w", err)
			}
			switch kind {
			case "device":
				if deviceID != "" {
					elemByDevice[deviceID] = elementID
				}
			case "network":
				if label != "" {
					elemByNetwork[label] = elementID
				}
			case "portal":
				if targetMapID != "" {
					elemByPortalTargetID[targetMapID] = elementID
				}
				if label != "" {
					elemByPortalLabel[label] = elementID
				}
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("dudeimport: list map elements: %w", err)
		}
		rows.Close()
	}

	positions := layoutPositionsForCanvas(inv, canvasFilter)
	for _, d := range inv.Devices {
		pos, onCanvas := positions[d.Name]
		if !onCanvas {
			continue
		}
		x, y := pos[0], pos[1]
		cur := devInfo[d.Name]
		if cur.id != "" {
			if _, ok := elemByDevice[cur.id]; ok {
				res.ElementsReused++
				continue
			}
		}
		if opts.DryRun {
			res.ElementsCreated++
			continue
		}
		if cur.id == "" {
			res.ElementsSkipped++
			continue
		}
		cfg := elementConfig(d.Comment)
		if _, err := s.AddElement(ctx, opts.TenantID, mapID, store.AddElementInput{
			Kind:     "device",
			DeviceID: cur.id,
			X:        x,
			Y:        y,
			Width:    elementWidth,
			Height:   elementHeight,
			Config:   cfg,
		}); err != nil {
			if errors.Is(err, store.ErrConflict) {
				res.ElementsReused++
				continue
			}
			return nil, nil, fmt.Errorf("dudeimport: add map element for %q: %w", d.Name, err)
		}
		res.ElementsCreated++
	}

	// Import Network/Cloud objects (e.g. "Internet", "VPNs") as kind="network".
	for _, n := range inv.Networks {
		if canvasFilter != "" && n.MapName != "" && n.MapName != canvasFilter {
			continue
		}
		if _, ok := elemByNetwork[n.Name]; ok {
			res.NetworksReused++
			continue
		}
		if opts.DryRun {
			res.NetworksCreated++
			continue
		}
		cfgMap := map[string]any{"source": "dude"}
		if n.Subnet != "" {
			cfgMap["subnet"] = n.Subnet
		}
		cfgRaw, _ := json.Marshal(cfgMap)
		el, err := s.AddElement(ctx, opts.TenantID, mapID, store.AddElementInput{
			Kind:   "network",
			Label:  n.Name,
			X:      n.X,
			Y:      n.Y,
			Width:  networkWidth,
			Height: networkHeight,
			Config: cfgRaw,
		})
		if err != nil {
			return nil, nil, fmt.Errorf("dudeimport: add network element %q: %w", n.Name, err)
		}
		elemByNetwork[n.Name] = el.ID
		res.NetworksCreated++
	}

	// Import Submap Portal objects as kind="portal" (only in multi-map imports
	// where the target canvas exists as its own map).
	elemByPortalName := map[string]string{}
	if canvasFilter != "" {
		for _, p := range inv.Portals {
			if p.MapName != canvasFilter {
				continue
			}
			targetMapID, targetExists := mapIDByName[p.TargetMap]
			if !targetExists {
				continue
			}
			if targetMapID != "" && targetMapID == mapID {
				continue
			}
			if existingID := elemByPortalTargetID[targetMapID]; existingID != "" {
				elemByPortalName[p.TargetMap] = existingID
				res.PortalsReused++
				continue
			}
			if existingID := elemByPortalLabel[p.TargetMap]; existingID != "" {
				elemByPortalName[p.TargetMap] = existingID
				res.PortalsReused++
				continue
			}
			if opts.DryRun {
				elemByPortalName[p.TargetMap] = "dry-portal:" + p.TargetMap
				res.PortalsCreated++
				continue
			}
			if targetMapID == "" {
				continue
			}
			cfgRaw, _ := json.Marshal(map[string]any{
				"source":        "dude",
				"target_map_id": targetMapID,
			})
			el, err := s.AddElement(ctx, opts.TenantID, mapID, store.AddElementInput{
				Kind:   "portal",
				Label:  p.TargetMap,
				X:      p.X,
				Y:      p.Y,
				Width:  portalWidth,
				Height: portalHeight,
				Config: cfgRaw,
			})
			if err != nil {
				return nil, nil, fmt.Errorf("dudeimport: add portal element %q: %w", p.TargetMap, err)
			}
			elemByPortalTargetID[targetMapID] = el.ID
			elemByPortalLabel[p.TargetMap] = el.ID
			elemByPortalName[p.TargetMap] = el.ID
			res.PortalsCreated++
		}
	}

	return elemByNetwork, elemByPortalName, nil
}

// importLinks creates map links between the elements of both endpoints (devices,
// networks, or submap portals), binding Dude interfaces and preserving link type config.
func importLinks(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	mapID, canvasFilter string, devInfo map[string]existingDevice, ifaces map[string]map[string]string,
	netElemIDs, portalElemIDs map[string]string, res *Result) error {
	if len(inv.Links) == 0 {
		return nil
	}
	if mapID == "" && !opts.DryRun {
		return errors.New("dudeimport: target map is missing")
	}

	elemIDs, err := elementIDsByDevice(ctx, s, opts, mapID)
	if err != nil {
		return err
	}

	// Existing links keyed by unordered (elementA, elementB, label/iface) so
	// parallel links between the same pair are preserved while re-imports stay idempotent.
	existingKeys := map[string]string{}
	if mapID != "" {
		rows, err := s.Pool.Query(ctx, `
			select id::text, source_element_id::text, target_element_id::text, label from map_links
			where tenant_id=$1::uuid and map_id=$2::uuid`, opts.TenantID, mapID)
		if err != nil {
			return fmt.Errorf("dudeimport: list map links: %w", err)
		}
		for rows.Next() {
			var id, a, b, lbl string
			if err := rows.Scan(&id, &a, &b, &lbl); err != nil {
				rows.Close()
				return fmt.Errorf("dudeimport: scan map link: %w", err)
			}
			p := orderedPair(a, b)
			existingKeys[p[0]+"\x00"+p[1]+"\x00"+lbl] = id
			existingKeys[p[0]+"\x00"+p[1]] = id
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return fmt.Errorf("dudeimport: list map links: %w", err)
		}
		rows.Close()
	}

	positions := layoutPositionsForCanvas(inv, canvasFilter)
	for _, n := range inv.Networks {
		if canvasFilter == "" || n.MapName == "" || n.MapName == canvasFilter {
			positions["net:"+n.Name] = [2]float64{n.X, n.Y}
		}
	}
	for _, p := range inv.Portals {
		if canvasFilter == "" || p.MapName == canvasFilter {
			positions["portal:"+p.TargetMap] = [2]float64{p.X, p.Y}
		}
	}

	resolveElem := func(name string, isNetwork, isPortal bool) (elemID, devID string, pos [2]float64, ok bool) {
		if isPortal {
			id := portalElemIDs[name]
			if id == "" && opts.DryRun && canvasFilter != "" {
				return "dry-portal:" + name, "", positions["portal:"+name], true
			}
			return id, "", positions["portal:"+name], id != ""
		}
		if isNetwork {
			id := netElemIDs[name]
			if id == "" && opts.DryRun {
				return "dry-net:" + name, "", positions["net:"+name], true
			}
			return id, "", positions["net:"+name], id != ""
		}
		dev, okDev := devInfo[name]
		if !okDev || dev.id == "" {
			if opts.DryRun {
				return "dry-dev:" + name, "", positions[name], true
			}
			return "", "", [2]float64{}, false
		}
		id, okEl := elemIDs[dev.id]
		if !okEl && opts.DryRun {
			return "dry-dev:" + name, dev.id, positions[name], true
		}
		return id, dev.id, positions[name], okEl
	}

	for _, l := range inv.Links {
		if canvasFilter != "" && l.MapName != "" && l.MapName != canvasFilter {
			continue
		}
		elemA, devIDA, posA, okA := resolveElem(l.A, l.SourceIsNetwork, l.SourceIsPortal)
		elemB, devIDB, posB, okB := resolveElem(l.B, l.TargetIsNetwork, l.TargetIsPortal)
		if !okA || !okB {
			if opts.DryRun {
				res.LinksCreated++
				continue
			}
			res.LinksSkipped++
			continue
		}

		label := linkLabel(l)
		p := orderedPair(elemA, elemB)
		keyExact := p[0] + "\x00" + p[1] + "\x00" + label
		existingID := existingKeys[keyExact]
		if existingID == "" && l.LocalIface == "" {
			existingID = existingKeys[p[0]+"\x00"+p[1]]
		}
		if existingID != "" {
			if !opts.DryRun && l.LocalIface != "" && devIDA != "" {
				if id, bound := ifaces[devIDA][normalizeName(l.LocalIface)]; bound {
					if _, err := s.Pool.Exec(ctx, `
						update map_links set source_interface_id = $2::uuid
						where id = $1::uuid and source_interface_id is null`,
						existingID, id); err != nil {
						return fmt.Errorf("dudeimport: bind link %q -> %q: %w", l.A, l.B, err)
					}
				}
			}
			res.LinksReused++
			continue
		}

		var srcIface, dstIface string
		if l.LocalIface != "" && devIDA != "" {
			if id, ok := ifaces[devIDA][normalizeName(l.LocalIface)]; ok {
				srcIface = id
			}
		}
		if l.PortA != "" && l.PortB != "" && devIDA != "" && devIDB != "" {
			if a, ok := ifaces[devIDA][normalizeName(l.PortA)]; ok {
				if b, ok := ifaces[devIDB][normalizeName(l.PortB)]; ok {
					srcIface, dstIface = a, b
					res.InterfacesBound++
				}
			}
		}
		if opts.DryRun {
			res.LinksCreated++
			continue
		}
		srcHandle, dstHandle := linkHandles(posA, posB)
		linkCfg := linkConfigJSON(l)
		link, err := s.CreateLink(ctx, opts.TenantID, mapID, store.CreateLinkInput{
			SourceElementID:   elemA,
			TargetElementID:   elemB,
			SourceInterfaceID: srcIface,
			TargetInterfaceID: dstIface,
			SourceHandle:      srcHandle,
			TargetHandle:      dstHandle,
			Label:             label,
			Config:            linkCfg,
		})
		if err != nil {
			if errors.Is(err, store.ErrConflict) {
				res.LinksReused++
				continue
			}
			return fmt.Errorf("dudeimport: link %q -> %q: %w", l.A, l.B, err)
		}
		res.LinksCreated++
		existingKeys[keyExact] = link.ID
	}
	return nil
}

func linkConfigJSON(l Link) json.RawMessage {
	m := map[string]any{}
	if l.MediaType != "" {
		m["media_type"] = l.MediaType
	}
	if l.LineStyle != "" {
		m["line"] = l.LineStyle
	}
	if l.TypeName != "" {
		m["type_name"] = l.TypeName
	}
	if l.SpeedBps > 0 {
		m["capacity_bps"] = l.SpeedBps
	}
	if l.Thickness > 0 {
		m["thickness"] = l.Thickness
	}
	if len(m) == 0 {
		return json.RawMessage(`{}`)
	}
	raw, _ := json.Marshal(m)
	return raw
}

// elementIDsByDevice maps device ids to their element id on the map.
func elementIDsByDevice(ctx context.Context, s *store.Store, opts Options, mapID string) (map[string]string, error) {
	out := map[string]string{}
	if mapID == "" {
		return out, nil
	}
	rows, err := s.Pool.Query(ctx, `
		select device_id::text, id::text from map_elements
		where tenant_id=$1::uuid and map_id=$2::uuid and kind='device' and device_id is not null`,
		opts.TenantID, mapID)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: list map elements: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var deviceID, elementID string
		if err := rows.Scan(&deviceID, &elementID); err != nil {
			return nil, fmt.Errorf("dudeimport: scan map element: %w", err)
		}
		out[deviceID] = elementID
	}
	return out, rows.Err()
}

// interfaceIDsByDevice indexes interface ids by device id and normalized
// interface name so Dude port names can be bound when they match.
func interfaceIDsByDevice(ctx context.Context, s *store.Store, opts Options, inv *Inventory,
	devInfo map[string]existingDevice) (map[string]map[string]string, error) {
	out := map[string]map[string]string{}
	wanted := map[string]bool{}
	for _, l := range inv.Links {
		if l.PortA == "" && l.PortB == "" && l.LocalIface == "" {
			continue
		}
		for _, name := range []string{l.A, l.B} {
			if info, ok := devInfo[name]; ok && info.id != "" {
				wanted[info.id] = true
			}
		}
	}
	if len(wanted) == 0 {
		return out, nil
	}
	ids := make([]string, 0, len(wanted))
	for id := range wanted {
		ids = append(ids, id)
	}
	rows, err := s.Pool.Query(ctx, `
		select device_id::text, id::text, name from interfaces
		where tenant_id=$1::uuid and device_id::text = any($2)`,
		opts.TenantID, ids)
	if err != nil {
		return nil, fmt.Errorf("dudeimport: list interfaces: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var deviceID, id, name string
		if err := rows.Scan(&deviceID, &id, &name); err != nil {
			return nil, fmt.Errorf("dudeimport: scan interface: %w", err)
		}
		if out[deviceID] == nil {
			out[deviceID] = map[string]string{}
		}
		key := normalizeName(name)
		// First normalized name wins; matching happens against the Dude port
		// name normalized the same way ("ether1 (WAN)" vs "ether1" simply
		// does not match and the link stays unbound, which is allowed).
		if _, dup := out[deviceID][key]; !dup {
			out[deviceID][key] = id
		}
	}
	return out, rows.Err()
}

// layoutPositions returns the effective element position of every device:
// the Dude coordinates when present, a grid slot otherwise. It mirrors the
// assignment importElements performs so link handles match the drawn layout.
func layoutPositions(inv *Inventory) map[string][2]float64 {
	return layoutPositionsForCanvas(inv, "")
}

func layoutPositionsForCanvas(inv *Inventory, canvasFilter string) map[string][2]float64 {
	out := make(map[string][2]float64, len(inv.Devices))
	grid := 0
	for _, d := range inv.Devices {
		x, y := d.X, d.Y
		if canvasFilter != "" {
			found := false
			for _, p := range d.Placements {
				if p.MapName == canvasFilter {
					x, y = p.X, p.Y
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		if x == 0 && y == 0 {
			x, y = gridPosition(grid)
			grid++
		}
		out[d.Name] = [2]float64{x, y}
	}
	return out
}

// gridPosition assigns a stable slot of a simple 4-column grid.
func gridPosition(i int) (float64, float64) {
	col := i % gridColumns
	row := i / gridColumns
	return gridStartX + float64(col)*gridSpacingX, gridStartY + float64(row)*gridSpacingY
}

// splitAddress classifies a source address: a valid IP becomes primary_ip,
// anything else that looks like a host name becomes hostname, and junk is
// dropped (an invalid inet literal would fail the insert).
func splitAddress(raw string) (ip, hostname string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", ""
	}
	if before, _, ok := strings.Cut(raw, "/"); ok && strings.Contains(before, ".") {
		// Tolerate CIDR notation from sloppy sources.
		raw = before
	}
	if net.ParseIP(raw) != nil {
		return raw, ""
	}
	if isHostName(raw) {
		return "", raw
	}
	return "", ""
}

func isHostName(v string) bool {
	if len(v) == 0 || len(v) > 253 {
		return false
	}
	for _, r := range v {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '.', r == '-', r == '_':
		default:
			return false
		}
	}
	return strings.ContainsAny(v, ".-") || len(v) > 0
}

// deriveVendor guesses a vendor from the category, comment or device name
// using well-known keywords. It returns "" when nothing matches rather than
// storing noise.
func deriveVendor(values ...string) string {
	type kw struct{ match, vendor string }
	vendors := []kw{
		{"mikrotik", "MikroTik"},
		{"routeros", "MikroTik"},
		{"ubiquiti", "Ubiquiti"},
		{"unifi", "Ubiquiti"},
		{"cisco", "Cisco"},
		{"juniper", "Juniper"},
		{"aruba", "Aruba"},
		{"huawei", "Huawei"},
		{"dell", "Dell"},
		{"netgear", "Netgear"},
		{"zyxel", "ZyXEL"},
		{"tp-link", "TP-Link"},
		{"tplink", "TP-Link"},
		{"intel", "Intel"},
		{"opnsense", "OPNsense"},
		{"pfsense", "pfSense"},
		{"windows", "Microsoft"},
	}
	for _, v := range values {
		hay := " " + strings.ToLower(v) + " "
		for _, k := range vendors {
			if strings.Contains(hay, k.match) {
				return k.vendor
			}
		}
	}
	return ""
}

// deriveModel picks a model out of a comment like "model: CCR2004-1G-12S".
func deriveModel(comment string) string {
	if m := modelFromComment.FindStringSubmatch(comment); m != nil {
		return m[1]
	}
	return ""
}

// elementConfig preserves the Dude comment on the map element, because the
// devices table has no comment column.
func elementConfig(comment string) json.RawMessage {
	if strings.TrimSpace(comment) == "" {
		return json.RawMessage(`{}`)
	}
	cfg := map[string]string{"comment": comment}
	out, err := json.Marshal(cfg)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return json.RawMessage(out)
}

func linkLabel(l Link) string {
	parts := []string{}
	if l.PortA != "" {
		parts = append(parts, l.PortA)
	}
	if l.PortB != "" {
		parts = append(parts, l.PortB)
	}
	return strings.Join(parts, " / ")
}

// linkHandles picks edge handles from the relative element positions, the
// same convention the demo seed uses ("right" -> "left").
func linkHandles(a, b [2]float64) (src, dst string) {
	dx, dy := b[0]-a[0], b[1]-a[1]
	if math.Abs(dx) >= math.Abs(dy) {
		if dx >= 0 {
			return "right", "left"
		}
		return "left", "right"
	}
	if dy >= 0 {
		return "bottom", "top"
	}
	return "top", "bottom"
}

func orderedPair(a, b string) [2]string {
	if a > b {
		return [2]string{b, a}
	}
	return [2]string{a, b}
}

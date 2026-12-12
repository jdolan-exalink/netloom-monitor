// Package dudeimport imports inventories from MikroTik The Dude databases
// (dude.db) into MonitorLoom: devices, map elements with positions and links.
//
// # Source
//
// The Dude is MikroTik's free but proprietary network mapping tool. Its
// license is MikroTik's own end-user license (not MIT, not open source); this
// package copies no Dude code, it only reads the user's own database file.
// The binary layout described below was reconstructed from public
// reverse-engineering notes (notably the MIT-licensed tikoci/donny project,
// docs/dude-db-structure.md and DESIGN.md) and validated against a sample
// database; every decoder here is an original Go implementation of the
// published format facts.
//
// # Two source layouts
//
// Extract opens the file read-only, lists sqlite_master, then picks a path:
//
//  1. Nova path (the real dude.db shipped by The Dude). The file has an objs
//     table (id, obj BLOB); every entity is a "Nova Message" TLV blob:
//
//     magic(8) = 4D 32 01 00 FF 88 01 00, u32 LE field count, then fields
//     "tag u16 | marker u8 | tcode u8 | value". Markers: 0x10 standard,
//     0x11 compact (value always 1 byte), 0xFE alternate standard (used for
//     the 0x0001 self-id separator and the trailing 0x0010 name). Type codes:
//     0x00 bool false (0 bytes), 0x01 bool true (0 bytes, NOT 1), 0x08 u32,
//     0x09 u8, 0x10 u64, 0x18 16 raw bytes, 0x20 4 raw bytes, 0x21 string
//     (u8 length + bytes), 0x31 bytes (u8 length), 0x88 u32 array (u16 count),
//     0xA0 compound (u16 count + nested fields; tag 0x1F41 is a string array
//     with u16 lengths). Object class is identified by any field tag in:
//
//     0x1F40-0x1F5A device        (0x1F40 u32[] IPv4 LE, 0x1F4C type id,
//     0x1F58 custom field used as comment, 0x0010 name)
//     0x2710-0x271F device type   (name = category, e.g. "MikroTik Device")
//     0x5DC0-0x5DDF map node      (0x5DC0 map id, 0x5DC4 device id,
//     0x5DC5/0x5DC6 x/y pixels, u8 or u32; on a link-info box 0x5DDB/0x5DDC
//     hold the two canvas nodes the link joins instead of a device)
//     0x55F0-0x55F9 topology link (0x55F1 device A, 0x55F5/0x55F4 B side:
//     a device id, a device map-node, or the link's own info box — resolved
//     through its endpoints, taking the one that is not device A)
//     0x61A8-0x61FA map canvas    (0x0010 name)
//
//     IPv4 is little-endian u32 (a | b<<8 | c<<16 | d<<24); 0xFFFFFFFF and an
//     empty array mean "no address" (DNS-mode device). Credentials (0x1F46
//     username, 0x1F47 password), SNMP profiles (0x3C68-0x3C72) and
//     notification objects (0x3E80-0x3E9B, may carry bot tokens) are decoded
//     only to skip their bytes: their values are dropped immediately and can
//     never reach logs or output.
//
//  2. Relational path (tolerant fallback). No objs table: look for tables by
//     name and columns by name, case-insensitively, ignoring spaces,
//     underscores, dashes and dots in column names:
//
//     device tables:   device, devices, dev, dude_device, host, hosts
//     name columns:    name, title, label, device_name, caption, display_name, hostname
//     ip columns:      ip, address, addr, ip_address, ipv4, primary_ip, host_ip
//     vendor columns:  vendor, manufacturer, make, brand
//     model columns:   model, device_model, hw_model, model_number
//     comment columns: comment, comments, notes, note, description, remark
//     category columns: category, type, type_name, device_type, group, class
//     link tables:     link, links, connection(s), edge(s), topology, map_link(s),
//     topology_link(s), obj_links
//     link endpoints:  a/b, from/to, src/dst, source/target, device_a/device_b,
//     device1/device2, from_device/to_device, left/right, node_a/node_b
//     link ports:      port_a/port_b, from_port/to_port, src_port/dst_port,
//     interface_a/interface_b, if_a/if_b
//     position tables: drawing(s), position(s), placement(s), map_element(s),
//     node(s), element(s), layout(s), map, maps (must have x and y)
//     position columns: x/pos_x/x_px/left/cx and y/pos_y/y_px/top/cy, plus a
//     device reference column (device_id, device, ref, object_id, name, id...)
//     map tables:      map, maps, canvas, canvases (name column, no x/y)
//
//     The device table is required. If it (or its name column) is missing,
//     Extract returns a *SchemaError that lists every table (and column) it
//     found, which is the signal to adjust this mapping once the user's real
//     dude.db is available.
//
// # Semantics
//
//   - Devices without a position (exactly 0,0, which is treated as "unset")
//     get a slot from a simple 4-column grid at import time.
//   - vendor/model are taken from source columns when present; otherwise the
//     import derives a vendor from the category/comment/name keywords and a
//     model from a "model: X" pattern in the comment (best effort).
//   - Identity is the device name within (tenant, site). The target schema
//     makes (site, primary_ip) unique as well (devices_site_ip_uniq): when a
//     source address is already held by a different device in the site, the
//     device is imported without its IP and a warning is recorded instead of
//     failing or reusing the wrong row. An empty source address stays empty.
//   - Duplicate device names in the source are dropped (first wins); links
//     whose endpoints are not devices, self-links and reversed duplicates are
//     dropped.
//
// # What to verify when the real dude.db arrives
//
//   - Run the importer with --dry-run first; the summary and warnings report
//     what was understood and what was skipped.
//   - Check the Nova path against the actual file: device count, positions,
//     link endpoints (0x55F4/0x55F5 semantics, including the link-info box
//     with its 0x5DDB/0x5DDC endpoints), device-type categories and DNS-mode
//     devices (no IPv4) should match what The Dude shows. Links that end on a
//     network object ("Internet") are not device-to-device and are dropped
//     with a reason.
//   - If the file is an export.dude (gzip) rather than a raw SQLite file,
//     Extract rejects it with a clear message: extract dude.db first.
//   - Copy dude.db while The Dude server is stopped so no -wal/-shm sidecar
//     files are needed; the file is opened with mode=ro and never written.
//   - The Dude stores RouterOS credentials in cleartext inside the blobs;
//     this package never reads those tag values into results and never logs
//     blob contents.
package dudeimport

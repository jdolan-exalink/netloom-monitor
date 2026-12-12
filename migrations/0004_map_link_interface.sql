-- One-sided link binding: The Dude names only the measured side of a link
-- (its tx monitor), while physical_links requires both ends. The column keeps
-- that half binding so the link can still be sampled for traffic, and the map
-- metrics read it first, falling back to physical_links when both ends are
-- known (agent-discovered links).
alter table map_links
    add column if not exists source_interface_id uuid references interfaces(id) on delete set null,
    add column if not exists target_interface_id uuid references interfaces(id) on delete set null;

create index if not exists map_links_source_iface_idx
    on map_links (source_interface_id) where source_interface_id is not null;

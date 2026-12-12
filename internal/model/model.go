package model

import (
	"encoding/json"
	"time"
)

type User struct {
	ID           string `json:"id"`
	TenantID     string `json:"tenant_id"`
	Email        string `json:"email"`
	Role         string `json:"role"`
	DisplayName  string `json:"display_name"`
	PasswordHash string `json:"-"`
	Disabled     bool   `json:"-"`
}

type Tenant struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

type Site struct {
	ID       string `json:"id"`
	TenantID string `json:"tenant_id"`
	Name     string `json:"name"`
}

type Device struct {
	ID               string          `json:"id"`
	TenantID         string          `json:"tenant_id"`
	SiteID           string          `json:"site_id"`
	Name             string          `json:"name"`
	Hostname         string          `json:"hostname"`
	Vendor           string          `json:"vendor"`
	Model            string          `json:"model"`
	OS               string          `json:"os"`
	PrimaryIP        string          `json:"primary_ip"`
	MAC              string          `json:"mac"`
	Status           string          `json:"status"`
	SecurityStatus   string          `json:"security_status"`
	Source           string          `json:"source"`
	Approved         bool            `json:"approved"`
	ParentDeviceID   *string         `json:"parent_device_id,omitempty"`
	Lat              *float64        `json:"lat,omitempty"`
	Lng              *float64        `json:"lng,omitempty"`
	MaintenanceUntil *time.Time      `json:"maintenance_until,omitempty"`
	Config           json.RawMessage `json:"config,omitempty"`
	LastSeenAt       *time.Time      `json:"last_seen_at"`
	CreatedAt        time.Time       `json:"created_at"`
}

type Interface struct {
	ID            string    `json:"id"`
	TenantID      string    `json:"tenant_id"`
	DeviceID      string    `json:"device_id"`
	Name          string    `json:"name"`
	IfIndex       int       `json:"if_index"`
	MAC           string    `json:"mac"`
	SpeedBps      int64     `json:"speed_bps"`
	Status        string    `json:"status"`
	CreatedAt     time.Time `json:"created_at"`
	RxBps         float64   `json:"rx_bps"`
	TxBps         float64   `json:"tx_bps"`
	Utilization   float64   `json:"utilization"`
	MetricsSource string    `json:"metrics_source,omitempty"`
}

type Map struct {
	ID          string          `json:"id"`
	TenantID    string          `json:"tenant_id"`
	SiteID      *string         `json:"site_id"`
	Name        string          `json:"name"`
	ParentMapID *string         `json:"parent_map_id"`
	Background  json.RawMessage `json:"background"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
}

type MapElement struct {
	ID            string             `json:"id"`
	TenantID      string             `json:"tenant_id"`
	MapID         string             `json:"map_id"`
	DeviceID      *string            `json:"device_id"`
	Kind          string             `json:"kind"`
	Label         string             `json:"label"`
	X             float64            `json:"x"`
	Y             float64            `json:"y"`
	Width         float64            `json:"width"`
	Height        float64            `json:"height"`
	Config        json.RawMessage    `json:"config"`
	CreatedAt     time.Time          `json:"created_at"`
	Device        *Device            `json:"device,omitempty"`
	Metrics       map[string]float64 `json:"metrics,omitempty"`
	Security      *ElementSecurity   `json:"security,omitempty"`
	Monitors      *ElementMonitors   `json:"monitors,omitempty"`
	PortalHealth  *MapHealth         `json:"portal_health,omitempty"`
	PortalPreview *MapPreview        `json:"portal_preview,omitempty"`
}

type ElementMonitorItem struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	Status  string   `json:"status"`
	ValueMs *float64 `json:"value_ms,omitempty"`
	Error   string   `json:"error,omitempty"`
}

type ElementMonitors struct {
	Total int                  `json:"total"`
	Up    int                  `json:"up"`
	Down  int                  `json:"down"`
	Items []ElementMonitorItem `json:"items,omitempty"`
}

type ElementSecurity struct {
	Last24h   int `json:"last_24h"`
	Incidents int `json:"incidents"`
}

type MapLink struct {
	ID                  string          `json:"id"`
	TenantID            string          `json:"tenant_id"`
	MapID               string          `json:"map_id"`
	SourceElementID     string          `json:"source_element_id"`
	TargetElementID     string          `json:"target_element_id"`
	PhysicalLinkID      *string         `json:"physical_link_id"`
	SourceInterfaceID   *string         `json:"source_interface_id"`
	TargetInterfaceID   *string         `json:"target_interface_id"`
	SourceInterfaceName string          `json:"source_interface_name,omitempty"`
	TargetInterfaceName string          `json:"target_interface_name,omitempty"`
	SourceHandle        string          `json:"source_handle"`
	TargetHandle        string          `json:"target_handle"`
	Label               string          `json:"label"`
	Config              json.RawMessage `json:"config"`
	CreatedAt           time.Time       `json:"created_at"`
	Metrics             *LinkMetrics    `json:"metrics,omitempty"`
}

type LinkMetrics struct {
	RxBps       float64    `json:"rx_bps"`
	TxBps       float64    `json:"tx_bps"`
	Utilization float64    `json:"utilization"`
	CapacityBps int64      `json:"capacity_bps"`
	Status      string     `json:"status"`
	Source      string     `json:"source"`
	RecordedAt  *time.Time `json:"recorded_at,omitempty"`
}

type MetricPoint struct {
	T time.Time `json:"t"`
	V float64   `json:"v"`
}

type MetricSeries struct {
	DeviceID    string        `json:"device_id"`
	InterfaceID *string       `json:"interface_id"`
	Metric      string        `json:"metric"`
	Unit        string        `json:"unit"`
	Source      string        `json:"source"`
	Points      []MetricPoint `json:"points"`
}

type Event struct {
	ID         int64           `json:"id"`
	TenantID   string          `json:"tenant_id"`
	DeviceID   *string         `json:"device_id"`
	DeviceName string          `json:"device_name,omitempty"`
	Kind       string          `json:"kind"`
	Severity   string          `json:"severity"`
	Message    string          `json:"message"`
	Source     string          `json:"source"`
	OccurredAt time.Time       `json:"occurred_at"`
	Payload    json.RawMessage `json:"payload"`
}

type SecurityEvent struct {
	ID            string          `json:"id"`
	TenantID      string          `json:"tenant_id"`
	DeviceID      string          `json:"device_id"`
	DeviceName    string          `json:"device_name,omitempty"`
	SourceEventID string          `json:"source_event_id"`
	Kind          string          `json:"kind"`
	Severity      string          `json:"severity"`
	SrcIP         string          `json:"src_ip"`
	DstIP         string          `json:"dst_ip"`
	SrcPort       *int            `json:"src_port"`
	DstPort       *int            `json:"dst_port"`
	Country       string          `json:"country"`
	ASN           string          `json:"asn"`
	Action        string          `json:"action"`
	Source        string          `json:"source"`
	OccurredAt    time.Time       `json:"occurred_at"`
	Payload       json.RawMessage `json:"payload"`
	Simulated     bool            `json:"simulated"`
}

type Agent struct {
	ID         string     `json:"id"`
	TenantID   string     `json:"tenant_id"`
	SiteID     string     `json:"site_id"`
	Name       string     `json:"name"`
	Status     string     `json:"status"`
	Version    string     `json:"version"`
	LastSeenAt *time.Time `json:"last_seen_at"`
	CreatedAt  time.Time  `json:"created_at"`
}

type Monitor struct {
	ID              string          `json:"id"`
	TenantID        string          `json:"tenant_id"`
	DeviceID        *string         `json:"device_id"`
	DeviceName      string          `json:"device_name,omitempty"`
	Name            string          `json:"name"`
	Kind            string          `json:"kind"`
	Target          string          `json:"target"`
	IntervalSeconds int             `json:"interval_seconds"`
	TimeoutMS       int             `json:"timeout_ms"`
	Enabled         bool            `json:"enabled"`
	Config          json.RawMessage `json:"config"`
	LastStatus      string          `json:"last_status"`
	LastValue       *float64        `json:"last_value,omitempty"`
	LastError       string          `json:"last_error,omitempty"`
	LastCheckedAt   *time.Time      `json:"last_checked_at,omitempty"`
}

type Notification struct {
	ID        int64           `json:"id"`
	Channel   string          `json:"channel"`
	Status    string          `json:"status"`
	Attempts  int             `json:"attempts"`
	Payload   json.RawMessage `json:"payload"`
	CreatedAt time.Time       `json:"created_at"`
	SentAt    *time.Time      `json:"sent_at"`
}

type NotificationChannel struct {
	ID        string          `json:"id"`
	TenantID  string          `json:"tenant_id"`
	Name      string          `json:"name"`
	Kind      string          `json:"kind"`
	Config    json.RawMessage `json:"config"`
	Enabled   bool            `json:"enabled"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
}

type AlertRule struct {
	ID              string          `json:"id"`
	TenantID        string          `json:"tenant_id"`
	Name            string          `json:"name"`
	Condition       json.RawMessage `json:"condition"`
	Severity        string          `json:"severity"`
	Enabled         bool            `json:"enabled"`
	ChannelIDs      []string        `json:"channel_ids"`
	CooldownSeconds int             `json:"cooldown_seconds"`
	CreatedAt       time.Time       `json:"created_at"`
}

type MapHealth struct {
	Up          int `json:"up"`
	Down        int `json:"down"`
	Degraded    int `json:"degraded"`
	Maintenance int `json:"maintenance"`
	Unreachable int `json:"unreachable"`
	Unknown     int `json:"unknown"`
}

type MapPreviewNode struct {
	ID     string  `json:"id"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Status string  `json:"status"`
	Kind   string  `json:"kind"`
}

type MapPreviewLink struct {
	Source string `json:"source"`
	Target string `json:"target"`
}

type MapPreview struct {
	Nodes []MapPreviewNode `json:"nodes"`
	Links []MapPreviewLink `json:"links"`
}

type MapSummary struct {
	ID           string      `json:"id"`
	Name         string      `json:"name"`
	ParentMapID  *string     `json:"parent_map_id"`
	SiteID       *string     `json:"site_id"`
	ElementCount int         `json:"element_count"`
	DeviceCount  int         `json:"device_count"`
	LinkCount    int         `json:"link_count"`
	Health       *MapHealth  `json:"health,omitempty"`
	Preview      *MapPreview `json:"preview,omitempty"`
	UpdatedAt    time.Time   `json:"updated_at"`
}

type MapView struct {
	Map       Map          `json:"map"`
	Elements  []MapElement `json:"elements"`
	Links     []MapLink    `json:"links"`
	ChildMaps []MapSummary `json:"child_maps"`
	ParentMap *MapSummary  `json:"parent_map,omitempty"`
}

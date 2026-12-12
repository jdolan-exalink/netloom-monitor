package protocol

import "time"

// Protocol version for the agent <-> core WebSocket channel. Bump it whenever
// the wire format changes in an incompatible way.
const Version = 1

type Hello struct {
	Type     string `json:"type"`
	Protocol int    `json:"protocol"`
	AgentID  string `json:"agent_id"`
	Version  string `json:"version"`
}

type HelloAck struct {
	Type             string       `json:"type"`
	Protocol         int          `json:"protocol"`
	HeartbeatSeconds int          `json:"heartbeat_seconds"`
	Assignments      []Assignment `json:"assignments"`
}

type Assignment struct {
	DeviceID      string                `json:"device_id"`
	DeviceName    string                `json:"device_name"`
	PrimaryIP     string                `json:"primary_ip,omitempty"`
	SNMPCommunity string                `json:"snmp_community,omitempty"`
	Interfaces    []AssignmentInterface `json:"interfaces"`
}

type AssignmentInterface struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	IfIndex  int    `json:"if_index"`
	SpeedBps int64  `json:"speed_bps"`
}

type Heartbeat struct {
	Type string    `json:"type"`
	TS   time.Time `json:"ts"`
}

type Sample struct {
	DeviceID    string    `json:"device_id"`
	InterfaceID string    `json:"interface_id,omitempty"`
	Metric      string    `json:"metric"`
	Value       float64   `json:"value"`
	Unit        string    `json:"unit"`
	RecordedAt  time.Time `json:"recorded_at"`
}

type SampleBatch struct {
	Type      string   `json:"type"`
	MsgID     string   `json:"msg_id"`
	Simulated bool     `json:"simulated,omitempty"`
	Samples   []Sample `json:"samples"`
}

type Ack struct {
	Type  string `json:"type"`
	MsgID string `json:"msg_id"`
}

type Error struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

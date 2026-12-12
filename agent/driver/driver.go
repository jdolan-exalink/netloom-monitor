package driver

import "github.com/monitorloom/monitorloom/internal/protocol"

// Sampler is the contract every real agent hardware driver implements:
// RouterOS REST (routeros.go) and multi-vendor SNMP/ICMP (snmp.go).
// Implementations only read from monitored equipment; they never issue writes.
type Sampler interface {
	Next(assignments []protocol.Assignment) (protocol.SampleBatch, bool)
}

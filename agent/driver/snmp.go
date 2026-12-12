package driver

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/snmp"
)

// SNMP is a real multi-vendor hardware sampler for remote site agents: for
// every assigned device with an IP, it polls ICMP latency and SNMP v2c system,
// CPU/RAM and 64-bit interface octet counters. Never produces simulated data.
type SNMP struct {
	community string
	timeout   time.Duration
	log       *slog.Logger
}

func NewSNMP(community string, log *slog.Logger) *SNMP {
	if strings.TrimSpace(community) == "" {
		community = "public"
	}
	return &SNMP{
		community: strings.TrimSpace(community),
		timeout:   2 * time.Second,
		log:       log,
	}
}

func (s *SNMP) Next(assignments []protocol.Assignment) (protocol.SampleBatch, bool) {
	if len(assignments) == 0 {
		return protocol.SampleBatch{}, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	now := time.Now().UTC()
	samples := []protocol.Sample{}

	for _, a := range assignments {
		ip := strings.TrimSpace(a.PrimaryIP)
		if ip == "" {
			continue
		}
		if ping := monitoring.ExecuteMonitor(ctx, model.Monitor{Kind: "icmp", Target: ip, TimeoutMS: 1500}); ping.OK {
			samples = append(samples, protocol.Sample{
				DeviceID: a.DeviceID, Metric: "latency_ms", Value: ping.Value, Unit: "ms", RecordedAt: now,
			})
		}

		comm := strings.TrimSpace(a.SNMPCommunity)
		if comm == "" {
			comm = s.community
		}
		client := snmp.New(ip, comm, s.timeout)
		if sys, err := client.PollSystem(ctx); err == nil && sys.SysUpTimeSeconds > 0 {
			samples = append(samples, protocol.Sample{
				DeviceID: a.DeviceID, Metric: "uptime_seconds", Value: sys.SysUpTimeSeconds, Unit: "s", RecordedAt: now,
			})
		}
		if res, err := client.PollResources(ctx); err == nil {
			if res.CPUPercent != nil {
				samples = append(samples, protocol.Sample{
					DeviceID: a.DeviceID, Metric: "cpu_percent", Value: *res.CPUPercent, Unit: "percent", RecordedAt: now,
				})
			}
			if res.MemPercent != nil {
				samples = append(samples, protocol.Sample{
					DeviceID: a.DeviceID, Metric: "mem_percent", Value: *res.MemPercent, Unit: "percent", RecordedAt: now,
				})
			}
		}
		if len(a.Interfaces) > 0 {
			if ifaces, err := client.PollInterfaces(ctx); err == nil && len(ifaces) > 0 {
				byIdx := map[int]snmp.InterfaceInfo{}
				byName := map[string]snmp.InterfaceInfo{}
				for _, it := range ifaces {
					byIdx[it.IfIndex] = it
					byName[strings.ToLower(strings.TrimSpace(it.Name))] = it
				}
				for _, target := range a.Interfaces {
					info, ok := byIdx[target.IfIndex]
					if !ok {
						info, ok = byName[strings.ToLower(strings.TrimSpace(target.Name))]
					}
					if !ok {
						continue
					}
					samples = append(samples,
						protocol.Sample{
							DeviceID: a.DeviceID, InterfaceID: target.ID,
							Metric: "if_in_octets", Value: float64(info.InOctets), Unit: "octets", RecordedAt: now,
						},
						protocol.Sample{
							DeviceID: a.DeviceID, InterfaceID: target.ID,
							Metric: "if_out_octets", Value: float64(info.OutOctets), Unit: "octets", RecordedAt: now,
						},
					)
				}
			}
		}
	}

	if len(samples) == 0 {
		return protocol.SampleBatch{}, false
	}
	return protocol.SampleBatch{
		Type:      "sample.batch",
		MsgID:     uuid.NewString(),
		Simulated: false,
		Samples:   samples,
	}, true
}

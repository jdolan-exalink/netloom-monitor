package integration

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/monitorloom/monitorloom/internal/monitoring"
	"github.com/monitorloom/monitorloom/internal/realtime"
)

// TestLinkPollerTargetsRealBoundLinks verifies that bound map links are
// discovered for real SNMP polling and skipped when an agent is already live
// on the interface, with zero simulated samples ever generated.
func TestLinkPollerTargetsRealBoundLinks(t *testing.T) {
	st := setup(t)
	ctx := context.Background()

	var linkID, deviceID string
	if err := testPool.QueryRow(ctx, `
		select l.id::text, e.device_id::text
		from map_links l
		join map_elements e on e.id = l.source_element_id
		where l.tenant_id = $1 and l.map_id = $2 and e.device_id is not null
		limit 1`, demoTenant, demoMap).Scan(&linkID, &deviceID); err != nil {
		t.Fatalf("pick link: %v", err)
	}
	var previousBinding *string
	if err := testPool.QueryRow(ctx, `
		select source_interface_id::text from map_links where id = $1::uuid`, linkID).
		Scan(&previousBinding); err != nil {
		t.Fatalf("read binding: %v", err)
	}

	var ifaceID string
	if err := testPool.QueryRow(ctx, `
		insert into interfaces(tenant_id, device_id, name, if_index, speed_bps, status)
		values($1::uuid, $2::uuid, 'traffic-test', 999901, 1000000000, 'up')
		returning id::text`, demoTenant, deviceID).Scan(&ifaceID); err != nil {
		t.Fatalf("interface: %v", err)
	}
	if _, err := testPool.Exec(ctx, `
		update map_links set source_interface_id = $2::uuid where id = $1::uuid`,
		linkID, ifaceID); err != nil {
		t.Fatalf("bind link: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `
			update map_links set source_interface_id = $2::uuid where id = $1::uuid`,
			linkID, previousBinding)
		_, _ = testPool.Exec(ctx, `delete from metric_samples where interface_id = $1::uuid`, ifaceID)
		_, _ = testPool.Exec(ctx, `delete from interfaces where id = $1::uuid`, ifaceID)
	})

	targets, err := st.LinkTrafficTargets(ctx)
	if err != nil {
		t.Fatalf("targets: %v", err)
	}
	var ours bool
	for _, target := range targets {
		if target.InterfaceID != ifaceID {
			continue
		}
		ours = true
		if target.AgentLive {
			t.Fatal("a fresh interface must not be reported as agent-live")
		}
		if target.DeviceID != deviceID || target.TenantID != demoTenant {
			t.Fatalf("target = %+v, want device %s of tenant %s", target, deviceID, demoTenant)
		}
		if target.SpeedBps != 1_000_000_000 {
			t.Fatalf("speed = %d, want the stored line rate", target.SpeedBps)
		}
	}
	if !ours {
		t.Fatalf("our bound link is missing from the targets: %+v", targets)
	}

	// Running the real SNMP LinkPoller must never insert simulated samples.
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	service := monitoring.NewService(testPool, realtime.NewHub(logger), logger)
	poller := monitoring.NewLinkPoller(st, service, logger, "public", 15*time.Second)
	if err := poller.Tick(ctx); err != nil {
		t.Fatalf("tick: %v", err)
	}
	var simulated int
	if err := testPool.QueryRow(ctx, `
		select count(*) from metric_samples
		where interface_id = $1::uuid and source = 'simulated'`, ifaceID).Scan(&simulated); err != nil {
		t.Fatalf("count simulated: %v", err)
	}
	if simulated != 0 {
		t.Fatalf("got %d simulated samples, want 0", simulated)
	}

	// A real agent sample marks the interface AgentLive so core skips double-polling.
	if _, err := testPool.Exec(ctx, `
		insert into metric_samples(tenant_id, device_id, interface_id, metric, value, unit, source)
		values($1::uuid, $2::uuid, $3::uuid, 'rx_bps', 4242, 'bps', 'agent')`,
		demoTenant, deviceID, ifaceID); err != nil {
		t.Fatalf("real sample: %v", err)
	}
	targets, err = st.LinkTrafficTargets(ctx)
	if err != nil {
		t.Fatalf("targets after real sample: %v", err)
	}
	for _, target := range targets {
		if target.InterfaceID == ifaceID && !target.AgentLive {
			t.Fatal("a real agent sample must mark the interface AgentLive")
		}
	}
}

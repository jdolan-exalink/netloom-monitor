package integration

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
)

// TestIngestBlockSnapshots covers the blocks extension of the security ingest
// contract: membership snapshots upsert block_snapshots in the same
// transaction as the events, explicit removals flip active to false, a
// blocks-only batch is valid, and replays stay idempotent.
func TestIngestBlockSnapshots(t *testing.T) {
	server := newAPIServer(t)
	base := server.URL + "/api/v1"

	adminToken := login(t, server.URL, "admin@monitorloom.local", "monitorloom-dev")

	ingest := func(body map[string]any) (int, []byte) {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, base+"/security/ingest", bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Worker-Token", "test-worker-token")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		buf := new(bytes.Buffer)
		if _, err := buf.ReadFrom(resp.Body); err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode, buf.Bytes()
	}

	blocks := func() []byte {
		return getJSON(t, base+"/security/blocks?device_id="+demoDevice, adminToken)
	}
	countActive := func(body []byte, ip string) bool {
		var response struct {
			Items []struct {
				IP     string `json:"ip"`
				Active bool   `json:"active"`
			} `json:"items"`
		}
		if err := json.Unmarshal(body, &response); err != nil {
			t.Fatal(err)
		}
		for _, item := range response.Items {
			if item.IP == ip {
				return item.Active
			}
		}
		return false
	}

	// 1) Events plus membership in one batch.
	status, body := ingest(map[string]any{
		"tenant_id": demoTenant, "device_id": demoDevice, "batch_id": "blocks-batch-1",
		"source": "mikrotik",
		"events": []map[string]any{{
			"source_event_id": "blocks-evt-1", "kind": "block",
			"src_ip": "198.51.100.77", "action": "block",
		}},
		"blocks": []map[string]any{
			{"alias": "port_scanners", "ip": "198.51.100.77", "active": true},
			{"alias": "port_scanners", "ip": "192.0.2.99", "active": true},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("ingest with blocks: %d %s", status, body)
	}
	var result struct {
		Accepted int `json:"accepted"`
		Blocks   int `json:"blocks"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if result.Accepted != 1 || result.Blocks != 2 {
		t.Fatalf("expected accepted=1 blocks=2, got %+v", result)
	}
	snapshot := blocks()
	if !countActive(snapshot, "198.51.100.77") || !countActive(snapshot, "192.0.2.99") {
		t.Fatalf("block snapshots missing after ingest: %s", snapshot)
	}

	// 2) Blocks-only batch (a poll with no new events) must be accepted.
	status, body = ingest(map[string]any{
		"tenant_id": demoTenant, "device_id": demoDevice, "batch_id": "blocks-batch-2",
		"source": "mikrotik",
		"blocks": []map[string]any{
			{"alias": "port_scanners", "ip": "198.51.100.77", "active": true},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("blocks-only batch must be accepted: %d %s", status, body)
	}
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if result.Accepted != 0 || result.Blocks != 1 {
		t.Fatalf("expected accepted=0 blocks=1, got %+v", result)
	}

	// 3) Replaying the same batch is a no-op (idempotent).
	status, body = ingest(map[string]any{
		"tenant_id": demoTenant, "device_id": demoDevice, "batch_id": "blocks-batch-2",
		"source": "mikrotik",
		"blocks": []map[string]any{
			{"alias": "port_scanners", "ip": "198.51.100.77", "active": true},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("replay: %d %s", status, body)
	}
	var replay struct {
		AlreadyProcessed bool `json:"already_processed"`
	}
	if err := json.Unmarshal(body, &replay); err != nil {
		t.Fatal(err)
	}
	if !replay.AlreadyProcessed {
		t.Fatalf("expected already_processed on replay: %s", body)
	}

	// 4) An IP that left the list is pushed with active=false.
	status, body = ingest(map[string]any{
		"tenant_id": demoTenant, "device_id": demoDevice, "batch_id": "blocks-batch-3",
		"source": "mikrotik",
		"blocks": []map[string]any{
			{"alias": "port_scanners", "ip": "198.51.100.77", "active": false},
			{"alias": "port_scanners", "ip": "203.0.113.50", "active": true},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("removal batch: %d %s", status, body)
	}
	snapshot = blocks()
	if countActive(snapshot, "198.51.100.77") {
		t.Fatalf("198.51.100.77 must be inactive after removal: %s", snapshot)
	}
	if !countActive(snapshot, "203.0.113.50") {
		t.Fatalf("203.0.113.50 must be active: %s", snapshot)
	}

	// 5) Validation: invalid block data answers 400 and changes nothing.
	status, body = ingest(map[string]any{
		"tenant_id": demoTenant, "device_id": demoDevice, "batch_id": "blocks-batch-bad",
		"source": "mikrotik",
		"blocks": []map[string]any{{"alias": "", "ip": "not-an-ip", "active": true}},
	})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid block must be 400, got %d %s", status, body)
	}

	// 6) Cross-tenant: the Acme tenant sees none of these snapshots.
	acmeToken := login(t, server.URL, "admin@acme.local", "monitorloom-dev")
	acmeBlocks := getJSON(t, base+"/security/blocks", acmeToken)
	if bytes.Contains(acmeBlocks, []byte("198.51.100.77")) {
		t.Fatalf("acme must not see demo block snapshots: %s", acmeBlocks)
	}
}

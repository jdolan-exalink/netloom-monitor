from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from attackmap_worker.client import IngestError  # noqa: E402
from attackmap_worker.cursor import Cursor  # noqa: E402
from attackmap_worker.source import FixtureError, build_batch, read_events  # noqa: E402
from attackmap_worker.worker import Worker, WorkerConfig  # noqa: E402

TENANT = "10000000-0000-4000-8000-000000000001"
DEVICE = "40000000-0000-4000-8000-000000000001"


def write_fixture(path: Path, count: int = 3) -> None:
    lines = []
    for index in range(1, count + 1):
        lines.append(
            json.dumps(
                {
                    "source_event_id": f"evt-{index}",
                    "kind": "scan",
                    "severity": "low",
                    "src_ip": f"203.0.113.{index}",
                    "dst_ip": "192.0.2.10",
                    "country": "AR",
                    "asn": "AS64500",
                    "action": "scan",
                    "occurred_at": "2026-12-09T14:00:00Z",
                    "payload": {"simulated": True},
                }
            )
        )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


class FakeClient:
    def __init__(self, fail: bool = False):
        self.fail = fail
        self.calls = []

    def ingest(self, payload):
        self.calls.append(payload)
        if self.fail:
            raise IngestError("core unavailable")
        return {"batch_id": payload["batch_id"], "accepted": len(payload["events"]), "duplicates": 0}


class CursorTests(unittest.TestCase):
    def test_roundtrip_and_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "cursor.json"
            self.assertEqual(Cursor.load(path).offset, 0)
            Cursor(offset=7, last_source_event_id="evt-7", updated_at="now").save(path)
            loaded = Cursor.load(path)
            self.assertEqual(loaded.offset, 7)
            self.assertEqual(loaded.last_source_event_id, "evt-7")
            self.assertEqual(loaded.updated_at, "now")

    def test_rejects_negative_offset(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "cursor.json"
            path.write_text('{"offset": -1}', encoding="utf-8")
            with self.assertRaises(ValueError):
                Cursor.load(path)


class SourceTests(unittest.TestCase):
    def test_read_events_respects_offset(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp) / "events.jsonl"
            write_fixture(fixture, 3)
            self.assertEqual(len(read_events(fixture, 0)), 3)
            events = read_events(fixture, 2)
            self.assertEqual(len(events), 1)
            self.assertEqual(events[0]["source_event_id"], "evt-3")
            self.assertEqual(events[0]["_line"], 3)

    def test_missing_fixture(self):
        with self.assertRaises(FixtureError):
            read_events("/nonexistent/events.jsonl", 0)

    def test_batch_is_scoped_and_labelled(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp) / "events.jsonl"
            write_fixture(fixture, 2)
            batch = build_batch(read_events(fixture, 0), tenant_id=TENANT, device_id=DEVICE)
            self.assertIsNotNone(batch)
            payload = batch.payload
            self.assertEqual(payload["tenant_id"], TENANT)
            self.assertEqual(payload["device_id"], DEVICE)
            self.assertEqual(payload["source"], "attackmap-simulated")
            self.assertEqual(len(payload["events"]), 2)
            self.assertEqual(batch.next_offset, 2)
            self.assertTrue(payload["batch_id"].startswith("attackmap-"))
            # Same window => same idempotent batch id.
            again = build_batch(read_events(fixture, 0), tenant_id=TENANT, device_id=DEVICE)
            self.assertEqual(payload["batch_id"], again.payload["batch_id"])


class WorkerTests(unittest.TestCase):
    def make_worker(self, tmp: Path, client: FakeClient, batch_size: int = 2) -> Worker:
        fixture = tmp / "events.jsonl"
        write_fixture(fixture, 3)
        return Worker(
            client,
            WorkerConfig(
                fixtures=str(fixture),
                cursor_path=str(tmp / "cursor.json"),
                tenant_id=TENANT,
                device_id=DEVICE,
                batch_size=batch_size,
            ),
        )

    def test_cursor_advances_after_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            client = FakeClient()
            worker = self.make_worker(tmp_path, client)
            self.assertTrue(worker.run_once())
            self.assertEqual(Cursor.load(tmp_path / "cursor.json").offset, 2)
            self.assertEqual(len(client.calls), 1)
            self.assertTrue(worker.run_once())
            self.assertEqual(Cursor.load(tmp_path / "cursor.json").offset, 3)
            self.assertFalse(worker.run_once())
            self.assertEqual(len(client.calls), 2)

    def test_cursor_does_not_advance_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            worker = self.make_worker(tmp_path, FakeClient(fail=True))
            with self.assertRaises(IngestError):
                worker.run_once()
            self.assertEqual(Cursor.load(tmp_path / "cursor.json").offset, 0)


if __name__ == "__main__":
    unittest.main()

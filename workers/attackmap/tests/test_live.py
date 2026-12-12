from __future__ import annotations

import asyncio
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

TENANT_ID = "10000000-0000-4000-8000-000000000001"
DEVICE_ID = "40000000-0000-4000-8000-000000000001"

from attackmap_worker.collectors import (  # noqa: E402
    Event,
    MikroTik,
    OPNsense,
    parse_mk_fw_line,
    parse_mk_time,
)
from attackmap_worker.geo import Geo, is_public  # noqa: E402
from attackmap_worker.live import (  # noqa: E402
    DeviceBinding,
    LiveWorker,
    build_live_payload,
    event_to_ingest,
)
from attackmap_worker.main import (  # noqa: E402
    expand_env,
    parse_lists,
    parse_prefixes,
    validate_live_config,
)
from attackmap_worker.state import StateKV  # noqa: E402

HAS_HTTPX = importlib.util.find_spec("httpx") is not None


class ParseTests(unittest.TestCase):
    def test_parse_fw_line_v4(self):
        line = (
            "PORTSCAN input: in:ether1 out:(unknown 0), connection-state:new "
            "src-mac aa:bb:cc:dd:ee:ff, proto TCP (SYN), "
            "45.1.2.3:54321->200.1.1.1:23, len 44"
        )
        parsed = parse_mk_fw_line(line)
        self.assertEqual(parsed["src"], "45.1.2.3")
        self.assertEqual(parsed["dport"], 23)
        self.assertEqual(parsed["proto"], "TCP")
        self.assertEqual(parsed["iface"], "ether1")

    def test_parse_fw_line_rejects_unrelated(self):
        self.assertIsNone(parse_mk_fw_line("system, info, account logged in"))

    def test_parse_time_formats(self):
        import time as _time

        self.assertGreater(parse_mk_time("2026-12-09 10:52:01"), 1_700_000_000)
        self.assertGreater(parse_mk_time("dec/09/2026 10:52:01"), 1_700_000_000)
        self.assertGreater(parse_mk_time("dec/09 10:52:01"), 1_600_000_000)
        self.assertAlmostEqual(parse_mk_time(None), _time.time(), delta=5)
        self.assertAlmostEqual(parse_mk_time("garbage"), _time.time(), delta=5)

    def test_is_public(self):
        self.assertTrue(is_public("8.8.8.8"))
        self.assertFalse(is_public("192.168.1.1"))
        self.assertFalse(is_public("10.0.0.1"))
        self.assertFalse(is_public("not-an-ip"))


class StateTests(unittest.TestCase):
    def test_roundtrip_and_corrupt_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "state.json"
            state = StateKV(path)
            self.assertEqual(state.get("mk:mk1:lastlog", -1), -1)
            state.set("mk:mk1:lastlog", 42)
            state.save()

            reloaded = StateKV(path)
            self.assertEqual(reloaded.get("mk:mk1:lastlog"), 42)

            path.write_text("{corrupt", encoding="utf-8")
            recovered = StateKV(path)
            self.assertEqual(recovered.get("mk:mk1:lastlog", -1), -1)


class EventMappingTests(unittest.TestCase):
    def test_event_to_ingest_without_geo(self):
        ts = 1_765_200_000.0
        event = Event(
            ts=ts,
            device="mk-borde",
            kind="scan",
            src="45.1.2.3",
            dst_port=23,
            proto="TCP",
            detail="SYN ether1",
            log_id="log:dec/09/2026 10:52:01:*A1",
        )
        geo = Geo(tempfile.mkdtemp())
        payload = event_to_ingest(event, geo)
        self.assertEqual(payload["kind"], "scan")
        self.assertEqual(payload["severity"], "low")
        self.assertEqual(payload["action"], "scan")
        self.assertEqual(payload["src_ip"], "45.1.2.3")
        self.assertEqual(payload["dst_port"], 23)
        import datetime as dt

        expected = dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).isoformat()
        self.assertEqual(payload["occurred_at"], expected)
        self.assertTrue(payload["source_event_id"].startswith("mk-borde:log:"))
        self.assertNotIn("simulated", payload["payload"])
        self.assertEqual(payload["payload"]["collector"], "mk-borde")

    def test_event_to_ingest_block_and_fallback_id(self):
        event = Event(ts=1_765_200_000.0, device="mk1", kind="block", src="9.9.9.9")
        payload = event_to_ingest(event, None)
        self.assertEqual(payload["severity"], "medium")
        self.assertEqual(payload["action"], "block")
        self.assertIn("mk1:block:9.9.9.9:", payload["source_event_id"])

    def test_build_live_payload_blocks_only_on_first_batch(self):
        events = [{"source_event_id": f"e{i}"} for i in range(3)]
        blocks = [{"alias": "port_scanners", "ip": "9.9.9.9", "active": True}]
        first = build_live_payload(
            events, blocks, tenant_id="t", device_id="d", source="mikrotik", batch_index=0
        )
        second = build_live_payload(
            events, blocks, tenant_id="t", device_id="d", source="mikrotik", batch_index=1
        )
        self.assertIn("blocks", first)
        self.assertNotIn("blocks", second)
        self.assertNotEqual(first["batch_id"], second["batch_id"])
        self.assertIsNone(
            build_live_payload([], [], tenant_id="t", device_id="d", source="x")
        )


class ConfigTests(unittest.TestCase):
    def test_parse_helpers(self):
        self.assertEqual(
            parse_prefixes("PORTSCAN:scan,BLOCKED:drop"), {"PORTSCAN": "scan", "BLOCKED": "drop"}
        )
        self.assertEqual(parse_prefixes("PORTSCAN"), {"PORTSCAN": "scan"})
        self.assertEqual(parse_lists("a, b ,"), ["a", "b"])

    def test_expand_env(self):
        import os

        os.environ["TEST_MK_PASS"] = "secret-value"
        self.assertEqual(expand_env("p=${TEST_MK_PASS}"), "p=secret-value")
        self.assertEqual(expand_env("p=${UNSET_VAR_XYZ}"), "p=${UNSET_VAR_XYZ}")

    def test_validate_live_config(self):
        good = {
            "tenant_id": "10000000-0000-4000-8000-000000000001",
            "devices": [
                {
                    "name": "mk1",
                    "type": "mikrotik",
                    "device_id": "40000000-0000-4000-8000-000000000001",
                }
            ],
        }
        validate_live_config(good)  # must not raise

        bad_tenant = dict(good, tenant_id="nope")
        with self.assertRaises(SystemExit):
            validate_live_config(bad_tenant)

        no_device_id = {
            "tenant_id": good["tenant_id"],
            "devices": [{"name": "mk1", "type": "mikrotik"}],
        }
        with self.assertRaises(SystemExit):
            validate_live_config(no_device_id)

        bad_type = {
            "tenant_id": good["tenant_id"],
            "devices": [
                {"name": "x", "type": "demo", "device_id": good["devices"][0]["device_id"]}
            ],
        }
        with self.assertRaises(SystemExit):
            validate_live_config(bad_type)

    def test_opnsense_device_from_core(self):
        from attackmap_worker.main import opnsense_device

        stored = {
            "host": "192.0.2.2",
            "port": 443,
            "scheme": "https",
            "api_key": "key-1",
            "api_secret": "secret-1",
            "verify_tls": False,
            "device_id": "40000000-0000-4000-8000-000000000002",
        }
        device = opnsense_device(stored)
        self.assertEqual(device["type"], "opnsense")
        self.assertEqual(device["source"], "opnsense")
        self.assertEqual(device["host"], "192.0.2.2")
        self.assertEqual(device["api_key"], "key-1")
        self.assertEqual(device["api_secret"], "secret-1")
        self.assertEqual(device["device_id"], stored["device_id"])
        # Nothing stored, or no inventory device to attribute events to.
        self.assertIsNone(opnsense_device({}))
        self.assertIsNone(opnsense_device({"host": "192.0.2.2"}))

    def test_config_from_core_merges_vendors(self):
        import os

        from attackmap_worker import main as main_mod

        mikrotik = {"host": "192.0.2.1", "device_id": DEVICE_ID, "tenant_id": TENANT_ID}
        opnsense = {
            "host": "192.0.2.2",
            "device_id": DEVICE_ID,
            "tenant_id": TENANT_ID,
            "api_key": "key-1",
            "api_secret": "secret-1",
        }
        original = main_mod._fetch_core_config
        main_mod._fetch_core_config = lambda path, tenant, token, base: (
            mikrotik if path.endswith("mikrotik-config") else opnsense
        )
        os.environ["ATTACKMAP_WORKER_TOKEN"] = "test-token"
        try:
            config = main_mod.config_from_core()
        finally:
            main_mod._fetch_core_config = original
            os.environ.pop("ATTACKMAP_WORKER_TOKEN", None)

        self.assertEqual([d["type"] for d in config["devices"]], ["mikrotik", "opnsense"])
        self.assertEqual(config["tenant_id"], TENANT_ID)
        self.assertEqual(config["devices"][1]["api_secret"], "secret-1")

    def test_config_from_core_without_stored_devices(self):
        import os

        from attackmap_worker import main as main_mod

        original = main_mod._fetch_core_config
        main_mod._fetch_core_config = lambda path, tenant, token, base: {}
        os.environ["ATTACKMAP_WORKER_TOKEN"] = "test-token"
        try:
            config = main_mod.config_from_core()
        finally:
            main_mod._fetch_core_config = original
            os.environ.pop("ATTACKMAP_WORKER_TOKEN", None)
        # Nothing stored: the worker keeps its fixture/offline behaviour.
        self.assertEqual(config, {})


@unittest.skipUnless(HAS_HTTPX, "httpx not installed (pip install -r requirements.txt)")
class MikroTikCollectorTests(unittest.TestCase):
    def _collector(self, kv, transport, lists=None, prefixes=None):
        cfg = {
            "name": "mk-test",
            "type": "mikrotik",
            "mode": "rest",
            "host": "192.0.2.1",
            "username": "u",
            "password": "p",
            "address_lists": lists if lists is not None else ["port_scanners"],
            "log_prefixes": prefixes if prefixes is not None else {"PORTSCAN": "scan"},
        }
        return MikroTik(cfg, kv, transport=transport)

    def test_rest_poll_produces_scan_and_block_events(self):
        import httpx

        log_line = (
            "PORTSCAN input: in:ether1 out:(unknown 0), connection-state:new "
            "src-mac aa:bb:cc:dd:ee:ff, proto TCP (SYN), "
            "45.1.2.3:54321->200.1.1.1:23, len 44"
        )

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/rest/log":
                return httpx.Response(
                    200,
                    json=[
                        {"time": "2026-12-09 10:52:01", ".id": "*A1", "message": log_line},
                        {
                            "time": "2026-12-09 10:53:00",
                            ".id": "*A2",
                            "message": "system, info, account logged in",
                        },
                    ],
                )
            if request.url.path == "/rest/ip/firewall/address-list":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "address": "9.9.9.9",
                            "list": "port_scanners",
                            "creation-time": "2026-12-09 10:00:00",
                        },
                        {
                            "address": "10.0.0.5",  # private: filtered out
                            "list": "port_scanners",
                            "creation-time": "2026-12-09 10:00:00",
                        },
                    ],
                )
            return httpx.Response(404)

        with tempfile.TemporaryDirectory() as tmp:
            kv = StateKV(Path(tmp) / "state.json")
            collector = self._collector(kv, httpx.MockTransport(handler))
            events = asyncio.run(collector.poll())

        kinds = sorted(e.kind for e in events)
        self.assertEqual(kinds, ["block", "scan"])
        scan = next(e for e in events if e.kind == "scan")
        self.assertEqual(scan.src, "45.1.2.3")
        self.assertEqual(scan.dst_port, 23)
        self.assertTrue(scan.log_id.startswith("log:"))
        block = next(e for e in events if e.kind == "block")
        self.assertEqual(block.src, "9.9.9.9")
        self.assertEqual(collector.status["blocked"], 2)

    def test_log_cursor_is_durable_and_replays_are_skipped(self):
        import httpx

        line = (
            "PORTSCAN input: in:ether1, proto TCP (SYN), "
            "45.1.2.3:1111->200.1.1.1:80, len 44"
        )

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/rest/log":
                return httpx.Response(
                    200, json=[{"time": "2026-12-09 10:52:01", ".id": "*5", "message": line}]
                )
            return httpx.Response(200, json=[])

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            kv = StateKV(path)
            collector = self._collector(kv, httpx.MockTransport(handler), prefixes={"PORTSCAN": "scan"})
            first = asyncio.run(collector.poll())
            kv.save()
            self.assertEqual(len(first), 1)

            # A fresh worker (restart) with the saved state must not re-emit.
            kv2 = StateKV(path)
            collector2 = self._collector(kv2, httpx.MockTransport(handler), prefixes={"PORTSCAN": "scan"})
            second = asyncio.run(collector2.poll())
            self.assertEqual(second, [])


    def test_removed_list_entries_are_reported_as_inactive(self):
        import httpx

        def make_handler(list_payload):
            def handler(request: httpx.Request) -> httpx.Response:
                if request.url.path == "/rest/ip/firewall/address-list":
                    return httpx.Response(200, json=list_payload)
                return httpx.Response(200, json=[])

            return handler

        with_ip = [
            {"address": "9.9.9.9", "list": "port_scanners", "creation-time": "2026-12-09 10:00:00"}
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            kv = StateKV(path)
            collector = self._collector(kv, httpx.MockTransport(make_handler(with_ip)))
            first = asyncio.run(collector.poll())
            kv.save()
            self.assertEqual(len(first), 1)  # the new block event

            # The IP leaves the list: the next poll must report it as removed.
            # LiveWorker saves the state after the blocks-only ingest succeeds.
            kv2 = StateKV(path)
            collector2 = self._collector(kv2, httpx.MockTransport(make_handler([])))
            asyncio.run(collector2.poll())
            kv2.save()
            self.assertEqual(len(collector2.removed_blocked), 1)
            self.assertEqual(collector2.removed_blocked[0].address, "9.9.9.9")
            self.assertEqual(collector2.removed_blocked[0].list, "port_scanners")
            # ...and a later re-appearance counts as a new block again.
            kv3 = StateKV(path)
            collector3 = self._collector(kv3, httpx.MockTransport(make_handler(with_ip)))
            events = asyncio.run(collector3.poll())
            self.assertEqual(len(events), 1)


@unittest.skipUnless(HAS_HTTPX, "httpx not installed (pip install -r requirements.txt)")
class OPNsenseCollectorTests(unittest.TestCase):
    def test_firewall_log_and_alias_blocks(self):
        import httpx

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/diagnostics/firewall/log":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "action": "block",
                            "dir": "in",
                            "src": "45.1.2.3",
                            "dstport": "445",
                            "protoname": "tcp",
                            "__timestamp__": "2026-12-09T10:00:00Z",
                            "__digest__": "abc123",
                        },
                        {
                            "action": "block",
                            "dir": "out",  # filtered by only_inbound
                            "src": "45.1.2.4",
                            "__timestamp__": "2026-12-09T10:00:01Z",
                        },
                        {
                            "action": "pass",
                            "dir": "in",
                            "src": "45.1.2.5",
                            "__timestamp__": "2026-12-09T10:00:02Z",
                        },
                    ],
                )
            if request.url.path == "/api/firewall/alias_util/list/port_scanners":
                return httpx.Response(
                    200, json={"rows": [{"ip": "9.9.9.9"}, {"ip": "192.168.0.1"}]}
                )
            return httpx.Response(404)

        cfg = {
            "name": "opn-test",
            "type": "opnsense",
            "host": "192.0.2.2",
            "api_key": "k",
            "api_secret": "s",
            "aliases": ["port_scanners"],
            "read_firewall_log": True,
        }
        with tempfile.TemporaryDirectory() as tmp:
            kv = StateKV(Path(tmp) / "state.json")
            collector = OPNsense(cfg, kv, transport=httpx.MockTransport(handler))
            events = asyncio.run(collector.poll())

        kinds = sorted(e.kind for e in events)
        self.assertEqual(kinds, ["block", "drop"])
        drop = next(e for e in events if e.kind == "drop")
        self.assertEqual(drop.src, "45.1.2.3")
        self.assertEqual(drop.dst_port, 445)
        self.assertEqual(drop.log_id, "log:abc123")
        block = next(e for e in events if e.kind == "block")
        self.assertEqual(block.src, "9.9.9.9")


class LiveWorkerTests(unittest.TestCase):
    def test_poll_failure_does_not_persist_state(self):
        class FailingCollector:
            type = "mikrotik"
            name = "mk-fail"
            status = {}
            blocked = []

            async def poll(self):
                raise RuntimeError("device unreachable")

        class FailingClient:
            def ingest(self, payload):
                raise AssertionError("must not be called")

        with tempfile.TemporaryDirectory() as tmp:
            state = StateKV(Path(tmp) / "state.json")
            worker = LiveWorker(
                FailingClient(),
                [FailingCollector()],
                {"mk-fail": DeviceBinding(device_id="40000000-0000-4000-8000-000000000001", source="mikrotik")},
                tenant_id="10000000-0000-4000-8000-000000000001",
                state=state,
            )
            count = asyncio.run(worker.poll_once())
            self.assertEqual(count, 0)
            self.assertFalse(Path(tmp, "state.json").exists())

    def test_ingest_error_keeps_state_unsaved(self):
        from attackmap_worker.client import IngestError

        class OkCollector:
            type = "mikrotik"
            name = "mk-ok"
            status = {}
            blocked = []

            async def poll(self):
                return [
                    Event(
                        ts=1_765_200_000.0,
                        device="mk-ok",
                        kind="scan",
                        src="45.1.2.3",
                        log_id="log:x:*1",
                    )
                ]

        class BrokenClient:
            def ingest(self, payload):
                raise IngestError("core down")

        with tempfile.TemporaryDirectory() as tmp:
            state = StateKV(Path(tmp) / "state.json")
            state.set("mk:mk-ok:lastlog", 99)
            worker = LiveWorker(
                BrokenClient(),
                [OkCollector()],
                {"mk-ok": DeviceBinding(device_id="40000000-0000-4000-8000-000000000001", source="mikrotik")},
                tenant_id="10000000-0000-4000-8000-000000000001",
                state=state,
            )
            asyncio.run(worker.poll_once())
            self.assertFalse(Path(tmp, "state.json").exists())


if __name__ == "__main__":
    unittest.main()

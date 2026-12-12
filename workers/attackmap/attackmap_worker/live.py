"""Live polling runner: real devices → geolocation → idempotent ingestion.

Unlike the fixture mode, state (log cursors, known blocks, digests) only
persists after every batch of the current poll was accepted by the core. A
failure anywhere leaves the state untouched: the next poll re-reads the device
and the core deduplicates by `source_event_id`.
"""

from __future__ import annotations

import datetime as dt
import logging
import time
from dataclasses import dataclass
from typing import Any

from .collectors import Collector, Event
from .client import CoreClient, IngestError
from .geo import Geo
from .source import make_batch_id, payload_from_event
from .state import StateKV

log = logging.getLogger("attackmap-live")

SEVERITY_BY_KIND = {"scan": "low", "drop": "info", "block": "medium", "incident": "high"}
ACTION_BY_KIND = {"scan": "scan", "block": "block"}


@dataclass
class DeviceBinding:
    """Maps a collector name to its tenant-scoped device in the core."""

    device_id: str
    source: str  # e.g. "mikrotik" — never contains "simulat"


def event_to_ingest(event: Event, geo: Geo | None) -> dict[str, Any]:
    """Map a collector event to the core ingest contract (real source)."""
    geo_info = geo.lookup(event.src) if geo else {}
    asn = geo_info.get("asn")
    occurred = dt.datetime.fromtimestamp(event.ts, tz=dt.timezone.utc).isoformat()
    source_event_id = event.log_id or (
        f"{event.device}:{event.kind}:{event.src}:{int(event.ts)}"
    )
    payload: dict[str, Any] = {
        "collector": event.device,
    }
    if event.detail:
        payload["detail"] = event.detail
    if event.proto:
        payload["proto"] = event.proto
    return {
        "source_event_id": f"{event.device}:{source_event_id}",
        "kind": event.kind,
        "severity": SEVERITY_BY_KIND.get(event.kind, "info"),
        "src_ip": event.src,
        "dst_ip": "",
        "src_port": None,
        "dst_port": event.dst_port,
        "country": geo_info.get("country") or "",
        "asn": f"AS{asn}" if asn else "",
        "action": ACTION_BY_KIND.get(event.kind, "drop"),
        "occurred_at": occurred,
        "payload": payload,
    }


def build_live_payload(
    ingest_events: list[dict[str, Any]],
    blocks: list[dict[str, Any]],
    *,
    tenant_id: str,
    device_id: str,
    source: str,
    batch_index: int = 0,
) -> dict[str, Any] | None:
    """Build one ingest payload. Blocks ride along on the first batch only."""
    if not ingest_events and not blocks:
        return None
    source_ids = [str(e["source_event_id"]) for e in ingest_events]
    payload: dict[str, Any] = {
        "tenant_id": tenant_id,
        "device_id": device_id,
        "batch_id": make_batch_id(device_id, source_ids or ["blocks"]) + f"-{batch_index}",
        "source": source,
        "events": ingest_events,
    }
    if batch_index == 0 and blocks:
        payload["blocks"] = blocks
    return payload


class LiveWorker:
    """Polls every configured collector and feeds the core."""

    def __init__(
        self,
        client: CoreClient,
        collectors: list[Collector],
        bindings: dict[str, DeviceBinding],
        tenant_id: str,
        state: StateKV,
        geo: Geo | None = None,
        batch_size: int = 100,
    ):
        self.client = client
        self.collectors = collectors
        self.bindings = bindings
        self.tenant_id = tenant_id
        self.state = state
        self.geo = geo
        self.batch_size = batch_size

    async def poll_once(self) -> int:
        """Poll all collectors once. Returns the number of ingested events."""
        total = 0
        for collector in self.collectors:
            binding = self.bindings.get(collector.name)
            if binding is None:
                log.warning("no device binding for collector %s; skipping", collector.name)
                continue
            try:
                events = await collector.poll()
            except Exception as exc:  # noqa: BLE001 - one device must not kill the loop
                collector.status["ok"] = False
                collector.status["last_error"] = str(exc)[:300]
                log.warning("poll failed for %s: %s", collector.name, exc)
                continue

            ingest_events = [event_to_ingest(e, self.geo) for e in events]
            blocks = [
                {
                    "alias": entry.list or "address-list",
                    "ip": entry.address.split("/")[0],
                    "active": True,
                }
                for entry in collector.blocked
                if entry.address
            ]
            # IPs that left a list are pushed as inactive so the core's
            # snapshot reflects the current membership exactly.
            blocks += [
                {
                    "alias": entry.list or "address-list",
                    "ip": entry.address.split("/")[0],
                    "active": False,
                }
                for entry in getattr(collector, "removed_blocked", [])
                if entry.address
            ]

            sent = 0
            failed = False
            for index in range(0, max(len(ingest_events), 1), self.batch_size):
                chunk = ingest_events[index : index + self.batch_size]
                payload = build_live_payload(
                    chunk,
                    blocks if index == 0 else [],
                    tenant_id=self.tenant_id,
                    device_id=binding.device_id,
                    source=binding.source,
                    batch_index=index // self.batch_size,
                )
                if payload is None:
                    break
                try:
                    self.client.ingest(payload)
                except IngestError as exc:
                    log.warning(
                        "ingest failed for %s; state not saved: %s", collector.name, exc
                    )
                    failed = True
                    break
                sent += len(chunk)
            if failed:
                # State (cursors, known blocks) stays in memory only; drop the
                # in-memory mutations by reloading from disk so the next poll
                # re-reads everything instead of trusting a half-applied state.
                self.state._load()  # noqa: SLF001 - intentional reset
                continue

            # Only now that every batch was accepted is it safe to persist.
            self.state.save()
            total += sent
            log.info(
                "polled %s: %d events, %d blocked",
                collector.name,
                sent,
                len(blocks),
            )
        return total

    async def run_forever(self, interval: float = 15.0) -> None:
        while True:
            started = time.monotonic()
            try:
                await self.poll_once()
            except Exception as exc:  # noqa: BLE001 - keep the worker alive
                log.error("poll cycle error: %s", exc)
            elapsed = time.monotonic() - started
            await _sleep(max(1.0, interval - elapsed))


async def _sleep(seconds: float) -> None:
    import asyncio

    await asyncio.sleep(seconds)

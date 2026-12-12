"""Fixture source and batch construction for the AttackMap worker."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable


class FixtureError(RuntimeError):
    """Raised when the fixture is missing or malformed."""


@dataclass
class Batch:
    payload: dict[str, Any]
    next_offset: int
    last_source_event_id: str


def payload_from_event(event: dict[str, Any]) -> dict[str, Any]:
    """Normalize one event to the core's ingest contract."""
    payload = {
        "source_event_id": event["source_event_id"],
        "kind": event.get("kind", "drop"),
        "severity": event.get("severity", "info"),
        "src_ip": event.get("src_ip", ""),
        "dst_ip": event.get("dst_ip", ""),
        "src_port": event.get("src_port"),
        "dst_port": event.get("dst_port"),
        "country": event.get("country", ""),
        "asn": event.get("asn", ""),
        "action": event.get("action", "drop"),
        "occurred_at": event.get("occurred_at"),
        "payload": event.get("payload", {}),
    }
    if payload["occurred_at"] is None:
        payload.pop("occurred_at")
    return payload


def make_batch_id(device_id: str, source_ids: list[str]) -> str:
    digest = hashlib.sha256(
        (device_id + "|" + "|".join(source_ids)).encode("utf-8")
    ).hexdigest()[:24]
    return f"attackmap-{digest}"


def read_events(path: str | Path, offset: int) -> list[dict[str, Any]]:
    """Read all events after a line offset. Blank lines are ignored but still
    advance the offset so the cursor stays aligned with the file."""
    file = Path(path)
    if not file.exists():
        raise FixtureError(f"fixture not found: {file}")
    events: list[dict[str, Any]] = []
    with file.open("r", encoding="utf-8") as handle:
        for index, line in enumerate(handle, start=1):
            if index <= offset:
                continue
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except ValueError as exc:
                raise FixtureError(f"invalid JSON at line {index}: {exc}") from exc
            if not isinstance(event, dict) or not event.get("source_event_id"):
                raise FixtureError(f"line {index} requires source_event_id")
            event["_line"] = index
            events.append(event)
    return events


def build_batch(
    events: Iterable[dict[str, Any]],
    *,
    tenant_id: str,
    device_id: str,
    source: str = "attackmap-simulated",
    limit: int = 100,
) -> Batch | None:
    selected = list(events)[:limit]
    if not selected:
        return None
    source_ids = [str(event["source_event_id"]) for event in selected]
    clean = [payload_from_event(event) for event in selected]
    return Batch(
        payload={
            "tenant_id": tenant_id,
            "device_id": device_id,
            "batch_id": make_batch_id(device_id, source_ids),
            "source": source,
            "events": clean,
        },
        next_offset=int(selected[-1]["_line"]),
        last_source_event_id=source_ids[-1],
    )

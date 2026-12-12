"""Batch worker loop with a durable cursor."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass

from .client import CoreClient, IngestError
from .cursor import Cursor
from .source import build_batch, read_events

log = logging.getLogger("attackmap-worker")


@dataclass
class WorkerConfig:
    fixtures: str
    cursor_path: str
    tenant_id: str
    device_id: str
    source: str = "attackmap-simulated"
    batch_size: int = 100


class Worker:
    def __init__(self, client: CoreClient, config: WorkerConfig):
        self.client = client
        self.config = config

    def run_once(self) -> bool:
        """Process one batch. Returns True when a batch was sent."""
        cursor = Cursor.load(self.config.cursor_path)
        events = read_events(self.config.fixtures, cursor.offset)
        batch = build_batch(
            events,
            tenant_id=self.config.tenant_id,
            device_id=self.config.device_id,
            source=self.config.source,
            limit=self.config.batch_size,
        )
        if batch is None:
            return False
        result = self.client.ingest(batch.payload)
        # The core is idempotent, so a replayed batch is safe. Only now may the
        # cursor move: a failure above leaves it untouched.
        Cursor(
            offset=batch.next_offset,
            last_source_event_id=batch.last_source_event_id,
            updated_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        ).save(self.config.cursor_path)
        log.info(
            "batch accepted",
            extra={
                "batch_id": result.get("batch_id"),
                "accepted": result.get("accepted", 0),
                "duplicates": result.get("duplicates", 0),
                "already_processed": result.get("already_processed", False),
                "offset": batch.next_offset,
            },
        )
        return True

    def run_forever(self, interval: float = 30.0) -> None:
        while True:
            try:
                sent = self.run_once()
            except IngestError as exc:
                log.warning("ingest failed; cursor not advanced: %s", exc)
            except Exception as exc:  # keep the worker alive for transient issues
                log.error("worker error: %s", exc)
            else:
                if not sent:
                    log.info("no new events; waiting %.0fs", interval)
            time.sleep(interval)

"""Durable JSON state for live collectors (atomic writes, like cursor.py).

Replaces the example's SQLite `kv` table: log cursors, seen block entries and
OPNsense digests survive restarts without introducing a second database.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any


class StateKV:
    """Key/value state with a tiny namespaced API.

    Keys used by collectors:
      - ``mk:<device>:lastlog``      highest RouterOS log id consumed
      - ``mk:<device>:blocked``      IPs currently known in the address-lists
      - ``opn:<device>:lastts``      newest OPNsense log timestamp consumed
      - ``opn:<device>:digests``     digests seen at that timestamp
    """

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._data: dict[str, Any] = {}
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                self._data = raw
        except (OSError, ValueError):
            # A corrupt state must not kill the worker: cursors rewind and the
            # core deduplicates by source_event_id, so a replay is safe.
            self._data = {}

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            return self._data.get(key, default)

    def set(self, key: str, value: Any) -> None:
        with self._lock:
            self._data[key] = value

    def save(self) -> None:
        """Atomic replace so a crash never leaves a half-written state."""
        with self._lock:
            payload = json.dumps(self._data, indent=2, sort_keys=True)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=".state-", dir=str(self.path.parent))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(payload)
                    handle.write("\n")
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp, self.path)
            finally:
                if os.path.exists(tmp):
                    os.unlink(tmp)

    # -- convenience helpers used by the collectors -------------------------
    def kv_get(self, key: str, default: Any = None) -> Any:
        return self.get(key, default)

    def kv_set(self, key: str, value: Any) -> None:
        self.set(key, value)

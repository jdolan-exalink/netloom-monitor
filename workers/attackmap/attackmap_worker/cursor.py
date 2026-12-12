"""Durable, atomic cursor for the AttackMap worker."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Cursor:
    offset: int = 0
    last_source_event_id: str = ""
    updated_at: str = ""

    @classmethod
    def load(cls, path: str | Path) -> "Cursor":
        file = Path(path)
        if not file.exists():
            return cls()
        try:
            raw = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"cannot read cursor {file}: {exc}") from exc
        offset = raw.get("offset", 0)
        if not isinstance(offset, int) or offset < 0:
            raise ValueError("cursor offset must be a non-negative integer")
        return cls(
            offset=offset,
            last_source_event_id=str(raw.get("last_source_event_id", "")),
            updated_at=str(raw.get("updated_at", "")),
        )

    def save(self, path: str | Path) -> None:
        file = Path(path)
        file.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(
            {
                "offset": self.offset,
                "last_source_event_id": self.last_source_event_id,
                "updated_at": self.updated_at,
            },
            indent=2,
            sort_keys=True,
        )
        fd, tmp = tempfile.mkstemp(prefix=".cursor-", dir=str(file.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, file)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

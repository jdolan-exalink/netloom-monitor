"""HTTP client for the private core ingestion endpoint."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any


class IngestError(RuntimeError):
    """Raised when the core rejects a batch or cannot be reached."""


@dataclass
class CoreClient:
    base_url: str
    token: str
    timeout: float = 15.0

    def ingest(self, payload: dict[str, Any]) -> dict[str, Any]:
        url = self.base_url.rstrip("/") + "/api/v1/security/ingest"
        body = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "X-Worker-Token": self.token,
                "User-Agent": "monitorloom-attackmap-worker/0.1",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:500]
            raise IngestError(f"core returned HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise IngestError(f"cannot reach core: {exc.reason}") from exc
        try:
            result = json.loads(raw)
        except ValueError as exc:
            raise IngestError("core returned invalid JSON") from exc
        if not isinstance(result, dict):
            raise IngestError("core returned an unexpected response")
        return result

"""AttackMap Phase 00 worker.

Reads AttackMap-shaped security events from a private JSONL fixture (or a real
collector output with the same contract) and forwards them to the MonitorLoom
core as idempotent batches. The cursor only advances after the core confirms the
batch, so a crash or network partition causes a safe replay.

This worker is a *spike adapter*. It does not expose a second API or UI and it
never performs write actions against a firewall.
"""

__version__ = "0.1.0-spike"

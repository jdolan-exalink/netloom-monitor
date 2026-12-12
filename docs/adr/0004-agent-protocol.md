# ADR 0004 — Agent protocol and durable spool

- Status: accepted
- Date: 2026-12-09

## Context

The PRD requires a Go agent with enrollment, heartbeat, a versioned protocol,
ACKs and temporary storage during outages. The spike cannot validate RouterOS
API-SSL against hardware yet, but it can validate the transport and durability
contract.

## Decision

1. Enrollment: `POST /api/v1/agents/enroll` with a single-use token. The core
   returns an agent ID, a rotatable secret and the WebSocket URL. The agent
   stores the state atomically with mode `0600`.
2. Transport: WebSocket with `Authorization: Bearer <secret>`. The first frame
   must be `hello` with a protocol version; the core answers `hello.ack` with
   heartbeat interval and interface assignments scoped to the agent's tenant and
   site.
3. Telemetry: the agent sends `samples` batches with a UUID `msg_id`, a
   `simulated` flag and interface/device IDs. The core validates that every
   device is assigned to that agent, claims the `msg_id` in
   `agent_sample_batches`, ingests, then ACKs. A replayed batch is ACKed without
   duplicate inserts.
4. Durability: before sending, the agent writes the batch to a spool directory
   using a temporary file, `fsync`, and rename. The file is removed only after
   the ACK. Pending files are replayed on reconnect in modification-time order.
5. Security: TLS verification is on by default; `AGENT_INSECURE_TLS` is an
   explicit development escape hatch that logs a warning. No write commands or
   remote upgrades are implemented.
6. The Phase 00 driver is a deterministic lab source that reports counters and
   marks every batch simulated. Real RouterOS/OPNsense drivers replace it behind
   the same protocol in Phase 03.

## Consequences

- A network partition does not silently lose samples.
- Duplicate delivery is safe at the core.
- The agent can be tested without hardware while the transport contract is
  exercised end to end.
- The spool is local disk, not a queue; production should add size limits,
  retention and monitoring.

## Evidence

- `agent/spool` unit tests cover write/list/remove, path traversal rejection and
  `0600` permissions.
- The Compose agent connects to the core, enrolls once and sends labelled
  batches; the core records presence and rebroadcasts `agent.status`.

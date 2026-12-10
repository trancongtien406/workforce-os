# Memory architecture (`server/workforce/memory.ts`)

Kinds: working, episodic, semantic, procedural, application, spatial, customer, organizational.
Scopes: `employee` (owned by one employee) or `org`.

- Every write needs a `source` (provenance) and is versioned by (kind, scope, owner, key); older versions are kept and
  marked superseded (`memoryHistory`).
- Secrets are refused at write time (`holdsSecret`).
- Employees write only their own memory; organizational memory is written by people only.
- Default TTL: working 24 h, customer 365 days; `purgeExpired` deletes expired rows.
- `recall` returns the employee's own memory plus org memory, scored by term overlap × confidence; other employees'
  memory is never returned.
- `redactMemory` removes a phrase across versions; `forget` deletes (people only).

Context building (`context.ts`): token budget by chars/4 (an estimate used only for budgeting, never reported as usage),
tool-output compression and history summarising without a model.

Status: Unit Tested. No embeddings or vector store (by design for now).

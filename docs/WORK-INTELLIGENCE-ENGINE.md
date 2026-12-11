# Work Intelligence Engine: Awareness → Attention → Decision

## Awareness (`server/workforce/awareness.ts`)
Watchers are cheap pollers (`poll(): Promise<Signal[]>`) or pushes (`ingest`). No model is called.
- **Dedup**: fingerprint `sha256(source|kind|key)` kept in `awareness_seen` with a TTL (default 24 h). Survives restarts.
- **Debounce**: signals of the same source, kind and `payload.thread` inside `debounceMs` fold into one ("+N more"),
  keeping the highest priority.
- **Rate limit**: token bucket per source (`ratePerMinute`).
- **Backpressure**: bounded queue (`maxQueue`); overflow drops the lowest priority and counts it.
- **Adaptive polling**: empty poll doubles the interval up to `maxIntervalMs`; a signal resets to `minIntervalMs`;
  failures back off exponentially; three in a row mark the watcher unhealthy (`health()`).

## Attention (`server/workforce/attention.ts`)
- Rule classification (L0): calls → urgent; "gấp/khẩn/urgent/asap/ngay" → high; messages, email → normal; else low.
- The signal key is the task idempotency key, so a repeated signal lands on the same task.
- Queue order: priority, then deadline, then age.
- **Preemption**: a queued task that outranks the running one makes the engine checkpoint the running task, move it to
  PAUSED, and start the urgent one. When the urgent one leaves RUNNING (`release`), the set-aside task resumes if it
  still outranks or equals the queue head.

## Decision (`server/workforce/decision.ts`)
For a routed step and a concrete action: policy deny → `refused` (task BLOCKED); L5 → `handoff_human` (ESCALATED);
approval needed by policy or route → `await_approval` with an approval request (WAITING_APPROVAL); otherwise
`proceed`. Every decision is audited. `readyToComplete` accepts only observed evidence kinds.

Status: Unit Tested (`server/workforce/intelligence.test.ts`). Not yet run as a live loop against real watchers.

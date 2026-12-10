# Changelog

## WorkforceOS 0.1.0 (unreleased) — branch `feat/workforceos-core`
Based on OpenMausBot 0.1.200 (`3d05444ccdc2`).

### Fixed
- The secret scrubber no longer masks millisecond timestamps as card numbers (it corrupted stored evidence JSON).

### Added
- Employee agents get WorkforceOS tools over upstream's per-bot MCP servers (agent-tools.ts); the chat-line -> task
  heuristic is removed. New bot's "Nhân viên AI" section creates the linked employee. Chat approval answers use the
  answering person's WorkforceOS role.
- Organizations, users and roles, kill switch, hash-chained audit log.
- AI employees from role templates (Trợ lý đa năng, Lễ tân, Kế toán, Bán hàng, Nhân viên trống) with an employee state machine.
- Tasks: 15-state machine with guards, idempotency, dependencies, timeouts/SLA, crash recovery, optimistic concurrency.
- Governance: scope, policies, sensitive-action approvals, credential references, untrusted-content rules, injection fencing.
- Memory (8 kinds, versioned, provenance, TTL, isolation), cognitive router L0–L5, context builder.
- Awareness, Attention (preemption/resume) and Decision engines.
- Workflows: recorder, compiler, versioned registry with approval/promotion/rollback, deterministic executor with
  checkpoints, side-effect ledger, compensation and adaptive recovery; SandboxDesktop for tests.
- Employee/Department package JSON Schemas and validator; employee package install (grants nothing).
- Honest metrics (`unknown` when providers give no token counts).
- `/api/workforce` HTTP API. (A standalone dashboard was built first and removed in the chat-first pass below.)
- Docs in `docs/` (product, architecture, upstream audit, engines, security, permissions, schema, state machines,
  package specs, testing, limitations) and ADRs in `docs/adr/`.

### Added (second pass)
- VietNam-Business-Builder importer with content-kind classification and legal flags; Hospitality reference
  department (1 department + 5 employee packages) in `shared/workforce/catalog/hospitality/`; department install;
  policy evaluation runner.
- Task detail view with evidence and event timeline.
- App sessions mapped to WorkforceOS roles (`/me`, `/members`); operator role enforced for people moving tasks and employees.
- IMAP email awareness source (fixture-tested).

### Changed: chat-first (ADR 0007)
- Removed the standalone "Nhân viên số" view, its rail button and tests, and reverted the upstream edits for them
  (`App.tsx`, `RailFoot.tsx`, `store.tsx`, `new-chat.ts`, `electron/chrome-rail*`).
- An employee is an upstream bot: `ChatBridge` creates it with `Store.createBot`, turns chat lines into tasks, and
  reports progress, evidence, failures and escalations into the thread; approvals are fixed-option question cards
  answered through upstream's `/respond` route. Tasks from Zalo/email surface in the assigned employee's chat.
- New API: `POST /approvals`, `POST /tasks/:id/evidence`; migration v4 `employee_bots`.

### Added (Messaging Intelligence)
- Communication data (migration v3) and `/api/workforce/comms` with honest connection and control states.
- Messaging policies: channels, recipients, working hours, content rules, rate limits, consent, duplicates, handoff.
- Zalo Web Application Skill over a minimal CDP driver, fixture-tested in real Chrome; live use Requires Credentials.
- Inbound messages flow from awareness to attention to a task. Sends are approval-required by default, re-checked,
  verified in the channel, and blocked on human takeover.

### Fixed
- Message signals now carry the conversation as their debounce thread (before this, messages from different customers
  in one poll were folded into a single task).
- Package schema and UI used sensitive-action ids that did not match the engine's.
- UI test typing (caught by `tsc -b`).

### Tests
- WorkforceOS: 104 vitest tests in 11 files, all passing; electron rail node test 22/22 passing.

### Not yet
See `docs/LIMITATIONS.md`: no live CUA run, no model provider calls, no per-user WorkforceOS sign-in.

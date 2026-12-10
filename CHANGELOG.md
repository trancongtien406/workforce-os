# Changelog

## WorkforceOS 0.1.0 (unreleased) — branch `feat/workforceos-core`
Based on OpenMausBot 0.1.200 (`3d05444ccdc2`).

### Added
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
- `/api/workforce` HTTP API; Vietnamese UI (directory, create-employee dialog, task center, approvals, metrics, kill
  switch) with a rail button; dev preview page and seeded preview API.
- Docs in `docs/` (product, architecture, upstream audit, engines, security, permissions, schema, state machines,
  package specs, testing, limitations) and ADRs in `docs/adr/`.

### Added (second pass)
- VietNam-Business-Builder importer with content-kind classification and legal flags; Hospitality reference
  department (1 department + 5 employee packages) in `shared/workforce/catalog/hospitality/`; department install;
  policy evaluation runner.
- Task detail view with evidence and event timeline.
- App sessions mapped to WorkforceOS roles (`/me`, `/members`); operator role enforced for people moving tasks and employees.
- IMAP email awareness source (fixture-tested).

### Fixed
- Package schema and UI used sensitive-action ids that did not match the engine's.
- UI test typing (caught by `tsc -b`).

### Tests
- WorkforceOS: 90 vitest tests in 9 files, all passing; electron rail node test 22/22 passing.

### Not yet
See `docs/LIMITATIONS.md`: no live CUA run, no model provider calls, no per-user WorkforceOS sign-in.

# WorkforceOS — Product specification

WorkforceOS is a "Digital Employee Operating System" built as a fork of OpenMausBot. A business creates AI employees
from role templates (Lễ tân, Kế toán, Bán hàng, Trợ lý đa năng, or a blank one). Each employee watches its work
signals, decides what to do under the organization's policies, and does the work on a computer through
semantic UI control. It reuses approved workflows instead of asking a model each time. People approve sensitive actions
and can take over, pause, or stop everything at any time.

## Who uses it
- **Owner / admin**: creates the organization, grants permissions, sets policies, holds the kill switch.
- **Manager**: creates employees, assigns tasks, approves sensitive actions, approves workflows for production.
- **Operator**: watches work, pauses or stops employees, turns the kill switch on.
- **Viewer**: reads.

## What exists today (see LIMITATIONS.md for what does not)
| Capability | Where |
|---|---|
| Organizations, users, roles, kill switch | `server/workforce/org.ts` |
| Employees from role templates, employee state machine | `employees.ts`, `employee-machine.ts`, `shared/workforce/templates.ts` |
| Tasks: 15-state machine, idempotent creation, dependencies, SLA/timeouts, recovery | `tasks.ts`, `task-machine.ts` |
| Governance: scope, policies, sensitive-action approval, untrusted-content origin rules | `governance.ts`, `approvals.ts`, `untrusted.ts` |
| Credential references (never values) resolved at fill time | `credentials.ts` |
| Memory (8 kinds, versioned, provenance, TTL, isolation, redaction) | `memory.ts` |
| Cognitive router L0–L5 and context builder | `router.ts`, `context.ts` |
| Awareness, Attention, Decision engines | `awareness.ts`, `attention.ts`, `decision.ts` |
| Workflows: record → compile → test → approve → production; deterministic executor | `workflow/` |
| Employee/Department package manifests (JSON Schema) | `packages.ts`, `shared/workforce/schemas/` |
| Honest metrics (unknown when unknown) | `metrics.ts` |
| HTTP API `/api/workforce` | `server/routes/workforce.ts` |
| Chat-first employees: each employee is an upstream bot; work, progress, evidence and approval cards live in its chat | `server/workforce/chat-bridge.ts` |

## Principles
1. Zero-LLM first: rules (L0) and approved workflows (L1) run before any model (L3/L4).
2. Evidence before completion: a task completes on observed app state or output, never on a model's claim.
3. Nothing sensitive without a person: payments, refunds, transfers, contracts, data export/deletion, credential,
   permission and policy changes always need approval by a human of sufficient role.
4. An AI employee cannot widen its own permissions; untrusted content cannot ask for anything.
5. No secrets in storage, logs, memory, packages or model context.

# State machines

## Task (`task-machine.ts`)
States: RECEIVED, QUEUED, PLANNING, WAITING_INPUT, WAITING_APPROVAL, RUNNING, WAITING_EXTERNAL, PAUSED, BLOCKED,
RETRYING, VALIDATING, ESCALATED, COMPLETED, FAILED, CANCELLED (terminal: the last three).
Guards: COMPLETED needs observed evidence; RUNNING needs dependencies done; WAITING_APPROVAL needs a pending approval;
RETRYING respects the retry budget (default 3 attempts). Each non-terminal state has a timeout and a timeout target
(e.g. RUNNING 30 min → RETRYING, WAITING_APPROVAL 24 h → ESCALATED) and a crash-recovery state. SLA breaches escalate.
Every transition writes a `task_events` row in the same transaction; a stale version is refused (HTTP 409).
Cancelling a parent cancels its children; finishing a dependency unblocks dependents.

## Employee (`employee-machine.ts`)
Offline → Starting → Idle ⇄ Observing/Working/Waiting*; Paused, HumanControlled, Blocked, Error. Hands-off states
(no actions allowed): Offline, Starting, Paused, HumanControlled, Error.

## Workflow version
draft → tested → approved → production → retired (→ production again on rollback); rejected.

## Workflow execution
running ⇄ paused (lease, approval, manager) → completed | failed | cancelled | needs_attention.

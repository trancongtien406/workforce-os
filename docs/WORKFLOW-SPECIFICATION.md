# Workflow specification (`server/workforce/workflow/`)

## Definition
`WorkflowDefinition { name, intent, apps, params[], steps[], outputs[] }`. Steps: `action` (click, set_value, type_text,
press_key on a **semantic target** = app + window + accessibility element + optional alternates; screen coordinates are
refused), `read`, `wait`, `assert`, `approval`, `checkpoint`, `branch {if, whenTrue, whenFalse}`, `loop`.
`{{param}}` references must be declared; secrets in definitions are refused. `compileProgram` flattens to ops with jumps.

## Lifecycle (`registry.ts`)
draft → tested (recorded test result) → approved (manager+, last test passed) → production; the previous production
version becomes retired; rollback promotes a retired approved version. Each version stores a digest that is checked
on read (tampering is refused). Promoting the current production version is a no-op.

## Recording and compiling (`recorder.ts`, `compiler.ts`)
The recorder replaces secure-field and secret values with `{{credential}}` and drops coordinates. The compiler turns a
recording into params (from example inputs), collapses repeated typing, adds pre/post conditions, and marks side-effect
steps by label (save, submit, send, book, pay, delete, lưu, gửi, đặt, thanh toán, xóa, …; Unicode-aware).
`fromSavedStepsRecipe` imports an upstream Saved Steps recipe.

## Executor (`executor.ts`)
- One run per `run_key` (duplicate starts return the existing run).
- Acquires a computer lease; no lease → paused.
- Checkpoint `{pc, vars, loops, approvalId, effects, adapted}` after every op; `recoverAll()` resumes after a crash.
- **Side-effect ledger**: an effect is written `pending` before and `done` after. After a crash a `pending` effect is
  verified by its postcondition; if that cannot be confirmed the run stops as `needs_attention` instead of repeating it.
- Retries with backoff, **adaptive recovery** through target alternates (writes a new draft version, source `adapted`,
  which must be approved before production), **compensation** of done effects in reverse order on failure.
- Approval steps and policy checks pause the run until a person decides.
- Credentials are resolved through the vault only at fill time and never stored in variables or checkpoints.
- On completion: outputs validated, usage recorded (L1, 0 model calls, so tokens are known to be 0), audit, task evidence.

Status: Sandbox Tested against `SandboxDesktop`, a fake desktop speaking the CUA caller protocol. The real path
(`CuaComputerDriver` → upstream resolver → CUA driver) is Implemented but not live-tested (Requires Hardware: macOS).

// Deterministic workflow executor. Its state is a program counter plus variables, checkpointed after every op, so a crash
// resumes where it stopped. Side effects go through a ledger: a step whose effect may already have happened is never
// repeated blindly; its postcondition decides, or a person does.
import { getApproval, requestApproval } from "../approvals.ts";
import { audit } from "../audit.ts";
import { json, parse } from "../db.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "../core.ts";
import type { CredentialHandle, VaultResolver } from "../credentials.ts";
import type { PolicyDecision } from "../governance.ts";
import type { UserRole } from "../org.ts";
import { scrubForStorage } from "../secrets.ts";
import type { ComputerSessionManager } from "../sessions.ts";
import { addEvidence } from "../tasks.ts";
import type { ComputerDriver } from "./driver.ts";
import { compileProgram } from "./program.ts";
import { addVersion, getVersion } from "./registry.ts";
import type { ArgValue, Condition, ElementTarget, Op, Program, SemanticTarget, Step } from "./types.ts";

export type ExecutionStatus = "running" | "paused" | "waiting_approval" | "completed" | "failed" | "cancelled" | "needs_attention";
export interface Checkpoint { pc: number; vars: Record<string, unknown>; loops: Record<string, number>; approvalId?: string; effects: string[]; adapted: Array<{ stepId: string; element: ElementTarget }> }
export interface StepEvidence { pc: number; op: string; stepId: string; outcome: string; at: number }
export interface ExecutionView { id: string; workflowId: string; version: number; status: ExecutionStatus; runKey: string; stepIndex: number; checkpoint: Checkpoint; evidence: StepEvidence[]; error: string | null; llmCalls: number; taskId: string | null; employeeId: string | null }

export interface ExecutorDeps {
  ctx: Ctx;
  orgId: string;
  sessions: ComputerSessionManager;
  driver(computerId: string): ComputerDriver;
  /** The policy engine's answer for an action step (governance.evaluate behind it). */
  authorize?(step: Extract<Step, { kind: "action" }>, execution: ExecutionView): PolicyDecision;
  /** Resolves a credential parameter at fill time; the secret never enters variables, checkpoints or evidence. */
  credential?(credentialId: string, target: SemanticTarget, employeeId: string): CredentialHandle;
  vault?: VaultResolver;
  sleep?(ms: number): Promise<void>;
}

const TERMINAL: ReadonlySet<ExecutionStatus> = new Set(["completed", "failed", "cancelled", "needs_attention"]);
type Row = Record<string, unknown>;
const view = (row: Row): ExecutionView => ({
  id: String(row.id), workflowId: String(row.workflow_id), version: Number(row.version), status: row.status as ExecutionStatus, runKey: String(row.run_key),
  stepIndex: Number(row.step_index), checkpoint: parse<Checkpoint>(row.checkpoint, { pc: 0, vars: {}, loops: {}, effects: [], adapted: [] }),
  evidence: parse<StepEvidence[]>(row.evidence, []), error: (row.error as string | null) ?? null, llmCalls: Number(row.llm_calls),
  taskId: (row.task_id as string | null) ?? null, employeeId: (row.employee_id as string | null) ?? null,
});

const render = (value: ArgValue, vars: Record<string, unknown>): ArgValue => {
  const one = (text: string) => text.replace(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi, (_all, name: string) => (vars[name] === undefined ? "" : String(vars[name])));
  return Array.isArray(value) ? value.map(one) : typeof value === "string" ? one(value) : value;
};
const CREDENTIAL_ARG = /^\{\{\s*(credential_[0-9]+)\s*\}\}$/;

class Stop extends Error {
  readonly status: ExecutionStatus;
  constructor(status: ExecutionStatus, message: string) { super(message); this.status = status; }
}

export class WorkflowExecutor {
  private deps: ExecutorDeps;
  private controllers = new Map<string, AbortController>();
  constructor(deps: ExecutorDeps) { this.deps = deps; }

  private get ctx(): Ctx { return this.deps.ctx; }

  get(id: string): ExecutionView {
    const row = this.ctx.db.sql.prepare("SELECT * FROM workflow_executions WHERE id = ? AND org_id = ?").get(id, this.deps.orgId) as Row | undefined;
    if (!row) throw new WorkforceError("not_found", "execution not found");
    return view(row);
  }

  /** Starts a run. The same run key returns the run already made for it: a duplicate request never runs twice. */
  async start(input: { workflowId: string; version: number; params: Record<string, unknown>; runKey: string; employeeId: string; computerId: string; taskId?: string }): Promise<ExecutionView> {
    const existing = this.ctx.db.sql.prepare("SELECT * FROM workflow_executions WHERE org_id = ? AND run_key = ?").get(this.deps.orgId, input.runKey) as Row | undefined;
    if (existing) return view(existing);
    const version = getVersion(this.ctx, this.deps.orgId, input.workflowId, input.version);
    if (version.status !== "production" && version.status !== "tested" && version.status !== "approved" && version.status !== "draft") throw new WorkforceError("conflict", `version is ${version.status}`);
    const params: Record<string, unknown> = { ...input.params, run_key: input.runKey };
    for (const spec of version.definition.params) {
      const value = params[spec.name];
      if (spec.required && (value === undefined || value === "")) throw new WorkforceError("invalid", `missing parameter ${spec.name}`);
      if (value !== undefined && spec.pattern && !new RegExp(spec.pattern).test(String(value))) throw new WorkforceError("invalid", `parameter ${spec.name} is not valid`);
    }
    const now = this.ctx.clock.now();
    const id = newId("wfx");
    const checkpoint: Checkpoint = { pc: 0, vars: JSON.parse(scrubForStorage(json(params))) as Record<string, unknown>, loops: {}, effects: [], adapted: [] };
    this.ctx.db.sql.prepare(`INSERT INTO workflow_executions (id, org_id, workflow_id, version, task_id, employee_id, run_key, status, step_index, checkpoint, params, started_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'running', 0, ?, ?, ?, ?)`).run(id, this.deps.orgId, input.workflowId, input.version, input.taskId ?? null, input.employeeId, input.runKey, json(checkpoint), json({ computerId: input.computerId }), now, now);
    return this.run(id);
  }

  pause(id: string): ExecutionView { return this.control(id, "paused", "paused by a person"); }
  cancel(id: string): ExecutionView { return this.control(id, "cancelled", "cancelled"); }

  private control(id: string, status: "paused" | "cancelled", why: string): ExecutionView {
    const current = this.get(id);
    if (TERMINAL.has(current.status)) return current;
    this.ctx.db.sql.prepare("UPDATE workflow_executions SET status = ?, updated_at = ? WHERE id = ?").run(status, this.ctx.clock.now(), id);
    this.controllers.get(id)?.abort(new Error(why));
    return this.get(id);
  }

  /** Continues a paused, approval-waiting or crashed run from its checkpoint. */
  async resume(id: string): Promise<ExecutionView> {
    const current = this.get(id);
    if (TERMINAL.has(current.status)) return current;
    this.ctx.db.sql.prepare("UPDATE workflow_executions SET status = 'running', updated_at = ? WHERE id = ?").run(this.ctx.clock.now(), id);
    return this.run(id);
  }

  /** After a restart: every run the dead process left "running" continues from its checkpoint. */
  async recoverAll(): Promise<ExecutionView[]> {
    const rows = this.ctx.db.sql.prepare("SELECT id FROM workflow_executions WHERE org_id = ? AND status = 'running'").all(this.deps.orgId) as Array<{ id: string }>;
    const out: ExecutionView[] = [];
    for (const row of rows) out.push(await this.run(row.id));
    return out;
  }

  private save(id: string, checkpoint: Checkpoint, evidence: StepEvidence | null): void {
    this.ctx.db.tx(() => {
      const current = this.get(id);
      const list = evidence ? [...current.evidence, evidence] : current.evidence;
      this.ctx.db.sql.prepare("UPDATE workflow_executions SET checkpoint = ?, step_index = ?, evidence = ?, updated_at = ? WHERE id = ?")
        .run(scrubForStorage(json(checkpoint)), checkpoint.pc, scrubForStorage(json(list)), this.ctx.clock.now(), id);
    });
  }

  private finish(id: string, status: ExecutionStatus, error: string | null): ExecutionView {
    const now = this.ctx.clock.now();
    this.ctx.db.sql.prepare("UPDATE workflow_executions SET status = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
      .run(status, error ? scrubForStorage(error).slice(0, 2000) : null, now, TERMINAL.has(status) ? now : null, id);
    const done = this.get(id);
    if (TERMINAL.has(status)) {
      this.ctx.db.sql.prepare(`INSERT INTO usage_metrics (id, org_id, task_id, employee_id, level, llm_calls, input_tokens, output_tokens, tokens_known, duration_ms, workflow_reused, at)
        VALUES (?, ?, ?, ?, 'L1', 0, 0, 0, 1, 0, 1, ?)`).run(newId("use"), this.deps.orgId, done.taskId, done.employeeId, now);
      audit(this.ctx, this.deps.orgId, { kind: "system", id: "executor" }, `workflow.execution.${status}`, id, { workflowId: done.workflowId, version: done.version, error });
      if (done.taskId && status === "completed") {
        addEvidence(this.ctx, this.deps.orgId, done.taskId, { kind: "workflow_execution", summary: `workflow ${done.workflowId} v${done.version} completed ${done.evidence.length} verified steps`, data: { executionId: id, outputs: done.checkpoint.vars } });
      }
    }
    return done;
  }

  private async run(id: string): Promise<ExecutionView> {
    const execution = this.get(id);
    const stored = this.ctx.db.sql.prepare("SELECT params FROM workflow_executions WHERE id = ?").get(id) as { params: string };
    const { computerId } = parse<{ computerId: string }>(stored.params, { computerId: "" });
    const program = compileProgram(getVersion(this.ctx, this.deps.orgId, execution.workflowId, execution.version).definition);
    let lease;
    try {
      lease = this.deps.sessions.acquire(computerId, execution.employeeId ?? "");
    } catch (error) {
      return this.finish(id, "paused", `computer unavailable: ${(error as Error).message}`);
    }
    const controller = new AbortController();
    this.controllers.set(id, controller);
    const untrack = this.deps.sessions.track(computerId, controller);
    const driver = this.deps.driver(computerId);
    const checkpoint = execution.checkpoint;
    try {
      while (checkpoint.pc < program.ops.length) {
        const status = this.get(id).status;
        if (status !== "running") throw new Stop(status, status);
        if (controller.signal.aborted) throw new Stop("paused", String((controller.signal.reason as Error)?.message ?? "aborted"));
        if (!this.deps.sessions.holds(lease.id) && !this.deps.sessions.renew(lease.id)) throw new Stop("paused", "lost control of the computer");
        this.deps.sessions.renew(lease.id);
        const op = program.ops[checkpoint.pc]!;
        const outcome = await this.step(id, op, checkpoint, driver, controller.signal, program);
        this.save(id, checkpoint, { pc: checkpoint.pc, op: op.op, stepId: "step" in op ? op.step.id : op.id, outcome, at: this.ctx.clock.now() });
        checkpoint.pc = this.next(op, checkpoint, outcome);
        this.save(id, checkpoint, null);
      }
      for (const output of program.definition.outputs) {
        const value = checkpoint.vars[output.name];
        if (value === undefined || value === "" || (output.pattern && !new RegExp(output.pattern, "u").test(String(value)))) {
          throw new Stop("failed", `output ${output.name} failed validation`);
        }
      }
      return this.finish(id, "completed", null);
    } catch (error) {
      if (error instanceof Stop) {
        if (error.status === "failed" || error.status === "needs_attention") await this.compensate(id, checkpoint, program, driver);
        const current = this.get(id).status;
        if (current === "cancelled") return this.finish(id, "cancelled", "cancelled");
        return this.finish(id, error.status, error.status === "waiting_approval" ? null : error.message);
      }
      await this.compensate(id, checkpoint, program, driver);
      return this.finish(id, "failed", (error as Error).message);
    } finally {
      untrack();
      this.controllers.delete(id);
      this.deps.sessions.release(lease.id, "run ended");
    }
  }

  private next(op: Op, checkpoint: Checkpoint, outcome: string): number {
    if (op.op === "jump") return op.target;
    if (op.op === "jump_unless") return outcome === "true" ? checkpoint.pc + 1 : op.target;
    if (op.op === "loop_next") return outcome === "exit" ? op.exit : checkpoint.pc + 1;
    return checkpoint.pc + 1;
  }

  private async condition(condition: Condition, vars: Record<string, unknown>, driver: ComputerDriver, signal: AbortSignal): Promise<boolean> {
    switch (condition.kind) {
      case "element_exists": return driver.exists(condition.target, signal);
      case "element_absent": return !(await driver.exists(condition.target, signal));
      case "var_equals": return vars[condition.name] === condition.value;
      case "var_matches": return new RegExp(condition.pattern, "u").test(String(vars[condition.name] ?? ""));
      case "not": return !(await this.condition(condition.condition, vars, driver, signal));
    }
  }

  private async step(id: string, op: Op, checkpoint: Checkpoint, driver: ComputerDriver, signal: AbortSignal, program: Program): Promise<string> {
    const vars = checkpoint.vars;
    switch (op.op) {
      case "checkpoint": return "saved";
      case "jump": return "jump";
      case "jump_unless": return String(await this.condition(op.condition, vars, driver, signal));
      case "loop_next": {
        const list = vars[op.over];
        const index = checkpoint.loops[op.id] ?? 0;
        if (!Array.isArray(list) || index >= list.length || index >= op.maxIterations) { delete checkpoint.loops[op.id]; return "exit"; }
        vars[op.as] = list[index];
        checkpoint.loops[op.id] = index + 1;
        return `item ${index}`;
      }
      case "assert": {
        if (!(await this.condition(op.step.condition, vars, driver, signal))) throw new Stop("failed", `assertion failed: ${op.step.message}`);
        return "held";
      }
      case "wait": {
        const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        const deadline = this.ctx.clock.now() + op.step.timeoutMs;
        while (!(await this.condition(op.step.until, vars, driver, signal))) {
          if (this.ctx.clock.now() >= deadline) throw new Stop("failed", `timed out waiting at ${op.step.id}`);
          await sleep(op.step.pollMs ?? 500);
        }
        return "met";
      }
      case "approval": return this.approvalGate(id, checkpoint, op.step.action, op.step.summary, "manager");
      case "read": {
        const value = await driver.read(op.step.target, signal);
        if (value === undefined) throw new Stop("failed", `could not read ${op.step.target.element?.label ?? op.step.into}`);
        vars[op.step.into] = scrubForStorage(value);
        return "read";
      }
      case "action": return this.action(id, op.step, checkpoint, driver, signal, program);
    }
  }

  private approvalGate(id: string, checkpoint: Checkpoint, action: string, summary: string, role: UserRole): string {
    const execution = this.get(id);
    if (checkpoint.approvalId) {
      const status = getApproval(this.ctx, this.deps.orgId, checkpoint.approvalId).status;
      if (status === "approved") { delete checkpoint.approvalId; return "approved"; }
      if (status === "pending") throw new Stop("waiting_approval", "waiting for approval");
      throw new Stop("failed", `approval ${status}`);
    }
    const actor: Actor = { kind: "employee", id: execution.employeeId ?? "unknown" };
    const approval = requestApproval(this.ctx, this.deps.orgId, { ...(execution.taskId ? { taskId: execution.taskId } : {}), ...(execution.employeeId ? { employeeId: execution.employeeId } : {}), action, summary, requiredRole: role }, actor);
    checkpoint.approvalId = approval.id;
    this.save(id, checkpoint, null);
    throw new Stop("waiting_approval", "waiting for approval");
  }

  private async action(id: string, step: Extract<Step, { kind: "action" }>, checkpoint: Checkpoint, driver: ComputerDriver, signal: AbortSignal, program: Program): Promise<string> {
    const execution = this.get(id);
    const decision = this.deps.authorize?.(step, execution);
    if (decision?.effect === "deny") throw new Stop("failed", `policy denied ${step.id}: ${decision.reasons.join("; ")}`);
    if (decision?.effect === "require_approval") this.approvalGate(id, checkpoint, step.tool, `${step.tool} ${step.target.element?.label ?? ""}`, decision.requiredRole ?? "manager");

    const iteration = Object.values(checkpoint.loops).join(".");
    const effectKey = step.sideEffect ? String(render(step.idempotencyKey ?? `{{run_key}}:${step.id}`, checkpoint.vars)) + (iteration ? `#${iteration}` : "") : null;
    if (effectKey) {
      const ledger = this.ctx.db.sql.prepare("SELECT outcome FROM side_effects WHERE org_id = ? AND effect_key = ?").get(this.deps.orgId, effectKey) as { outcome: string } | undefined;
      if (ledger?.outcome === "done") return "skipped: effect already done";
      if (ledger?.outcome === "pending") {
        // The effect may or may not have happened before a crash. Only its postcondition can say; without one a person decides.
        if (step.post?.length && (await this.allHold(step.post, checkpoint.vars, driver, signal))) {
          this.markEffect(effectKey, "done", id, checkpoint.pc);
          checkpoint.effects.push(step.id);
          return "verified after restart";
        }
        throw new Stop("needs_attention", `cannot tell whether ${step.id} already happened; not repeating it`);
      }
    }
    for (const condition of step.pre ?? []) {
      if (!(await this.condition(condition, checkpoint.vars, driver, signal))) throw new Stop("failed", `precondition failed before ${step.id}`);
    }
    const args: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(step.args ?? {})) {
      const credential = typeof value === "string" ? CREDENTIAL_ARG.exec(value) : null;
      if (credential) {
        if (!this.deps.credential || !this.deps.vault) throw new Stop("failed", "no vault is configured for credential parameters");
        const handle = this.deps.credential(String(checkpoint.vars[credential[1]!] ?? ""), step.target, execution.employeeId ?? "");
        args[key] = await this.deps.vault.resolve(handle.ref.vault, handle.ref.vaultKey);
      } else {
        args[key] = render(value, checkpoint.vars);
      }
    }
    if (effectKey) this.markEffect(effectKey, "pending", id, checkpoint.pc);
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const attempts = (step.retry?.max ?? 0) + 1;
    let lastError = "";
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (signal.aborted) throw new Stop("paused", "aborted");
      const target = this.adaptedTarget(step, checkpoint);
      const result = await driver.act(step.tool, target, args, signal);
      if (result.ok && (await this.allHold(step.post ?? [], checkpoint.vars, driver, signal))) {
        if (effectKey) { this.markEffect(effectKey, "done", id, checkpoint.pc); checkpoint.effects.push(step.id); }
        return attempt === 0 ? "done" : `done after ${attempt} retries`;
      }
      if (!result.ok && result.gate) throw new Stop("paused", result.error);
      lastError = result.ok ? `postcondition failed after ${step.id}` : result.error;
      if (!result.ok && result.missing && !effectKey) {
        const recovered = await this.recover(id, step, checkpoint, driver, signal, program);
        if (recovered) continue;
      }
      if (effectKey && result.ok) throw new Stop("needs_attention", `${step.id} acted but its result could not be verified; not repeating it`);
      if (attempt + 1 < attempts) await sleep(step.retry?.backoffMs ?? 0);
    }
    if (effectKey) this.ctx.db.sql.prepare("DELETE FROM side_effects WHERE org_id = ? AND effect_key = ? AND outcome = 'pending'").run(this.deps.orgId, effectKey);
    throw new Stop("failed", `${step.id} failed: ${lastError}`);
  }

  private adaptedTarget(step: Extract<Step, { kind: "action" }>, checkpoint: Checkpoint): SemanticTarget {
    const adapted = checkpoint.adapted.find((entry) => entry.stepId === step.id);
    return adapted ? { ...step.target, element: adapted.element } : step.target;
  }

  /** Adaptive recovery: the target is gone, so try the step's alternate identities. A working alternate is used for this
   * run and proposed as a new draft version, which needs a test and an approval before production uses it. */
  private async recover(id: string, step: Extract<Step, { kind: "action" }>, checkpoint: Checkpoint, driver: ComputerDriver, signal: AbortSignal, program: Program): Promise<boolean> {
    if (checkpoint.adapted.some((entry) => entry.stepId === step.id)) return false;
    for (const element of step.target.alternates ?? []) {
      if (await driver.exists({ ...step.target, element }, signal)) {
        checkpoint.adapted.push({ stepId: step.id, element });
        this.save(id, checkpoint, { pc: checkpoint.pc, op: "recover", stepId: step.id, outcome: `adapted to "${element.label}"`, at: this.ctx.clock.now() });
        const execution = this.get(id);
        const replace = (steps: Step[]): Step[] => steps.map((s) => (s.kind === "action" && s.id === step.id ? { ...s, target: { ...s.target, element, alternates: [s.target.element!, ...(s.target.alternates ?? []).filter((a) => a !== element)] } } : s));
        addVersion(this.ctx, this.deps.orgId, { kind: "system", id: "adaptive-recovery" }, execution.workflowId, { ...program.definition, steps: replace(program.definition.steps) }, "adapted");
        return true;
      }
    }
    return false;
  }

  private async allHold(conditions: Condition[], vars: Record<string, unknown>, driver: ComputerDriver, signal: AbortSignal): Promise<boolean> {
    for (const condition of conditions) if (!(await this.condition(condition, vars, driver, signal))) return false;
    return true;
  }

  private markEffect(key: string, outcome: "pending" | "done", executionId: string, pc: number): void {
    this.ctx.db.sql.prepare(`INSERT INTO side_effects (org_id, effect_key, execution_id, step_index, outcome, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_id, effect_key) DO UPDATE SET outcome = excluded.outcome, at = excluded.at`).run(this.deps.orgId, key, executionId, pc, outcome, this.ctx.clock.now());
  }

  /** Undoes completed side effects in reverse order with each step's compensation steps. */
  private async compensate(id: string, checkpoint: Checkpoint, program: Program, driver: ComputerDriver): Promise<void> {
    const signal = new AbortController().signal;
    for (const stepId of [...checkpoint.effects].reverse()) {
      const op = program.ops.find((candidate) => candidate.op === "action" && candidate.step.id === stepId);
      if (!op || op.op !== "action" || !op.step.compensate) continue;
      for (const undo of op.step.compensate) {
        if (undo.kind !== "action") continue;
        const result = await driver.act(undo.tool, undo.target, Object.fromEntries(Object.entries(undo.args ?? {}).map(([k, v]) => [k, render(v, checkpoint.vars)])), signal);
        this.save(id, checkpoint, { pc: checkpoint.pc, op: "compensate", stepId: undo.id, outcome: result.ok ? "undone" : `undo failed: ${result.error}`, at: this.ctx.clock.now() });
      }
    }
    checkpoint.effects = [];
  }
}

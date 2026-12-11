import { z } from "zod";
import { TASK_PRIORITIES, type CognitiveLevel, type TaskEventView, type TaskPriority, type TaskState, type TaskView } from "../../shared/workforce/types.ts";
import { audit } from "./audit.ts";
import { json, parse } from "./db.ts";
import { actorLabel, newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { requireRoleIfPerson } from "./org.ts";
import { getApproval } from "./approvals.ts";
import { checkTransition, isTerminal, STATE_POLICIES, stateDeadline, timeoutTarget } from "./task-machine.ts";
import { scrubForStorage } from "./secrets.ts";

export const DEFAULT_MAX_ATTEMPTS = 3;

const createSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(12_000).default(""),
  source: z.enum(["human", "message", "call", "notification", "schedule", "business_event", "workflow", "handoff", "proactive"]).default("human"),
  priority: z.enum(TASK_PRIORITIES).default("normal"),
  employeeId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  dependsOn: z.array(z.string()).max(50).default([]),
  deadlineAt: z.number().int().positive().nullable().optional(),
  slaMs: z.number().int().positive().nullable().optional(),
  idempotencyKey: z.string().min(1).max(200).nullable().optional(),
  input: z.record(z.string(), z.unknown()).default({}),
});
export type CreateTaskInput = z.input<typeof createSchema>;

type Row = Record<string, unknown>;
function view(row: Row): TaskView {
  return {
    id: String(row.id), orgId: String(row.org_id), version: Number(row.version), title: String(row.title), description: String(row.description), source: String(row.source),
    priority: row.priority as TaskPriority, state: row.state as TaskState, employeeId: (row.employee_id as string | null) ?? null,
    parentId: (row.parent_id as string | null) ?? null, dependsOn: parse<string[]>(row.depends_on, []), deadlineAt: (row.deadline_at as number | null) ?? null,
    slaMs: (row.sla_ms as number | null) ?? null, level: (row.level as CognitiveLevel | null) ?? null, attempts: Number(row.attempts),
    checkpoint: parse(row.checkpoint, null), evidence: parse<unknown[]>(row.evidence, []), output: parse(row.output, null),
    idempotencyKey: (row.idempotency_key as string | null) ?? null, stateEnteredAt: Number(row.state_entered_at),
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  };
}

export type TaskListener = (task: TaskView, event: TaskEventView) => void;
const listeners = new WeakMap<Ctx, Set<TaskListener>>();
export function onTaskEvent(ctx: Ctx, listener: TaskListener): () => void {
  const set = listeners.get(ctx) ?? new Set();
  listeners.set(ctx, set);
  set.add(listener);
  return () => set.delete(listener);
}

function appendEvent(ctx: Ctx, task: TaskView, from: TaskState | null, to: TaskState, reason: string, actor: Actor): TaskEventView {
  const at = ctx.clock.now();
  const result = ctx.db.sql.prepare("INSERT INTO task_events (org_id, task_id, from_state, to_state, reason, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(task.orgId, task.id, from, to, scrubForStorage(reason).slice(0, 2000), actorLabel(actor), at);
  return { seq: Number(result.lastInsertRowid), at, from, to, reason, actor: actorLabel(actor) };
}

function notify(ctx: Ctx, task: TaskView, event: TaskEventView): void {
  for (const listener of listeners.get(ctx) ?? []) {
    try { listener(task, event); } catch (error) { ctx.log.write({ at: ctx.clock.now(), level: "error", event: "task.listener_failed", error: String(error) }); }
  }
}

/** Creates a task, or returns the existing one when the idempotency key was seen before in this organization. */
export function createTask(ctx: Ctx, orgId: string, actor: Actor, raw: CreateTaskInput): { task: TaskView; duplicate: boolean } {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) throw new WorkforceError("invalid", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  const input = parsed.data;
  return ctx.db.tx(() => {
    if (input.idempotencyKey) {
      const existing = ctx.db.sql.prepare("SELECT * FROM tasks WHERE org_id = ? AND idempotency_key = ?").get(orgId, input.idempotencyKey) as Row | undefined;
      if (existing) return { task: view(existing), duplicate: true };
    }
    if (input.employeeId && !ctx.db.sql.prepare("SELECT id FROM employees WHERE id = ? AND org_id = ?").get(input.employeeId, orgId)) throw new WorkforceError("invalid", "employee not found in this organization");
    if (input.parentId && !ctx.db.sql.prepare("SELECT id FROM tasks WHERE id = ? AND org_id = ?").get(input.parentId, orgId)) throw new WorkforceError("invalid", "parent task not found");
    for (const dep of input.dependsOn) {
      if (!ctx.db.sql.prepare("SELECT id FROM tasks WHERE id = ? AND org_id = ?").get(dep, orgId)) throw new WorkforceError("invalid", `dependency ${dep} not found`);
    }
    const now = ctx.clock.now();
    const id = newId("task");
    const deadline = input.deadlineAt ?? (input.slaMs ? now + input.slaMs : null);
    ctx.db.sql.prepare(`INSERT INTO tasks (id, org_id, employee_id, parent_id, title, description, source, priority, state, deadline_at, sla_ms, idempotency_key, depends_on, input, state_entered_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, orgId, input.employeeId ?? null, input.parentId ?? null, scrubForStorage(input.title), scrubForStorage(input.description), input.source, input.priority, deadline,
        input.slaMs ?? null, input.idempotencyKey ?? null, json(input.dependsOn), scrubForStorage(json(input.input)), now, now, now);
    const task = getTask(ctx, orgId, id);
    const event = appendEvent(ctx, task, null, "RECEIVED", `created from ${input.source}`, actor);
    audit(ctx, orgId, actor, "task.create", id, { source: input.source, priority: input.priority });
    notify(ctx, task, event);
    return { task, duplicate: false };
  });
}

export function getTask(ctx: Ctx, orgId: string, id: string): TaskView {
  const row = ctx.db.sql.prepare("SELECT * FROM tasks WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
  if (!row) throw new WorkforceError("not_found", "task not found");
  return view(row);
}

export function taskEvents(ctx: Ctx, orgId: string, id: string): TaskEventView[] {
  return (ctx.db.sql.prepare("SELECT * FROM task_events WHERE org_id = ? AND task_id = ? ORDER BY seq").all(orgId, id) as Row[])
    .map((row) => ({ seq: Number(row.seq), at: Number(row.at), from: (row.from_state as TaskState | null) ?? null, to: row.to_state as TaskState, reason: String(row.reason), actor: String(row.actor) }));
}

export function listTasks(ctx: Ctx, orgId: string, filter: { states?: TaskState[]; employeeId?: string; limit?: number } = {}): TaskView[] {
  // Filters run in SQL, before the limit, so a busy organization's older matching tasks are not cut off.
  const where = ["org_id = ?"];
  const args: Array<string | number> = [orgId];
  if (filter.states) { where.push(`state IN (${filter.states.map(() => "?").join(",") || "NULL"})`); args.push(...filter.states); }
  if (filter.employeeId) { where.push("employee_id = ?"); args.push(filter.employeeId); }
  args.push(Math.min(filter.limit ?? 200, 1000));
  return (ctx.db.sql.prepare(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`).all(...args) as Row[]).map(view);
}

function openDependencies(ctx: Ctx, task: TaskView): number {
  return task.dependsOn.filter((dep) => {
    const row = ctx.db.sql.prepare("SELECT state FROM tasks WHERE id = ? AND org_id = ?").get(dep, task.orgId) as { state: TaskState } | undefined;
    return row?.state !== "COMPLETED";
  }).length;
}

export interface TransitionOptions { approvalId?: string; patch?: { level?: CognitiveLevel; output?: unknown; employeeId?: string | null } }

/** Moves a task, checking the state machine and its guards, and writes the row and its event in one transaction. An optimistic
 * version check refuses a transition computed from a stale read. */
export function transitionTask(ctx: Ctx, orgId: string, id: string, to: TaskState, actor: Actor, reason: string, options: TransitionOptions = {}): TaskView {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  const { task, event } = ctx.db.tx(() => {
    const row = ctx.db.sql.prepare("SELECT * FROM tasks WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
    if (!row) throw new WorkforceError("not_found", "task not found");
    const current = view(row);
    const approval = options.approvalId ? getApproval(ctx, orgId, options.approvalId).status : latestApprovalStatus(ctx, orgId, id);
    const check = checkTransition(current.state, to, {
      evidenceCount: current.evidence.length, openDependencies: openDependencies(ctx, current),
      approval: approval === "expired" ? "rejected" : approval, attempts: current.attempts, maxAttempts: DEFAULT_MAX_ATTEMPTS,
    });
    if (!check.ok) throw new WorkforceError("conflict", check.reason);
    const now = ctx.clock.now();
    const attempts = to === "RETRYING" ? current.attempts + 1 : current.attempts;
    const patch = options.patch ?? {};
    const updated = ctx.db.sql.prepare(`UPDATE tasks SET state = ?, state_entered_at = ?, attempts = ?, level = COALESCE(?, level), output = COALESCE(?, output),
      employee_id = CASE WHEN ? THEN ? ELSE employee_id END, version = version + 1, updated_at = ? WHERE id = ? AND org_id = ? AND version = ?`)
      .run(to, now, attempts, patch.level ?? null, patch.output === undefined ? null : scrubForStorage(json(patch.output)), patch.employeeId !== undefined ? 1 : 0, patch.employeeId ?? null, now, id, orgId, Number(row.version));
    if (updated.changes === 0) throw new WorkforceError("conflict", "task changed concurrently; read it again");
    const next = getTask(ctx, orgId, id);
    return { task: next, event: appendEvent(ctx, next, current.state, to, reason, actor) };
  });
  notify(ctx, task, event);
  if (to === "COMPLETED") unblockDependents(ctx, orgId, id);
  if (to === "CANCELLED") cancelChildren(ctx, orgId, id, actor);
  return task;
}

function latestApprovalStatus(ctx: Ctx, orgId: string, taskId: string): "pending" | "approved" | "rejected" | undefined {
  const row = ctx.db.sql.prepare("SELECT status FROM approvals WHERE org_id = ? AND task_id = ? ORDER BY requested_at DESC, rowid DESC LIMIT 1").get(orgId, taskId) as { status: string } | undefined;
  if (!row) return undefined;
  return row.status === "expired" ? "rejected" : (row.status as "pending" | "approved" | "rejected");
}

function unblockDependents(ctx: Ctx, orgId: string, id: string): void {
  const blocked = listTasks(ctx, orgId, { states: ["BLOCKED"], limit: 1000 }).filter((task) => task.dependsOn.includes(id));
  for (const task of blocked) {
    if (openDependencies(ctx, task) === 0) transitionTask(ctx, orgId, task.id, "QUEUED", { kind: "system", id: "dependencies" }, `dependency ${id} completed`);
  }
}

function cancelChildren(ctx: Ctx, orgId: string, id: string, actor: Actor): void {
  const children = (ctx.db.sql.prepare("SELECT id, state FROM tasks WHERE org_id = ? AND parent_id = ?").all(orgId, id) as Array<{ id: string; state: TaskState }>);
  for (const child of children) if (!isTerminal(child.state)) transitionTask(ctx, orgId, child.id, "CANCELLED", actor, `parent ${id} was cancelled`);
}

export function recordCheckpoint(ctx: Ctx, orgId: string, id: string, checkpoint: unknown): void {
  ctx.db.sql.prepare("UPDATE tasks SET checkpoint = ?, updated_at = ? WHERE id = ? AND org_id = ?").run(scrubForStorage(json(checkpoint)), ctx.clock.now(), id, orgId);
}

/** Evidence is what was observed (app state, output files, a verified result), never a model's own claim of success. */
export interface Evidence { kind: "app_state" | "output" | "screenshot" | "verification" | "human_confirmation" | "workflow_execution"; summary: string; data?: unknown; at?: number }
export function addEvidence(ctx: Ctx, orgId: string, id: string, evidence: Evidence): TaskView {
  if (evidence.kind === ("model_claim" as Evidence["kind"])) throw new WorkforceError("invalid", "a model's claim is not evidence");
  return ctx.db.tx(() => {
    const task = getTask(ctx, orgId, id);
    const list = [...task.evidence, { ...evidence, summary: scrubForStorage(evidence.summary), at: evidence.at ?? ctx.clock.now() }];
    ctx.db.sql.prepare("UPDATE tasks SET evidence = ?, updated_at = ? WHERE id = ? AND org_id = ?").run(scrubForStorage(json(list)), ctx.clock.now(), id, orgId);
    return getTask(ctx, orgId, id);
  });
}

/** Applies each overdue state's timeout policy. Run by a timer; idempotent; touches only tasks whose deadline passed. */
export function sweepTimeouts(ctx: Ctx, orgId: string): TaskView[] {
  const now = ctx.clock.now();
  const moved: TaskView[] = [];
  for (const task of listTasks(ctx, orgId, { limit: 1000 })) {
    const due = stateDeadline(task.state, task.stateEnteredAt, task.deadlineAt);
    if (due === null || due > now) continue;
    const target = timeoutTarget(task.state, task.attempts, DEFAULT_MAX_ATTEMPTS);
    if (!target) continue;
    const slaBreach = task.deadlineAt !== null && task.deadlineAt <= now && task.state !== "ESCALATED";
    const to = slaBreach ? "ESCALATED" : target;
    try {
      moved.push(transitionTask(ctx, orgId, task.id, to, { kind: "system", id: "timeout" }, slaBreach ? "SLA deadline passed" : `timed out in ${task.state}`));
    } catch (error) {
      if (task.state !== "ESCALATED") moved.push(transitionTask(ctx, orgId, task.id, "ESCALATED", { kind: "system", id: "timeout" }, `timeout fallback: ${(error as Error).message}`));
    }
  }
  return moved;
}

/** After a restart: tasks a dead process held go to their state's recovery target. */
export function recoverTasks(ctx: Ctx, orgId: string): TaskView[] {
  const recovered: TaskView[] = [];
  for (const task of listTasks(ctx, orgId, { limit: 1000 })) {
    if (isTerminal(task.state)) continue;
    const target = STATE_POLICIES[task.state as keyof typeof STATE_POLICIES].recovery;
    if (target === task.state) continue;
    try {
      recovered.push(transitionTask(ctx, orgId, task.id, target, { kind: "system", id: "recovery" }, "process restarted; resuming from last checkpoint"));
    } catch {
      recovered.push(transitionTask(ctx, orgId, task.id, "ESCALATED", { kind: "system", id: "recovery" }, "could not recover automatically"));
    }
  }
  return recovered;
}

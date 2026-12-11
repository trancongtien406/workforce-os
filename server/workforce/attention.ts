// Attention Engine: classifies signals into tasks with rules (L0), queues them by priority and deadline, and preempts
// lower-priority work for urgent work without losing its state: the running task is checkpointed and PAUSED, then
// resumed when the urgent one is done.
import type { TaskPriority, TaskView } from "../../shared/workforce/types.ts";
import type { Signal } from "./awareness.ts";
import type { Actor, Ctx } from "./core.ts";
import { PRIORITY_RANK } from "./task-machine.ts";
import { createTask, getTask, listTasks, recordCheckpoint, transitionTask } from "./tasks.ts";

export interface ClassificationRule { match: { kind?: Signal["kind"]; source?: string; text?: RegExp }; priority: TaskPriority; title: (signal: Signal) => string; slaMs?: number }

export const DEFAULT_RULES: ClassificationRule[] = [
  { match: { kind: "call" }, priority: "urgent", title: (s) => `Cuộc gọi đến: ${s.summary}`, slaMs: 30_000 },
  { match: { text: /\b(gấp|khẩn|urgent|asap|ngay)\b/iu }, priority: "high", title: (s) => s.summary, slaMs: 15 * 60_000 },
  { match: { kind: "message" }, priority: "normal", title: (s) => `Tin nhắn: ${s.summary}`, slaMs: 30 * 60_000 },
  { match: { kind: "email" }, priority: "normal", title: (s) => `Email: ${s.summary}` },
  { match: { kind: "schedule" }, priority: "normal", title: (s) => s.summary },
  { match: {}, priority: "low", title: (s) => s.summary },
];

const SYSTEM: Actor = { kind: "system", id: "attention" };

export class AttentionEngine {
  private ctx: Ctx;
  private orgId: string;
  private rules: ClassificationRule[];
  /** Per employee: the task it is working on, and the stack of tasks it set aside. */
  private current = new Map<string, string>();
  private setAside = new Map<string, string[]>();

  constructor(ctx: Ctx, orgId: string, rules: ClassificationRule[] = DEFAULT_RULES) {
    this.ctx = ctx;
    this.orgId = orgId;
    this.rules = rules;
  }

  classify(signal: Signal): ClassificationRule {
    return this.rules.find((rule) => (!rule.match.kind || rule.match.kind === signal.kind) && (!rule.match.source || rule.match.source === signal.source) && (!rule.match.text || rule.match.text.test(signal.summary)))!;
  }

  /** Turns a signal into a queued task for an employee. The signal key is the idempotency key: a repeat lands on the same task. */
  accept(signal: Signal, employeeId: string): { task: TaskView; duplicate: boolean } {
    const rule = this.classify(signal);
    const priority = signal.priorityHint && PRIORITY_RANK[signal.priorityHint] > PRIORITY_RANK[rule.priority] ? signal.priorityHint : rule.priority;
    const source = signal.kind === "message" ? "message" : signal.kind === "call" ? "call" : signal.kind === "schedule" ? "schedule" : signal.kind === "business_event" ? "business_event" : signal.kind === "user_request" ? "human" : "notification";
    const created = createTask(this.ctx, this.orgId, SYSTEM, {
      title: rule.title(signal).slice(0, 300), description: signal.summary, source, priority, employeeId,
      idempotencyKey: `signal:${signal.source}:${signal.kind}:${signal.key}`, ...(rule.slaMs ? { slaMs: rule.slaMs } : {}), input: { signal: { source: signal.source, kind: signal.kind, key: signal.key } },
    });
    if (created.duplicate) return created;
    return { task: transitionTask(this.ctx, this.orgId, created.task.id, "QUEUED", SYSTEM, `classified ${priority}`), duplicate: false };
  }

  /** The employee's queue: highest priority first, then earliest deadline, then oldest. */
  queue(employeeId: string): TaskView[] {
    return listTasks(this.ctx, this.orgId, { states: ["QUEUED"], employeeId, limit: 1000 }).sort((a, b) =>
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) || a.createdAt - b.createdAt);
  }

  /** Picks the next task. If a queued task outranks the running one, the running one is checkpointed and paused first. */
  next(employeeId: string, checkpointOf: (task: TaskView) => unknown = (task) => task.checkpoint): TaskView | null {
    const [top] = this.queue(employeeId);
    const runningId = this.current.get(employeeId);
    const running = runningId ? getTask(this.ctx, this.orgId, runningId) : null;
    if (running && running.state === "RUNNING") {
      if (!top || PRIORITY_RANK[top.priority] <= PRIORITY_RANK[running.priority]) return running;
      recordCheckpoint(this.ctx, this.orgId, running.id, checkpointOf(running));
      transitionTask(this.ctx, this.orgId, running.id, "PAUSED", SYSTEM, `preempted by ${top.priority} task ${top.id}`);
      this.setAside.set(employeeId, [...(this.setAside.get(employeeId) ?? []), running.id]);
    }
    const stack = this.setAside.get(employeeId) ?? [];
    const resumeId = stack.at(-1);
    const resumable = resumeId ? getTask(this.ctx, this.orgId, resumeId) : null;
    if (resumable && (!top || PRIORITY_RANK[resumable.priority] >= PRIORITY_RANK[top.priority])) {
      stack.pop();
      const resumed = transitionTask(this.ctx, this.orgId, resumable.id, "RUNNING", SYSTEM, "resumed after preemption");
      this.current.set(employeeId, resumed.id);
      return resumed;
    }
    if (!top) { this.current.delete(employeeId); return null; }
    const started = transitionTask(this.ctx, this.orgId, top.id, "RUNNING", SYSTEM, "picked by attention");
    this.current.set(employeeId, started.id);
    return started;
  }

  /** The current task left RUNNING (completed, failed, waiting): the employee is free for the next one. */
  release(employeeId: string): void { this.current.delete(employeeId); }
}

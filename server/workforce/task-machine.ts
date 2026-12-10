// The task lifecycle. Pure: no storage, no clock. task-service.ts persists every transition with its event.
import { TERMINAL_TASK_STATES, type TaskPriority, type TaskState } from "../../shared/workforce/types.ts";

export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  RECEIVED: ["QUEUED", "PLANNING", "BLOCKED", "ESCALATED", "FAILED", "CANCELLED"],
  QUEUED: ["PLANNING", "RUNNING", "BLOCKED", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  PLANNING: ["RUNNING", "WAITING_INPUT", "WAITING_APPROVAL", "BLOCKED", "PAUSED", "QUEUED", "ESCALATED", "FAILED", "CANCELLED"],
  WAITING_INPUT: ["PLANNING", "RUNNING", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  WAITING_APPROVAL: ["RUNNING", "PLANNING", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  RUNNING: ["VALIDATING", "WAITING_INPUT", "WAITING_APPROVAL", "WAITING_EXTERNAL", "PAUSED", "BLOCKED", "RETRYING", "QUEUED", "ESCALATED", "FAILED", "CANCELLED"],
  WAITING_EXTERNAL: ["RUNNING", "RETRYING", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  PAUSED: ["QUEUED", "RUNNING", "PLANNING", "ESCALATED", "FAILED", "CANCELLED"],
  BLOCKED: ["QUEUED", "PLANNING", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  RETRYING: ["RUNNING", "QUEUED", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  VALIDATING: ["COMPLETED", "RETRYING", "WAITING_APPROVAL", "PAUSED", "ESCALATED", "FAILED", "CANCELLED"],
  ESCALATED: ["ESCALATED", "QUEUED", "PLANNING", "RUNNING", "PAUSED", "FAILED", "CANCELLED"],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

export interface StatePolicy {
  /** How long a task may stay in the state before the sweeper acts. */
  timeoutMs: number;
  /** Where a timeout sends it. */
  onTimeout: TaskState;
  /** Where a restart sends a task found in this state (the process that held it is gone). */
  recovery: TaskState;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const STATE_POLICIES: Readonly<Record<Exclude<TaskState, "COMPLETED" | "FAILED" | "CANCELLED">, StatePolicy>> = {
  RECEIVED: { timeoutMs: 5 * MINUTE, onTimeout: "ESCALATED", recovery: "RECEIVED" },
  QUEUED: { timeoutMs: 24 * HOUR, onTimeout: "ESCALATED", recovery: "QUEUED" },
  PLANNING: { timeoutMs: 10 * MINUTE, onTimeout: "ESCALATED", recovery: "QUEUED" },
  WAITING_INPUT: { timeoutMs: 48 * HOUR, onTimeout: "ESCALATED", recovery: "WAITING_INPUT" },
  WAITING_APPROVAL: { timeoutMs: 24 * HOUR, onTimeout: "ESCALATED", recovery: "WAITING_APPROVAL" },
  RUNNING: { timeoutMs: 30 * MINUTE, onTimeout: "RETRYING", recovery: "RETRYING" },
  WAITING_EXTERNAL: { timeoutMs: 2 * HOUR, onTimeout: "RETRYING", recovery: "WAITING_EXTERNAL" },
  PAUSED: { timeoutMs: 72 * HOUR, onTimeout: "ESCALATED", recovery: "PAUSED" },
  BLOCKED: { timeoutMs: 24 * HOUR, onTimeout: "ESCALATED", recovery: "BLOCKED" },
  RETRYING: { timeoutMs: MINUTE, onTimeout: "RUNNING", recovery: "RETRYING" },
  VALIDATING: { timeoutMs: 10 * MINUTE, onTimeout: "ESCALATED", recovery: "VALIDATING" },
  ESCALATED: { timeoutMs: 24 * HOUR, onTimeout: "ESCALATED", recovery: "ESCALATED" },
};

export const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = { low: 0, normal: 1, high: 2, urgent: 3 };

export const isTerminal = (state: TaskState): boolean => TERMINAL_TASK_STATES.includes(state);
export const canTransition = (from: TaskState, to: TaskState): boolean => TASK_TRANSITIONS[from].includes(to);

export interface TransitionFacts {
  /** Evidence recorded for the task. COMPLETED is reached only with evidence: a model's claim is not evidence. */
  evidenceCount: number;
  /** Dependencies not yet COMPLETED. */
  openDependencies: number;
  /** A pending or decided approval backs a WAITING_APPROVAL entry or the exit from it. */
  approval?: "pending" | "approved" | "rejected";
  attempts: number;
  maxAttempts: number;
}

export type TransitionCheck = { ok: true } | { ok: false; reason: string };

export function checkTransition(from: TaskState, to: TaskState, facts: TransitionFacts): TransitionCheck {
  if (isTerminal(from)) return { ok: false, reason: `task is already ${from}` };
  if (!canTransition(from, to)) return { ok: false, reason: `${from} -> ${to} is not a valid transition (from ${from}: ${TASK_TRANSITIONS[from].join(", ") || "none"})` };
  if (to === "COMPLETED" && facts.evidenceCount === 0) return { ok: false, reason: "completion needs verified evidence" };
  if ((to === "PLANNING" || to === "RUNNING") && facts.openDependencies > 0 && (from === "QUEUED" || from === "BLOCKED" || from === "RECEIVED")) {
    return { ok: false, reason: `${facts.openDependencies} dependencies are not completed` };
  }
  if (from === "WAITING_APPROVAL" && to === "RUNNING" && facts.approval !== "approved") return { ok: false, reason: "the approval was not granted" };
  if (to === "WAITING_APPROVAL" && facts.approval !== "pending") return { ok: false, reason: "no pending approval backs this wait" };
  if (to === "RUNNING" && from === "RETRYING" && facts.attempts >= facts.maxAttempts) return { ok: false, reason: "retry budget exhausted" };
  return { ok: true };
}

/** Where the sweeper sends a task that overstayed its state; a RETRYING task out of attempts fails instead of running again. */
export function timeoutTarget(state: TaskState, attempts: number, maxAttempts: number): TaskState | null {
  if (isTerminal(state)) return null;
  const policy = STATE_POLICIES[state as keyof typeof STATE_POLICIES];
  if (state === "RETRYING" && attempts >= maxAttempts) return "FAILED";
  return policy.onTimeout;
}

/** The effective deadline of a state: the state's own timeout, cut short by the task's SLA deadline when that comes first. */
export function stateDeadline(state: TaskState, enteredAt: number, deadlineAt: number | null): number | null {
  if (isTerminal(state)) return null;
  const own = enteredAt + STATE_POLICIES[state as keyof typeof STATE_POLICIES].timeoutMs;
  return deadlineAt !== null && deadlineAt < own && state !== "ESCALATED" ? deadlineAt : own;
}

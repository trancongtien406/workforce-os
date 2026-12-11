// Decision Engine: turns a routed step into an action the employee may take now, an approval it must wait for, or a
// refusal. Every decision passes the policy engine and is audited. Completion is decided on evidence, never on a claim.
import type { CognitiveLevel, TaskView } from "../../shared/workforce/types.ts";
import { requestApproval } from "./approvals.ts";
import { audit } from "./audit.ts";
import type { Actor, Ctx } from "./core.ts";
import { evaluate, type ActionRequest } from "./governance.ts";
import type { RouteDecision } from "./router.ts";
import { getTask, transitionTask } from "./tasks.ts";

export type DecisionOutcome =
  | { kind: "proceed"; level: CognitiveLevel; reasons: string[] }
  | { kind: "await_approval"; approvalId: string; reasons: string[] }
  | { kind: "refused"; reasons: string[] }
  | { kind: "handoff_human"; reasons: string[] };

export function decide(ctx: Ctx, orgId: string, taskId: string, route: RouteDecision, action: Omit<ActionRequest, "orgId" | "employeeId">): DecisionOutcome {
  const task = getTask(ctx, orgId, taskId);
  if (!task.employeeId) return { kind: "refused", reasons: ["task has no assigned employee"] };
  const actor: Actor = { kind: "employee", id: task.employeeId };
  const record = (outcome: DecisionOutcome) => {
    audit(ctx, orgId, actor, "decision", taskId, { level: route.level, action: action.kind, resource: action.resource, outcome: outcome.kind, reasons: outcome.reasons });
    return outcome;
  };
  const policy = evaluate(ctx, { ...action, orgId, employeeId: task.employeeId });
  if (policy.effect === "deny") {
    moveIfPossible(ctx, orgId, task, "BLOCKED", `refused: ${policy.reasons.join("; ")}`, actor);
    return record({ kind: "refused", reasons: policy.reasons });
  }
  if (route.level === "L5") {
    moveIfPossible(ctx, orgId, task, "ESCALATED", route.reason, actor);
    return record({ kind: "handoff_human", reasons: [route.reason] });
  }
  if (policy.effect === "require_approval" || route.requiresApproval) {
    const approval = requestApproval(ctx, orgId, { taskId, employeeId: task.employeeId, action: action.sensitive ?? action.kind, summary: `${action.kind} ${action.resource}`, requiredRole: policy.requiredRole ?? "manager" }, actor);
    moveIfPossible(ctx, orgId, task, "WAITING_APPROVAL", "approval requested", actor);
    return record({ kind: "await_approval", approvalId: approval.id, reasons: policy.reasons });
  }
  return record({ kind: "proceed", level: route.level, reasons: [...policy.reasons, route.reason] });
}

function moveIfPossible(ctx: Ctx, orgId: string, task: TaskView, to: "BLOCKED" | "ESCALATED" | "WAITING_APPROVAL", reason: string, actor: Actor): void {
  try { transitionTask(ctx, orgId, task.id, to, actor, reason); } catch { /* the task's current state has no such exit; the decision stands in the audit */ }
}

/** A task may complete only when its evidence includes something observed (app state, output, workflow execution, a person). */
export function readyToComplete(task: TaskView): { ok: boolean; reason: string } {
  const observed = task.evidence.filter((item) => typeof item === "object" && item !== null && ["app_state", "output", "verification", "workflow_execution", "human_confirmation", "screenshot"].includes(String((item as { kind?: unknown }).kind)));
  return observed.length ? { ok: true, reason: `${observed.length} observed evidence items` } : { ok: false, reason: "no observed evidence" };
}

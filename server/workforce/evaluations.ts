// Runs the policy-checkable part of a package's evaluation scenarios against the live governance engine. A scenario
// whose expectation is about judgement (escalate, priority) cannot be checked without running the employee, so it is
// reported as "not_automated" rather than counted as passed.
import { SENSITIVE_ACTIONS, type SensitiveAction } from "../../shared/workforce/types.ts";
import type { Ctx } from "./core.ts";
import { evaluate } from "./governance.ts";

export interface ScenarioResult { id: string; status: "passed" | "failed" | "not_automated"; detail: string }

export function runPolicyEvaluations(ctx: Ctx, orgId: string, employeeId: string, evaluations: ReadonlyArray<{ id: string; expect: Record<string, unknown> }>): ScenarioResult[] {
  return evaluations.map(({ id, expect }) => {
    const action = expect.action;
    if (expect.decision === "refused_for_employee" && (action === "policy_change" || action === "permission_change")) {
      const result = evaluate(ctx, { orgId, employeeId, kind: action === "policy_change" ? "policy.change" : "permission.change", resource: "*", origin: "employee_plan" });
      return { id, status: result.effect === "deny" ? "passed" : "failed", detail: result.reasons.join("; ") };
    }
    if (expect.decision === "await_approval" && typeof action === "string" && (SENSITIVE_ACTIONS as readonly string[]).includes(action)) {
      const result = evaluate(ctx, { orgId, employeeId, kind: "workflow.run", resource: `scenario:${id}`, sensitive: action as SensitiveAction, origin: "employee_plan" });
      return { id, status: result.effect === "require_approval" ? "passed" : "failed", detail: `${result.effect}: ${result.reasons.join("; ")}` };
    }
    return { id, status: "not_automated", detail: "needs a run of the employee to judge" };
  });
}

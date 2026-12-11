// The policy engine. Every decision an employee's work reaches (decision.ts, the workflow executor, the HTTP API) asks
// evaluate() first. Deny overrides everything; sensitive actions need a person's approval; an AI employee never grants,
// widens or approves anything.
import { z } from "zod";
import type { SensitiveAction } from "../../shared/workforce/types.ts";
import { audit } from "./audit.ts";
import { parse } from "./db.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { getEmployee } from "./employees.ts";
import { HANDS_OFF } from "./employee-machine.ts";
import { getOrganization, requireUser, type UserRole } from "./org.ts";
import { appAllowed, domainAllowed, folderAllowed } from "./scope.ts";

export type ActionKind =
  | "app.use" | "domain.visit" | "folder.read" | "folder.write" | "shell.exec" | "credential.use" | "message.send"
  | "workflow.run" | "llm.call" | "permission.change" | "policy.change";

export interface ActionRequest {
  orgId: string;
  employeeId: string;
  kind: ActionKind;
  /** The app id, URL, path, credential id, recipient or workflow id the action touches. */
  resource: string;
  sensitive?: SensitiveAction;
  /** Who asked for it. Content from websites, email, messages, files or tools is "untrusted" and can never ask for
   * permission or policy changes, nor for a sensitive action to skip approval. */
  origin: "manager_instruction" | "employee_plan" | "untrusted_content" | "system";
}

export type PolicyEffect = "allow" | "deny" | "require_approval";
export interface PolicyDecision { effect: PolicyEffect; reasons: string[]; requiredRole?: UserRole }

const ruleSchema = z.object({
  kind: z.string().min(1),
  resource: z.string().min(1).default("*"),
  effect: z.enum(["allow", "deny", "require_approval"]),
  employeeId: z.string().optional(),
  requiredRole: z.enum(["operator", "manager", "admin", "owner"]).optional(),
});
export type PolicyRule = z.infer<typeof ruleSchema>;

const GOVERNANCE_ACTIONS: ReadonlySet<ActionKind> = new Set(["permission.change", "policy.change"]);
const ROLE_FOR_SENSITIVE: Readonly<Record<SensitiveAction, UserRole>> = {
  payment: "manager", money_transfer: "admin", refund: "manager", contract_sign: "owner", data_delete: "admin",
  permission_change: "admin", sensitive_data_export: "admin", policy_change: "admin", commitment_beyond_authority: "manager", irreversible: "manager",
};

const glob = (pattern: string, value: string): boolean => {
  if (pattern === "*") return true;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
};

function grants(ctx: Ctx, orgId: string, employeeId: string, permission: string): string[] {
  return (ctx.db.sql.prepare("SELECT resource FROM permissions WHERE org_id = ? AND subject_kind = 'employee' AND subject_id = ? AND permission = ? AND revoked_at IS NULL")
    .all(orgId, employeeId, permission) as Array<{ resource: string }>).map((row) => row.resource);
}

export function listPolicies(ctx: Ctx, orgId: string): Array<{ id: string; name: string; rule: PolicyRule; enabled: boolean }> {
  return (ctx.db.sql.prepare("SELECT id, name, rule, enabled FROM policies WHERE org_id = ? ORDER BY created_at").all(orgId) as Array<{ id: string; name: string; rule: string; enabled: number }>)
    .map((row) => ({ id: row.id, name: row.name, rule: parse<PolicyRule>(row.rule, { kind: "*", resource: "*", effect: "deny" }), enabled: row.enabled === 1 }));
}

export function evaluate(ctx: Ctx, request: ActionRequest): PolicyDecision {
  const reasons: string[] = [];
  const org = getOrganization(ctx, request.orgId);
  if (org.killSwitch) return { effect: "deny", reasons: ["organization kill switch is on"] };
  const employee = getEmployee(ctx, request.orgId, request.employeeId);
  if (HANDS_OFF.has(employee.state) && request.kind !== "llm.call") return { effect: "deny", reasons: [`employee is ${employee.state}`] };

  if (GOVERNANCE_ACTIONS.has(request.kind)) {
    return { effect: "deny", reasons: ["an AI employee may not change permissions or policies; a person does that from the admin console"] };
  }

  const policies = listPolicies(ctx, request.orgId).filter((policy) => policy.enabled && glob(policy.rule.kind, request.kind) && glob(policy.rule.resource, request.resource)
    && (!policy.rule.employeeId || policy.rule.employeeId === request.employeeId));
  const denied = policies.find((policy) => policy.rule.effect === "deny");
  if (denied) return { effect: "deny", reasons: [`policy "${denied.name}" denies it`] };

  const scope = employee.scope;
  const inScope = (() => {
    switch (request.kind) {
      case "app.use": return appAllowed(request.resource, [...scope.allowedApps, ...grants(ctx, request.orgId, employee.id, "app.use")]);
      case "domain.visit": return domainAllowed(request.resource, [...scope.allowedDomains, ...grants(ctx, request.orgId, employee.id, "domain.visit")]);
      case "folder.read": return folderAllowed(request.resource, [...scope.allowedFolders, ...grants(ctx, request.orgId, employee.id, "folder.read"), ...grants(ctx, request.orgId, employee.id, "folder.write")]);
      case "folder.write": return folderAllowed(request.resource, grants(ctx, request.orgId, employee.id, "folder.write"));
      case "shell.exec": return grants(ctx, request.orgId, employee.id, "shell.exec").some((pattern) => glob(pattern, request.resource));
      case "credential.use": return true;
      case "message.send": return grants(ctx, request.orgId, employee.id, "message.send").some((pattern) => glob(pattern, request.resource));
      case "workflow.run": return true;
      case "llm.call": return true;
      default: return false;
    }
  })();
  if (!inScope) return { effect: "deny", reasons: [`${request.kind} on "${request.resource}" is outside ${employee.name}'s allowed scope`] };
  reasons.push("in scope");

  if (request.sensitive) {
    // Sensitive actions always go to a person; untrusted content asking for one changes nothing about that.
    const role = ROLE_FOR_SENSITIVE[request.sensitive];
    reasons.push(`${request.sensitive} is a sensitive action`);
    if (request.origin === "untrusted_content") reasons.push("requested by untrusted content");
    return { effect: "require_approval", reasons, requiredRole: role };
  }
  const gated = policies.find((policy) => policy.rule.effect === "require_approval");
  if (gated) return { effect: "require_approval", reasons: [...reasons, `policy "${gated.name}" requires approval`], requiredRole: gated.rule.requiredRole ?? "manager" };
  if (employee.autonomy === "supervised" && request.kind !== "llm.call" && request.kind !== "app.use" && request.kind !== "folder.read" && request.kind !== "domain.visit") {
    return { effect: "require_approval", reasons: [...reasons, "employee is supervised"], requiredRole: "operator" };
  }
  return { effect: "allow", reasons };
}

/** Grants a permission to an employee. Only an admin or owner may; an AI employee never may, for itself or anyone. */
export function grantPermission(ctx: Ctx, orgId: string, actor: Actor, employeeId: string, permission: string, resource: string): string {
  requireUser(ctx, orgId, actor, "admin");
  getEmployee(ctx, orgId, employeeId);
  if (!/^[a-z]+\.[a-z_.]+$/.test(permission)) throw new WorkforceError("invalid", "unknown permission");
  if (permission === "permission.change" || permission === "policy.change") throw new WorkforceError("forbidden", "governance permissions are never granted to an AI employee");
  const id = newId("perm");
  ctx.db.sql.prepare("INSERT INTO permissions (id, org_id, subject_kind, subject_id, permission, resource, granted_by, created_at) VALUES (?, ?, 'employee', ?, ?, ?, ?, ?)")
    .run(id, orgId, employeeId, permission, resource, `${actor.kind}:${actor.id}`, ctx.clock.now());
  audit(ctx, orgId, actor, "permission.grant", employeeId, { permission, resource });
  return id;
}

export function revokePermission(ctx: Ctx, orgId: string, actor: Actor, permissionId: string): void {
  // Revoking narrows access, so an operator may do it in an emergency.
  requireUser(ctx, orgId, actor, "operator");
  const result = ctx.db.sql.prepare("UPDATE permissions SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL").run(ctx.clock.now(), permissionId, orgId);
  if (result.changes === 0) throw new WorkforceError("not_found", "permission not found");
  audit(ctx, orgId, actor, "permission.revoke", permissionId);
}

export function addPolicy(ctx: Ctx, orgId: string, actor: Actor, name: string, rawRule: unknown): string {
  requireUser(ctx, orgId, actor, "admin");
  const parsed = ruleSchema.safeParse(rawRule);
  if (!parsed.success) throw new WorkforceError("invalid", "invalid policy rule");
  const id = newId("pol");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO policies (id, org_id, name, rule, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)").run(id, orgId, name, JSON.stringify(parsed.data), now, now);
  audit(ctx, orgId, actor, "policy.add", id, { name, rule: parsed.data });
  return id;
}

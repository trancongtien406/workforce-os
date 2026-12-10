import { roleTemplate } from "../../shared/workforce/templates.ts";
import { AUTONOMY_LEVELS, ROLE_TEMPLATE_IDS, SENSITIVE_ACTIONS, type CreateEmployeeInput, type EmployeeState, type EmployeeView } from "../../shared/workforce/types.ts";
import { z } from "zod";
import { audit } from "./audit.ts";
import { json, parse } from "./db.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { canEmployeeTransition } from "./employee-machine.ts";
import { requireRoleIfPerson, requireUser } from "./org.ts";
import { normalizeDomainPattern, normalizeFolder } from "./scope.ts";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  avatar: z.string().max(40).optional(),
  roleTemplate: z.enum(ROLE_TEMPLATE_IDS),
  roleTitle: z.string().trim().max(80).optional(),
  roleDescription: z.string().max(4000).optional(),
  responsibilities: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  skills: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(100).optional(),
  departmentId: z.string().nullable().optional(),
  runtime: z.object({ engine: z.string().min(1).max(64), model: z.string().max(128) }).optional(),
  computerId: z.string().max(128).nullable().optional(),
  schedule: z.object({
    timezone: z.string().min(1).max(64),
    shifts: z.array(z.object({ days: z.array(z.number().int().min(0).max(6)).min(1), start: z.string().regex(HHMM), end: z.string().regex(HHMM) })).max(14),
  }).optional(),
  scope: z.object({
    allowedApps: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    allowedDomains: z.array(z.string().trim().min(1).max(253)).max(200).optional(),
    allowedFolders: z.array(z.string().trim().min(1).max(1024)).max(100).optional(),
  }).optional(),
  autonomy: z.enum(AUTONOMY_LEVELS).optional(),
  approvalPolicy: z.object({ requireApprovalFor: z.array(z.enum(SENSITIVE_ACTIONS)) }).optional(),
});

type Row = { id: string; org_id: string; name: string; state: EmployeeState; state_reason: string | null; department_id: string | null; computer_id: string | null; data: string; created_at: number; updated_at: number };
type Stored = Omit<EmployeeView, "id" | "orgId" | "name" | "state" | "stateReason" | "departmentId" | "computerId" | "createdAt" | "updatedAt">;

function view(row: Row): EmployeeView {
  const data = parse<Stored>(row.data, {} as Stored);
  return { ...data, id: row.id, orgId: row.org_id, name: row.name, state: row.state, stateReason: row.state_reason, departmentId: row.department_id, computerId: row.computer_id, createdAt: row.created_at, updatedAt: row.updated_at };
}

/** Validates employee fields without making one (New bot checks them before it makes the bot). */
export function checkEmployeeInput(raw: unknown): { ok: true; input: CreateEmployeeInput } | { ok: false; error: string } {
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  return { ok: true, input: raw as CreateEmployeeInput };
}

export function createEmployee(ctx: Ctx, orgId: string, actor: Actor, raw: CreateEmployeeInput): EmployeeView {
  requireUser(ctx, orgId, actor, "manager");
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) throw new WorkforceError("invalid", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  const input = parsed.data;
  const template = roleTemplate(input.roleTemplate);
  const now = ctx.clock.now();
  const stored: Stored = {
    avatar: input.avatar ?? template.icon,
    roleTemplate: input.roleTemplate,
    roleTitle: input.roleTitle || template.title.vi,
    roleDescription: input.roleDescription ?? template.description.vi,
    responsibilities: input.responsibilities ?? template.responsibilities,
    skills: input.skills ?? template.skills,
    runtime: input.runtime ?? { engine: "unassigned", model: "" },
    schedule: input.schedule ?? { timezone: "Asia/Ho_Chi_Minh", shifts: [] },
    scope: {
      allowedApps: input.scope?.allowedApps ?? template.allowedApps,
      allowedDomains: (input.scope?.allowedDomains ?? []).map(normalizeDomainPattern),
      allowedFolders: (input.scope?.allowedFolders ?? []).map(normalizeFolder),
    },
    autonomy: input.autonomy ?? template.autonomy,
    // Permission and policy changes are never left to an employee, whatever the form says.
    approvalPolicy: { requireApprovalFor: [...new Set([...(input.approvalPolicy?.requireApprovalFor ?? template.requireApprovalFor), "permission_change", "policy_change"] as const)] },
  };
  const id = newId("emp");
  ctx.db.tx(() => {
    if (input.departmentId) {
      const dept = ctx.db.sql.prepare("SELECT id FROM departments WHERE id = ? AND org_id = ?").get(input.departmentId, orgId);
      if (!dept) throw new WorkforceError("invalid", "department not found in this organization");
    }
    ctx.db.sql.prepare("INSERT INTO employees (id, org_id, name, state, state_reason, department_id, computer_id, data, created_at, updated_at) VALUES (?, ?, ?, 'Offline', NULL, ?, ?, ?, ?, ?)")
      .run(id, orgId, input.name, input.departmentId ?? null, input.computerId ?? null, json(stored), now, now);
    audit(ctx, orgId, actor, "employee.create", id, { roleTemplate: input.roleTemplate, autonomy: stored.autonomy });
  });
  return getEmployee(ctx, orgId, id);
}

export function getEmployee(ctx: Ctx, orgId: string, id: string): EmployeeView {
  const row = ctx.db.sql.prepare("SELECT * FROM employees WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
  if (!row) throw new WorkforceError("not_found", "employee not found");
  return view(row);
}

export function listEmployees(ctx: Ctx, orgId: string): EmployeeView[] {
  return (ctx.db.sql.prepare("SELECT * FROM employees WHERE org_id = ? ORDER BY created_at").all(orgId) as Row[]).map(view);
}

export function setEmployeeState(ctx: Ctx, orgId: string, id: string, to: EmployeeState, actor: Actor, reason: string | null = null): EmployeeView {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  return ctx.db.tx(() => {
    const current = getEmployee(ctx, orgId, id);
    if (current.state === to) return current;
    if (!canEmployeeTransition(current.state, to)) throw new WorkforceError("conflict", `employee cannot go from ${current.state} to ${to}`);
    ctx.db.sql.prepare("UPDATE employees SET state = ?, state_reason = ?, updated_at = ? WHERE id = ? AND org_id = ?").run(to, reason, ctx.clock.now(), id, orgId);
    audit(ctx, orgId, actor, "employee.state", id, { from: current.state, to, reason });
    return getEmployee(ctx, orgId, id);
  });
}

export function deleteEmployee(ctx: Ctx, orgId: string, actor: Actor, id: string): void {
  requireUser(ctx, orgId, actor, "admin");
  ctx.db.tx(() => {
    getEmployee(ctx, orgId, id);
    ctx.db.sql.prepare("DELETE FROM memories WHERE org_id = ? AND scope = 'employee' AND owner_id = ?").run(orgId, id);
    ctx.db.sql.prepare("UPDATE permissions SET revoked_at = ? WHERE org_id = ? AND subject_kind = 'employee' AND subject_id = ? AND revoked_at IS NULL").run(ctx.clock.now(), orgId, id);
    ctx.db.sql.prepare("DELETE FROM employees WHERE id = ? AND org_id = ?").run(id, orgId);
    audit(ctx, orgId, actor, "employee.delete", id);
  });
}

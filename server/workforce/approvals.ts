import type { ApprovalView } from "../../shared/workforce/types.ts";
import { audit } from "./audit.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { requireUser, roleRank, type UserRole } from "./org.ts";
import { scrubForStorage } from "./secrets.ts";

type Row = { id: string; org_id: string; task_id: string | null; employee_id: string | null; action: string; summary: string; status: ApprovalView["status"]; required_role: UserRole; requested_at: number; expires_at: number | null; decided_at: number | null; decided_by: string | null; reason: string | null };
const view = (row: Row): ApprovalView => ({ id: row.id, orgId: row.org_id, taskId: row.task_id, employeeId: row.employee_id, action: row.action, summary: row.summary, requiredRole: row.required_role, status: row.status, requestedAt: row.requested_at, decidedAt: row.decided_at, decidedBy: row.decided_by, reason: row.reason });

export function requestApproval(ctx: Ctx, orgId: string, input: { taskId?: string; employeeId?: string; action: string; summary: string; requiredRole: UserRole; ttlMs?: number }, actor: Actor): ApprovalView {
  const id = newId("apr");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO approvals (id, org_id, task_id, employee_id, action, summary, status, required_role, requested_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
    .run(id, orgId, input.taskId ?? null, input.employeeId ?? null, input.action, scrubForStorage(input.summary).slice(0, 2000), input.requiredRole, now, input.ttlMs ? now + input.ttlMs : null);
  audit(ctx, orgId, actor, "approval.request", id, { action: input.action, taskId: input.taskId, requiredRole: input.requiredRole });
  return getApproval(ctx, orgId, id);
}

export function getApproval(ctx: Ctx, orgId: string, id: string): ApprovalView {
  const row = ctx.db.sql.prepare("SELECT * FROM approvals WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
  if (!row) throw new WorkforceError("not_found", "approval not found");
  return view(row);
}

export function listApprovals(ctx: Ctx, orgId: string, status?: ApprovalView["status"]): ApprovalView[] {
  const rows = status
    ? ctx.db.sql.prepare("SELECT * FROM approvals WHERE org_id = ? AND status = ? ORDER BY requested_at DESC").all(orgId, status)
    : ctx.db.sql.prepare("SELECT * FROM approvals WHERE org_id = ? ORDER BY requested_at DESC LIMIT 200").all(orgId);
  return (rows as Row[]).map(view);
}

/** A person with at least the required role decides. An AI employee can never decide, its own request or anyone's. */
export function decideApproval(ctx: Ctx, orgId: string, id: string, actor: Actor, approve: boolean, reason = ""): ApprovalView {
  return ctx.db.tx(() => {
    const row = ctx.db.sql.prepare("SELECT * FROM approvals WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
    if (!row) throw new WorkforceError("not_found", "approval not found");
    const user = requireUser(ctx, orgId, actor, "operator");
    if (roleRank(user.role) < roleRank(row.required_role)) throw new WorkforceError("forbidden", `this approval needs the ${row.required_role} role`);
    if (row.status !== "pending") throw new WorkforceError("conflict", `approval is already ${row.status}`);
    const now = ctx.clock.now();
    if (row.expires_at !== null && row.expires_at <= now) {
      ctx.db.sql.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ?").run(now, id);
      throw new WorkforceError("conflict", "approval expired");
    }
    ctx.db.sql.prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?, reason = ? WHERE id = ?").run(approve ? "approved" : "rejected", now, user.id, reason.slice(0, 1000), id);
    audit(ctx, orgId, actor, approve ? "approval.approve" : "approval.reject", id, { reason });
    return getApproval(ctx, orgId, id);
  });
}

export function expireApprovals(ctx: Ctx, orgId: string): number {
  return Number(ctx.db.sql.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE org_id = ? AND status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?")
    .run(ctx.clock.now(), orgId, ctx.clock.now()).changes);
}

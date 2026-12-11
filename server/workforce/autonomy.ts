// Auto mode: the owner lets one employee do some outside actions without a card each time. It is a WorkforceOS policy on
// top of the approvals it already has: the employee still calls request_approval with the place and the exact text, and
// the policy answers it at once, recorded as "policy:auto (owner setting)", never as a person. record_external_action
// still checks the exact text against that approval, one approval still covers one action, and anything outside the
// allowlist, any money/data/permission action and anything over the hourly cap still waits for a person.
import type { ApprovalView } from "../../shared/workforce/types.ts";
import { getApproval, listApprovals } from "./approvals.ts";
import { audit } from "./audit.ts";
import { WorkforceError, type Actor, type Ctx } from "./core.ts";
import { getEmployee } from "./employees.ts";
import { requireUser } from "./org.ts";

export const POLICY_DECIDER = "policy:auto (owner setting)";
/** The only actions auto mode can cover: one public comment, post, message, email or review reply at a time. */
export const AUTO_ELIGIBLE: readonly string[] = ["post_comment", "post_public", "send_message", "send_email", "reply_review"];
/** Never automatic, whatever the setting says. */
export const NEVER_AUTO: readonly string[] = [
  "payment", "money_transfer", "refund", "contract_sign", "commitment_beyond_authority", "irreversible",
  "permission_change", "policy_change", "data_delete", "sensitive_data_export", "bulk_message", "mass_action",
];
export const HARD_MAX_PER_HOUR = 10;
const HOUR = 60 * 60 * 1000;

export type AutonomyMode = "approval" | "auto";
/** One allowed kind of action, optionally only on one app or site (matched in the approval's summary, e.g. its link). */
export interface AutoRule { action: string; app?: string }
export interface AutonomyView { employeeId: string; mode: AutonomyMode; allow: AutoRule[]; maxPerHour: number; updatedAt: number | null; updatedBy: string | null }

type Row = { employee_id: string; mode: AutonomyMode; allow: string; max_per_hour: number; updated_at: number; updated_by: string };

export function getAutonomy(ctx: Ctx, orgId: string, employeeId: string): AutonomyView {
  const row = ctx.db.sql.prepare("SELECT * FROM employee_autonomy WHERE org_id = ? AND employee_id = ?").get(orgId, employeeId) as Row | undefined;
  if (!row) return { employeeId, mode: "approval", allow: [], maxPerHour: 3, updatedAt: null, updatedBy: null };
  return { employeeId, mode: row.mode, allow: JSON.parse(row.allow) as AutoRule[], maxPerHour: row.max_per_hour, updatedAt: row.updated_at, updatedBy: row.updated_by };
}

function cleanRules(raw: unknown): AutoRule[] {
  if (!Array.isArray(raw)) throw new WorkforceError("invalid", "allow must be a list of { action, app? }");
  return raw.map((item) => {
    const rule = (typeof item === "string" ? { action: item } : item) as Partial<AutoRule>;
    const action = String(rule.action ?? "").trim();
    if (NEVER_AUTO.includes(action)) throw new WorkforceError("forbidden", `${action} can never be automatic; it always needs a person`);
    if (!AUTO_ELIGIBLE.includes(action)) throw new WorkforceError("invalid", `auto mode covers only ${AUTO_ELIGIBLE.join(", ")}`);
    const app = typeof rule.app === "string" && rule.app.trim() ? rule.app.trim().toLowerCase().slice(0, 60) : undefined;
    return app ? { action, app } : { action };
  });
}

/** Only the owner or an admin turns auto mode on or off. */
export function setAutonomy(ctx: Ctx, orgId: string, actor: Actor, employeeId: string, input: { mode: unknown; allow?: unknown; maxPerHour?: unknown }): AutonomyView {
  const user = requireUser(ctx, orgId, actor, "admin");
  getEmployee(ctx, orgId, employeeId);
  if (input.mode !== "approval" && input.mode !== "auto") throw new WorkforceError("invalid", "mode must be \"approval\" or \"auto\"");
  const allow = cleanRules(input.allow ?? []);
  if (input.mode === "auto" && allow.length === 0) throw new WorkforceError("invalid", "auto mode needs at least one allowed action");
  const max = input.maxPerHour === undefined ? 3 : Number(input.maxPerHour);
  if (!Number.isInteger(max) || max < 1 || max > HARD_MAX_PER_HOUR) throw new WorkforceError("invalid", `maxPerHour must be 1–${HARD_MAX_PER_HOUR}`);
  const now = ctx.clock.now();
  ctx.db.sql.prepare(`INSERT INTO employee_autonomy (org_id, employee_id, mode, allow, max_per_hour, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (org_id, employee_id) DO UPDATE SET mode = excluded.mode, allow = excluded.allow, max_per_hour = excluded.max_per_hour, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .run(orgId, employeeId, input.mode, JSON.stringify(allow), max, now, user.id);
  audit(ctx, orgId, actor, "autonomy.set", employeeId, { mode: input.mode, allow, maxPerHour: max });
  return getAutonomy(ctx, orgId, employeeId);
}

const quoted = (summary: string) => /“[^”]+”|"[^"]+"/.test(summary);

function autoUsedLastHour(ctx: Ctx, orgId: string, employeeId: string): number {
  const row = ctx.db.sql.prepare("SELECT COUNT(*) AS n FROM approvals WHERE org_id = ? AND employee_id = ? AND decided_by = ? AND decided_at >= ?")
    .get(orgId, employeeId, POLICY_DECIDER, ctx.clock.now() - HOUR) as { n: number };
  return Number(row.n);
}

/** Whether the owner's setting answers this request at once, and if not, why a person still decides. */
export function autoDecision(ctx: Ctx, orgId: string, employeeId: string, action: string, summary: string): { auto: true; rule: AutoRule } | { auto: false; reason: string } {
  const setting = getAutonomy(ctx, orgId, employeeId);
  if (setting.mode !== "auto") return { auto: false, reason: "approval mode" };
  if (NEVER_AUTO.includes(action) || !AUTO_ELIGIBLE.includes(action)) return { auto: false, reason: `${action} always needs a person` };
  const text = summary.toLowerCase();
  const rule = setting.allow.find((candidate) => candidate.action === action && (!candidate.app || text.includes(candidate.app)));
  if (!rule) return { auto: false, reason: `${action} here is not in the auto allowlist` };
  if (!quoted(summary)) return { auto: false, reason: "the summary does not quote the exact text" };
  if (autoUsedLastHour(ctx, orgId, employeeId) >= Math.min(setting.maxPerHour, HARD_MAX_PER_HOUR)) return { auto: false, reason: `auto limit reached (${setting.maxPerHour} per hour)` };
  return { auto: true, rule };
}

/** Approves a pending approval by the owner's auto-mode setting (not a person) and audits it as such. */
export function approveByPolicy(ctx: Ctx, orgId: string, approvalId: string, rule: AutoRule): ApprovalView {
  return ctx.db.tx(() => {
    const approval = getApproval(ctx, orgId, approvalId);
    if (approval.status !== "pending") throw new WorkforceError("conflict", `approval is already ${approval.status}`);
    const setting = getAutonomy(ctx, orgId, approval.employeeId ?? "");
    const now = ctx.clock.now();
    ctx.db.sql.prepare("UPDATE approvals SET status = 'approved', decided_at = ?, decided_by = ?, reason = ? WHERE id = ?")
      .run(now, POLICY_DECIDER, `chế độ tự động do chủ sở hữu bật (${setting.updatedBy ?? "?"}, ${new Date(setting.updatedAt ?? now).toISOString()})`, approvalId);
    audit(ctx, orgId, { kind: "system", id: "policy:auto" }, "approval.auto_approve", approvalId,
      { approvedBy: POLICY_DECIDER, rule, settingBy: setting.updatedBy, settingAt: setting.updatedAt, at: now });
    return getApproval(ctx, orgId, approvalId);
  });
}

/** Pending requests of this employee the setting now covers (used when the owner turns auto mode on). */
export function pendingCoveredByPolicy(ctx: Ctx, orgId: string, employeeId: string): Array<{ approval: ApprovalView; rule: AutoRule }> {
  const out: Array<{ approval: ApprovalView; rule: AutoRule }> = [];
  for (const approval of listApprovals(ctx, orgId, "pending").filter((candidate) => candidate.employeeId === employeeId).reverse()) {
    const decision = autoDecision(ctx, orgId, employeeId, approval.action, approval.summary);
    if (decision.auto) out.push({ approval, rule: decision.rule });
  }
  return out;
}

// Learning engine (basics): the employee gets better from what people tell it and from how its workflows do, and every
// change it suggests still goes through a person. It never promotes, retires or edits a workflow by itself.
//  1. Corrections: a person declining an approval with a reason becomes a procedural lesson in the employee's memory,
//     recalled next time (recall_memory), with the approval as its source.
//  2. Workflow suggestions: versions that earned production (enough verified runs at a high success rate) are proposed
//     for promotion; production versions that started failing are proposed for review or rollback.
import type { Actor, Ctx } from "./core.ts";
import { recall, remember, type MemoryRecord } from "./memory.ts";
import { MIN_WORKFLOW_RUNS, MIN_WORKFLOW_SUCCESS } from "./router.ts";
import { getVersion, listWorkflows, workflowStats } from "./workflow/registry.ts";

export interface Correction { employeeId: string; approvalId: string; action: string; status: "approved" | "rejected" | string; note?: string | null; summary?: string }

/** A declined approval with a person's reason becomes a lesson; approvals and declines without a reason teach nothing. */
export function learnFromCorrection(ctx: Ctx, orgId: string, decidedBy: Actor, correction: Correction): MemoryRecord | null {
  const note = correction.note?.trim();
  if (correction.status !== "rejected" || !note) return null;
  return remember(ctx, orgId, decidedBy, {
    kind: "procedural", scope: "employee", ownerId: correction.employeeId, key: `lesson:${correction.action}`,
    content: `Người duyệt đã từ chối ${correction.action}${correction.summary ? ` (“${correction.summary.slice(0, 200)}”)` : ""}. Lý do: ${note.slice(0, 500)}. Lần sau làm theo lý do này trước khi xin duyệt lại.`,
    source: `approval:${correction.approvalId}`, confidence: 0.9,
  });
}

/** The lessons an employee learned, newest first, for its next similar step. */
export function lessonsFor(ctx: Ctx, orgId: string, employeeId: string, action?: string): MemoryRecord[] {
  return recall(ctx, orgId, { employeeId, text: `lesson ${action ?? ""}`.trim(), kinds: ["procedural"], limit: 20 })
    .map((hit) => hit.memory)
    .filter((memory) => memory.scope === "employee" && memory.key.startsWith("lesson:") && (!action || memory.key === `lesson:${action}`));
}

export const REVIEW_BELOW = 0.7;
export const REVIEW_MIN_RUNS = 5;

export interface LearningSuggestion { workflowId: string; version: number; kind: "promote" | "review"; why: string; runs: number; successRate: number }

/** What a person might do next with the workflows: never applied here. */
export function workflowSuggestions(ctx: Ctx, orgId: string): LearningSuggestion[] {
  const out: LearningSuggestion[] = [];
  for (const workflow of listWorkflows(ctx, orgId)) {
    const versions = ctx.db.sql.prepare("SELECT version FROM workflow_versions WHERE org_id = ? AND workflow_id = ? ORDER BY version").all(orgId, workflow.id) as Array<{ version: number }>;
    for (const { version } of versions) {
      const stats = workflowStats(ctx, orgId, workflow.id, version);
      const status = getVersion(ctx, orgId, workflow.id, version).status;
      const pct = `${Math.round(stats.successRate * 100)}%`;
      if (workflow.productionVersion === version) {
        if (stats.runs >= REVIEW_MIN_RUNS && stats.successRate < REVIEW_BELOW) out.push({ workflowId: workflow.id, version, kind: "review", why: `production v${version} succeeds ${pct} of ${stats.runs} runs: review it or roll back`, ...stats });
      } else if (status === "approved" && stats.runs >= MIN_WORKFLOW_RUNS && stats.successRate >= MIN_WORKFLOW_SUCCESS) {
        out.push({ workflowId: workflow.id, version, kind: "promote", why: `v${version} is approved and succeeded ${pct} of ${stats.runs} runs: a person may promote it`, ...stats });
      }
    }
  }
  return out;
}

import { describe, expect, it } from "vitest";
import { requestApproval, decideApproval } from "./approvals.ts";
import { learnFromCorrection, lessonsFor, workflowSuggestions } from "./learning.ts";
import { testCtx, seedOrg } from "./testing/fixtures.ts";
import { approveVersion, createWorkflow, promote, recordTest } from "./workflow/registry.ts";
import type { WorkflowDefinition } from "./workflow/types.ts";

const definition: WorkflowDefinition = {
  name: "Xem phòng", intent: "hotel.rooms", apps: ["Mẫu PMS"], params: [],
  steps: [{ kind: "action", id: "a", tool: "click", target: { app: { name: "Mẫu PMS" }, window: { title: "Sơ đồ phòng" }, element: { role: "AXButton", label: "Tìm", path: [] } } }],
  outputs: [],
} as WorkflowDefinition;

function runs(ctx: ReturnType<typeof testCtx>, orgId: string, workflowId: string, version: number, statuses: string[]) {
  statuses.forEach((status, index) => ctx.db.sql.prepare("INSERT INTO workflow_executions (id, org_id, workflow_id, version, run_key, status, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)")
    .run(`x-${workflowId}-${version}-${index}`, orgId, workflowId, version, `k-${workflowId}-${index}`, status));
}

describe("learning engine basics", () => {
  it("a decline with a reason becomes the employee's lesson; approvals and reasonless declines teach nothing", () => {
    const ctx = testCtx();
    const { org, ownerActor, employee } = seedOrg(ctx);
    const lan = employee();
    const other = employee({ name: "Minh" });
    expect(learnFromCorrection(ctx, org.id, ownerActor, { employeeId: lan.id, approvalId: "a0", action: "post_comment", status: "approved", note: "ok" })).toBeNull();
    expect(learnFromCorrection(ctx, org.id, ownerActor, { employeeId: lan.id, approvalId: "a1", action: "post_comment", status: "rejected", note: "  " })).toBeNull();
    const lesson = learnFromCorrection(ctx, org.id, ownerActor, { employeeId: lan.id, approvalId: "a2", action: "post_comment", status: "rejected", note: "Bình luận quá dài, viết dưới 20 chữ và không gắn link", summary: "Bài của Hoa" });
    expect(lesson).toMatchObject({ kind: "procedural", scope: "employee", ownerId: lan.id, key: "lesson:post_comment", source: "approval:a2" });
    expect(lessonsFor(ctx, org.id, lan.id, "post_comment")[0]!.content).toContain("viết dưới 20 chữ");
    expect(lessonsFor(ctx, org.id, other.id, "post_comment")).toEqual([]);
  });

  it("suggests promoting an approved version that earned it and reviewing a failing production version; applies neither", () => {
    const ctx = testCtx();
    const { org, ownerActor, user } = seedOrg(ctx);
    const manager = user("manager");
    const wf = createWorkflow(ctx, org.id, ownerActor, definition, "authored");
    recordTest(ctx, org.id, wf.id, 1, { passed: true, detail: "sandbox" });
    approveVersion(ctx, org.id, manager, wf.id, 1);
    promote(ctx, org.id, ownerActor, wf.id, 1);
    runs(ctx, org.id, wf.id, 1, ["completed", "failed", "failed", "failed", "completed"]);
    const other = createWorkflow(ctx, org.id, ownerActor, { ...definition, intent: "hotel.price" }, "authored");
    recordTest(ctx, org.id, other.id, 1, { passed: true, detail: "sandbox" });
    approveVersion(ctx, org.id, manager, other.id, 1);
    runs(ctx, org.id, other.id, 1, ["completed", "completed", "completed"]);
    const suggestions = workflowSuggestions(ctx, org.id);
    expect(suggestions).toEqual(expect.arrayContaining([
      expect.objectContaining({ workflowId: wf.id, kind: "review", runs: 5 }),
      expect.objectContaining({ workflowId: other.id, kind: "promote", runs: 3, successRate: 1 }),
    ]));
    expect(ctx.db.sql.prepare("SELECT production_version FROM workflows WHERE id = ?").get(other.id)).toEqual({ production_version: null });
  });

  it("a declined approval through the approvals module carries its reason for the lesson", () => {
    const ctx = testCtx();
    const { org, ownerActor, employee } = seedOrg(ctx);
    const lan = employee();
    const approval = requestApproval(ctx, org.id, { employeeId: lan.id, action: "post_comment", summary: "\"Chúc mừng!\"", requiredRole: "manager" }, { kind: "employee", id: lan.id });
    const decided = decideApproval(ctx, org.id, approval.id, ownerActor, false, "Sai bài");
    expect(learnFromCorrection(ctx, org.id, ownerActor, { employeeId: lan.id, approvalId: decided.id, action: decided.action, status: decided.status, note: decided.reason })?.content).toContain("Sai bài");
  });
});

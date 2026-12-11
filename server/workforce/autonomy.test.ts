import { describe, expect, it } from "vitest";
import { callWorkforceTool } from "./agent-tools.ts";
import { getApproval, requestApproval } from "./approvals.ts";
import { auditTrail } from "./audit.ts";
import { approveByPolicy, autoDecision, getAutonomy, HARD_MAX_PER_HOUR, pendingCoveredByPolicy, POLICY_DECIDER, setAutonomy } from "./autonomy.ts";
import { setEmployeeState } from "./employees.ts";
import { getTask } from "./tasks.ts";
import { seedOrg, testCtx } from "./testing/fixtures.ts";

const FB = "Nơi đăng: tác giả Trang Mẫu — https://www.facebook.com/mau/posts/1. Nội dung nguyên văn: “Chúc mừng khai trương!”";

function setup() {
  const ctx = testCtx();
  const seeded = seedOrg(ctx);
  const lan = seeded.employee();
  setEmployeeState(ctx, seeded.org.id, lan.id, "Starting", seeded.ownerActor, null);
  setEmployeeState(ctx, seeded.org.id, lan.id, "Idle", seeded.ownerActor, null);
  return { ctx, ...seeded, lan };
}

describe("auto mode (owner setting)", () => {
  it("is off by default and only the owner/admin can turn it on, never for money, data or permission actions", () => {
    const { ctx, org, ownerActor, user, lan } = setup();
    expect(getAutonomy(ctx, org.id, lan.id).mode).toBe("approval");
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", FB)).toEqual({ auto: false, reason: "approval mode" });
    expect(() => setAutonomy(ctx, org.id, { kind: "employee", id: lan.id }, lan.id, { mode: "auto", allow: ["post_comment"] })).toThrow(/AI employee/);
    expect(() => setAutonomy(ctx, org.id, user("manager"), lan.id, { mode: "auto", allow: ["post_comment"] })).toThrow(/admin/);
    for (const action of ["refund", "payment", "data_delete", "bulk_message", "mass_action"]) expect(() => setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: [action] })).toThrow(/never be automatic/);
    expect(() => setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: [] })).toThrow(/at least one/);
    expect(() => setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: ["post_comment"], maxPerHour: HARD_MAX_PER_HOUR + 1 })).toThrow(/maxPerHour/);
    const on = setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: [{ action: "post_comment", app: "Facebook" }], maxPerHour: 2 });
    expect(on).toMatchObject({ mode: "auto", allow: [{ action: "post_comment", app: "facebook" }], maxPerHour: 2 });
    expect(auditTrail(ctx, org.id).some((row) => row.action === "autonomy.set" && row.target === lan.id)).toBe(true);
  });

  it("covers only the allowlisted action on the allowlisted app, with the exact text quoted, up to the hourly cap", () => {
    const { ctx, org, ownerActor, lan } = setup();
    setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: [{ action: "post_comment", app: "facebook" }], maxPerHour: 2 });
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", FB).auto).toBe(true);
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", "Trên https://x.com/a: “hi”").auto).toBe(false);
    expect(autoDecision(ctx, org.id, lan.id, "send_message", FB).auto).toBe(false);
    expect(autoDecision(ctx, org.id, lan.id, "refund", FB).auto).toBe(false);
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", "facebook.com/mau/posts/1, bình luận chúc mừng")).toEqual({ auto: false, reason: "the summary does not quote the exact text" });
    for (let i = 0; i < 2; i++) {
      const approval = requestApproval(ctx, org.id, { employeeId: lan.id, action: "post_comment", summary: FB, requiredRole: "manager" }, { kind: "employee", id: lan.id });
      const approved = approveByPolicy(ctx, org.id, approval.id, { action: "post_comment", app: "facebook" });
      expect(approved).toMatchObject({ status: "approved", decidedBy: POLICY_DECIDER });
    }
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", FB)).toEqual({ auto: false, reason: "auto limit reached (2 per hour)" });
    ctx.clock.advance(61 * 60 * 1000);
    expect(autoDecision(ctx, org.id, lan.id, "post_comment", FB).auto).toBe(true);
    const audits = auditTrail(ctx, org.id).filter((row) => row.action === "approval.auto_approve");
    expect(audits).toHaveLength(2);
    expect(audits[0]!.actor).toContain("policy:auto");
    expect(audits[0]!.detail).toMatchObject({ approvedBy: POLICY_DECIDER });
  });

  it("request_approval in auto mode comes back approved and the task keeps running; the exact text still has to match", async () => {
    const { ctx, org, ownerActor, lan } = setup();
    const call = (name: string, input: unknown, deps = {}) => callWorkforceTool(ctx, org.id, lan.id, name, input, deps) as Promise<Record<string, unknown>>;
    const made = await call("create_task", { title: "Bình luận Facebook" });
    const taskId = String(made.taskId);
    // Approval mode: it waits for a person.
    const waiting = await call("request_approval", { taskId, action: "post_comment", summary: FB });
    expect(waiting.status).toBe("pending");
    expect(getTask(ctx, org.id, taskId).state).toBe("WAITING_APPROVAL");
    // The owner turns auto mode on: the pending one is covered (the bridge answers it), a new one is answered at once.
    setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "auto", allow: [{ action: "post_comment", app: "facebook" }] });
    expect(pendingCoveredByPolicy(ctx, org.id, lan.id).map((item) => item.approval.id)).toEqual([waiting.approvalId]);
    const second = await callWorkforceTool(ctx, org.id, lan.id, "create_task", { title: "Bình luận thứ hai" }) as { taskId: string };
    const noted: string[] = [];
    const auto = await call("request_approval", { taskId: second.taskId, action: "post_comment", summary: FB }, { onAutoApproved: (approval: { id: string }) => noted.push(approval.id) });
    expect(auto).toMatchObject({ status: "approved", decidedBy: POLICY_DECIDER });
    expect(noted).toEqual([auto.approvalId]);
    expect(getTask(ctx, org.id, second.taskId).state).toBe("RUNNING");
    await expect(call("record_external_action", { taskId: second.taskId, approvalId: auto.approvalId, text: "Một câu khác", where: "facebook.com/mau/posts/1" })).rejects.toThrow(/not the text that was approved/);
    await call("record_external_action", { taskId: second.taskId, approvalId: auto.approvalId, text: "Chúc mừng khai trương!", where: "facebook.com/mau/posts/1" });
    await expect(call("record_external_action", { taskId: second.taskId, approvalId: auto.approvalId, text: "Chúc mừng khai trương!", where: "facebook.com/mau/posts/1" })).rejects.toThrow(/already used once/);
    const done = await call("complete_task", { taskId: second.taskId, summary: "Đã bình luận" });
    expect((done.task as { state: string }).state).toBe("COMPLETED");
    // Turning it off: back to a person for every request.
    setAutonomy(ctx, org.id, ownerActor, lan.id, { mode: "approval", allow: [] });
    const third = await callWorkforceTool(ctx, org.id, lan.id, "create_task", { title: "Bình luận thứ ba" }) as { taskId: string };
    expect((await call("request_approval", { taskId: third.taskId, action: "post_comment", summary: FB })).status).toBe("pending");
    expect(getApproval(ctx, org.id, String(waiting.approvalId)).status).toBe("pending");
  });
});

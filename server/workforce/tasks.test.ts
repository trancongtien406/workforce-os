import { describe, expect, it } from "vitest";
import { TASK_STATES, TERMINAL_TASK_STATES, EMPLOYEE_STATES } from "../../shared/workforce/types.ts";
import { requestApproval, decideApproval } from "./approvals.ts";
import { EMPLOYEE_TRANSITIONS, canEmployeeTransition } from "./employee-machine.ts";
import { setEmployeeState } from "./employees.ts";
import { canTransition, checkTransition, STATE_POLICIES, TASK_TRANSITIONS, timeoutTarget } from "./task-machine.ts";
import { addEvidence, createTask, getTask, recordCheckpoint, recoverTasks, sweepTimeouts, taskEvents, transitionTask } from "./tasks.ts";
import { seedOrg, testCtx } from "./testing/fixtures.ts";

const facts = { evidenceCount: 0, openDependencies: 0, attempts: 0, maxAttempts: 3 };
const sys = { kind: "system", id: "test" } as const;

describe("task state machine", () => {
  it("gives every non-terminal state cancel, escalate, a timeout and a valid recovery", () => {
    for (const state of TASK_STATES) {
      if (TERMINAL_TASK_STATES.includes(state)) { expect(TASK_TRANSITIONS[state]).toEqual([]); continue; }
      expect(canTransition(state, "CANCELLED"), state).toBe(true);
      expect(canTransition(state, "ESCALATED"), state).toBe(true);
      const policy = STATE_POLICIES[state as keyof typeof STATE_POLICIES];
      expect(policy.timeoutMs).toBeGreaterThan(0);
      expect(policy.recovery === state || canTransition(state, policy.recovery), state).toBe(true);
      expect(canTransition(state, policy.onTimeout), state).toBe(true);
    }
  });
  it("refuses completion without evidence and transitions out of terminal states", () => {
    expect(checkTransition("VALIDATING", "COMPLETED", facts)).toMatchObject({ ok: false });
    // A refused move says where the task can go, so an agent can correct itself.
    const refused = checkTransition("QUEUED", "WAITING_EXTERNAL", facts);
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { reason: string }).reason).toContain("QUEUED -> WAITING_EXTERNAL is not a valid transition");
    expect((refused as { reason: string }).reason).toContain(TASK_TRANSITIONS.QUEUED.join(", "));
    expect(checkTransition("VALIDATING", "COMPLETED", { ...facts, evidenceCount: 1 })).toEqual({ ok: true });
    expect(checkTransition("COMPLETED", "RUNNING", facts)).toMatchObject({ ok: false });
    expect(checkTransition("RUNNING", "RECEIVED", facts)).toMatchObject({ ok: false });
  });
  it("guards approval waits and retries", () => {
    expect(checkTransition("WAITING_APPROVAL", "RUNNING", { ...facts, approval: "rejected" })).toMatchObject({ ok: false });
    expect(checkTransition("WAITING_APPROVAL", "RUNNING", { ...facts, approval: "approved" })).toEqual({ ok: true });
    expect(checkTransition("PLANNING", "WAITING_APPROVAL", facts)).toMatchObject({ ok: false });
    expect(timeoutTarget("RETRYING", 3, 3)).toBe("FAILED");
    expect(timeoutTarget("RETRYING", 1, 3)).toBe("RUNNING");
  });
});

describe("employee state machine", () => {
  it("lets every working state be paused or taken over by a person", () => {
    for (const state of EMPLOYEE_STATES) {
      if (state === "Offline" || state === "Paused" || state === "HumanControlled" || state === "Error") continue;
      expect(canEmployeeTransition(state, "Paused"), state).toBe(true);
      if (state !== "Starting") expect(canEmployeeTransition(state, "HumanControlled"), state).toBe(true);
    }
    expect(Object.keys(EMPLOYEE_TRANSITIONS)).toHaveLength(12);
    expect(canEmployeeTransition("Offline", "Working")).toBe(false);
  });
  it("persists valid transitions and refuses invalid ones", () => {
    const ctx = testCtx();
    const { org, employee } = seedOrg(ctx);
    const lan = employee();
    expect(() => setEmployeeState(ctx, org.id, lan.id, "Working", sys)).toThrow(/cannot go/);
    setEmployeeState(ctx, org.id, lan.id, "Starting", sys);
    expect(setEmployeeState(ctx, org.id, lan.id, "Idle", sys).state).toBe("Idle");
  });
});

describe("task service", () => {
  it("dedupes by idempotency key per organization", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const first = createTask(ctx, org.id, ownerActor, { title: "Trả lời khách", idempotencyKey: "msg-1" });
    const again = createTask(ctx, org.id, ownerActor, { title: "Trả lời khách", idempotencyKey: "msg-1" });
    expect(again.duplicate).toBe(true);
    expect(again.task.id).toBe(first.task.id);
    const other = seedOrg(ctx, "Spa");
    expect(createTask(ctx, other.org.id, other.ownerActor, { title: "x", idempotencyKey: "msg-1" }).duplicate).toBe(false);
    expect(() => getTask(ctx, other.org.id, first.task.id)).toThrow(/not found/);
  });
  it("runs the happy path with an event per transition and needs evidence to complete", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const { task } = createTask(ctx, org.id, ownerActor, { title: "Kiểm tra phòng trống" });
    for (const to of ["QUEUED", "PLANNING", "RUNNING", "VALIDATING"] as const) transitionTask(ctx, org.id, task.id, to, sys, to);
    expect(() => transitionTask(ctx, org.id, task.id, "COMPLETED", sys, "done")).toThrow(/evidence/);
    expect(() => addEvidence(ctx, org.id, task.id, { kind: "model_claim" as "output", summary: "I did it" })).toThrow(/claim/);
    addEvidence(ctx, org.id, task.id, { kind: "app_state", summary: "Phòng 101 trống" });
    expect(transitionTask(ctx, org.id, task.id, "COMPLETED", sys, "verified").state).toBe("COMPLETED");
    expect(taskEvents(ctx, org.id, task.id).map((e) => e.to)).toEqual(["RECEIVED", "QUEUED", "PLANNING", "RUNNING", "VALIDATING", "COMPLETED"]);
  });
  it("blocks on dependencies and unblocks when they complete", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const dep = createTask(ctx, org.id, ownerActor, { title: "Xuất báo cáo" }).task;
    const main = createTask(ctx, org.id, ownerActor, { title: "Gửi báo cáo", dependsOn: [dep.id] }).task;
    transitionTask(ctx, org.id, main.id, "QUEUED", sys, "q");
    expect(() => transitionTask(ctx, org.id, main.id, "PLANNING", sys, "p")).toThrow(/dependencies/);
    transitionTask(ctx, org.id, main.id, "BLOCKED", sys, "waiting on export");
    for (const to of ["QUEUED", "RUNNING", "VALIDATING"] as const) transitionTask(ctx, org.id, dep.id, to, sys, to);
    addEvidence(ctx, org.id, dep.id, { kind: "output", summary: "file.xlsx" });
    transitionTask(ctx, org.id, dep.id, "COMPLETED", sys, "ok");
    expect(getTask(ctx, org.id, main.id).state).toBe("QUEUED");
  });
  it("cancels children with their parent", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const parent = createTask(ctx, org.id, ownerActor, { title: "Đặt phòng" }).task;
    const child = createTask(ctx, org.id, ownerActor, { title: "Gửi thông tin cọc", parentId: parent.id }).task;
    transitionTask(ctx, org.id, parent.id, "CANCELLED", ownerActor, "khách hủy");
    expect(getTask(ctx, org.id, child.id).state).toBe("CANCELLED");
  });
  it("fails a task whose approval is rejected and never lets it run", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const { task } = createTask(ctx, org.id, ownerActor, { title: "Hoàn tiền" });
    transitionTask(ctx, org.id, task.id, "PLANNING", sys, "p");
    const approval = requestApproval(ctx, org.id, { taskId: task.id, action: "refund", summary: "Hoàn 500.000đ", requiredRole: "manager" }, sys);
    transitionTask(ctx, org.id, task.id, "WAITING_APPROVAL", sys, "needs approval");
    decideApproval(ctx, org.id, approval.id, ownerActor, false, "không đúng chính sách");
    expect(() => transitionTask(ctx, org.id, task.id, "RUNNING", sys, "go")).toThrow(/not granted/);
    expect(transitionTask(ctx, org.id, task.id, "FAILED", sys, "rejected").state).toBe("FAILED");
  });
  it("sweeps timeouts, escalates SLA breaches and recovers after a restart", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const running = createTask(ctx, org.id, ownerActor, { title: "A" }).task;
    for (const to of ["QUEUED", "RUNNING"] as const) transitionTask(ctx, org.id, running.id, to, sys, to);
    recordCheckpoint(ctx, org.id, running.id, { step: 3 });
    const sla = createTask(ctx, org.id, ownerActor, { title: "B", slaMs: 60_000 }).task;
    transitionTask(ctx, org.id, sla.id, "QUEUED", sys, "q");
    ctx.clock.advance(61_000);
    sweepTimeouts(ctx, org.id);
    expect(getTask(ctx, org.id, sla.id).state).toBe("ESCALATED");
    expect(getTask(ctx, org.id, running.id).state).toBe("RUNNING");
    expect(recoverTasks(ctx, org.id).map((t) => t.id)).toContain(running.id);
    const recovered = getTask(ctx, org.id, running.id);
    expect(recovered.state).toBe("RETRYING");
    expect(recovered.checkpoint).toEqual({ step: 3 });
  });
  it("refuses a stale concurrent write", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const { task } = createTask(ctx, org.id, ownerActor, { title: "x" });
    transitionTask(ctx, org.id, task.id, "QUEUED", sys, "q");
    expect(() => transitionTask(ctx, org.id, task.id, "QUEUED", sys, "again")).toThrow(/not a valid/);
  });
});

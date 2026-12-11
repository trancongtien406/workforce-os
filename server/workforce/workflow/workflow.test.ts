import { describe, expect, it } from "vitest";
import { decideApproval, listApprovals } from "../approvals.ts";
import { addCredentialRef, credentialFor } from "../credentials.ts";
import { setEmployeeState } from "../employees.ts";
import { evaluate } from "../governance.ts";
import { ComputerSessionManager } from "../sessions.ts";
import { createTask, getTask } from "../tasks.ts";
import { seedOrg, testCtx } from "../testing/fixtures.ts";
import { compileRecording, fromSavedStepsRecipe } from "./compiler.ts";
import { CuaComputerDriver } from "./driver.ts";
import { WorkflowExecutor, type ExecutorDeps } from "./executor.ts";
import { compileProgram, validateDefinition } from "./program.ts";
import { BehaviorRecorder, CREDENTIAL_PLACEHOLDER } from "./recorder.ts";
import { approveVersion, createWorkflow, getVersion, listWorkflows, promote, recordTest, rollback, workflowStats } from "./registry.ts";
import { sandboxPms } from "./sandbox-desktop.ts";
import type { SemanticTarget, Step, WorkflowDefinition } from "./types.ts";

const APP = { bundleId: "vn.sandbox.pms", name: "Mẫu PMS" };
const WIN = { title: "Sơ đồ phòng" };
const field = (label: string): SemanticTarget => ({ app: APP, window: WIN, element: { role: "AXTextField", label, path: ["AXGroup:Tìm phòng"] } });
const button = (label: string, inForm = false): SemanticTarget => ({ app: APP, window: WIN, element: { role: "AXButton", label, path: inForm ? ["AXGroup:Tìm phòng"] : [] } });
const text = (label: string): SemanticTarget => ({ app: APP, window: WIN, element: { role: "AXStaticText", label, path: [] } });

function bookingWorkflow(extra: { book?: Partial<Extract<Step, { kind: "action" }>>; after?: Step[]; before?: Step[] } = {}): WorkflowDefinition {
  return {
    name: "Kiểm tra và đặt phòng", intent: "hotel.book_room", apps: ["Mẫu PMS"],
    params: [{ name: "date", type: "string", required: true, pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { name: "guests", type: "string", required: true }, { name: "run_key", type: "string", required: true }],
    steps: [
      ...(extra.before ?? []),
      { kind: "action", id: "date", tool: "set_value", target: field("Ngày đến"), args: { value: "{{date}}" }, retry: { max: 1, backoffMs: 0 } },
      { kind: "action", id: "guests", tool: "set_value", target: field("Số khách"), args: { value: "{{guests}}" } },
      { kind: "action", id: "search", tool: "click", target: button("Tìm", true), retry: { max: 2, backoffMs: 0 } },
      { kind: "read", id: "rooms", target: text("Phòng trống"), into: "rooms" },
      { kind: "checkpoint", id: "found" },
      { kind: "action", id: "book", tool: "click", target: button("Đặt phòng"), sideEffect: true, ...extra.book },
      ...(extra.after ?? []),
    ],
    outputs: [{ name: "rooms", pattern: "\\d{3}" }],
  };
}

function setup(definition = bookingWorkflow(), depsExtra: Partial<ExecutorDeps> = {}) {
  const ctx = testCtx();
  const seed = seedOrg(ctx);
  const emp = seed.employee({ scope: { allowedApps: ["Mẫu PMS"] } });
  setEmployeeState(ctx, seed.org.id, emp.id, "Starting", { kind: "system", id: "t" });
  setEmployeeState(ctx, seed.org.id, emp.id, "Idle", { kind: "system", id: "t" });
  const desk = sandboxPms();
  const sessions = new ComputerSessionManager(ctx, seed.org.id);
  const deps: ExecutorDeps = { ctx, orgId: seed.org.id, sessions, driver: () => new CuaComputerDriver(desk, { now: () => ctx.clock.now(), sleep: async (ms) => ctx.clock.advance(ms) }), sleep: async (ms) => ctx.clock.advance(ms), ...depsExtra };
  const executor = new WorkflowExecutor(deps);
  const wf = createWorkflow(ctx, seed.org.id, seed.ownerActor, definition, "authored");
  const start = (runKey = "run-1", params: Record<string, unknown> = { date: "2026-12-20", guests: "2" }) =>
    executor.start({ workflowId: wf.id, version: 1, params, runKey, employeeId: emp.id, computerId: "mac-1" });
  return { ctx, ...seed, emp, desk, sessions, executor, deps, wf, start };
}

describe("workflow definitions", () => {
  it("refuses coordinates, secrets and undeclared parameters", () => {
    const base = bookingWorkflow();
    const coords = { ...base, steps: [{ kind: "action", id: "a", tool: "click", target: button("Tìm"), args: { x: 10, y: 20 } }] };
    expect(validateDefinition(coords).ok).toBe(false);
    const secret = { ...base, steps: [{ kind: "action", id: "a", tool: "set_value", target: field("Mật khẩu"), args: { value: "password: hunter2" } }] };
    expect(validateDefinition(secret)).toMatchObject({ ok: false });
    const undeclared = { ...base, steps: [{ kind: "action", id: "a", tool: "set_value", target: field("Ngày đến"), args: { value: "{{nope}}" } }] };
    expect(validateDefinition(undeclared)).toMatchObject({ ok: false, errors: [expect.stringContaining("nope")] });
    expect(validateDefinition(base).ok).toBe(true);
  });
  it("lowers branches and loops to jumps", () => {
    const def: WorkflowDefinition = { ...bookingWorkflow(), params: [{ name: "dates", type: "string[]", required: true }], outputs: [], steps: [
      { kind: "loop", id: "each", over: "dates", as: "d", maxIterations: 5, body: [{ kind: "action", id: "set", tool: "set_value", target: field("Ngày đến"), args: { value: "{{d}}" } }] },
      { kind: "branch", id: "b", if: { kind: "var_equals", name: "d", value: "x" }, whenTrue: [{ kind: "checkpoint", id: "t" }], whenFalse: [{ kind: "checkpoint", id: "f" }] },
    ] };
    expect(compileProgram(def).ops.map((op) => op.op)).toEqual(["loop_next", "action", "jump", "jump_unless", "checkpoint", "jump", "checkpoint"]);
  });
});

describe("recorder and compiler", () => {
  it("redacts secure fields, drops coordinates and parameterizes example inputs", () => {
    const recorder = new BehaviorRecorder();
    recorder.record({ tool: "set_value", app: APP, window: { title: "Đăng nhập" }, element: { role: "AXSecureTextField", label: "Mật khẩu", path: [] }, args: { value: "Hotel@2026", element_token: "t1" } });
    recorder.record({ tool: "click", app: APP, args: { x: 100, y: 200 } });
    recorder.record({ tool: "set_value", app: APP, window: WIN, element: field("Ngày đến").element!, args: { value: "2026-12" } });
    recorder.record({ tool: "set_value", app: APP, window: WIN, element: field("Ngày đến").element!, args: { value: "2026-12-20" } });
    recorder.record({ tool: "click", app: APP, window: WIN, element: button("Đặt phòng").element!, args: {}, after: [text("Trạng thái").element!] });
    const events = recorder.recording();
    expect(events[0]!.args).toEqual({ value: CREDENTIAL_PLACEHOLDER });
    expect(JSON.stringify(events)).not.toContain("Hotel@2026");
    const report = compileRecording({ name: "Đặt phòng", intent: "hotel.book", recording: events, exampleInputs: { date: "2026-12-20" }, reads: [{ into: "status", target: text("Trạng thái") }] });
    expect(report.dropped).toEqual([expect.stringContaining("coordinates")]);
    if (!report.result.ok) throw new Error(report.result.errors.join());
    const steps = report.result.definition.steps;
    expect(steps.filter((s) => s.kind === "action" && s.tool === "set_value")).toHaveLength(2);
    expect(steps.find((s) => s.kind === "action" && s.target.element?.label === "Ngày đến")).toMatchObject({ args: { value: "{{date}}" } });
    expect(steps.find((s) => s.kind === "action" && s.target.element?.label === "Mật khẩu")).toMatchObject({ args: { value: "{{credential_1}}" } });
    expect(steps.find((s) => s.kind === "action" && s.target.element?.label === "Đặt phòng")).toMatchObject({ sideEffect: true, post: [expect.objectContaining({ kind: "element_exists" })] });
    expect(report.params).toEqual(expect.arrayContaining(["date", "credential_1", "run_key"]));
  });
  it("lifts an upstream Saved Steps recipe", () => {
    const result = fromSavedStepsRecipe({ id: "r", key: "k", request: "Lưu tài liệu", createdAt: 0, lastUsedAt: 0, steps: [{ tool: "click", args: {}, app: { name: "TextEdit" }, window: { title: "Untitled" }, element: { role: "AXButton", label: "Save", path: [] } }] }, "doc.save");
    expect(result.ok).toBe(true);
  });
});

describe("workflow registry", () => {
  it("needs a passing test and a person's approval before production; rolls back", () => {
    const { ctx, org, ownerActor, wf, emp, user } = setup();
    expect(() => approveVersion(ctx, org.id, ownerActor, wf.id, 1)).toThrow(/tested/);
    recordTest(ctx, org.id, wf.id, 1, { passed: true, detail: "sandbox" });
    expect(() => approveVersion(ctx, org.id, { kind: "employee", id: emp.id }, wf.id, 1)).toThrow(/AI employee/);
    expect(() => approveVersion(ctx, org.id, user("operator"), wf.id, 1)).toThrow(/manager/);
    expect(() => promote(ctx, org.id, ownerActor, wf.id, 1)).toThrow(/approved/);
    approveVersion(ctx, org.id, user("manager"), wf.id, 1);
    expect(promote(ctx, org.id, ownerActor, wf.id, 1).productionVersion).toBe(1);
    const v2 = createWorkflow(ctx, org.id, ownerActor, bookingWorkflow(), "recorded");
    expect(listWorkflows(ctx, org.id)).toHaveLength(2);
    expect(getVersion(ctx, org.id, v2.id, 1).status).toBe("draft");
    ctx.db.sql.prepare("UPDATE workflow_versions SET definition = replace(definition, 'Đặt phòng', 'Xóa phòng') WHERE workflow_id = ?").run(v2.id);
    expect(() => getVersion(ctx, org.id, v2.id, 1)).toThrow(/integrity/);
    expect(rollback(ctx, org.id, ownerActor, wf.id, 1).productionVersion).toBe(1);
  });
});

describe("workflow executor on the sandbox desktop (upstream CUA resolver)", () => {
  it("runs a booking with zero LLM calls, verified output and evidence", async () => {
    const { ctx, org, ownerActor, desk, start, emp } = setup();
    const { task } = createTask(ctx, org.id, ownerActor, { title: "Đặt phòng", employeeId: emp.id });
    void task;
    const run = await start();
    expect(run.error).toBeNull();
    expect(run.status).toBe("completed");
    expect(run.checkpoint.vars.rooms).toBe("101, 203");
    expect(desk.bookings).toEqual(["2026-12-20/2"]);
    expect(run.llmCalls).toBe(0);
    expect(run.evidence.map((e) => e.stepId)).toEqual(["date", "guests", "search", "rooms", "found", "book"]);
    expect(desk.calls.some((c) => "x" in c.args)).toBe(false);
  });
  it("attaches evidence to its task so the task can complete", async () => {
    const { ctx, org, ownerActor, executor, wf, emp } = setup();
    const { task } = createTask(ctx, org.id, ownerActor, { title: "Đặt phòng", employeeId: emp.id });
    await executor.start({ workflowId: wf.id, version: 1, params: { date: "2026-12-20", guests: "2" }, runKey: "r", employeeId: emp.id, computerId: "mac-1", taskId: task.id });
    expect(getTask(ctx, org.id, task.id).evidence).toHaveLength(1);
  });
  it("never runs the same run key twice", async () => {
    const { desk, start } = setup();
    const first = await start("dup");
    const second = await start("dup");
    expect(second.id).toBe(first.id);
    expect(desk.bookings).toHaveLength(1);
  });
  it("validates inputs", async () => {
    const { start } = setup();
    await expect(start("bad", { date: "20/12", guests: "2" })).rejects.toThrow(/not valid/);
  });
  it("retries a failing step", async () => {
    const { desk, start } = setup();
    desk.failNext("click", 1);
    const run = await start();
    expect(run.status).toBe("completed");
    expect(run.evidence.find((e) => e.stepId === "search")?.outcome).toBe("done after 1 retries");
  });
  it("recovers from a crash at the last checkpoint without repeating finished work", async () => {
    const { ctx, org, desk, deps, start } = setup();
    let hung = false;
    desk.hang = (tool, args) => { if (!hung && tool === "set_value" && args.value === "2") { hung = true; return true; } return false; };
    void start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const row = ctx.db.sql.prepare("SELECT status, step_index FROM workflow_executions WHERE org_id = ?").get(org.id) as { status: string; step_index: number };
    expect(row).toEqual({ status: "running", step_index: 1 });
    desk.hang = null;
    ctx.clock.advance(60_000);
    const [recovered] = await new WorkflowExecutor(deps).recoverAll();
    expect(recovered!.status).toBe("completed");
    expect(desk.bookings).toHaveLength(1);
    expect(desk.calls.filter((c) => c.tool === "set_value" && c.args.value === "2026-12-20")).toHaveLength(1);
  });
  it("does not repeat a side effect whose outcome is unknown after a crash", async () => {
    const { ctx, desk, deps, start } = setup();
    desk.hang = (tool, args) => tool === "click" && String(args.element_token).endsWith("|book");
    void start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(desk.bookings).toHaveLength(1);
    desk.hang = null;
    ctx.clock.advance(60_000);
    const [recovered] = await new WorkflowExecutor(deps).recoverAll();
    expect(recovered!.status).toBe("needs_attention");
    expect(desk.bookings).toHaveLength(1);
  });
  it("confirms an unknown side effect through its postcondition after a crash", async () => {
    const def = bookingWorkflow({ book: { post: [{ kind: "element_exists", target: text("Trạng thái") }] } });
    const { ctx, desk, deps, start } = setup(def);
    desk.hang = (tool, args) => tool === "click" && String(args.element_token).endsWith("|book");
    void start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    desk.hang = null;
    ctx.clock.advance(60_000);
    const [recovered] = await new WorkflowExecutor(deps).recoverAll();
    expect(recovered!.status).toBe("completed");
    expect(recovered!.evidence.find((e) => e.stepId === "book")?.outcome).toBe("verified after restart");
    expect(desk.bookings).toHaveLength(1);
  });
  it("pauses and resumes from the checkpoint", async () => {
    let executorRef: WorkflowExecutor | null = null;
    const ctxHolder: { id?: string } = {};
    const s = setup(bookingWorkflow(), {
      authorize: (step, execution) => { if (step.id === "search" && !ctxHolder.id) { ctxHolder.id = execution.id; executorRef!.pause(execution.id); } return { effect: "allow", reasons: [] }; },
    });
    executorRef = s.executor;
    const paused = await s.start();
    expect(paused.status).toBe("paused");
    expect(s.desk.bookings).toHaveLength(0);
    const done = await s.executor.resume(paused.id);
    expect(done.status).toBe("completed");
    expect(s.desk.bookings).toHaveLength(1);
  });
  it("cancels", async () => {
    let executorRef: WorkflowExecutor | null = null;
    const s = setup(bookingWorkflow(), { authorize: (step, execution) => { if (step.id === "guests") executorRef!.cancel(execution.id); return { effect: "allow", reasons: [] }; } });
    executorRef = s.executor;
    expect((await s.start()).status).toBe("cancelled");
    expect(s.desk.bookings).toHaveLength(0);
  });
  it("waits for approval, fails on rejection and runs after approval", async () => {
    const def = bookingWorkflow({ before: [{ kind: "approval", id: "ok", action: "booking", summary: "Đặt phòng cho khách" }] });
    const s = setup(def);
    const waiting = await s.start("a");
    expect(waiting.status).toBe("waiting_approval");
    const [pending] = listApprovals(s.ctx, s.org.id, "pending");
    decideApproval(s.ctx, s.org.id, pending!.id, s.ownerActor, true);
    expect((await s.executor.resume(waiting.id)).status).toBe("completed");
    const other = await s.start("b");
    const [second] = listApprovals(s.ctx, s.org.id, "pending");
    decideApproval(s.ctx, s.org.id, second!.id, s.ownerActor, false, "không");
    const rejected = await s.executor.resume(other.id);
    expect(rejected).toMatchObject({ status: "failed", error: "approval rejected" });
    expect(s.desk.bookings).toHaveLength(1);
  });
  it("is stopped by the policy engine", async () => {
    const s = setup(bookingWorkflow(), {});
    s.deps.authorize = (step, execution) => evaluate(s.ctx, { orgId: s.org.id, employeeId: execution.employeeId!, kind: "app.use", resource: step.target.app.name === "Mẫu PMS" ? "excel" : "", origin: "employee_plan" });
    const run = await s.start();
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/policy denied/);
  });
  it("adapts to a renamed button and proposes a draft version", async () => {
    const def = bookingWorkflow();
    const search = def.steps.find((st) => st.id === "search") as Extract<Step, { kind: "action" }>;
    search.target = { ...search.target, alternates: [{ role: "AXButton", label: "Tìm kiếm", path: ["AXGroup:Tìm phòng"] }] };
    const s = setup(def);
    s.desk.element("Tìm")!.label = "Tìm kiếm";
    const run = await s.start();
    expect(run.status).toBe("completed");
    expect(run.evidence.some((e) => e.op === "recover")).toBe(true);
    expect(getVersion(s.ctx, s.org.id, s.wf.id, 2)).toMatchObject({ status: "draft", source: "adapted" });
  });
  it("compensates finished side effects when a later step fails", async () => {
    const def = bookingWorkflow({
      book: { compensate: [{ kind: "action", id: "undo", tool: "click", target: button("Hủy đặt") }] },
      after: [{ kind: "assert", id: "check", condition: { kind: "var_equals", name: "rooms", value: "999" }, message: "phòng không khớp" }],
    });
    const s = setup(def);
    const run = await s.start();
    expect(run.status).toBe("failed");
    expect(run.evidence.find((e) => e.op === "compensate")?.outcome).toBe("undone");
    expect(s.desk.bookings).toHaveLength(0);
  });
  it("is cut by a human takeover", async () => {
    let s: ReturnType<typeof setup> | null = null;
    s = setup(bookingWorkflow(), { authorize: (step) => { if (step.id === "search") s!.sessions.takeOver("mac-1", s!.ownerActor); return { effect: "allow", reasons: [] }; } });
    const run = await s.start();
    expect(run.status).toBe("paused");
    expect(s.desk.bookings).toHaveLength(0);
  });
  it("fills a credential from the vault without storing it", async () => {
    const def: WorkflowDefinition = { ...bookingWorkflow(), params: [...bookingWorkflow().params, { name: "credential_1", type: "string", required: true }] };
    def.steps = [{ kind: "action", id: "pw", tool: "set_value", target: field("Số khách"), args: { value: "{{credential_1}}" } }, ...def.steps.filter((st) => st.id !== "guests")];
    const s = setup(def);
    const ref = addCredentialRef(s.ctx, s.org.id, s.ownerActor, { name: "pms", vault: "test", vaultKey: "pms/login", allowedEmployees: [s.emp.id], allowedDomains: ["pms.hotel.vn"] });
    s.deps.credential = (id, _target, employeeId) => credentialFor(s.ctx, s.org.id, employeeId, id, "https://pms.hotel.vn");
    s.deps.vault = { resolve: async () => "S3cret!Pass" };
    const run = await s.start("cred", { date: "2026-12-20", guests: "2", credential_1: ref.id });
    expect(run.status).toBe("completed");
    expect(s.desk.calls.some((c) => c.args.value === "S3cret!Pass")).toBe(true);
    const stored = JSON.stringify(s.ctx.db.sql.prepare("SELECT * FROM workflow_executions").all()) + JSON.stringify(s.ctx.db.sql.prepare("SELECT * FROM audit_events").all());
    expect(stored).not.toContain("S3cret!Pass");
    expect(workflowStats(s.ctx, s.org.id, s.wf.id)).toEqual({ runs: 1, succeeded: 1, successRate: 1 });
  });
});

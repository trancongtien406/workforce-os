import { describe, expect, it } from "vitest";
import { AttentionEngine } from "./attention.ts";
import { AwarenessEngine, type Signal, type Watcher } from "./awareness.ts";
import { decide, readyToComplete } from "./decision.ts";
import { getEmployee, setEmployeeState } from "./employees.ts";
import { addPolicy } from "./governance.ts";
import { computeMetrics, recordUsage } from "./metrics.ts";
import { exportEmployeePackage, installEmployeePackage, integrityOf, validatePackage, type EmployeePackage } from "./packages.ts";
import { route, type RouteInput } from "./router.ts";
import { addEvidence, createTask, getTask, transitionTask } from "./tasks.ts";
import { seedOrg, testCtx } from "./testing/fixtures.ts";
import { getVersion, listWorkflows } from "./workflow/registry.ts";

const signal = (over: Partial<Signal> = {}): Signal => ({ source: "zalo", kind: "message", key: "m1", summary: "Còn phòng 20/12 không?", at: 0, ...over });

describe("awareness engine", () => {
  it("dedupes, debounces bursts, rate-limits and bounds the queue without any model", () => {
    const ctx = testCtx();
    const { org } = seedOrg(ctx);
    const awareness = new AwarenessEngine(ctx, org.id, { debounceMs: 1000, ratePerMinute: 2, maxQueue: 2 });
    awareness.ingest(signal());
    awareness.ingest(signal());
    expect(awareness.stats.duplicates).toBe(1);
    awareness.ingest(signal({ key: "m2", summary: "Cho em giá phòng đôi" }));
    expect(awareness.stats.debounced).toBe(1);
    expect(awareness.drain()).toEqual([]);
    ctx.clock.advance(1001);
    const [folded] = awareness.drain();
    expect(folded!.summary).toContain("+1 more");
    for (const thread of ["a", "b", "c"]) awareness.ingest(signal({ key: `t-${thread}`, payload: { thread } }));
    ctx.clock.advance(1001);
    expect(awareness.drain()).toHaveLength(1);
    expect(awareness.stats.rateLimited).toBe(2);
    expect(awareness.idle()).toBe(true);
  });
  it("drops the lowest priority when the queue is full", () => {
    const ctx = testCtx();
    const { org } = seedOrg(ctx);
    const awareness = new AwarenessEngine(ctx, org.id, { debounceMs: 0, maxQueue: 2, ratePerMinute: 100 });
    awareness.ingest(signal({ key: "1", priorityHint: "high", payload: { thread: 1 } }));
    awareness.ingest(signal({ key: "2", priorityHint: "low", payload: { thread: 2 } }));
    awareness.ingest(signal({ key: "3", priorityHint: "urgent", payload: { thread: 3 } }));
    expect(awareness.drain().map((s) => s.key)).toEqual(["1", "3"]);
    expect(awareness.stats.dropped).toBe(1);
  });
  it("polls adaptively and reports unhealthy watchers", async () => {
    const ctx = testCtx();
    const { org } = seedOrg(ctx);
    const awareness = new AwarenessEngine(ctx, org.id, { debounceMs: 0 });
    let mode: "empty" | "fail" | "one" = "empty";
    const watcher: Watcher = { id: "inbox", minIntervalMs: 1000, maxIntervalMs: 8000, poll: async () => {
      if (mode === "fail") throw new Error("app closed");
      return mode === "one" ? [signal({ key: String(ctx.clock.now()) })] : [];
    } };
    awareness.addWatcher(watcher);
    await awareness.tick();
    expect(awareness.health()[0]!.intervalMs).toBe(2000);
    ctx.clock.advance(500);
    await awareness.tick();
    expect(awareness.health()[0]!.polls).toBe(1);
    for (let i = 0; i < 3; i += 1) { ctx.clock.advance(8000); await awareness.tick(); }
    expect(awareness.health()[0]!.intervalMs).toBe(8000);
    mode = "fail";
    for (let i = 0; i < 3; i += 1) { ctx.clock.advance(8000); await awareness.tick(); }
    expect(awareness.health()[0]).toMatchObject({ healthy: false, consecutiveFailures: 3, lastError: "app closed" });
    mode = "one";
    ctx.clock.advance(8000);
    await awareness.tick();
    expect(awareness.health()[0]).toMatchObject({ healthy: true, intervalMs: 1000 });
    expect(awareness.drain()).toHaveLength(1);
  });
});

describe("attention engine", () => {
  it("classifies, orders by priority, preempts and resumes with checkpoint", () => {
    const ctx = testCtx();
    const { org, employee } = seedOrg(ctx);
    const lan = employee();
    const attention = new AttentionEngine(ctx, org.id);
    const msg = attention.accept(signal(), lan.id);
    expect(msg.task).toMatchObject({ priority: "normal", state: "QUEUED" });
    expect(attention.accept(signal(), lan.id).duplicate).toBe(true);
    attention.accept(signal({ key: "m9", kind: "email", summary: "Hóa đơn tháng 11", source: "mail" }), lan.id);
    expect(attention.classify(signal({ summary: "Khách cần gấp phòng" })).priority).toBe("high");
    const first = attention.next(lan.id, () => ({ pc: 3 }))!;
    expect(first.id).toBe(msg.task.id);
    expect(attention.next(lan.id)!.id).toBe(first.id);
    const call = attention.accept(signal({ kind: "call", key: "c1", summary: "0901 xxx", source: "phone" }), lan.id);
    expect(call.task.priority).toBe("urgent");
    expect(attention.next(lan.id, () => ({ pc: 3 }))!.id).toBe(call.task.id);
    expect(getTask(ctx, org.id, first.id)).toMatchObject({ state: "PAUSED", checkpoint: { pc: 3 } });
    transitionTask(ctx, org.id, call.task.id, "FAILED", { kind: "system", id: "t" }, "caller hung up");
    attention.release(lan.id);
    const resumed = attention.next(lan.id)!;
    expect(resumed).toMatchObject({ id: first.id, state: "RUNNING" });
  });
});

const baseRoute: RouteInput = { ruleMatch: false, needsPerception: false, local: { accessibility: true, ocr: false, classifier: false }, novelty: "known", complexity: "simple", risk: "low", outsideScope: false, identityVerification: false, budget: { llmCallsRemaining: null }, failed: [] };

describe("decision engine", () => {
  it("proceeds, asks approval for sensitive work, refuses out-of-scope and hands off L5", () => {
    const ctx = testCtx();
    const { org, employee, ownerActor } = seedOrg(ctx);
    const lan = employee({ scope: { allowedApps: ["vn.sandbox.pms"], allowedDomains: [], allowedFolders: [] } });
    setEmployeeState(ctx, org.id, lan.id, "Starting", ownerActor);
    setEmployeeState(ctx, org.id, lan.id, "Idle", ownerActor);
    const task = () => createTask(ctx, org.id, ownerActor, { title: "t", employeeId: lan.id }).task;
    const t1 = task();
    transitionTask(ctx, org.id, t1.id, "QUEUED", ownerActor, "test");
    transitionTask(ctx, org.id, t1.id, "RUNNING", ownerActor, "test");
    const first = decide(ctx, org.id, t1.id, route(baseRoute), { kind: "app.use", resource: "vn.sandbox.pms", origin: "employee_plan" });
    expect(first, JSON.stringify(first)).toMatchObject({ kind: "proceed" });
    const refused = decide(ctx, org.id, t1.id, route(baseRoute), { kind: "app.use", resource: "com.bank.app", origin: "employee_plan" });
    expect(refused.kind).toBe("refused");
    expect(getTask(ctx, org.id, t1.id).state).toBe("BLOCKED");
    const t2 = task();
    transitionTask(ctx, org.id, t2.id, "QUEUED", ownerActor, "test");
    transitionTask(ctx, org.id, t2.id, "RUNNING", ownerActor, "test");
    const approval = decide(ctx, org.id, t2.id, route({ ...baseRoute, risk: "sensitive" }), { kind: "app.use", resource: "vn.sandbox.pms", sensitive: "refund", origin: "employee_plan" });
    expect(approval.kind).toBe("await_approval");
    expect(getTask(ctx, org.id, t2.id).state).toBe("WAITING_APPROVAL");
    const t3 = task();
    expect(decide(ctx, org.id, t3.id, route({ ...baseRoute, outsideScope: true }), { kind: "app.use", resource: "vn.sandbox.pms", origin: "employee_plan" }).kind).toBe("handoff_human");
    addPolicy(ctx, org.id, ownerActor, "no pms at night", { kind: "app.use", resource: "vn.sandbox.pms", effect: "deny" });
    expect(decide(ctx, org.id, t2.id, route(baseRoute), { kind: "app.use", resource: "vn.sandbox.pms", origin: "employee_plan" }).kind).toBe("refused");
  });
  it("only observed evidence makes a task ready", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const t = createTask(ctx, org.id, ownerActor, { title: "t" }).task;
    expect(readyToComplete(t).ok).toBe(false);
    expect(() => addEvidence(ctx, org.id, t.id, { kind: "model_claim" as never, summary: "done" } as never)).toThrow(/not evidence/);
    expect(readyToComplete(addEvidence(ctx, org.id, t.id, { kind: "app_state", summary: "Trạng thái: Đã đặt" } as never)).ok).toBe(true);
  });
});

describe("metrics", () => {
  it("reports unknown tokens instead of guessing", () => {
    const ctx = testCtx();
    const { org, ownerActor } = seedOrg(ctx);
    const done = (title: string) => {
      const t = createTask(ctx, org.id, ownerActor, { title }).task;
      ctx.db.sql.prepare("UPDATE tasks SET state = 'COMPLETED' WHERE id = ?").run(t.id);
      return t.id;
    };
    const a = done("a");
    recordUsage(ctx, org.id, { taskId: a, level: "L1", llmCalls: 0, workflowReused: true });
    let m = computeMetrics(ctx, org.id);
    expect(m).toMatchObject({ tasksCompleted: 1, tokensKnown: true, tokensPerSuccessfulTask: 0, zeroLlmCompletionRate: 1, workflowReuseRate: 1 });
    const b = done("b");
    recordUsage(ctx, org.id, { taskId: b, level: "L3", llmCalls: 2, inputTokens: null, outputTokens: null });
    m = computeMetrics(ctx, org.id);
    expect(m).toMatchObject({ tokensKnown: false, tokensPerSuccessfulTask: null, llmCalls: 2, llmCallsPerTask: 1, zeroLlmCompletionRate: 0.5 });
    const fresh = testCtx();
    const o2 = seedOrg(fresh);
    const c = createTask(fresh, o2.org.id, o2.ownerActor, { title: "c" }).task;
    fresh.db.sql.prepare("UPDATE tasks SET state = 'COMPLETED' WHERE id = ?").run(c.id);
    recordUsage(fresh, o2.org.id, { taskId: c.id, level: "L3", llmCalls: 1, inputTokens: 1200, outputTokens: 300 });
    expect(computeMetrics(fresh, o2.org.id).tokensPerSuccessfulTask).toBe(1500);
  });
});

describe("packages", () => {
  const manifest = (): EmployeePackage => exportEmployeePackage({
    kind: "employee", schemaVersion: 1, id: "vn.hotel.receptionist", version: "1.0.0", name: "Lễ tân khách sạn", publisher: "WorkforceOS", license: "Apache-2.0",
    role: { template: "receptionist", title: "Lễ tân", responsibilities: ["Trả lời khách"] },
    permissions: { apps: ["vn.sandbox.pms"], sensitiveActions: ["refund"] },
    workflows: [{ id: "check_room", name: "Kiểm tra phòng", intent: "hotel.check_room", apps: ["Mẫu PMS"], params: [{ name: "date", type: "string", required: true }], outputs: [],
      steps: [{ id: "s1", kind: "wait", until: { kind: "element_exists", target: { app: { name: "Mẫu PMS" }, element: { role: "AXButton", label: "Tìm", path: [] } } }, timeoutMs: 1000 }] } as never],
    knowledge: [{ key: "giờ nhận phòng", content: "14:00" }],
  });
  it("validates schema, integrity and refuses executable content", () => {
    const good = manifest();
    expect(validatePackage(good)).toEqual({ ok: true, kind: "employee" });
    expect(validatePackage({ ...good, name: "đổi tên" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/integrity/)] });
    const withScript = { ...good, role: { ...good.role, postinstall: "rm -rf /" } } as unknown as EmployeePackage;
    withScript.integrity = integrityOf(withScript);
    const bad = validatePackage(withScript);
    expect(bad.ok).toBe(false);
    const evalText = { ...good, description: "run eval(atob('...'))" };
    evalText.integrity = integrityOf(evalText);
    expect(validatePackage(evalText)).toMatchObject({ ok: false });
    expect(validatePackage({ kind: "plugin" })).toMatchObject({ ok: false });
    expect(validatePackage({ ...good, integrity: "sha256:zz" }).ok).toBe(false);
  });
  it("installs without granting anything; workflows land as drafts", () => {
    const ctx = testCtx();
    const { org, ownerActor, user } = seedOrg(ctx);
    expect(() => installEmployeePackage(ctx, org.id, user("manager"), manifest())).toThrow();
    const result = installEmployeePackage(ctx, org.id, ownerActor, manifest(), "Hoa");
    expect(result.permissionsToReview.apps).toEqual(["vn.sandbox.pms"]);
    expect(getEmployee(ctx, org.id, result.employeeId).scope).toMatchObject({ allowedApps: [], allowedDomains: [], allowedFolders: [] });
    const [wf] = listWorkflows(ctx, org.id);
    expect(wf!.productionVersion).toBeNull();
    expect(getVersion(ctx, org.id, wf!.id, 1).status).toBe("draft");
    expect(result.workflowIds).toHaveLength(1);
  });
});

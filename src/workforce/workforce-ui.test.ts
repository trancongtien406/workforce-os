import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EmployeeView, MetricsView, TaskView } from "../../shared/workforce/types";
import { EMPLOYEE_STATES, TASK_STATES } from "../../shared/workforce/types";
import { ROLE_TEMPLATES } from "../../shared/workforce/templates";
import { canEmployeeTransition } from "../../server/workforce/employee-machine";
import { canTransition } from "../../server/workforce/task-machine";

const fetchMock = vi.fn();
vi.mock("@/lib/relay-server", () => ({ serverFetch: fetchMock }));

const { employeeControls, workforceApi } = await import("./api");
const { EmployeeDirectory } = await import("./EmployeeDirectory");
const { CreateEmployeeForm } = await import("./CreateEmployeeDialog");
const { TaskCenter, taskActions } = await import("./TaskCenter");
const { MetricsStrip, WorkforceView } = await import("./WorkforcePage");
const { EMPLOYEE_STATE_VI, TASK_STATE_VI } = await import("./strings");

const employee = (over: Partial<EmployeeView> = {}): EmployeeView => ({
  id: "emp_1", orgId: "org", name: "Lan", avatar: "", roleTemplate: "receptionist", roleTitle: "Lễ tân", roleDescription: "", responsibilities: ["Trả lời khách", "Kiểm tra phòng"], skills: [],
  departmentId: null, runtime: { engine: "", model: "" }, computerId: null, schedule: { timezone: "Asia/Saigon", days: [], start: "08:00", end: "17:00" } as never,
  scope: { allowedApps: [], allowedDomains: [], allowedFolders: [] }, autonomy: "approval_for_sensitive", approvalPolicy: { requireApprovalFor: [] }, state: "Idle", stateReason: null, createdAt: 0, updatedAt: 0, ...over,
});
const task = (over: Partial<TaskView> = {}): TaskView => ({ id: "task_1", orgId: "org", version: 1, title: "Báo giá phòng đôi", description: "", source: "human", priority: "normal", state: "QUEUED", employeeId: "emp_1", parentId: null, dependsOn: [], deadlineAt: null, ...over } as TaskView);
const metrics = (over: Partial<MetricsView> = {}): MetricsView => ({ tasksTotal: 2, tasksCompleted: 1, tasksFailed: 0, llmCalls: 0, tokensKnown: false, tokensPerSuccessfulTask: null, llmCallsPerTask: null, zeroLlmCompletionRate: null, workflowReuseRate: null, humanInterventionRate: null, ...over });
const html = (type: Parameters<typeof createElement>[0], props: object) => renderToStaticMarkup(createElement(type as never, props as never));

describe("WorkforceOS UI", () => {
  it("has a Vietnamese label for every employee and task state", () => {
    for (const state of EMPLOYEE_STATES) expect(EMPLOYEE_STATE_VI[state]).toBeTruthy();
    for (const state of TASK_STATES) expect(TASK_STATE_VI[state]).toBeTruthy();
  });
  it("offers only legal moves of the state machines", () => {
    for (const state of EMPLOYEE_STATES) for (const control of employeeControls(state)) expect(canEmployeeTransition(state, control.to), `${state}->${control.to}`).toBe(true);
    for (const state of TASK_STATES) for (const action of taskActions(task({ state }))) expect(canTransition(state, action.to), `${state}->${action.to}`).toBe(true);
    expect(taskActions(task({ state: "COMPLETED" }))).toEqual([]);
  });
  it("renders the employee directory with state and current task", () => {
    const markup = html(EmployeeDirectory, { employees: [employee(), employee({ id: "emp_2", name: "Minh", state: "Offline", roleTemplate: "accountant", roleTitle: "Kế toán" })], tasks: [task({ state: "RUNNING" })], onState: () => {} });
    expect(markup).toContain("Lan");
    expect(markup).toContain("Đang chạy: Báo giá phòng đôi");
    expect(markup).toContain("Ngoại tuyến");
    expect(markup).toContain("Khởi động");
    expect(html(EmployeeDirectory, { employees: [], tasks: [], onState: () => {} })).toContain("Chưa có nhân viên nào");
  });
  it("offers every role template in the create form and shows the always-approved actions", () => {
    const markup = html(CreateEmployeeForm, { template: "accountant", name: "", title: "", error: null, busy: false, onTemplate: () => {}, onName: () => {}, onTitle: () => {}, onSubmit: () => {}, onCancel: () => {} });
    for (const template of ROLE_TEMPLATES) expect(markup).toContain(`data-role-template="${template.id}"`);
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain("Kế toán");
    expect(markup).toContain("Đổi quyền");
    expect(markup).toMatch(/type="submit" disabled=""/);
  });
  it("groups tasks and lists pending approvals", () => {
    const markup = html(TaskCenter, { tasks: [task(), task({ id: "t2", state: "COMPLETED", title: "Xong" })], employees: [employee()], approvals: [{ id: "ap1", orgId: "org", taskId: "task_1", employeeId: "emp_1", action: "refund", summary: "Hoàn tiền 500.000đ", status: "pending", requestedAt: 0, decidedAt: null, decidedBy: null }], onTransition: () => {}, onDecide: () => {}, onCreate: () => {} });
    expect(markup).toContain("Đang chờ");
    expect(markup).toContain("Đã xong");
    expect(markup).toContain("Hoàn tiền 500.000đ · Lan");
    expect(markup).toContain("Duyệt");
  });
  it("shows unknown token usage instead of a number", () => {
    expect(html(MetricsStrip, { metrics: metrics() })).toContain("không rõ");
    expect(html(MetricsStrip, { metrics: metrics({ tokensKnown: true, tokensPerSuccessfulTask: 1500, zeroLlmCompletionRate: 0.5 }) })).toContain("1500");
  });
  it("warns while the kill switch is on", () => {
    const data = { org: { id: "org", name: "Khách sạn Mẫu", killSwitch: true }, employees: [], tasks: [], approvals: [], metrics: metrics() };
    const markup = html(WorkforceView, { data, tab: "employees", onTab: () => {}, onCreateOpen: () => {}, actions: { state: () => {}, transition: () => {}, decide: () => {}, create: () => {}, kill: () => {} } });
    expect(markup).toContain("Đang dừng khẩn cấp");
    expect(markup).toContain("Gỡ dừng khẩn cấp");
  });
  it("sends the task version so a stale click is refused, and surfaces server errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "the task changed since you loaded it; reload and try again" }), { status: 409 }));
    await expect(workforceApi.transitionTask(task({ version: 7 }), "PAUSED")).rejects.toThrow(/changed/);
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/workforce/tasks/task_1/transition");
    expect(JSON.parse(String(init.body))).toMatchObject({ to: "PAUSED", expectedVersion: 7 });
  });
});

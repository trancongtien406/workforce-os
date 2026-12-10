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
const { TaskDetail } = await import("./TaskDetail");

const employee = (over: Partial<EmployeeView> = {}): EmployeeView => ({
  id: "emp_1", orgId: "org", name: "Lan", avatar: "", roleTemplate: "receptionist", roleTitle: "Lễ tân", roleDescription: "", responsibilities: ["Trả lời khách", "Kiểm tra phòng"], skills: [],
  departmentId: null, runtime: { engine: "", model: "" }, computerId: null, schedule: { timezone: "Asia/Saigon", days: [], start: "08:00", end: "17:00" } as never,
  scope: { allowedApps: [], allowedDomains: [], allowedFolders: [] }, autonomy: "approval_for_sensitive", approvalPolicy: { requireApprovalFor: [] }, state: "Idle", stateReason: null, createdAt: 0, updatedAt: 0, ...over,
});
const task = (over: Partial<TaskView> = {}): TaskView => ({ id: "task_1", orgId: "org", version: 1, title: "Báo giá phòng đôi", description: "", source: "human", priority: "normal", state: "QUEUED", employeeId: "emp_1", parentId: null, dependsOn: [], deadlineAt: null, evidence: [], attempts: 0, level: null, checkpoint: null, output: null, ...over } as TaskView);
const metrics = (over: Partial<MetricsView> = {}): MetricsView => ({ tasksTotal: 2, tasksCompleted: 1, tasksFailed: 0, llmCalls: 0, tokensKnown: false, tokensPerSuccessfulTask: null, llmCallsPerTask: null, zeroLlmCompletionRate: null, workflowReuseRate: null, humanInterventionRate: null, ...over });
const html = <P extends object>(type: (props: P) => unknown, props: P) => renderToStaticMarkup(createElement(type as never, props as never));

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
    const markup = html(TaskCenter, { tasks: [task(), task({ id: "t2", state: "COMPLETED", title: "Xong" })], employees: [employee()], approvals: [{ id: "ap1", orgId: "org", taskId: "task_1", employeeId: "emp_1", action: "refund", summary: "Hoàn tiền 500.000đ", status: "pending", requestedAt: 0, decidedAt: null, decidedBy: null, reason: null }], onTransition: () => {}, onDecide: () => {}, onCreate: () => {} });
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
  it("shows a task's evidence and its timeline of who moved it and why", () => {
    const at = Date.UTC(2026, 11, 10, 3, 0, 0);
    const markup = html(TaskDetail, {
      task: task({ state: "COMPLETED", evidence: [{ kind: "app_state", summary: "Trạng thái: Đã đặt phòng 203", at }], attempts: 1, level: "L1" } as Partial<TaskView>),
      events: [
        { seq: 1, at, from: null, to: "RECEIVED", reason: "created", actor: "user:usr_1" },
        { seq: 2, at, from: "RECEIVED", to: "QUEUED", reason: "classified normal", actor: "system:attention" },
        { seq: 3, at, from: "VALIDATING", to: "COMPLETED", reason: "evidence checked", actor: "employee:emp_1" },
      ],
      employeeName: "Lan", onClose: () => {},
    });
    expect(markup).toContain("Trạng thái ứng dụng:");
    expect(markup).toContain("Đã đặt phòng 203");
    expect(markup).toContain("Đã nhận → Trong hàng đợi");
    expect(markup).toContain("Nhân viên AI");
    expect(markup).toContain("10:00:00");
    expect(html(TaskDetail, { task: task(), events: [], employeeName: null, onClose: () => {} })).toContain("Chưa có bằng chứng");
  });
});

describe("Communication Workspace UI", async () => {
  const { CommsView, ConnectionList } = await import("./CommsWorkspace");
  const conn = (status: string, over = {}) => ({ id: `c_${status}`, channel: status === "sandbox" ? "sandbox" : "zalo_web", name: `K ${status}`, status, detail: "d", checkedAt: null, requiresCredentials: status !== "sandbox", ...over }) as never;
  const conversation = { id: "conv_1", connectionId: "c_sandbox", channel: "sandbox", externalId: "t1", customerName: "Chị Mai", customerRef: null, employeeId: "emp_1", status: "waiting_approval", control: "approval_required", consent: "unknown", unread: 2, lastMessageAt: 0, lastPreview: "Cho chị đặt phòng", taskId: "task_1" } as const;
  const noop = { onDraft: () => {}, onSubmit: () => {}, onSend: () => {}, onControl: () => {} };

  it("shows every connection state honestly, with the credentials note only where it applies", () => {
    const out = html(ConnectionList, { connections: ["connected", "disconnected", "requires_authentication", "unsupported", "sandbox"].map((s) => conn(s)) });
    for (const label of ["Đã kết nối", "Mất kết nối", "Cần đăng nhập", "Chưa hỗ trợ", "Sandbox"]) expect(out).toContain(label);
    expect(out.match(/Cần chủ sở hữu tự đăng nhập/g)).toHaveLength(3);
    expect(out).toContain("chưa kiểm tra");
  });

  it("renders conversations, history, drafts with policy reasons, and the handoff control", () => {
    const detail = {
      conversation, connection: conn("sandbox"),
      messages: [
        { id: "m1", conversationId: "conv_1", direction: "inbound", externalId: "x", author: "Chị Mai", text: "Cho chị đặt phòng", at: 0, status: "received", byHuman: false, injectionSuspected: true },
        { id: "m2", conversationId: "conv_1", direction: "outbound", externalId: null, author: "Quản lý", text: "Chào chị", at: 0, status: "verified", byHuman: true, injectionSuspected: false },
      ],
      drafts: [
        { id: "d1", conversationId: "conv_1", taskId: "task_1", employeeId: "emp_1", text: "Dạ còn phòng ạ", status: "pending_approval", approvalId: "a", reasons: ["messaging policy passed", "conversation is approval_required"], createdAt: 0, sentMessageId: null },
        { id: "d2", conversationId: "conv_1", taskId: null, employeeId: null, text: "STK 0123", status: "blocked", approvalId: null, reasons: ["content rule"], createdAt: 0, sentMessageId: null },
        { id: "d3", conversationId: "conv_1", taskId: null, employeeId: null, text: "Ok", status: "approved", approvalId: null, reasons: [], createdAt: 0, sentMessageId: null },
      ],
    } as never;
    const out = html(CommsView, { data: { connections: [conn("sandbox")], conversations: [conversation as never], policy: {} as never, drafts: [] }, employees: [employee()], selected: "conv_1", detail, onSelect: () => {}, actions: noop });
    expect(out).toContain("Chị Mai");
    expect(out).toContain("Cần phê duyệt");
    expect(out).toContain("Phụ trách: Lan");
    expect(out).toContain("nghi chứa lệnh lạ");
    expect(out).toContain("người gửi trực tiếp");
    expect(out).toContain("Đã xác minh");
    expect(out).toContain("conversation is approval_required");
    expect(out).toContain('data-draft-status="blocked"');
    expect(out).toContain("Gửi qua kênh");
    expect(out).toContain("Chuyển cho người");
    const handed = html(CommsView, { data: { connections: [], conversations: [], policy: {} as never, drafts: [] }, employees: [], selected: "conv_1", detail: { ...(detail as object), conversation: { ...conversation, control: "human_controlled", status: "handed_off" }, drafts: [] } as never, onSelect: () => {}, actions: noop });
    expect(handed).toContain("Người đang xử lý");
    expect(handed).not.toContain("Soạn trả lời");
    expect(handed).toContain("Chưa có hội thoại nào");
  });

  it("API client calls the comms routes", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ draft: { id: "d" } }), { status: 200 }));
    await workforceApi.submitDraft("d 1");
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/workforce/comms/drafts/d%201/submit");
    await workforceApi.setControl("c", "human_controlled");
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ control: "human_controlled" });
  });
});

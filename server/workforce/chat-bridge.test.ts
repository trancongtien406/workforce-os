// The chat bridge against upstream's real Store (the same one the app runs): an employee is a bot, work is a message,
// progress and approvals are lines and cards in that bot's thread.
import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { Store } from "../store.ts";
import { ChatBridge, employeeSoul } from "./chat-bridge.ts";
import { addEvidence, listTasks, transitionTask } from "./tasks.ts";
import { decideApproval, listApprovals } from "./approvals.ts";
import { requestApproval } from "./approvals.ts";
import { setEmployeeState } from "./employees.ts";
import { seedOrg, testCtx } from "./testing/fixtures.ts";
import type { Actor } from "./core.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

function setup() {
  rmSync(DATA_DIR, { recursive: true, force: true });
  const store = new Store(selection);
  store.seedIfEmpty();
  const ctx = testCtx();
  const seed = seedOrg(ctx);
  const bridge = new ChatBridge(ctx, seed.org.id, store);
  const stop = bridge.attach();
  const { employee, link } = bridge.createEmployeeWithBot(seed.ownerActor, { name: "Lan", roleTemplate: "receptionist" });
  const sys: Actor = { kind: "system", id: "t" };
  setEmployeeState(ctx, seed.org.id, employee.id, "Starting", sys);
  setEmployeeState(ctx, seed.org.id, employee.id, "Idle", sys);
  const lines = () => store.messagesFor(link.threadId);
  const texts = () => lines().map((line) => line.text ?? (line.tool as { name?: string } | undefined)?.name ?? "");
  return { store, ctx, seed, bridge, stop, employee, link, lines, texts, org: seed.org.id };
}

describe("chat-first employees", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("creating an employee creates an upstream bot with the role's soul and is greeted by upstream", () => {
    const { store, link, employee, texts, stop } = setup();
    const bot = store.bot(link.botId)!;
    expect(bot).toMatchObject({ name: "Lan", title: "Lễ tân", threadId: link.threadId });
    expect(bot.soul).toBe(employeeSoul(employee));
    expect(bot.soul).toContain("không tự mở rộng quyền");
    expect(texts()[0]).toMatch(/I'm Lan/); // upstream's own greeting
    stop();
  });

  it("a chat message becomes a task; progress, evidence and completion come back in the same thread", () => {
    const { store, ctx, org, link, texts, employee, stop } = setup();
    const sent = store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Trả lời khách hỏi phòng trống ngày 20/12" });
    const [task] = listTasks(ctx, org, { employeeId: employee.id });
    expect(task).toMatchObject({ title: "Trả lời khách hỏi phòng trống ngày 20/12", state: "QUEUED", source: "human" });
    expect(task!.idempotencyKey).toContain(sent.id);
    expect(texts().at(-1)).toBe("Đã nhận việc: Trả lời khách hỏi phòng trống ngày 20/12");
    // Short chit-chat and slash commands are not work.
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "ok" });
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "/help me please" });
    expect(listTasks(ctx, org, { employeeId: employee.id })).toHaveLength(1);
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task!.id, "RUNNING", lan, "bắt đầu");
    transitionTask(ctx, org, task!.id, "VALIDATING", lan, "kiểm tra");
    addEvidence(ctx, org, task!.id, { kind: "app_state", summary: "PMS: phòng 203 còn trống ngày 20/12" });
    transitionTask(ctx, org, task!.id, "COMPLETED", lan, "xong");
    expect(texts().at(-2)).toBe("Đang làm: Trả lời khách hỏi phòng trống ngày 20/12");
    expect(texts().at(-1)).toContain("Xong việc");
    expect(texts().at(-1)).toContain("• PMS: phòng 203 còn trống ngày 20/12");
    stop();
  });

  it("failures and escalations are reported with their reason", () => {
    const { store, ctx, org, link, texts, employee, stop } = setup();
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Đối soát hóa đơn tháng 11" });
    const [task] = listTasks(ctx, org, { employeeId: employee.id });
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task!.id, "ESCALATED", lan, "số liệu lệch quá ngưỡng");
    expect(texts().at(-1)).toBe("Việc “Đối soát hóa đơn tháng 11” cần người xử lý: số liệu lệch quá ngưỡng.");
    transitionTask(ctx, org, task!.id, "FAILED", lan, "mất kết nối PMS");
    expect(texts().at(-1)).toContain("thất bại: mất kết nối PMS");
    stop();
  });

  it("an approval becomes a Duyệt/Từ chối card; answering it decides the approval and resumes or cancels the task", () => {
    const { store, ctx, org, link, lines, employee, bridge, stop, seed } = setup();
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Hoàn tiền đặt cọc 500.000đ cho phòng 305" });
    const [task] = listTasks(ctx, org, { employeeId: employee.id });
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task!.id, "RUNNING", lan, "bắt đầu");
    const approval = requestApproval(ctx, org, { taskId: task!.id, employeeId: employee.id, action: "refund", summary: "Hoàn tiền đặt cọc 500.000đ cho phòng 305", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, task!.id, "WAITING_APPROVAL", lan, "hoàn tiền cần quản lý", { approvalId: approval.id });
    const card = lines().find((line) => line.card?.requestId === `wf-apr-${approval.id}`)!;
    expect(card.kind).toBe("options");
    expect(card.card).toMatchObject({ options: ["Duyệt", "Từ chối"], fixedOptions: true, requestType: "question", title: "Cần duyệt: refund" });
    // Not ours / unknown card: left to upstream.
    expect(bridge.resolveCard(link.threadId, "something-else", "allow", undefined, seed.ownerActor)).toBeNull();
    const answered = bridge.resolveCard(link.threadId, card.card!.requestId!, "answer", "Duyệt", seed.ownerActor);
    expect(answered).toEqual({ status: 200, body: { ok: true, outcome: "approved" } });
    expect(listApprovals(ctx, org, "approved")).toHaveLength(1);
    expect(listTasks(ctx, org, { states: ["RUNNING"] })).toHaveLength(1);
    expect(store.messagesFor(link.threadId).find((line) => line.id === card.id)!.card).toMatchObject({ answered: "answer", answeredText: "Duyệt" });
    expect(bridge.resolveCard(link.threadId, card.card!.requestId!, "allow", undefined, seed.ownerActor)).toMatchObject({ status: 409 });
    // A second approval, declined.
    const second = requestApproval(ctx, org, { taskId: task!.id, employeeId: employee.id, action: "payment", summary: "Thanh toán 2.000.000đ", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, task!.id, "WAITING_APPROVAL", lan, "thanh toán cần duyệt", { approvalId: second.id });
    expect(bridge.resolveCard(link.threadId, `wf-apr-${second.id}`, "deny", undefined, seed.ownerActor)).toMatchObject({ body: { outcome: "declined" } });
    expect(listTasks(ctx, org, { states: ["CANCELLED"] })).toHaveLength(1);
    expect(decideApproval).toBeTypeOf("function");
    stop();
  });

  it("tasks from other sources (Zalo, email) surface in the assigned employee's chat", () => {
    const { ctx, org, texts, employee, stop } = setup();
    ctx.db.sql.prepare("SELECT 1").get();
    return import("./attention.ts").then(({ AttentionEngine }) => {
      new AttentionEngine(ctx, org).accept({ source: "zalo_web:c1", kind: "message", key: "m1", summary: "Chị Hoa: còn phòng đôi tối 20/12 không?", at: 1 }, employee.id);
      expect(texts().at(-1)).toBe("Đã nhận việc: Tin nhắn: Chị Hoa: còn phòng đôi tối 20/12 không?");
      stop();
    });
  });
});

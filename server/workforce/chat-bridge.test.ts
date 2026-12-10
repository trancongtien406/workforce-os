// The chat bridge against upstream's real Store (the same one the app runs): an employee is a bot; the tasks its agent
// records (agent-tools.ts) report progress and approvals as lines and cards in that bot's thread. A chat line by itself
// creates nothing: the agent decides what is work.
import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { Store } from "../store.ts";
import { allowedRealBrowsers, ChatBridge, COMPUTER_RULE, employeeSoul, siteOf } from "./chat-bridge.ts";
import { getAutonomy, POLICY_DECIDER, setAutonomy } from "./autonomy.ts";
import { AUTO_OPTION } from "./chat-text.ts";
import { getApproval } from "./approvals.ts";
import { actionVi, approvalQuestion, roleVi } from "./chat-text.ts";
import { addEvidence, createTask, listTasks, transitionTask } from "./tasks.ts";
import { decideApproval, listApprovals } from "./approvals.ts";
import { requestApproval } from "./approvals.ts";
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
  expect(employee.state).toBe("Idle"); // its bot exists, so it is on duty without a manual Starting -> Idle step
  const lan: Actor = { kind: "employee", id: employee.id };
  const work = (title: string) => {
    const { task } = createTask(ctx, seed.org.id, lan, { title, employeeId: employee.id, source: "human" });
    return transitionTask(ctx, seed.org.id, task.id, "QUEUED", lan, "nhận việc");
  };
  const lines = () => store.messagesFor(link.threadId);
  const texts = () => lines().map((line) => line.text ?? (line.tool as { name?: string } | undefined)?.name ?? "");
  return { store, ctx, seed, bridge, stop, employee, link, lines, texts, work, org: seed.org.id };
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

  it("a chat line alone is not a task; the agent's task reports progress, evidence and completion in the same thread", () => {
    const { store, ctx, org, link, texts, employee, stop, work } = setup();
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Trả lời khách hỏi phòng trống ngày 20/12" });
    expect(listTasks(ctx, org, { employeeId: employee.id })).toHaveLength(0);
    const task = work("Trả lời khách hỏi phòng trống ngày 20/12");
    expect(texts().at(-1)).toBe("Đã nhận việc: Trả lời khách hỏi phòng trống ngày 20/12");
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task.id, "RUNNING", lan, "bắt đầu");
    transitionTask(ctx, org, task.id, "VALIDATING", lan, "kiểm tra");
    addEvidence(ctx, org, task.id, { kind: "app_state", summary: "PMS: phòng 203 còn trống ngày 20/12" });
    transitionTask(ctx, org, task.id, "COMPLETED", lan, "xong");
    expect(texts().at(-2)).toBe("Đang làm: Trả lời khách hỏi phòng trống ngày 20/12");
    expect(texts().at(-1)).toContain("Xong việc");
    expect(texts().at(-1)).toContain("• PMS: phòng 203 còn trống ngày 20/12");
    stop();
  });

  it("failures and escalations are reported with their reason", () => {
    const { ctx, org, texts, employee, stop, work } = setup();
    const task = work("Đối soát hóa đơn tháng 11");
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task.id, "ESCALATED", lan, "số liệu lệch quá ngưỡng");
    expect(texts().at(-1)).toBe("Việc “Đối soát hóa đơn tháng 11” cần người xử lý: số liệu lệch quá ngưỡng.");
    transitionTask(ctx, org, task.id, "FAILED", lan, "mất kết nối PMS");
    expect(texts().at(-1)).toContain("thất bại: mất kết nối PMS");
    stop();
  });

  it("an approval becomes a Duyệt/Từ chối card; answering it decides the approval and resumes or cancels the task", () => {
    const { store, ctx, org, link, lines, employee, bridge, stop, seed, work } = setup();
    const task = work("Hoàn tiền đặt cọc 500.000đ cho phòng 305");
    const lan: Actor = { kind: "employee", id: employee.id };
    transitionTask(ctx, org, task.id, "RUNNING", lan, "bắt đầu");
    const approval = requestApproval(ctx, org, { taskId: task.id, employeeId: employee.id, action: "refund", summary: "Hoàn tiền đặt cọc 500.000đ cho phòng 305", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, task.id, "WAITING_APPROVAL", lan, "hoàn tiền cần quản lý", { approvalId: approval.id });
    const card = lines().find((line) => line.card?.requestId === `wf-apr-${approval.id}`)!;
    expect(card.kind).toBe("options");
    expect(card.card).toMatchObject({ options: ["Duyệt", "Từ chối"], fixedOptions: true, requestType: "question", title: "Cần duyệt: Hoàn tiền", subtitle: "Hoàn tiền: Hoàn tiền đặt cọc 500.000đ cho phòng 305 (cần quản lý trở lên duyệt)" });
    // Not ours / unknown card: left to upstream.
    expect(bridge.resolveCard(link.threadId, "something-else", "allow", undefined, seed.ownerActor)).toBeNull();
    const answered = bridge.resolveCard(link.threadId, card.card!.requestId!, "answer", "Duyệt", seed.ownerActor);
    expect(answered).toEqual({ status: 200, body: { ok: true, outcome: "approved" } });
    expect(listApprovals(ctx, org, "approved")).toHaveLength(1);
    expect(listTasks(ctx, org, { states: ["RUNNING"] })).toHaveLength(1);
    expect(store.messagesFor(link.threadId).find((line) => line.id === card.id)!.card).toMatchObject({ answered: "answer", answeredText: "Duyệt" });
    expect(bridge.resolveCard(link.threadId, card.card!.requestId!, "allow", undefined, seed.ownerActor)).toMatchObject({ status: 409 });
    // A second approval, declined.
    const second = requestApproval(ctx, org, { taskId: task.id, employeeId: employee.id, action: "payment", summary: "Thanh toán 2.000.000đ", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, task.id, "WAITING_APPROVAL", lan, "thanh toán cần duyệt", { approvalId: second.id });
    expect(bridge.resolveCard(link.threadId, `wf-apr-${second.id}`, "deny", undefined, seed.ownerActor)).toMatchObject({ body: { outcome: "declined" } });
    expect(listTasks(ctx, org, { states: ["CANCELLED"] })).toHaveLength(1);
    expect(decideApproval).toBeTypeOf("function");
    stop();
  });

  it("a decided approval gives the employee its next turn through upstream's send, in its own thread", () => {
    const { ctx, org, link, employee, bridge, stop, seed, work } = setup();
    const lan: Actor = { kind: "employee", id: employee.id };
    const sent: Array<{ botId: string; threadId: string; text: string }> = [];
    const resume = (botId: string, threadId: string, text: string) => { sent.push({ botId, threadId, text }); };
    const ask = (title: string, action: string) => {
      const task = work(title);
      transitionTask(ctx, org, task.id, "RUNNING", lan, "bắt đầu");
      const approval = requestApproval(ctx, org, { taskId: task.id, employeeId: employee.id, action, summary: title, requiredRole: "manager" }, lan);
      transitionTask(ctx, org, task.id, "WAITING_APPROVAL", lan, "cần duyệt", { approvalId: approval.id });
      return { task, requestId: `wf-apr-${approval.id}` };
    };
    // Approved: the employee is told in its own thread, as a plain message, to finish with evidence (complete_task / fail_task).
    const yes = ask("Hoàn cọc TEST-0001", "refund");
    expect(bridge.resolveCard(link.threadId, yes.requestId, "allow", undefined, seed.ownerActor, resume)).toMatchObject({ body: { outcome: "approved" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ botId: link.botId, threadId: link.threadId });
    expect(sent[0]!.text).toContain("DUYỆT");
    expect(sent[0]!.text).toContain(yes.task.id);
    expect(sent[0]!.text).toContain("RUNNING");
    expect(sent[0]!.text).toContain("complete_task");
    expect(sent[0]!.text).toContain("fail_task");
    // Declined: it is told the task stopped and to do nothing.
    const no = ask("Thanh toán 2.000.000đ", "payment");
    expect(bridge.resolveCard(link.threadId, no.requestId, "deny", undefined, seed.ownerActor, resume)).toMatchObject({ body: { outcome: "declined" } });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain("TỪ CHỐI");
    expect(sent[1]!.text).toContain("CANCELLED");
    expect(sent[1]!.text).not.toContain("complete_task");
    // A card answered twice, an unknown card, or a failing send never start a second turn or break the decision.
    expect(bridge.resolveCard(link.threadId, yes.requestId, "allow", undefined, seed.ownerActor, resume)).toMatchObject({ status: 409 });
    expect(bridge.resolveCard(link.threadId, "something-else", "allow", undefined, seed.ownerActor, resume)).toBeNull();
    expect(sent).toHaveLength(2);
    const third = ask("Hoàn cọc TEST-0002", "refund");
    expect(bridge.resolveCard(link.threadId, third.requestId, "allow", undefined, seed.ownerActor, () => { throw new Error("busy"); })).toMatchObject({ body: { outcome: "approved" } });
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

  it("approval wording is Vietnamese: the action, the summary and who may decide", () => {
    expect(actionVi("refund")).toBe("Hoàn tiền");
    expect(actionVi("post_comment")).toBe("Đăng bình luận");
    expect(actionVi("send_bulk_email")).toBe("send bulk email");
    expect(roleVi("manager")).toBe("quản lý");
    expect(approvalQuestion({ action: "payment", summary: "Thanh toán 2.000.000đ tiền điện", requiredRole: "manager" }))
      .toBe("Thanh toán: Thanh toán 2.000.000đ tiền điện (cần quản lý trở lên duyệt)");
    expect(approvalQuestion({ action: "permission_change", summary: "Cấp quyền", requiredRole: "admin" })).toContain("cần quản trị viên trở lên");
  });
});

describe("employee soul: web work on the person's accounts", () => {
  const base = { name: "Lan", roleTitle: "Lễ tân", roleDescription: "Trực tin nhắn", responsibilities: [] };
  it("sends it through the real signed-in browser on This computer when that browser is an allowed app, never the built-in one", () => {
    const soul = employeeSoul({ ...base, scope: { allowedApps: ["browser", "pms", "Safari"] } });
    expect(soul).toContain("dùng Safari thật đang mở và đã đăng nhập sẵn trên máy");
    expect(soul).toContain("This computer");
    expect(soul).toContain("Không dùng trình duyệt tích hợp (agent browser)");
    expect(soul).toContain("không bảo người dùng đăng nhập vào trình duyệt tích hợp");
    expect(allowedRealBrowsers(["browser", "safari", "Google Chrome", "pms"])).toEqual(["safari", "Google Chrome"]);
  });
  it("without a real browser allowed, still keeps signed-in sites out of the built-in browser", () => {
    const soul = employeeSoul({ ...base, scope: { allowedApps: ["browser", "pms"] } });
    expect(soul).toContain("không được làm trong trình duyệt tích hợp");
    expect(soul).not.toContain("dùng Safari");
  });

  it("auto mode: turning it on answers the pending allowlisted card as the policy and resumes the employee; others still wait", () => {
    const { ctx, org, employee, bridge, stop, seed, work, lines } = setup();
    const lan: Actor = { kind: "employee", id: employee.id };
    const sent: string[] = [];
    const ask = (title: string, action: string, summary: string) => {
      const task = work(title);
      transitionTask(ctx, org, task.id, "RUNNING", lan, "bắt đầu");
      const approval = requestApproval(ctx, org, { taskId: task.id, employeeId: employee.id, action, summary, requiredRole: "manager" }, lan);
      transitionTask(ctx, org, task.id, "WAITING_APPROVAL", lan, "cần duyệt", { approvalId: approval.id });
      return { task, approval };
    };
    const fb = ask("Bình luận", "post_comment", "Nơi đăng: tác giả Trang Mẫu — https://www.facebook.com/mau/posts/1. Nội dung nguyên văn: “Chúc mừng!”");
    const refund = ask("Hoàn cọc", "refund", "Hoàn cọc TEST-0001: “500.000đ”");
    setAutonomy(ctx, org, seed.ownerActor, employee.id, { mode: "auto", allow: [{ action: "post_comment", app: "facebook" }] });
    expect(bridge.applyAutonomy(employee.id, (_b, _t, text) => { sent.push(text); })).toEqual([fb.approval.id]);
    expect(getApproval(ctx, org, fb.approval.id)).toMatchObject({ status: "approved", decidedBy: POLICY_DECIDER });
    expect(getApproval(ctx, org, refund.approval.id).status).toBe("pending");
    expect(listTasks(ctx, org, { employeeId: employee.id }).find((task) => task.id === fb.task.id)!.state).toBe("RUNNING");
    const card = lines().find((line) => line.card?.requestId === `wf-apr-${fb.approval.id}`)!;
    expect(card.card!.answeredText).toBe("Duyệt (tự động)");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Chế độ tự động (chủ sở hữu bật) đã DUYỆT");
    stop();
  });

  it("tells employees to control the computer by element in the background (no real mouse), with the right tool arguments", () => {
    const soul = employeeSoul({ name: "Lan", roleTitle: "Lễ tân", roleDescription: "", responsibilities: [], scope: { allowedApps: ["Safari"] } });
    expect(soul).toContain(COMPUTER_RULE);
    expect(COMPUTER_RULE).toContain("element_token");
    expect(COMPUTER_RULE).toContain("delivery_mode \"background\"");
    expect(COMPUTER_RULE).toContain("com.apple.Safari");
    expect(COMPUTER_RULE).toContain("không có app_name");
    expect(COMPUTER_RULE).toContain("bring_to_front cần pid");
    expect(COMPUTER_RULE).toContain("get_accessibility_tree đã bỏ");
    // Context: the live Codex run filled 181k of 258k tokens with get_desktop_state results.
    expect(COMPUTER_RULE).toContain("KHÔNG gọi get_desktop_state");
    expect(COMPUTER_RULE).toContain("include_screenshot false");
    expect(COMPUTER_RULE).toContain("since \"latest\"");
    expect(employeeSoul({ name: "Lan", roleTitle: "Lễ tân", roleDescription: "", responsibilities: [], scope: { allowedApps: ["Safari"] } }).length).toBeLessThan(6000);
  });

  it("an existing employee's bot gets the current rules on attach, keeping what the person wrote before them", () => {
    const { store, link, employee, bridge, stop } = setup();
    store.patchBot(link.botId, { soul: "Template soul.\n\nBạn là Lan, Lễ tân (nhân viên AI trong WorkforceOS).\nluật cũ" });
    bridge.attachBot(employee);
    const soul = store.bot(link.botId)!.soul!;
    expect(soul.startsWith("Template soul.")).toBe(true);
    expect(soul).not.toContain("luật cũ");
    expect(soul).toContain(employeeSoul(employee));
    stop();
  });

  it("an outside-action card offers \"Duyệt & từ nay tự duyệt loại này\": approves it and turns auto mode on for that site", () => {
    const { ctx, org, link, employee, bridge, stop, seed, work, lines } = setup();
    const lan: Actor = { kind: "employee", id: employee.id };
    const task = work("Bình luận");
    transitionTask(ctx, org, task.id, "RUNNING", lan, "bắt đầu");
    const approval = requestApproval(ctx, org, { taskId: task.id, employeeId: employee.id, action: "post_comment", summary: "Nơi đăng: https://www.facebook.com/mau/posts/1 — “Chúc mừng!”", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, task.id, "WAITING_APPROVAL", lan, "cần duyệt", { approvalId: approval.id });
    const card = lines().find((line) => line.card?.requestId === `wf-apr-${approval.id}`)!;
    expect(card.card!.options).toEqual(["Duyệt", "Từ chối", AUTO_OPTION]);
    expect(bridge.resolveCard(link.threadId, card.card!.requestId!, "answer", AUTO_OPTION, seed.ownerActor)).toMatchObject({ body: { outcome: "approved" } });
    expect(getApproval(ctx, org, approval.id).decidedBy).not.toBe(POLICY_DECIDER); // this one was the person's
    expect(getAutonomy(ctx, org, employee.id)).toMatchObject({ mode: "auto", allow: [{ action: "post_comment", app: "facebook.com" }] });
    expect(siteOf("xem https://m.facebook.com/x")).toBe("m.facebook.com");
    // A refund card has no such option.
    const refundTask = work("Hoàn cọc");
    transitionTask(ctx, org, refundTask.id, "RUNNING", lan, "bắt đầu");
    const refund = requestApproval(ctx, org, { taskId: refundTask.id, employeeId: employee.id, action: "refund", summary: "Hoàn “500.000đ”", requiredRole: "manager" }, lan);
    transitionTask(ctx, org, refundTask.id, "WAITING_APPROVAL", lan, "cần duyệt", { approvalId: refund.id });
    expect(lines().find((line) => line.card?.requestId === `wf-apr-${refund.id}`)!.card!.options).toEqual(["Duyệt", "Từ chối"]);
    stop();
  });
});


describe("durable owner memory in the chat", () => {
  it("captures the owner's facts from the thread, and under context pressure checkpoints, pins them in the soul and starts fresh", () => {
    const { store, bridge, employee, link, lines, work, stop } = setup();
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Trang Lễ Tân AI là sản phẩm của mình, giá 299k một tháng. Luôn xưng em với khách." } as never);
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "[WorkforceOS] Người quản lý đã DUYỆT bình luận cho việc x.", automated: true } as never);
    const task = work("Giới thiệu trang Lễ Tân AI");
    // No reading from the engine: never judged.
    expect(bridge.checkPressure(link.botId, link.threadId)).toEqual({ ratio: null, fresh: false });
    const usage = { input: 1, output: 1, cachedInput: 0, costUsd: null, turns: 1, lastTurn: { input: 1, output: 1, costUsd: null } };
    store.patchTask(link.botId, link.threadId, { usage: { ...usage, context: { tokens: 100_000, window: 258_400 } } } as never);
    expect(bridge.checkPressure(link.botId, link.threadId).fresh).toBe(false);
    store.patchTask(link.botId, link.threadId, { usage: { ...usage, context: { tokens: 170_000, window: 258_400 } } } as never); // the change event runs the check
    const soul = store.bot(link.botId)!.soul!;
    expect(soul).toContain("Điều em biết chắc về chủ");
    expect(soul).toContain("Chủ đã dặn (quy tắc lâu dài):\n• Luôn xưng em với khách");
    expect(soul).toContain("• Trang Lễ Tân AI là sản phẩm của chủ (anh), giá 299k một tháng");
    expect(soul).not.toContain("DUYỆT");
    expect(soul).toContain(`Việc "Giới thiệu trang Lễ Tân AI" (${task.id})`);
    expect(soul).toContain(employeeSoul(employee));
    expect(lines().some((line) => line.kind === "compaction" && line.compaction?.fresh === true)).toBe(true);
    expect(store.taskByThread(link.botId, link.threadId)!.rewound).toBe(true);
    stop();
  });
});

describe("owner memory backfill", () => {
  it("mines what the owner said before, once, when the employee's bot is attached again at start", () => {
    const { store, employee, link, stop, ctx, org } = setup();
    stop(); // as if the app ran an older version: nothing listening
    store.appendMessage(link.threadId, { role: "user", kind: "text", text: "Fanpage Lễ Tân AI của mình chuyên lễ tân ảo cho khách sạn nhỏ." } as never);
    const { task } = createTask(ctx, org, { kind: "employee", id: employee.id }, { title: "Việc cũ đang chờ", employeeId: employee.id, source: "human" });
    transitionTask(ctx, org, task.id, "QUEUED", { kind: "employee", id: employee.id }, "nhận việc");
    const again = new ChatBridge(ctx, org, store);
    const off = again.attach();
    again.attachBot(employee);
    again.attachBot(employee);
    const soul = store.bot(link.botId)!.soul!;
    expect(soul.match(/• Fanpage Lễ Tân AI của chủ \(anh\)/g)).toHaveLength(1);
    expect(soul).toContain(`Việc đang dở (điểm lưu):\nViệc "Việc cũ đang chờ" (${task.id}), trạng thái QUEUED.`);
    off();
  });
});

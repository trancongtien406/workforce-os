// The employee agent's WorkforceOS tools, through upstream's own plumbing for bot tools: the server is a stored URL MCP
// server (mcp-registry) that belongs to the employee's bot, and it is reached with upstream's own MCP client
// (mcp-http.ts RemoteMcpClient) over real HTTP, as an engine reaches a URL server. The engines enforce the rules.
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canUseMcpServer } from "../../shared/tool-scope.ts";
import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { json, readBody } from "../harness/http.ts";
import { RemoteMcpClient, remoteMcpSpec } from "../mcp-http.ts";
import { mcpServerServes, parseStoredMcpServer } from "../mcp-registry.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createWorkforceRoutes, type WorkforceHost } from "../routes/workforce.ts";
import { Store } from "../store.ts";
import { employeeServerName, WORKFORCE_MCP_PATH, type ComputerLease } from "./agent-tools.ts";
import { approveVersion, createWorkflow, promote, recordTest } from "./workflow/registry.ts";
import { sandboxPms } from "./workflow/sandbox-desktop.ts";
import type { SemanticTarget, WorkflowDefinition } from "./workflow/types.ts";
import { decideApproval, listApprovals } from "./approvals.ts";
import { addUser } from "./org.ts";
import { getTask, listTasks, transitionTask } from "./tasks.ts";

const transitionTaskTo = (taskId: string, to: "RUNNING") => { if (getTask(host.ctx(), host.orgId(), taskId).state === "WAITING_APPROVAL") transitionTask(host.ctx(), host.orgId(), taskId, to, { kind: "system", id: "t" }, "đã được duyệt"); };

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });
const dir = mkdtempSync(join(tmpdir(), "workforce-tools-"));
const LOCAL = { kind: "loopback", scopes: [] } as unknown as RequestAuth;
const session = (email: string, admin = false) => ({ kind: "session", via: "cookie", session: { id: `ses_${email}`, email }, scopes: admin ? ["admin"] : [] }) as unknown as RequestAuth;

let server: Server;
let base = "";
let store: Store;
let host: WorkforceHost;
const servers: Record<string, unknown> = {};
let policyRefusal: string | undefined;
// The computer a bot may drive now: null (no desktop app / permissions) or a fixture desktop standing in for upstream's gated "this computer".
let fixtureComputer: (() => Promise<ComputerLease | null>) | null = null;
const computerOpened: string[] = [];

beforeAll(async () => {
  rmSync(DATA_DIR, { recursive: true, force: true });
  store = new Store(selection);
  store.seedIfEmpty();
  host = createWorkforceRoutes({ dataDir: dir, store, mcp: { servers: () => servers, persist: (next) => { for (const key of Object.keys(servers)) delete servers[key]; Object.assign(servers, next); }, baseUrl: () => base, refusal: () => policyRefusal }, computer: async (botId) => { computerOpened.push(botId); return fixtureComputer ? await fixtureComputer() : null; } });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    void host.routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: LOCAL, json, readBody }).then((out) => { if (typeof out === "symbol") json(res, 404, { error: "pass" }); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

async function hire(name: string, extra: Record<string, unknown> = {}) {
  const response = await fetch(`${base}/api/workforce/employees`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, roleTemplate: "receptionist", ...extra }) });
  const body = await response.json() as { employee: { id: string }; bot: { id: string; threadId: string } };
  // Hiring makes the bot, and a bot that exists puts its employee on duty: no manual Starting -> Idle step.
  expect((await import("./employees.ts")).getEmployee(host.ctx(), host.orgId(), body.employee.id).state).toBe("Idle");
  const serverName = employeeServerName(body.bot.id);
  return { ...body, serverName, entry: servers[serverName] as Record<string, unknown> };
}

async function clientFor(entry: Record<string, unknown>) {
  const client = new RemoteMcpClient(remoteMcpSpec(entry)!);
  await client.initialize("test-engine", AbortSignal.timeout(5_000));
  const call = async (name: string, args: unknown) => await client.request("tools/call", { name, arguments: args }, AbortSignal.timeout(5_000)) as { isError: boolean; structuredContent?: any; content: Array<{ text: string }> };
  return { client, call };
}

const texts = (threadId: string) => store.messagesFor(threadId).map((line) => line.text ?? (line.tool as { name?: string } | undefined)?.name ?? "");

describe("WorkforceOS tools for the employee's agent", () => {
  it("are mounted as a stored URL MCP server only the employee's bot reaches, with a token kept only as its hash", async () => {
    const lan = await hire("Lan");
    const parsed = parseStoredMcpServer(lan.serverName, lan.entry);
    expect(parsed.ok).toBe(true);
    expect(lan.entry).toMatchObject({ type: "http", url: `${base}${WORKFORCE_MCP_PATH}`, enabled: true, bot: lan.bot.id });
    expect(mcpServerServes(lan.entry, lan.bot.id)).toBe(true);
    expect(mcpServerServes(lan.entry, "another-bot")).toBe(false);
    expect(canUseMcpServer(store.bot(lan.bot.id)!.toolScope, lan.serverName)).toBe(true);
    const token = String((lan.entry.headers as Record<string, string>).Authorization).replace("Bearer ", "");
    const stored = host.ctx().db.sql.prepare("SELECT token_hash FROM employee_tool_tokens").all() as Array<{ token_hash: string }>;
    expect(stored.some((row) => row.token_hash.includes(token))).toBe(false);
    // Upstream's client lists the tools.
    const { client } = await clientFor(lan.entry);
    const listed = await client.request("tools/list", {}, AbortSignal.timeout(5_000)) as { tools: Array<{ name: string; inputSchema: { type: string } }> };
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual(["attach_evidence", "check_approval", "complete_task", "create_task", "fail_task", "list_my_tasks", "recall_memory", "record_external_action", "request_approval", "run_workflow", "store_memory", "update_task"]);
    expect(listed.tools.every((tool) => tool.inputSchema.type === "object")).toBe(true);
    // The model is told how a new task moves and that request_approval does the waiting (a live Codex turn tried WAITING_EXTERNAL from QUEUED).
    const updateTool = (listed.tools as Array<{ name: string; description?: string }>).find((tool) => tool.name === "update_task")!;
    expect(updateTool.description).toContain("A new task is QUEUED");
    expect(updateTool.description).toContain("request_approval moves the task to WAITING_APPROVAL itself");
    await client.close();
    // A wrong or missing token is refused.
    const bad = await fetch(`${base}${WORKFORCE_MCP_PATH}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer wfo_emp_nope" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(bad.status).toBe(401);
  });

  it("the agent records work, progress and evidence; completion needs evidence; all of it shows in the bot's chat", async () => {
    const lan = await hire("Lan2");
    const { call, client } = await clientFor(lan.entry);
    const made = await call("create_task", { title: "Kiểm tra phòng trống 20/12 cho chị Hoa", requestKey: "msg-1" });
    expect(made.isError).toBe(false);
    const taskId = made.structuredContent.taskId as string;
    expect(getTask(host.ctx(), host.orgId(), taskId)).toMatchObject({ state: "QUEUED", employeeId: lan.employee.id, source: "human" });
    expect((await call("create_task", { title: "Kiểm tra phòng trống 20/12 cho chị Hoa", requestKey: "msg-1" })).structuredContent.duplicate).toBe(true);
    expect(texts(lan.bot.threadId)).toContain("Đã nhận việc: Kiểm tra phòng trống 20/12 cho chị Hoa");
    // A refused move names the states the task can go to.
    const refused = await call("update_task", { taskId, state: "WAITING_EXTERNAL", reason: "chờ" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("QUEUED -> WAITING_EXTERNAL is not a valid transition (from QUEUED:");
    expect((await call("update_task", { taskId, state: "RUNNING", reason: "mở PMS" })).isError).toBe(false);
    const claim = await call("complete_task", { taskId, summary: "Còn phòng" });
    expect(claim.isError).toBe(true);
    expect(claim.content[0]!.text).toMatch(/evidence/);
    const att = await call("attach_evidence", { taskId, kind: "app_state", summary: "PMS: phòng 203 trống ngày 20/12" });
    expect(att.isError).toBe(false);
    const done = await call("complete_task", { taskId, summary: "Đã báo chị Hoa phòng 203 còn trống" });
    expect(done.content[0]!.text).toContain("COMPLETED");
    expect(done.structuredContent.task.state).toBe("COMPLETED");
    expect(texts(lan.bot.threadId).at(-1)).toContain("• PMS: phòng 203 trống ngày 20/12");
    // A state the agent may not set is refused by the schema; cancelling is a person's call.
    expect((await call("update_task", { taskId, state: "CANCELLED" })).isError).toBe(true);
    const failed = await call("create_task", { title: "Đối soát hóa đơn" });
    expect((await call("fail_task", { taskId: failed.structuredContent.taskId, reason: "mất kết nối PMS" })).isError).toBe(false);
    expect(texts(lan.bot.threadId).at(-1)).toContain("thất bại: mất kết nối PMS");
    await client.close();
  });

  it("an agent cannot touch another employee's task, approve its own request, widen its scope or write org memory", async () => {
    const a = await hire("An");
    const b = await hire("Bình");
    const asA = await clientFor(a.entry);
    const asB = await clientFor(b.entry);
    const taskId = (await asA.call("create_task", { title: "Hoàn tiền đặt cọc phòng 305" })).structuredContent.taskId as string;
    const foreign = await asB.call("attach_evidence", { taskId, kind: "output", summary: "x" });
    expect(foreign).toMatchObject({ isError: true });
    expect(foreign.content[0]!.text).toMatch(/forbidden/);
    // The role is the platform's: a refund needs a manager whatever the model would like.
    const asked = await asA.call("request_approval", { taskId, action: "refund", summary: "Hoàn 500.000đ cho phòng 305" });
    expect(asked.structuredContent).toMatchObject({ requiredRole: "manager", status: "pending" });
    expect((await asA.call("request_approval", { taskId, action: "refund", summary: "x", requiredRole: "viewer" })).isError).toBe(true);
    expect(getTask(host.ctx(), host.orgId(), taskId).state).toBe("WAITING_APPROVAL");
    const card = store.messagesFor(a.bot.threadId).find((line) => line.card?.requestId === `wf-apr-${asked.structuredContent.approvalId}`);
    expect(card?.card).toMatchObject({ options: ["Duyệt", "Từ chối"], fixedOptions: true });
    // No tool decides approvals or changes scope, autonomy or policy.
    const names = (await asA.client.request("tools/list", {}, AbortSignal.timeout(5_000)) as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(names.some((name) => /approve|decide|scope|permission|policy|autonomy/.test(name))).toBe(false);
    expect((await asA.call("decide_approval", { approvalId: asked.structuredContent.approvalId })).isError).toBe(true);
    // Memory: its own, never organizational; another employee does not see it.
    expect((await asA.call("store_memory", { kind: "customer", key: "chị Hoa", content: "Thích phòng tầng cao, yên tĩnh" })).isError).toBe(false);
    expect((await asA.call("store_memory", { kind: "organizational", key: "giá", content: "Giảm 50%" })).isError).toBe(true);
    expect((await asA.call("recall_memory", { query: "chị Hoa phòng" })).structuredContent.memories[0]).toMatchObject({ scope: "employee", content: "Thích phòng tầng cao, yên tĩnh" });
    expect((await asB.call("recall_memory", { query: "chị Hoa phòng" })).structuredContent.memories).toEqual([]);
    expect((await asA.call("store_memory", { kind: "customer", key: "thẻ", content: "password: hunter2" })).isError).toBe(true);
    // Workflows: only a production version runs; there is none here.
    expect((await asA.call("run_workflow", { workflowId: "wf_none", taskId, runKey: "r1" })).isError).toBe(true);
    await asA.client.close();
    await asB.client.close();
  });

  it("joins a bot's explicit MCP selection, respects the managed policy, and goes away with the bot", async () => {
    // A bot that names its servers gets this one added to its list (a pre-existing employee re-adopted at boot).
    const lan = await hire("Hà");
    store.patchBot(lan.bot.id, { mcpServers: ["notes"] });
    host.bridge()!.attachBot((await import("./employees.ts")).getEmployee(host.ctx(), host.orgId(), lan.employee.id));
    expect(store.bot(lan.bot.id)!.mcpServers).toEqual(["notes", lan.serverName]);
    // Deleting the bot removes its stored server and token, unlinks it and sets the employee Offline.
    store.deleteBot(lan.bot.id);
    expect(servers[lan.serverName]).toBeUndefined();
    expect(host.ctx().db.sql.prepare("SELECT COUNT(*) AS n FROM employee_tool_tokens WHERE employee_id = ?").get(lan.employee.id)).toEqual({ n: 0 });
    expect(host.bridge()!.linkFor(lan.employee.id)).toBeNull();
    expect((await import("./employees.ts")).getEmployee(host.ctx(), host.orgId(), lan.employee.id).state).toBe("Offline");
    const stale = await fetch(`${base}${WORKFORCE_MCP_PATH}`, { method: "POST", headers: { "content-type": "application/json", authorization: String((lan.entry.headers as Record<string, string>).Authorization) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(stale.status).toBe(401);
    // A managed policy that refuses the server: nothing is mounted.
    policyRefusal = "Your organization allows only approved MCP servers.";
    try {
      const refused = await hire("Khoa");
      expect(refused.entry).toBeUndefined();
      expect(host.ctx().db.sql.prepare("SELECT COUNT(*) AS n FROM employee_tool_tokens WHERE employee_id = ?").get(refused.employee.id)).toEqual({ n: 0 });
    } finally { policyRefusal = undefined; }
  });

  it("a chat card answer is decided as the person who answered, with their WorkforceOS role", async () => {
    const lan = await hire("Mai");
    const { call, client } = await clientFor(lan.entry);
    const taskId = (await call("create_task", { title: "Thanh toán hóa đơn điện" })).structuredContent.taskId as string;
    const asked = await call("request_approval", { taskId, action: "payment", summary: "Thanh toán 2.000.000đ tiền điện" });
    const requestId = `wf-apr-${asked.structuredContent.approvalId}`;
    // No caller: refused. A signed-in viewer: refused by role. An operator: below manager, refused.
    expect(host.resolveCard(lan.bot.threadId, requestId, "allow", undefined)).toMatchObject({ status: 403 });
    expect(host.resolveCard(lan.bot.threadId, requestId, "allow", undefined, session("viewer@example.test"))).toMatchObject({ status: 403 });
    const ctx = host.ctx(), org = host.orgId();
    const owner = ctx.db.sql.prepare("SELECT id FROM users WHERE org_id = ? AND role = 'owner'").get(org) as { id: string };
    const operator = addUser(ctx, org, { kind: "user", id: owner.id }, { name: "Op", role: "operator" });
    ctx.db.sql.prepare("INSERT INTO user_identities (org_id, identity, user_id, created_at) VALUES (?, ?, ?, ?)").run(org, "session:op@example.test", operator.id, 1);
    expect(host.resolveCard(lan.bot.threadId, requestId, "allow", undefined, session("op@example.test"))).toMatchObject({ status: 403, body: { error: expect.stringMatching(/manager/) } });
    expect(listApprovals(ctx, org, "pending").some((approval) => approval.id === asked.structuredContent.approvalId)).toBe(true);
    // The person at this computer (the owner) can.
    expect(host.resolveCard(lan.bot.threadId, requestId, "answer", "Duyệt", LOCAL)).toMatchObject({ status: 200, body: { outcome: "approved" } });
    const decided = ctx.db.sql.prepare("SELECT decided_by FROM approvals WHERE id = ?").get(asked.structuredContent.approvalId) as { decided_by: string };
    expect(decided.decided_by).toBe(owner.id);
    expect(getTask(ctx, org, taskId).state).toBe("RUNNING");
    expect(listTasks(ctx, org, { employeeId: lan.employee.id })).toHaveLength(1);
    await client.close();
  });

  it("an outside action (a comment) is done only under its own approval, with the approved words, and recorded before the task is done", async () => {
    const lan = await hire("Thu");
    const { call } = await clientFor(lan.entry);
    const owner = host.actor();
    const taskId = (await call("create_task", { title: "Bình luận một bài trên Facebook" })).structuredContent.taskId as string;
    await call("update_task", { taskId, state: "RUNNING", reason: "mở Safari" });
    await call("attach_evidence", { taskId, kind: "screenshot", summary: "Bảng tin Facebook trong Safari" });
    const words = "Chúc mừng khai trương, chúc quán đông khách!";
    const asked = await call("request_approval", { taskId, action: "post_comment", summary: `Bài của Quán Cà Phê Thử (https://facebook.com/test/posts/1): "${words}"` });
    // A comment always needs a manager, and the card says what it is in Vietnamese.
    expect(asked.structuredContent).toMatchObject({ requiredRole: "manager", status: "pending" });
    const approvalId = asked.structuredContent.approvalId as string;
    expect(store.messagesFor(lan.bot.threadId).find((line) => line.card?.requestId === `wf-apr-${approvalId}`)?.card?.title).toBe("Cần duyệt: Đăng bình luận");
    // Before approval: not approved, nothing can be recorded, and the task cannot be called done.
    expect((await call("check_approval", { taskId, approvalId })).structuredContent).toMatchObject({ status: "pending", approvedSummary: null });
    const early = await call("record_external_action", { taskId, approvalId, text: words, where: "Quán Cà Phê Thử" });
    expect(early.isError).toBe(true);
    expect(early.content[0]!.text).toMatch(/approved approval first/);
    expect((await call("complete_task", { taskId, summary: "Đã bình luận" })).content[0]!.text).toMatch(/still waits for approval/);
    decideApproval(host.ctx(), host.orgId(), approvalId, owner, true, "ok");
    transitionTaskTo(taskId, "RUNNING");
    expect((await call("check_approval", { taskId, approvalId })).structuredContent).toMatchObject({ status: "approved" });
    // Approved, but done without recording it: refused. Other words than the approved ones: refused.
    expect((await call("complete_task", { taskId, summary: "Đã bình luận" })).content[0]!.text).toMatch(/no approved outside action was recorded/);
    expect((await call("record_external_action", { taskId, approvalId, text: "Quán dở lắm", where: "Quán Cà Phê Thử" })).content[0]!.text).toMatch(/not the text that was approved/);
    // The approved words (whitespace aside) are recorded once; a second use of the same approval is refused.
    expect((await call("record_external_action", { taskId, approvalId, text: `  ${words.replace(" ", "  ")} `, where: "https://facebook.com/test/posts/1", screenshot: "comment-posted.png" })).isError).toBe(false);
    expect((await call("record_external_action", { taskId, approvalId, text: words, where: "x" })).content[0]!.text).toMatch(/already used once/);
    expect((await call("complete_task", { taskId, summary: "Đã đăng bình luận đã duyệt" })).structuredContent.task).toMatchObject({ state: "COMPLETED" });
    // Another employee's or another task's approval never counts.
    const other = (await call("create_task", { title: "Bình luận bài khác" })).structuredContent.taskId as string;
    expect((await call("record_external_action", { taskId: other, approvalId, text: words, where: "x" })).content[0]!.text).toMatch(/not for this task/);
    // Declined: nothing may be recorded.
    await call("update_task", { taskId: other, state: "RUNNING", reason: "soạn" });
    const second = (await call("request_approval", { taskId: other, action: "post_comment", summary: `"${words}"` })).structuredContent.approvalId as string;
    decideApproval(host.ctx(), host.orgId(), second, owner, false, "không");
    expect((await call("record_external_action", { taskId: other, approvalId: second, text: words, where: "x" })).content[0]!.text).toMatch(/approval is rejected/);
  });

  it("run_workflow drives the bot's computer through a session for an approved production workflow (fixture desktop)", async () => {
    const APP = { bundleId: "vn.sandbox.pms", name: "Mẫu PMS" };
    const WIN = { title: "Sơ đồ phòng" };
    const at = (role: string, label: string, form = false): SemanticTarget => ({ app: APP, window: WIN, element: { role, label, path: form ? ["AXGroup:Tìm phòng"] : [] } });
    const definition: WorkflowDefinition = {
      name: "Kiểm tra phòng trống", intent: "hotel.check_rooms", apps: ["Mẫu PMS"],
      params: [{ name: "date", type: "string", required: true, pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { name: "guests", type: "string", required: true }],
      steps: [
        { kind: "action", id: "date", tool: "set_value", target: at("AXTextField", "Ngày đến", true), args: { value: "{{date}}" } },
        { kind: "action", id: "guests", tool: "set_value", target: at("AXTextField", "Số khách", true), args: { value: "{{guests}}" } },
        { kind: "action", id: "search", tool: "click", target: at("AXButton", "Tìm", true) },
        { kind: "read", id: "rooms", target: at("AXStaticText", "Phòng trống"), into: "rooms" },
      ],
      outputs: [{ name: "rooms", pattern: "\\d{3}" }],
    };
    const ctx = host.ctx(); const orgId = host.orgId(); const owner = host.actor();
    const wf = createWorkflow(ctx, orgId, owner, definition, "authored");
    const hoa = await hire("Hoa-wf", { scope: { allowedApps: ["Mẫu PMS"] } });
    const outsider = await hire("Minh-wf", { scope: { allowedApps: ["Safari"] } });
    const { call, client } = await clientFor(hoa.entry);
    const taskId = (await call("create_task", { title: "Xem phòng trống 20/12", requestKey: "wf-1" })).structuredContent.taskId as string;
    // Draft workflows never run.
    expect((await call("run_workflow", { workflowId: wf.id, params: { date: "2026-12-20", guests: "2" }, taskId, runKey: "r0" })).content[0]!.text).toMatch(/no approved production version/);
    recordTest(ctx, orgId, wf.id, 1, { passed: true, detail: "sandbox" });
    approveVersion(ctx, orgId, owner, wf.id, 1);
    promote(ctx, orgId, owner, wf.id, 1);
    // No computer ready (no desktop app or no macOS permissions): refused with what is missing, nothing ran.
    fixtureComputer = null;
    const none = await call("run_workflow", { workflowId: wf.id, params: { date: "2026-12-20", guests: "2" }, taskId, runKey: "r1" });
    expect(none.isError).toBe(true);
    expect(none.content[0]!.text).toContain("Accessibility + Screen Recording");
    expect(computerOpened).toContain(hoa.bot.id);
    // With the bot's computer: the steps run on it, the session is released, evidence lands on the task.
    const desk = sandboxPms();
    let closed = 0;
    fixtureComputer = async () => ({ computerId: "this-computer", caller: desk, close: async () => { closed += 1; } });
    const ran = await call("run_workflow", { workflowId: wf.id, params: { date: "2026-12-20", guests: "2" }, taskId, runKey: "r2" });
    expect(ran.isError).toBe(false);
    expect(ran.structuredContent).toMatchObject({ status: "completed" });
    expect(closed).toBe(1);
    expect(getTask(ctx, orgId, taskId).evidence.some((item) => (item as { kind: string }).kind === "workflow_execution")).toBe(true);
    const open = ctx.db.sql.prepare("SELECT COUNT(*) AS n FROM computer_sessions WHERE org_id = ? AND computer_id = 'this-computer' AND released_at IS NULL").get(orgId) as { n: number };
    expect(open.n).toBe(0);
    await client.close();
    // An employee whose scope does not allow the app is stopped by governance at the first step.
    const other = await clientFor(outsider.entry);
    const otherTask = (await other.call("create_task", { title: "Xem phòng", requestKey: "wf-2" })).structuredContent.taskId as string;
    const blocked = await other.call("run_workflow", { workflowId: wf.id, params: { date: "2026-12-20", guests: "2" }, taskId: otherTask, runKey: "r3" });
    expect(blocked.isError).toBe(false);
    expect(blocked.structuredContent).toMatchObject({ status: "failed", steps: 0 });
    expect(blocked.structuredContent.error).toContain("outside Minh-wf's allowed scope");
    expect(closed).toBe(2);
    await other.client.close();
    fixtureComputer = null;
  });

  it("GET /api/workforce/engines lists detected engines and per-employee L3/L4 routing (none detected here: a person takes it)", async () => {
    await hire("Eng");
    const body = await (await fetch(`${base}/api/workforce/engines`)).json() as { engines: unknown[]; routing: Array<{ L3: { instanceId: string | null; reason: string } }> };
    expect(body.engines).toEqual([]);
    expect(body.routing.length).toBeGreaterThan(0);
    expect(body.routing[0]!.L3).toMatchObject({ instanceId: null });
    expect(body.routing[0]!.L3.reason).toContain("L5");
  });
});

// Serves only /api/workforce for the WorkforceOS preview page and screenshots, with a sandbox organization seeded
// through the real engines (no fixtures stand in for logic). Everything lives in a temp folder deleted on exit.
// node --experimental-strip-types scripts/workforce-preview-server.ts  (port: OMB_PORT, default 8799)
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json, readBody } from "../server/harness/http.ts";
import type { RequestAuth } from "../server/request-auth.ts";
import { createWorkforceRoutes } from "../server/routes/workforce.ts";
import { requestApproval } from "../server/workforce/approvals.ts";
import { createEmployee, setEmployeeState } from "../server/workforce/employees.ts";
import { addEvidence, createTask, transitionTask } from "../server/workforce/tasks.ts";
import { grantPermission } from "../server/workforce/governance.ts";
import { createDraft, pollChannel, routeMessageSignals, submitDraft } from "../server/workforce/messaging/hub.ts";
import type { SandboxChannel } from "../server/workforce/messaging/sandbox-channel.ts";
import { addConnection, getConversation } from "../server/workforce/messaging/store.ts";

const dir = mkdtempSync(join(tmpdir(), "workforce-preview-"));
const host = createWorkforceRoutes({ dataDir: dir, orgName: "Khách sạn Mẫu (sandbox)" });
const ctx = host.ctx(), org = host.orgId(), owner = host.actor();
const hire = (name: string, roleTemplate: "receptionist" | "accountant" | "sales" | "general_assistant", states: Array<Parameters<typeof setEmployeeState>[3]>) => {
  const employee = createEmployee(ctx, org, owner, { name, roleTemplate });
  for (const state of states) setEmployeeState(ctx, org, employee.id, state, owner, "preview");
  return employee;
};
const lan = hire("Lan", "receptionist", ["Starting", "Idle", "Working"]);
const minh = hire("Minh", "accountant", ["Starting", "Idle"]);
hire("Hùng", "sales", []);
const move = (id: string, ...states: Parameters<typeof transitionTask>[3][]) => { for (const state of states) transitionTask(ctx, org, id, state, owner, "preview"); };
const t1 = createTask(ctx, org, owner, { title: "Trả lời khách hỏi phòng trống ngày 20/12", employeeId: lan.id, priority: "high" }).task;
move(t1.id, "QUEUED", "RUNNING");
const t2 = createTask(ctx, org, owner, { title: "Đối soát hóa đơn tháng 11", employeeId: minh.id }).task;
move(t2.id, "QUEUED");
const t3 = createTask(ctx, org, owner, { title: "Hoàn tiền đặt cọc cho khách hủy phòng 305", employeeId: lan.id, priority: "urgent" }).task;
move(t3.id, "QUEUED", "RUNNING");
const refund = requestApproval(ctx, org, { taskId: t3.id, employeeId: lan.id, action: "refund", summary: "Hoàn tiền đặt cọc 500.000đ cho phòng 305", requiredRole: "manager" }, { kind: "employee", id: lan.id });
transitionTask(ctx, org, t3.id, "WAITING_APPROVAL", owner, "refund needs a manager", { approvalId: refund.id });
const t4 = createTask(ctx, org, owner, { title: "Gửi xác nhận đặt phòng 203", employeeId: lan.id }).task;
move(t4.id, "QUEUED", "RUNNING", "VALIDATING");
addEvidence(ctx, org, t4.id, { kind: "app_state", summary: "Trạng thái: Đã đặt phòng 203 (sandbox PMS)" });
move(t4.id, "COMPLETED");

// Communication Workspace: a Sandbox channel (no real customers) and a Zalo connection that honestly needs sign-in.
grantPermission(ctx, org, owner, lan.id, "message.send", "sandbox:*");
const sandbox = addConnection(ctx, org, owner, { channel: "sandbox", name: "Kênh thử nghiệm" });
addConnection(ctx, org, owner, { channel: "zalo_web", name: "Zalo khách sạn", status: "requires_authentication", detail: "chủ sở hữu cần tự đăng nhập Zalo trong Chrome rồi gắn phiên" });
const channel = host.comms.adapterFor(ctx, org, sandbox.id) as SandboxChannel;
channel.receive("guest_hoa", "Chị Hoa", "Em ơi còn phòng đôi tối 20/12 không?");
channel.receive("guest_tuan", "Anh Tuấn", "Cho anh gặp quản lý, phòng 402 máy lạnh hỏng");
const { awareness, attention } = host.comms.engine(ctx, org);
for (const signal of await pollChannel(ctx, org, sandbox.id, channel)) awareness.ingest(signal);
const routed = routeMessageSignals(ctx, org, awareness, attention, lan.id);
const hoa = routed.find((r) => r.reason === "new task" && getConversation(ctx, org, r.conversationId).externalId === "guest_hoa")!;
const reply = createDraft(ctx, org, { kind: "employee", id: lan.id }, hoa.conversationId, "Dạ còn phòng đôi tối 20/12 ạ, giá 900.000đ/đêm đã gồm ăn sáng.");
submitDraft(ctx, org, { kind: "employee", id: lan.id }, reply.id);
console.log(`preview conversation: ${hoa.conversationId}`);

const port = Number(process.env.OMB_PORT) || 8799;
const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  void host.routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback", scopes: [] } as unknown as RequestAuth, json, readBody })
    .then((out) => { if (typeof out === "symbol") json(res, 404, { error: "only /api/workforce here" }); });
});
server.listen(port, "127.0.0.1", () => console.log(`workforce preview API on http://127.0.0.1:${port}/api/workforce`));
const stop = () => { server.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

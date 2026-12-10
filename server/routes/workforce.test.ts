import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { json, readBody } from "../harness/http.ts";
import { createWorkforceRoutes } from "./workforce.ts";
import type { RequestAuth } from "../request-auth.ts";

let server: Server;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "workforce-routes-"));

beforeAll(async () => {
  const host = createWorkforceRoutes({ dataDir: dir });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Tests pick the caller with x-test-session (an app session email) and x-test-admin; no header = the local owner.
    const email = req.headers["x-test-session"];
    const auth = (typeof email === "string"
      ? { kind: "session", via: "cookie", session: { id: `ses_${email}`, email }, scopes: req.headers["x-test-admin"] === "1" ? ["admin"] : [] }
      : { kind: "loopback", scopes: [] }) as unknown as RequestAuth;
    void host.routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody }).then((out) => {
      if (typeof out === "symbol") json(res, 404, { error: "pass" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/api/workforce`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const call = async (path: string, init: { method?: string; body?: unknown; as?: string; admin?: boolean } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", ...(init.as ? { "x-test-session": init.as } : {}), ...(init.admin ? { "x-test-admin": "1" } : {}) };
  const response = await fetch(`${base}${path}`, { method: init.method ?? "GET", headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
  return { status: response.status, body: await response.json() as Record<string, any> };
};

describe("/api/workforce", () => {
  it("bootstraps an organization and runs the employee and task lifecycle over HTTP", async () => {
    const overview = await call("");
    expect(overview.status).toBe(200);
    expect(overview.body.org.name).toBe("Tổ chức của tôi");
    expect(overview.body.metrics.tokensPerSuccessfulTask).toBeNull();
    const created = await call("/employees", { method: "POST", body: { name: "Lan", roleTemplate: "receptionist" } });
    expect(created.status).toBe(201);
    const lan = created.body.employee;
    expect(lan.state).toBe("Offline");
    expect((await call("/employees", { method: "POST", body: { name: "", roleTemplate: "nope" } })).status).toBe(400);
    expect((await call(`/employees/${lan.id}/state`, { method: "POST", body: { state: "Working" } })).status).toBe(409);
    expect((await call(`/employees/${lan.id}/state`, { method: "POST", body: { state: "Starting" } })).body.employee.state).toBe("Starting");
    const task = await call("/tasks", { method: "POST", body: { title: "Trả lời khách hỏi phòng", employeeId: lan.id, idempotencyKey: "k1" } });
    expect(task.status).toBe(201);
    expect((await call("/tasks", { method: "POST", body: { title: "Trả lời khách hỏi phòng", employeeId: lan.id, idempotencyKey: "k1" } })).body.duplicate).toBe(true);
    const id = task.body.task.id;
    expect((await call(`/tasks/${id}/transition`, { method: "POST", body: { to: "QUEUED", expectedVersion: task.body.task.version } })).status).toBe(200);
    expect((await call(`/tasks/${id}/transition`, { method: "POST", body: { to: "RUNNING", expectedVersion: task.body.task.version } })).status).toBe(409);
    expect((await call(`/tasks/${id}/transition`, { method: "POST", body: { to: "COMPLETED" } })).status).toBe(409);
    const detail = await call(`/tasks/${id}`);
    expect(detail.body.events.map((e: { to: string }) => e.to)).toEqual(["RECEIVED", "QUEUED"]);
    expect((await call("/tasks?state=QUEUED")).body.tasks).toHaveLength(1);
    expect((await call("/kill-switch", { method: "POST", body: { on: true } })).body.org.killSwitch).toBe(true);
    const audit = await call("/audit");
    expect(audit.body.verify.ok).toBe(true);
    expect((await call("/nope")).status).toBe(404);
  });
  it("maps app sessions to WorkforceOS roles and enforces them", async () => {
    expect((await call("/me")).body.user.role).toBe("owner");
    const admin = await call("/me", { as: "an@hotel.vn", admin: true });
    expect(admin.body).toMatchObject({ user: { role: "admin" }, identity: "session:an@hotel.vn" });
    expect((await call("/me", { as: "binh@hotel.vn" })).body.user.role).toBe("viewer");
    expect((await call("/tasks", { method: "POST", body: { title: "x" }, as: "binh@hotel.vn" })).status).toBe(403);
    expect((await call("/employees", { method: "POST", body: { name: "Mai", roleTemplate: "sales" }, as: "binh@hotel.vn" })).status).toBe(403);
    expect((await call("/members", { method: "POST", body: { identity: "session:binh@hotel.vn", name: "Bình", role: "operator" }, as: "an@hotel.vn", admin: true })).status).toBe(200);
    expect((await call("/tasks", { method: "POST", body: { title: "Dọn phòng 305" }, as: "binh@hotel.vn" })).status).toBe(201);
    expect((await call("/employees", { method: "POST", body: { name: "Mai", roleTemplate: "sales" }, as: "binh@hotel.vn" })).status).toBe(403);
    // An app admin linked as operator is only an operator inside WorkforceOS; nobody changes their own role.
    expect((await call("/members", { method: "POST", body: { identity: "session:an@hotel.vn", name: "An", role: "operator" } })).status).toBe(200);
    expect((await call("/me", { as: "an@hotel.vn", admin: true })).body.user.role).toBe("operator");
    expect((await call("/members", { method: "POST", body: { identity: "session:an@hotel.vn", name: "An", role: "owner" }, as: "an@hotel.vn", admin: true })).status).toBe(403);
    expect((await call("/members", { method: "POST", body: { identity: "session:binh@hotel.vn", name: "Bình", role: "owner" } })).status).toBe(200);
    const members = (await call("/members")).body.members as Array<{ identity: string | null; role: string }>;
    expect(members.find((m) => m.identity === "session:binh@hotel.vn")?.role).toBe("owner");
    const audit = (await call("/audit")).body.events as Array<{ action: string }>;
    expect(audit.map((e) => e.action)).toEqual(expect.arrayContaining(["user.first_sign_in", "user.role"]));
  });
  it("reopens the same organization after a restart", async () => {
    const again = createWorkforceRoutes({ dataDir: dir });
    expect(again.orgId()).toBeTruthy();
    const first = (await call("")).body.org.id;
    expect(again.orgId()).toBe(first);
  });
  it("communication workspace: sandbox inbound -> task, draft -> approval -> send; Zalo honest about sign-in", async () => {
    const lan = (await call("/employees", { method: "POST", body: { name: "Hà", roleTemplate: "receptionist" } })).body.employee;
    const sandbox = (await call("/comms/connections", { method: "POST", body: { channel: "sandbox", name: "Thử nghiệm" } })).body.connection;
    expect(sandbox.status).toBe("sandbox");
    const zalo = (await call("/comms/connections", { method: "POST", body: { channel: "zalo_web", name: "Zalo OA" } })).body.connection;
    expect(zalo).toMatchObject({ status: "requires_authentication", requiresCredentials: true });
    expect((await call("/comms/connections", { method: "POST", body: { channel: "email", name: "Mail" } })).body.connection.status).toBe("unsupported");
    expect((await call(`/comms/connections/${zalo.id}/poll`, { method: "POST", body: {} })).status).toBe(409);
    expect((await call(`/comms/connections/${zalo.id}/attach`, { method: "POST", body: { devtools: "http://203.0.113.5:9222" } })).body.connection.status).toBe("disconnected");
    await call(`/comms/sandbox/${sandbox.id}/inbound`, { method: "POST", body: { thread: "t1", name: "Chị Mai", text: "Cho chị đặt phòng 2 đêm" } });
    const polled = await call(`/comms/connections/${sandbox.id}/poll`, { method: "POST", body: { employeeId: lan.id } });
    expect(polled.body.routed).toEqual([expect.objectContaining({ reason: "new task" })]);
    const conversationId = polled.body.routed[0].conversationId;
    // A viewer can read but not write.
    expect((await call(`/comms/conversations/${conversationId}`, { as: "viewer@x.vn" })).status).toBe(200);
    expect((await call(`/comms/conversations/${conversationId}/drafts`, { method: "POST", body: { text: "Dạ" }, as: "viewer@x.vn" })).status).toBe(403);
    const draft = (await call(`/comms/conversations/${conversationId}/drafts`, { method: "POST", body: { text: "Dạ em giữ phòng cho chị ạ" } })).body.draft;
    // The owner writing is the approver; the send goes through policy and is verified in the channel.
    expect((await call(`/comms/drafts/${draft.id}/submit`, { method: "POST" })).body.draft.status).toBe("approved");
    const sent = await call(`/comms/drafts/${draft.id}/send`, { method: "POST" });
    expect(sent.body.draft.status).toBe("sent");
    const detail = await call(`/comms/conversations/${conversationId}`);
    expect(detail.body.messages.map((m: { status: string }) => m.status)).toEqual(["received", "verified"]);
    expect((await call(`/comms/conversations/${conversationId}/control`, { method: "POST", body: { control: "human_controlled" } })).body.conversation.status).toBe("handed_off");
    const overview = await call("/comms");
    expect(overview.body.policy.defaultControl).toBe("approval_required");
    expect(overview.body.connections).toHaveLength(3);
  });
});

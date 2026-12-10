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
    void host.routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback", scopes: [] } as unknown as RequestAuth, json, readBody }).then((out) => {
      if (typeof out === "symbol") json(res, 404, { error: "pass" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/api/workforce`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const response = await fetch(`${base}${path}`, { method: init.method ?? "GET", headers: { "content-type": "application/json" }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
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
  it("reopens the same organization after a restart", async () => {
    const again = createWorkforceRoutes({ dataDir: dir });
    expect(again.orgId()).toBeTruthy();
    const first = (await call("")).body.org.id;
    expect(again.orgId()).toBe(first);
  });
});

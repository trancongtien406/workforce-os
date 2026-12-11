// WorkforceOS in upstream's New bot route: body.workforce (role template, skills, scope, autonomy, approval policy) is
// checked before the bot is made, and making the bot makes its linked employee, with its tools mounted.
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { WireBot } from "../../shared/wire.ts";
import { DATA_DIR, type AppConfig } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import type { RequestAuth } from "../request-auth.ts";
import { Store, type BotRecord } from "../store.ts";
import { employeeServerName } from "../workforce/agent-tools.ts";
import { getEmployee } from "../workforce/employees.ts";
import { createBotCreateRoutes, type BotCreateRouteDeps } from "./bots-create.ts";
import { PASS, type RouteContext } from "./table.ts";
import { createWorkforceRoutes } from "./workforce.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };
beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

function fixture(withWorkforce = true) {
  const store = new Store(() => sonnet);
  const servers: Record<string, unknown> = {};
  const host = createWorkforceRoutes({ dataDir: mkdtempSync(join(tmpdir(), "wf-newbot-")), store, mcp: { servers: () => servers, persist: (next) => Object.assign(servers, next), baseUrl: () => "http://127.0.0.1:1" } });
  const deps = {
    store, cfg: {} as AppConfig, presetStore: { resolve: () => null }, orgInstallStatuses: () => new Map(), hostedWorkspace: false, hostedFullAccessRefusal: "", desktopManaged: true,
    maxWorkspaceBots: 100, paused: () => false, cloudOwnerKey: null, hostedModels: null, cloudRoutineAuthors: null, routines: () => null, storedAvatarExists: () => false,
    defaultSelection: async () => sonnet, checkedModelSelection: (raw: unknown) => ({ ok: true, selection: raw as ModelSelection }), cloudOwnerSession: () => false,
    wireBot: (record: BotRecord) => record as unknown as WireBot, ...(withWorkforce ? { workforce: host.newBot } : {}),
  } as unknown as BotCreateRouteDeps;
  const handler = createBotCreateRoutes(deps);
  const post = async (body: Record<string, unknown>) => {
    const sent: Array<{ status: number; body: any }> = [];
    const out = await handler({
      req: { headers: {} } as unknown as IncomingMessage, res: {} as ServerResponse, url: new URL("http://localhost/api/bots"), path: "/api/bots", method: "POST",
      auth: { kind: "loopback", scopes: ["admin"] } as RequestAuth,
      json: ((_res: ServerResponse, status: number, response: unknown) => { sent.push({ status, body: response }); }) as RouteContext["json"],
      readBody: (async () => body) as RouteContext["readBody"],
    });
    expect(out).not.toBe(PASS);
    return sent[0]!;
  };
  return { store, host, servers, post };
}

describe("New bot with a WorkforceOS role", () => {
  it("makes the bot and its linked employee with the chosen template, skills, scope, autonomy and approvals", async () => {
    const fx = fixture();
    const sent = await fx.post({ name: "Thu", workforce: {
      roleTemplate: "accountant", skills: ["reconciliation", "report_generation"],
      scope: { allowedApps: ["misa"], allowedDomains: ["misa.vn"], allowedFolders: ["/Users/ke-toan/hoa-don"] },
      autonomy: "supervised", approvalPolicy: { requireApprovalFor: ["payment", "refund"] },
    } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const employeeId = sent.body.workforce.employeeId as string;
    const employee = getEmployee(fx.host.ctx(), fx.host.orgId(), employeeId);
    expect(employee).toMatchObject({ name: "Thu", roleTemplate: "accountant", roleTitle: "Kế toán", skills: ["reconciliation", "report_generation"], autonomy: "supervised",
      scope: { allowedApps: ["misa"], allowedDomains: ["misa.vn"], allowedFolders: ["/Users/ke-toan/hoa-don"] }});
    // Asked for payment and refund; permission and policy changes always need a person, whatever New bot says.
    expect(employee.approvalPolicy.requireApprovalFor).toEqual(expect.arrayContaining(["payment", "refund", "permission_change", "policy_change"]));
    expect(fx.host.bridge()!.linkFor(employeeId)).toMatchObject({ botId: sent.body.bot.id });
    expect(fx.servers[employeeServerName(sent.body.bot.id)]).toMatchObject({ type: "http", bot: sent.body.bot.id });
    expect(fx.store.bot(sent.body.bot.id)!.name).toBe("Thu");
    // The bot is told it is this employee and how to use its tools (without it a live Codex turn never called them).
    const soul = fx.store.bot(sent.body.bot.id)!.soul ?? "";
    expect(soul).toContain("Kế toán");
    expect(soul).toContain("create_task");
    expect(soul).toContain("request_approval");
    // Outside actions (a comment, a post) are drafted, approved with the exact words, then done and recorded; no CAPTCHA bypass.
    expect(soul).toContain("post_comment");
    expect(soul).toContain("record_external_action");
    expect(soul).toContain("Không vượt CAPTCHA");
    // Its bot exists, so the employee is on duty: a fresh employee is Offline and its tools would refuse all work.
    expect(employee.state).toBe("Idle");
  });

  it("puts an employee allowed the person's real browser on This computer (upstream's own place setting); others stay on Auto", async () => {
    const fx = fixture();
    const safari = await fx.post({ name: "Lan", workforce: { roleTemplate: "receptionist", scope: { allowedApps: ["browser", "Safari"], allowedDomains: ["facebook.com"] } } });
    expect(safari.status, JSON.stringify(safari.body)).toBe(201);
    expect(fx.store.bot(safari.body.bot.id)!.computer).toBe("local");
    const web = await fx.post({ name: "Mai", workforce: { roleTemplate: "receptionist", scope: { allowedApps: ["browser", "pms"] } } });
    expect(fx.store.bot(web.body.bot.id)!.computer).toBeUndefined();
  });

  it("refuses invalid WorkforceOS fields before any bot is made; a plain New bot is unchanged", async () => {
    const fx = fixture();
    const before = fx.store.bots.length;
    expect((await fx.post({ name: "X", workforce: { roleTemplate: "pilot" } })).status).toBe(400);
    expect((await fx.post({ name: "X", workforce: { roleTemplate: "sales", autonomy: "god_mode" } })).status).toBe(400);
    expect(fx.store.bots.length).toBe(before);
    const plain = await fx.post({ name: "Ada" });
    expect(plain.status).toBe(201);
    expect(plain.body.workforce).toBeUndefined();
    expect(fx.host.bridge()!.linkFor("none")).toBeNull();
    // Without WorkforceOS on the server, asking for it is refused rather than ignored.
    expect((await fixture(false).post({ name: "Y", workforce: { roleTemplate: "blank" } })).status).toBe(400);
  });
});

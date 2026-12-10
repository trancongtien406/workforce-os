// The Zalo Web Application Skill against a local fixture page in a real headless Chrome (DevTools protocol). The
// fixture mimics the structure of the Zalo web app; it is not the live site.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideApproval } from "../../approvals.ts";
import { AttentionEngine } from "../../attention.ts";
import { AwarenessEngine } from "../../awareness.ts";
import type { Actor } from "../../core.ts";
import { setEmployeeState } from "../../employees.ts";
import { grantPermission } from "../../governance.ts";
import { getTask } from "../../tasks.ts";
import { seedOrg, testCtx } from "../../testing/fixtures.ts";
import { checkConnection, createDraft, dispatchDraft, pollChannel, routeMessageSignals, submitDraft } from "../hub.ts";
import { addConnection, getConversation, listMessages } from "../store.ts";
import { CdpPage } from "./cdp.ts";
import { ZaloWebSkill } from "./skill.ts";

const CHROME = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
const fixtureHtml = readFileSync(new URL("./fixture.html", import.meta.url), "utf8");

let server: Server;
let chrome: ChildProcess;
let profile = "";
let base = "";
let page: CdpPage;

beforeAll(async () => {
  if (!CHROME) return;
  server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(fixtureHtml); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
  profile = mkdtempSync(join(tmpdir(), "wf-zalo-chrome-"));
  chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, base], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 50));
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  for (let i = 0; ; i++) {
    try { page = await CdpPage.attach(`http://127.0.0.1:${port}`, base); break; } catch (error) { if (i > 100) throw error; await new Promise((r) => setTimeout(r, 50)); }
  }
}, 30_000);

afterAll(async () => {
  await page?.close();
  if (chrome && chrome.exitCode === null) await new Promise<void>((resolve) => { chrome.once("exit", () => resolve()); chrome.kill(); });
  server?.close();
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.skipIf(!CHROME)("Zalo Web Application Skill (local fixture, real Chrome)", () => {
  it("reports sign-in honestly and never tries to log in", async () => {
    await page.navigate(`${base}?login=1`);
    const skill = new ZaloWebSkill(page, {}, 1000);
    expect(await skill.status()).toMatchObject({ status: "requires_authentication" });
    await expect(skill.detectNew()).rejects.toThrow(/sign in themselves/);
    await page.navigate(base);
    expect((await skill.status()).status).toBe("connected");
  });

  it("detects new messages, reads, searches, sends and verifies", async () => {
    await page.navigate(base);
    const skill = new ZaloWebSkill(page);
    expect(await skill.detectNew()).toEqual([{ externalId: "u_1001", name: "Chị Hoa", preview: "Em ơi còn phòng đôi tối 20/12 không?", unread: 1 }]);
    const messages = await skill.readConversation("u_1001");
    expect(messages).toEqual([expect.objectContaining({ externalId: "m1", author: "Chị Hoa", direction: "inbound", text: "Em ơi còn phòng đôi tối 20/12 không?" })]);
    expect((await skill.search("minh")).map((t) => t.externalId)).toEqual(["u_1002"]);
    expect(await skill.send("u_1002", "Dạ khách sạn chào anh ạ")).toEqual({ ok: true });
    expect(await skill.verifySent("u_1002", "Dạ khách sạn chào anh ạ")).toEqual({ verified: true, detail: "message visible in the conversation" });
    expect(await skill.send("u_1002", "Tin này sẽ lỗi [fail]")).toEqual({ ok: true });
    expect((await skill.verifySent("u_1002", "Tin này sẽ lỗi [fail]")).verified).toBe(false);
  });

  it("detects a person taking over: a reply sent from another device, or text typed in the composer", async () => {
    await page.navigate(base);
    const skill = new ZaloWebSkill(page);
    expect(await skill.detectHumanTakeover("u_1002", ["Dạ cảm ơn anh!"])).toEqual({ takenOver: false, reason: "" });
    await page.evaluate(`window.fixture.humanReply("u_1002", "Anh ơi em là quản lý đây")`);
    expect((await skill.detectHumanTakeover("u_1002", ["Dạ cảm ơn anh!"])).takenOver).toBe(true);
    await page.evaluate(`window.fixture.humanTypes("đang gõ...")`);
    expect((await skill.detectHumanTakeover("u_1002", ["Dạ cảm ơn anh!", "Anh ơi em là quản lý đây"])).reason).toMatch(/typing/);
    expect(await skill.send("u_1002", "Dạ")).toEqual({ ok: false, error: "the composer already has text someone else typed" });
  });

  it("end to end: Zalo message -> awareness -> attention -> task -> draft -> approval -> send -> verified evidence", async () => {
    await page.navigate(base);
    const ctx = testCtx();
    const seed = seedOrg(ctx);
    const org = seed.org.id;
    const sys: Actor = { kind: "system", id: "t" };
    const lan = seed.employee();
    setEmployeeState(ctx, org, lan.id, "Starting", sys);
    setEmployeeState(ctx, org, lan.id, "Idle", sys);
    grantPermission(ctx, org, seed.ownerActor, lan.id, "message.send", "zalo_web:*");
    const conn = addConnection(ctx, org, seed.ownerActor, { channel: "zalo_web", name: "Zalo khách sạn" });
    const skill = new ZaloWebSkill(page);
    expect((await checkConnection(ctx, org, conn.id, skill)).status).toBe("connected");
    const awareness = new AwarenessEngine(ctx, org, { debounceMs: 0 });
    const attention = new AttentionEngine(ctx, org);
    for (const signal of await pollChannel(ctx, org, conn.id, skill)) awareness.ingest(signal);
    const [routed] = routeMessageSignals(ctx, org, awareness, attention, lan.id);
    expect(routed!.reason).toBe("new task");
    // A second poll sees the same message: no new signal.
    expect(await pollChannel(ctx, org, conn.id, skill)).toEqual([]);
    const emp: Actor = { kind: "employee", id: lan.id };
    const draft = submitDraft(ctx, org, emp, createDraft(ctx, org, emp, routed!.conversationId, "Dạ còn phòng đôi tối 20/12 ạ.").id);
    expect(draft.status).toBe("pending_approval");
    decideApproval(ctx, org, draft.approvalId!, seed.ownerActor, true);
    const sent = await dispatchDraft(ctx, org, emp, draft.id, skill);
    expect(sent.draft.status).toBe("sent");
    const conv = getConversation(ctx, org, routed!.conversationId);
    expect(listMessages(ctx, org, conv.id).at(-1)).toMatchObject({ direction: "outbound", status: "verified", byHuman: false });
    expect(getTask(ctx, org, routed!.taskId!).state).toBe("COMPLETED");
    // The customer writes again; a new message in the open conversation becomes a new task.
    await page.evaluate(`window.fixture.receive("u_1001", "Chị Hoa", "Vậy chị đặt 1 phòng nhé")`);
    for (const signal of await pollChannel(ctx, org, conn.id, skill)) awareness.ingest(signal);
    const [next] = routeMessageSignals(ctx, org, awareness, attention, lan.id);
    expect(next).toMatchObject({ reason: "new task" });
    expect(next!.taskId).not.toBe(routed!.taskId);
  }, 30_000);
});

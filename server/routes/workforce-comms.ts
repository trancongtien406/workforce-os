// /api/workforce/comms: the Communication Workspace. Live channel adapters are held in memory per connection: a Zalo
// connection gets one only when the owner points WorkforceOS at a Chrome on this computer that they signed in to
// themselves; until then it reports "requires_authentication" and nothing can be sent through it.
import type { ServerResponse } from "node:http";
import { CHANNELS, CONTROL_MODES, type Channel, type Consent, type ControlMode, type MessagingPolicy } from "../../shared/workforce/messaging.ts";
import { AttentionEngine } from "../workforce/attention.ts";
import { AwarenessEngine } from "../workforce/awareness.ts";
import { WorkforceError, type Actor, type Ctx } from "../workforce/core.ts";
import { getEmployee } from "../workforce/employees.ts";
import { requireRoleIfPerson, requireUser } from "../workforce/org.ts";
import type { ChannelAdapter } from "../workforce/messaging/adapter.ts";
import { checkConnection, createDraft, dispatchDraft, pollChannel, routeMessageSignals, submitDraft, syncDraft } from "../workforce/messaging/hub.ts";
import { SandboxChannel } from "../workforce/messaging/sandbox-channel.ts";
import { addConnection, getConnection, getConversation, getDraft, getMessagingPolicy, listConnections, listConversations, listDrafts, listMessages, patchConversation, recordConnectionCheck, setControl, setMessagingPolicy } from "../workforce/messaging/store.ts";
import { CdpPage } from "../workforce/messaging/zalo/cdp.ts";
import { ZaloWebSkill } from "../workforce/messaging/zalo/skill.ts";

type Json = (res: ServerResponse, status: number, body: unknown) => void;

export class CommsHost {
  adapters = new Map<string, ChannelAdapter>();
  private engines = new Map<string, { awareness: AwarenessEngine; attention: AttentionEngine }>();
  engine(ctx: Ctx, orgId: string) {
    let found = this.engines.get(orgId);
    if (!found) { found = { awareness: new AwarenessEngine(ctx, orgId, { debounceMs: 0 }), attention: new AttentionEngine(ctx, orgId) }; this.engines.set(orgId, found); }
    return found;
  }
  adapterFor(ctx: Ctx, orgId: string, connectionId: string): ChannelAdapter {
    const connection = getConnection(ctx, orgId, connectionId);
    let adapter = this.adapters.get(connectionId);
    if (!adapter && connection.channel === "sandbox") { adapter = new SandboxChannel(); this.adapters.set(connectionId, adapter); }
    if (!adapter) throw new WorkforceError("conflict", connection.channel === "zalo_web" ? "Zalo chưa kết nối: chủ sở hữu cần tự đăng nhập Zalo trong Chrome rồi gắn phiên (requires_authentication)" : `channel ${connection.channel} is not supported for sending yet`);
    return adapter;
  }
}

export function syncApprovalDrafts(ctx: Ctx, orgId: string, approvalId: string): void {
  for (const draft of listDrafts(ctx, orgId)) if (draft.approvalId === approvalId) syncDraft(ctx, orgId, draft.id);
}

const str = (value: unknown, field: string, max = 4000): string => {
  if (typeof value !== "string" || !value.trim()) throw new WorkforceError("invalid", `${field} is required`);
  return value.slice(0, max);
};

export async function handleComms(host: CommsHost, c: Ctx, orgId: string, actor: Actor, parts: string[], method: string, body: () => Promise<Record<string, unknown>>, json: Json, res: ServerResponse): Promise<boolean> {
  const [, kind, id, sub] = parts;
  if (!kind && method === "GET") {
    requireUser(c, orgId, actor, "viewer");
    for (const draft of listDrafts(c, orgId)) if (draft.status === "pending_approval") syncDraft(c, orgId, draft.id);
    json(res, 200, { connections: listConnections(c, orgId), conversations: listConversations(c, orgId), policy: getMessagingPolicy(c, orgId), drafts: listDrafts(c, orgId).filter((d) => ["pending_approval", "approved", "blocked", "failed"].includes(d.status)) });
    return true;
  }
  if (kind === "policy" && method === "PUT") { json(res, 200, { policy: setMessagingPolicy(c, orgId, actor, (await body()) as Partial<MessagingPolicy>) }); return true; }
  if (kind === "connections") {
    if (!id && method === "POST") {
      const input = await body();
      if (!CHANNELS.includes(input.channel as Channel)) throw new WorkforceError("invalid", "unknown channel");
      const channel = input.channel as Channel;
      const connection = addConnection(c, orgId, actor, { channel, name: str(input.name, "name", 120), ...(channel === "email" ? { status: "unsupported" as const, detail: "email replies are not supported yet (inbound email uses the IMAP watcher)" } : channel === "zalo_web" ? { status: "requires_authentication" as const, detail: "the owner must sign in to Zalo in Chrome themselves, then attach the session" } : {}) });
      json(res, 201, { connection });
      return true;
    }
    if (id && sub === "check" && method === "POST") {
      requireRoleIfPerson(c, orgId, actor, "operator");
      const adapter = host.adapters.get(id) ?? (getConnection(c, orgId, id).channel === "sandbox" ? host.adapterFor(c, orgId, id) : null);
      json(res, 200, { connection: adapter ? await checkConnection(c, orgId, id, adapter) : getConnection(c, orgId, id) });
      return true;
    }
    if (id && sub === "attach" && method === "POST") {
      requireUser(c, orgId, actor, "admin");
      if (getConnection(c, orgId, id).channel !== "zalo_web") throw new WorkforceError("invalid", "only a Zalo connection attaches to a browser session");
      const input = await body();
      let page: CdpPage;
      try { page = await CdpPage.attach(str(input.devtools, "devtools", 200), typeof input.urlPrefix === "string" ? input.urlPrefix : "https://chat.zalo.me"); } catch (error) {
        json(res, 200, { connection: recordConnectionCheck(c, orgId, id, "disconnected", (error as Error).message) });
        return true;
      }
      const skill = new ZaloWebSkill(page);
      host.adapters.set(id, skill);
      json(res, 200, { connection: await checkConnection(c, orgId, id, skill) });
      return true;
    }
    if (id && sub === "poll" && method === "POST") {
      requireRoleIfPerson(c, orgId, actor, "operator");
      const { awareness, attention } = host.engine(c, orgId);
      const signals = await pollChannel(c, orgId, id, host.adapterFor(c, orgId, id));
      for (const signal of signals) awareness.ingest(signal);
      const input = await body();
      const fallback = typeof input.employeeId === "string" ? getEmployee(c, orgId, input.employeeId).id : null;
      json(res, 200, { signals: signals.length, routed: routeMessageSignals(c, orgId, awareness, attention, fallback) });
      return true;
    }
  }
  if (kind === "sandbox" && id && sub === "inbound" && method === "POST") {
    requireRoleIfPerson(c, orgId, actor, "operator");
    const adapter = host.adapterFor(c, orgId, id);
    if (!(adapter instanceof SandboxChannel)) throw new WorkforceError("invalid", "only a sandbox connection accepts simulated customers");
    const input = await body();
    if (input.asPerson === true) adapter.personReplies(str(input.thread, "thread", 200), str(input.text, "text"));
    else adapter.receive(str(input.thread, "thread", 200), str(input.name, "name", 200), str(input.text, "text"));
    json(res, 200, { ok: true });
    return true;
  }
  if (kind === "conversations" && id) {
    if (!sub && method === "GET") {
      requireUser(c, orgId, actor, "viewer");
      for (const draft of listDrafts(c, orgId, id)) if (draft.status === "pending_approval") syncDraft(c, orgId, draft.id);
      json(res, 200, { conversation: getConversation(c, orgId, id), messages: listMessages(c, orgId, id), drafts: listDrafts(c, orgId, id), connection: getConnection(c, orgId, getConversation(c, orgId, id).connectionId) });
      return true;
    }
    if (sub === "drafts" && method === "POST") { json(res, 201, { draft: createDraft(c, orgId, actor, id, str((await body()).text, "text", 8000)) }); return true; }
    if (sub === "control" && method === "POST") {
      const input = await body();
      if (!CONTROL_MODES.includes(input.control as ControlMode)) throw new WorkforceError("invalid", "unknown control mode");
      json(res, 200, { conversation: setControl(c, orgId, actor, id, input.control as ControlMode, typeof input.reason === "string" ? input.reason : "") });
      return true;
    }
    if (sub === "assign" && method === "POST") {
      requireRoleIfPerson(c, orgId, actor, "operator");
      const input = await body();
      const employeeId = input.employeeId === null ? null : getEmployee(c, orgId, str(input.employeeId, "employeeId", 100)).id;
      json(res, 200, { conversation: patchConversation(c, orgId, id, { employeeId }) });
      return true;
    }
    if (sub === "consent" && method === "POST") {
      requireRoleIfPerson(c, orgId, actor, "operator");
      const consent = (await body()).consent as Consent;
      if (!["unknown", "granted", "revoked"].includes(consent)) throw new WorkforceError("invalid", "unknown consent");
      json(res, 200, { conversation: patchConversation(c, orgId, id, { consent }) });
      return true;
    }
  }
  if (kind === "drafts" && id && method === "POST") {
    if (sub === "submit") { json(res, 200, { draft: submitDraft(c, orgId, actor, id) }); return true; }
    if (sub === "send") {
      const draft = getDraft(c, orgId, id);
      const conversation = getConversation(c, orgId, draft.conversationId);
      json(res, 200, await dispatchDraft(c, orgId, actor, id, host.adapterFor(c, orgId, conversation.connectionId)));
      return true;
    }
  }
  return false;
}

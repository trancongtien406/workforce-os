// Messaging Intelligence: the path from a channel to a task and back.
//   inbound:  ChannelAdapter.detectNew/readConversation -> recordInbound (dedup) -> Signal -> AwarenessEngine (dedup,
//             debounce, rate limit) -> AttentionEngine.accept (task, idempotent per message) -> conversation.task_id
//   outbound: draft -> submitDraft (messaging policy + governance; approval-required by default) -> approval ->
//             dispatchDraft (re-check, human-takeover check, send, verify in the channel, evidence on the task)
import type { ConversationView, DraftView } from "../../../shared/workforce/messaging.ts";
import { getApproval, requestApproval } from "../approvals.ts";
import type { AttentionEngine } from "../attention.ts";
import { audit } from "../audit.ts";
import type { AwarenessEngine, Signal, Watcher } from "../awareness.ts";
import { WorkforceError, type Actor, type Ctx } from "../core.ts";
import { evaluate } from "../governance.ts";
import { requireRoleIfPerson } from "../org.ts";
import { addEvidence, getTask, transitionTask } from "../tasks.ts";
import { detectInjection } from "../untrusted.ts";
import type { ChannelAdapter } from "./adapter.ts";
import { checkOutbound, wantsHuman } from "./policy.ts";
import { getConnection, getConversation, getDraft, getMessagingPolicy, insertDraft, insertMessage, listMessages, messageFingerprint, patchConversation, recordConnectionCheck, recordSend, setMessageStatus, updateDraft, upsertConversation } from "./store.ts";

const SYSTEM: Actor = { kind: "system", id: "messaging" };

/** Checks the live surface and stores the honest result. */
export async function checkConnection(ctx: Ctx, orgId: string, connectionId: string, adapter: ChannelAdapter) {
  try {
    const result = await adapter.status();
    return recordConnectionCheck(ctx, orgId, connectionId, result.status, result.detail);
  } catch (error) {
    return recordConnectionCheck(ctx, orgId, connectionId, "disconnected", (error as Error).message);
  }
}

/** Reads unread threads from the channel and stores their new inbound messages. Returns one signal per new message. */
export async function pollChannel(ctx: Ctx, orgId: string, connectionId: string, adapter: ChannelAdapter): Promise<Signal[]> {
  const connection = getConnection(ctx, orgId, connectionId);
  const signals: Signal[] = [];
  for (const thread of await adapter.detectNew()) {
    const conversation = upsertConversation(ctx, orgId, connectionId, thread.externalId, thread.name);
    const messages = await adapter.readConversation(thread.externalId);
    const stored0 = listMessages(ctx, orgId, conversation.id, 1000);
    // First sight of a conversation: its earlier outbound messages are history, not a takeover.
    const firstSight = stored0.length === 0;
    const ours = new Set(stored0.filter((m) => m.direction === "outbound" && !m.byHuman).map((m) => m.text));
    for (const message of messages) {
      const fingerprint = messageFingerprint(message);
      if (message.direction === "outbound") {
        // An outbound message WorkforceOS did not send was written by a person in the channel.
        if (ours.has(message.text)) continue;
        const stored = insertMessage(ctx, orgId, conversation.id, { direction: "outbound", externalId: message.externalId, fingerprint, author: message.author || "người dùng", text: message.text, status: "verified", byHuman: true });
        if (stored && !firstSight) { patchConversation(ctx, orgId, conversation.id, { control: "human_controlled", status: "handed_off" }); audit(ctx, orgId, SYSTEM, "comm.human_takeover", conversation.id, { reason: "person replied in the channel" }); }
        continue;
      }
      const injection = detectInjection(message.text).length > 0;
      const stored = insertMessage(ctx, orgId, conversation.id, { direction: "inbound", externalId: message.externalId, fingerprint, author: message.author || thread.name, text: message.text, status: "received", injection });
      if (!stored) continue;
      const current = getConversation(ctx, orgId, conversation.id);
      const handoff = wantsHuman(getMessagingPolicy(ctx, orgId), message.text);
      patchConversation(ctx, orgId, conversation.id, { unread: current.unread + 1, lastMessageAt: stored.at, lastPreview: message.text.slice(0, 140), ...(handoff ? { control: "human_controlled" as const, status: "handed_off" as const } : current.status === "waiting_customer" ? { status: "open" as const } : {}) });
      signals.push({
        source: `${connection.channel}:${connectionId}`, kind: "message", key: `${conversation.id}:${fingerprint}`, summary: `${thread.name}: ${message.text.slice(0, 200)}`, at: stored.at,
        ...(/\b(gấp|khẩn|urgent|asap)\b/iu.test(message.text) ? { priorityHint: "high" as const } : {}),
        // thread = conversation: the Awareness Engine folds bursts within one conversation, never across customers.
        payload: { thread: conversation.id, conversationId: conversation.id, messageId: stored.id, untrusted: true, injectionSuspected: injection, handoff },
      });
    }
  }
  return signals;
}

/** A watcher for the Awareness Engine over one channel connection. */
export function channelWatcher(ctx: Ctx, orgId: string, connectionId: string, adapter: ChannelAdapter, intervals = { min: 5_000, max: 60_000 }): Watcher {
  return { id: `channel:${connectionId}`, minIntervalMs: intervals.min, maxIntervalMs: intervals.max, poll: () => pollChannel(ctx, orgId, connectionId, adapter) };
}

/** Moves delivered message signals into tasks. The conversation's assigned employee gets the task; one open task per
 * conversation collects follow-up messages as evidence instead of spawning duplicates. */
export function routeMessageSignals(ctx: Ctx, orgId: string, awareness: AwarenessEngine, attention: AttentionEngine, fallbackEmployeeId: string | null): Array<{ conversationId: string; taskId: string | null; reason: string }> {
  const routed: Array<{ conversationId: string; taskId: string | null; reason: string }> = [];
  for (const signal of awareness.drain()) {
    const conversationId = typeof signal.payload?.conversationId === "string" ? signal.payload.conversationId : null;
    if (!conversationId || signal.kind !== "message") continue;
    const conversation = getConversation(ctx, orgId, conversationId);
    const employeeId = conversation.employeeId ?? fallbackEmployeeId;
    if (!employeeId) { routed.push({ conversationId, taskId: null, reason: "no employee assigned" }); continue; }
    const open = conversation.taskId ? getTask(ctx, orgId, conversation.taskId) : null;
    if (open && !["COMPLETED", "FAILED", "CANCELLED"].includes(open.state)) {
      addEvidence(ctx, orgId, open.id, { kind: "app_state", summary: `Tin nhắn mới: ${signal.summary.slice(0, 200)}`, data: { messageId: signal.payload?.messageId, untrusted: true } });
      routed.push({ conversationId, taskId: open.id, reason: "added to open task" });
      continue;
    }
    const { task } = attention.accept(signal, employeeId);
    patchConversation(ctx, orgId, conversationId, { taskId: task.id, employeeId });
    if (conversation.control === "human_controlled" || signal.payload?.handoff === true) {
      try { transitionTask(ctx, orgId, task.id, "ESCALATED", SYSTEM, "customer asked for a person / a person controls the conversation"); } catch { /* already moved */ }
    }
    routed.push({ conversationId, taskId: task.id, reason: "new task" });
  }
  return routed;
}

/** An employee (or a person) writes a reply. Nothing is sent here. */
export function createDraft(ctx: Ctx, orgId: string, actor: Actor, conversationId: string, text: string): DraftView {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  const conversation = getConversation(ctx, orgId, conversationId);
  if (actor.kind === "employee" && conversation.employeeId !== actor.id) throw new WorkforceError("forbidden", "only the assigned employee may draft in this conversation");
  const draft = insertDraft(ctx, orgId, { conversationId, taskId: conversation.taskId, employeeId: actor.kind === "employee" ? actor.id : conversation.employeeId, text: text.slice(0, 8000) });
  audit(ctx, orgId, actor, "comm.draft", draft.id, { conversationId });
  return draft;
}

function moveTask(ctx: Ctx, orgId: string, taskId: string | null, path: Array<"PLANNING" | "RUNNING" | "WAITING_APPROVAL" | "VALIDATING" | "COMPLETED">, actor: Actor, reason: string): void {
  if (!taskId) return;
  for (const to of path) {
    try { if (getTask(ctx, orgId, taskId).state !== to) transitionTask(ctx, orgId, taskId, to, actor, reason); } catch { /* not a legal move from here; the draft state still records it */ }
  }
}

/** Puts a draft through policy. Approval is required unless the conversation is "automatic", the employee's governance
 * allows it outright, and the messaging policy has nothing to hold. A person (operator+) sending their own words in a
 * "manual" or "approval_required" conversation is the approver. */
export function submitDraft(ctx: Ctx, orgId: string, actor: Actor, draftId: string): DraftView {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  const draft = getDraft(ctx, orgId, draftId);
  if (draft.status !== "draft") throw new WorkforceError("conflict", `draft is ${draft.status}`);
  const conversation = getConversation(ctx, orgId, draft.conversationId);
  const check = checkOutbound(ctx, orgId, getMessagingPolicy(ctx, orgId), conversation, draft.text);
  if (check.effect === "deny") { audit(ctx, orgId, actor, "comm.draft.blocked", draftId, { reasons: check.reasons }); return updateDraft(ctx, orgId, draftId, { status: "blocked", reasons: check.reasons }); }
  const reasons = [...check.reasons];
  let needsApproval = check.effect === "hold";
  if (actor.kind === "employee") {
    if (conversation.control !== "automatic") { needsApproval = true; reasons.push(`conversation is ${conversation.control}`); }
    const governed = evaluate(ctx, { orgId, employeeId: actor.id, kind: "message.send", resource: `${conversation.channel}:${conversation.externalId}`, origin: "employee_plan" });
    if (governed.effect === "deny") { audit(ctx, orgId, actor, "comm.draft.blocked", draftId, { reasons: governed.reasons }); return updateDraft(ctx, orgId, draftId, { status: "blocked", reasons: [...reasons, ...governed.reasons] }); }
    if (governed.effect === "require_approval") needsApproval = true;
    reasons.push(...governed.reasons);
  } else {
    reasons.push("written by a person");
  }
  if (!needsApproval) { audit(ctx, orgId, actor, "comm.draft.approved", draftId, { reasons }); return updateDraft(ctx, orgId, draftId, { status: "approved", reasons }); }
  const approval = requestApproval(ctx, orgId, { ...(draft.taskId ? { taskId: draft.taskId } : {}), ...(draft.employeeId ? { employeeId: draft.employeeId } : {}), action: "message.send", summary: `Gửi tới ${conversation.customerName} (${conversation.channel}): ${draft.text.slice(0, 300)}`, requiredRole: "operator", ttlMs: 24 * 3600_000 }, actor);
  moveTask(ctx, orgId, draft.taskId, ["PLANNING", "WAITING_APPROVAL"], actor, "reply waiting for approval");
  patchConversation(ctx, orgId, conversation.id, { status: "waiting_approval" });
  return updateDraft(ctx, orgId, draftId, { status: "pending_approval", reasons, approvalId: approval.id });
}

/** Brings a pending draft in line with its approval's decision. */
export function syncDraft(ctx: Ctx, orgId: string, draftId: string): DraftView {
  const draft = getDraft(ctx, orgId, draftId);
  if (draft.status !== "pending_approval" || !draft.approvalId) return draft;
  const approval = getApproval(ctx, orgId, draft.approvalId);
  if (approval.status === "approved") return updateDraft(ctx, orgId, draftId, { status: "approved", reasons: [...draft.reasons, `approved by ${approval.decidedBy ?? "a person"}`] });
  if (approval.status === "rejected" || approval.status === "expired") {
    patchConversation(ctx, orgId, draft.conversationId, { status: "open" });
    return updateDraft(ctx, orgId, draftId, { status: "rejected", reasons: [...draft.reasons, `approval ${approval.status}${approval.reason ? `: ${approval.reason}` : ""}`] });
  }
  return draft;
}

/** Sends an approved draft through the channel and confirms it there. Re-checks policy (rate limits, duplicates, who
 * controls the conversation) and looks for a person replying in the channel first. */
export async function dispatchDraft(ctx: Ctx, orgId: string, actor: Actor, draftId: string, adapter: ChannelAdapter): Promise<{ draft: DraftView; conversation: ConversationView }> {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  const draft = syncDraft(ctx, orgId, draftId);
  if (draft.status !== "approved") throw new WorkforceError("conflict", `draft is ${draft.status}, not approved`);
  let conversation = getConversation(ctx, orgId, draft.conversationId);
  if (adapter.channel !== conversation.channel) throw new WorkforceError("invalid", "adapter is for another channel");
  const policy = getMessagingPolicy(ctx, orgId);
  const recheck = checkOutbound(ctx, orgId, { ...policy, workingHours: null }, conversation, draft.text);
  if (recheck.effect === "deny") return { draft: updateDraft(ctx, orgId, draftId, { status: "blocked", reasons: [...draft.reasons, ...recheck.reasons] }), conversation };
  // Every outbound message already on record (ours, and history or human replies seen by earlier polls); anything else
  // outbound in the channel now was written by a person since the last poll.
  const known = listMessages(ctx, orgId, conversation.id, 1000).filter((m) => m.direction === "outbound").map((m) => m.text);
  const takeover = await adapter.detectHumanTakeover(conversation.externalId, known);
  if (takeover.takenOver) {
    conversation = patchConversation(ctx, orgId, conversation.id, { control: "human_controlled", status: "handed_off" });
    audit(ctx, orgId, SYSTEM, "comm.human_takeover", conversation.id, { reason: takeover.reason });
    return { draft: updateDraft(ctx, orgId, draftId, { status: "blocked", reasons: [...draft.reasons, `person took over: ${takeover.reason}`] }), conversation };
  }
  const result = await adapter.send(conversation.externalId, draft.text);
  if (!result.ok) {
    audit(ctx, orgId, actor, "comm.send.failed", draftId, { error: result.error });
    return { draft: updateDraft(ctx, orgId, draftId, { status: "failed", reasons: [...draft.reasons, result.error] }), conversation };
  }
  recordSend(ctx, orgId, conversation.id, draft.text);
  const message = insertMessage(ctx, orgId, conversation.id, { direction: "outbound", externalId: null, fingerprint: `draft:${draftId}`, author: "WorkforceOS", text: draft.text, status: "sent" })!;
  const verification = await adapter.verifySent(conversation.externalId, draft.text);
  setMessageStatus(ctx, orgId, message.id, verification.verified ? "verified" : "sent");
  audit(ctx, orgId, actor, "comm.send", draftId, { conversationId: conversation.id, verified: verification.verified });
  if (draft.taskId) {
    addEvidence(ctx, orgId, draft.taskId, { kind: "verification", summary: verification.verified ? `Đã gửi và thấy tin trong ${conversation.channel}` : `Đã gửi, chưa xác minh: ${verification.detail}`, data: { draftId, messageId: message.id, verified: verification.verified } });
    if (verification.verified) moveTask(ctx, orgId, draft.taskId, ["RUNNING", "VALIDATING", "COMPLETED"], SYSTEM, "reply sent and seen in the channel");
  }
  conversation = patchConversation(ctx, orgId, conversation.id, { status: "waiting_customer", unread: 0, lastMessageAt: ctx.clock.now(), lastPreview: draft.text.slice(0, 140) });
  return { draft: updateDraft(ctx, orgId, draftId, { status: "sent", sentMessageId: message.id, reasons: [...draft.reasons, verification.detail] }), conversation };
}

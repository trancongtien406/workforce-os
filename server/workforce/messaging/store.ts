// Communication Workspace storage: connections, conversations, messages and drafts. Every query carries org_id.
import { CONTROL_MODES, DEFAULT_MESSAGING_POLICY, type Channel, type ConnectionStatus, type ConnectionView, type Consent, type ControlMode, type ConversationStatus, type ConversationView, type DraftStatus, type DraftView, type MessageView, type MessagingPolicy } from "../../../shared/workforce/messaging.ts";
import { audit } from "../audit.ts";
import { newId, sha256, WorkforceError, type Actor, type Ctx } from "../core.ts";
import { requireRoleIfPerson, requireUser } from "../org.ts";

type ConnRow = { id: string; channel: Channel; name: string; status: ConnectionStatus; detail: string; requires_credentials: number; checked_at: number | null };
const connView = (r: ConnRow): ConnectionView => ({ id: r.id, channel: r.channel, name: r.name, status: r.status, detail: r.detail, checkedAt: r.checked_at, requiresCredentials: r.requires_credentials === 1 });

type ConvRow = { id: string; connection_id: string; channel: Channel; external_id: string; customer_name: string; customer_ref: string | null; employee_id: string | null; status: ConversationStatus; control: ControlMode; consent: Consent; unread: number; last_message_at: number | null; last_preview: string; task_id: string | null };
const convView = (r: ConvRow): ConversationView => ({ id: r.id, connectionId: r.connection_id, channel: r.channel, externalId: r.external_id, customerName: r.customer_name, customerRef: r.customer_ref, employeeId: r.employee_id, status: r.status, control: r.control, consent: r.consent, unread: r.unread, lastMessageAt: r.last_message_at, lastPreview: r.last_preview, taskId: r.task_id });

type MsgRow = { id: string; conversation_id: string; direction: "inbound" | "outbound"; external_id: string | null; author: string; text: string; at: number; status: MessageView["status"]; by_human: number; injection: number };
const msgView = (r: MsgRow): MessageView => ({ id: r.id, conversationId: r.conversation_id, direction: r.direction, externalId: r.external_id, author: r.author, text: r.text, at: r.at, status: r.status, byHuman: r.by_human === 1, injectionSuspected: r.injection === 1 });

type DraftRow = { id: string; conversation_id: string; task_id: string | null; employee_id: string | null; text: string; status: DraftStatus; approval_id: string | null; reasons: string; created_at: number; sent_message_id: string | null };
const draftView = (r: DraftRow): DraftView => ({ id: r.id, conversationId: r.conversation_id, taskId: r.task_id, employeeId: r.employee_id, text: r.text, status: r.status, approvalId: r.approval_id, reasons: JSON.parse(r.reasons) as string[], createdAt: r.created_at, sentMessageId: r.sent_message_id });

// ---- connections
export function addConnection(ctx: Ctx, orgId: string, actor: Actor, input: { channel: Channel; name: string; status?: ConnectionStatus; detail?: string; requiresCredentials?: boolean }): ConnectionView {
  requireUser(ctx, orgId, actor, "admin");
  const id = newId("conn");
  const status: ConnectionStatus = input.channel === "sandbox" ? "sandbox" : input.status ?? "disconnected";
  ctx.db.sql.prepare("INSERT INTO comm_connections (id, org_id, channel, name, status, detail, requires_credentials, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, orgId, input.channel, input.name.slice(0, 120), status, input.detail ?? (status === "sandbox" ? "sandbox channel, no real customers" : "not checked yet"), input.requiresCredentials ?? input.channel !== "sandbox" ? 1 : 0, ctx.clock.now());
  audit(ctx, orgId, actor, "comm.connection.add", id, { channel: input.channel });
  return getConnection(ctx, orgId, id);
}
export function getConnection(ctx: Ctx, orgId: string, id: string): ConnectionView {
  const row = ctx.db.sql.prepare("SELECT * FROM comm_connections WHERE id = ? AND org_id = ?").get(id, orgId) as ConnRow | undefined;
  if (!row) throw new WorkforceError("not_found", `connection ${id} not found`);
  return connView(row);
}
export const listConnections = (ctx: Ctx, orgId: string): ConnectionView[] =>
  (ctx.db.sql.prepare("SELECT * FROM comm_connections WHERE org_id = ? ORDER BY created_at").all(orgId) as ConnRow[]).map(connView);
/** Records the result of a live check. A sandbox connection stays "sandbox" whatever the check says. */
export function recordConnectionCheck(ctx: Ctx, orgId: string, id: string, status: ConnectionStatus, detail: string): ConnectionView {
  const current = getConnection(ctx, orgId, id);
  ctx.db.sql.prepare("UPDATE comm_connections SET status = ?, detail = ?, checked_at = ? WHERE id = ? AND org_id = ?")
    .run(current.channel === "sandbox" ? "sandbox" : status, detail.slice(0, 300), ctx.clock.now(), id, orgId);
  return getConnection(ctx, orgId, id);
}

// ---- policy
export function getMessagingPolicy(ctx: Ctx, orgId: string): MessagingPolicy {
  const row = ctx.db.sql.prepare("SELECT policy FROM comm_settings WHERE org_id = ?").get(orgId) as { policy: string } | undefined;
  return row ? { ...DEFAULT_MESSAGING_POLICY, ...(JSON.parse(row.policy) as Partial<MessagingPolicy>) } : DEFAULT_MESSAGING_POLICY;
}
export function setMessagingPolicy(ctx: Ctx, orgId: string, actor: Actor, patch: Partial<MessagingPolicy>): MessagingPolicy {
  requireUser(ctx, orgId, actor, "admin");
  const next = { ...getMessagingPolicy(ctx, orgId), ...patch };
  for (const source of next.blockedContent) { try { new RegExp(source, "iu"); } catch { throw new WorkforceError("invalid", `content rule is not a valid pattern: ${source}`); } }
  if (!CONTROL_MODES.includes(next.defaultControl)) throw new WorkforceError("invalid", "unknown control mode");
  ctx.db.sql.prepare("INSERT INTO comm_settings (org_id, policy, updated_at) VALUES (?, ?, ?) ON CONFLICT(org_id) DO UPDATE SET policy = excluded.policy, updated_at = excluded.updated_at")
    .run(orgId, JSON.stringify(next), ctx.clock.now());
  audit(ctx, orgId, actor, "comm.policy.set", orgId, { keys: Object.keys(patch) });
  return next;
}

// ---- conversations
export function upsertConversation(ctx: Ctx, orgId: string, connectionId: string, externalId: string, customerName: string): ConversationView {
  const existing = ctx.db.sql.prepare("SELECT c.*, k.channel FROM comm_conversations c JOIN comm_connections k ON k.id = c.connection_id WHERE c.org_id = ? AND c.connection_id = ? AND c.external_id = ?").get(orgId, connectionId, externalId) as ConvRow | undefined;
  if (existing) return convView(existing);
  const id = newId("conv");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO comm_conversations (id, org_id, connection_id, external_id, customer_name, control, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, orgId, connectionId, externalId.slice(0, 200), customerName.slice(0, 200), getMessagingPolicy(ctx, orgId).defaultControl, now, now);
  return getConversation(ctx, orgId, id);
}
export function getConversation(ctx: Ctx, orgId: string, id: string): ConversationView {
  const row = ctx.db.sql.prepare("SELECT c.*, k.channel FROM comm_conversations c JOIN comm_connections k ON k.id = c.connection_id WHERE c.id = ? AND c.org_id = ?").get(id, orgId) as ConvRow | undefined;
  if (!row) throw new WorkforceError("not_found", `conversation ${id} not found`);
  return convView(row);
}
export const listConversations = (ctx: Ctx, orgId: string): ConversationView[] =>
  (ctx.db.sql.prepare("SELECT c.*, k.channel FROM comm_conversations c JOIN comm_connections k ON k.id = c.connection_id WHERE c.org_id = ? ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 500").all(orgId) as ConvRow[]).map(convView);

export function patchConversation(ctx: Ctx, orgId: string, id: string, patch: Partial<{ status: ConversationStatus; control: ControlMode; consent: Consent; employeeId: string | null; taskId: string | null; unread: number; lastMessageAt: number; lastPreview: string; customerName: string }>): ConversationView {
  const columns: Record<string, string> = { status: "status", control: "control", consent: "consent", employeeId: "employee_id", taskId: "task_id", unread: "unread", lastMessageAt: "last_message_at", lastPreview: "last_preview", customerName: "customer_name" };
  const sets = Object.keys(patch).filter((key) => key in columns);
  if (!sets.length) return getConversation(ctx, orgId, id);
  ctx.db.sql.prepare(`UPDATE comm_conversations SET ${sets.map((key) => `${columns[key]} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND org_id = ?`)
    .run(...sets.map((key) => (patch as Record<string, string | number | null>)[key] ?? null), ctx.clock.now(), id, orgId);
  return getConversation(ctx, orgId, id);
}

/** A person changes who controls the conversation (handoff to a human, back to approval-required, ...). */
export function setControl(ctx: Ctx, orgId: string, actor: Actor, id: string, control: ControlMode, reason: string): ConversationView {
  requireRoleIfPerson(ctx, orgId, actor, "operator");
  if (actor.kind === "employee" && control !== "human_controlled") throw new WorkforceError("forbidden", "an AI employee may only hand a conversation to a person, never take more control");
  if (!CONTROL_MODES.includes(control)) throw new WorkforceError("invalid", "unknown control mode");
  const status: ConversationStatus = control === "human_controlled" ? "handed_off" : "open";
  audit(ctx, orgId, actor, "comm.control", id, { control, reason: reason.slice(0, 300) });
  return patchConversation(ctx, orgId, id, { control, status });
}

// ---- messages
export const messageFingerprint = (m: { externalId: string | null; author: string; text: string; time?: string; direction: string }): string =>
  m.externalId ? `id:${m.externalId}` : `h:${sha256(`${m.direction}|${m.author}|${m.time ?? ""}|${m.text}`).slice(0, 32)}`;

export function insertMessage(ctx: Ctx, orgId: string, conversationId: string, m: { direction: "inbound" | "outbound"; externalId: string | null; fingerprint: string; author: string; text: string; status: MessageView["status"]; byHuman?: boolean; injection?: boolean; at?: number }): MessageView | null {
  const id = newId("msg");
  const result = ctx.db.sql.prepare("INSERT OR IGNORE INTO comm_messages (id, org_id, conversation_id, direction, external_id, fingerprint, author, text, at, status, by_human, injection) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, orgId, conversationId, m.direction, m.externalId, m.fingerprint, m.author.slice(0, 200), m.text.slice(0, 8000), m.at ?? ctx.clock.now(), m.status, m.byHuman ? 1 : 0, m.injection ? 1 : 0);
  if (!result.changes) return null;
  return msgView(ctx.db.sql.prepare("SELECT * FROM comm_messages WHERE id = ?").get(id) as MsgRow);
}
export const listMessages = (ctx: Ctx, orgId: string, conversationId: string, limit = 200): MessageView[] =>
  (ctx.db.sql.prepare("SELECT * FROM comm_messages WHERE org_id = ? AND conversation_id = ? ORDER BY at, rowid LIMIT ?").all(orgId, conversationId, limit) as MsgRow[]).map(msgView);
export function setMessageStatus(ctx: Ctx, orgId: string, id: string, status: MessageView["status"]): void {
  ctx.db.sql.prepare("UPDATE comm_messages SET status = ? WHERE id = ? AND org_id = ?").run(status, id, orgId);
}

// ---- drafts
export function insertDraft(ctx: Ctx, orgId: string, input: { conversationId: string; taskId: string | null; employeeId: string | null; text: string }): DraftView {
  const id = newId("drf");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO comm_drafts (id, org_id, conversation_id, task_id, employee_id, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)")
    .run(id, orgId, input.conversationId, input.taskId, input.employeeId, input.text, now, now);
  return getDraft(ctx, orgId, id);
}
export function getDraft(ctx: Ctx, orgId: string, id: string): DraftView {
  const row = ctx.db.sql.prepare("SELECT * FROM comm_drafts WHERE id = ? AND org_id = ?").get(id, orgId) as DraftRow | undefined;
  if (!row) throw new WorkforceError("not_found", `draft ${id} not found`);
  return draftView(row);
}
export const listDrafts = (ctx: Ctx, orgId: string, conversationId?: string): DraftView[] =>
  ((conversationId
    ? ctx.db.sql.prepare("SELECT * FROM comm_drafts WHERE org_id = ? AND conversation_id = ? ORDER BY created_at").all(orgId, conversationId)
    : ctx.db.sql.prepare("SELECT * FROM comm_drafts WHERE org_id = ? ORDER BY created_at DESC LIMIT 500").all(orgId)) as DraftRow[]).map(draftView);
export function updateDraft(ctx: Ctx, orgId: string, id: string, patch: { status: DraftStatus; reasons?: string[]; approvalId?: string | null; sentMessageId?: string | null }): DraftView {
  const current = getDraft(ctx, orgId, id);
  ctx.db.sql.prepare("UPDATE comm_drafts SET status = ?, reasons = ?, approval_id = ?, sent_message_id = ?, updated_at = ? WHERE id = ? AND org_id = ?")
    .run(patch.status, JSON.stringify(patch.reasons ?? current.reasons), patch.approvalId === undefined ? current.approvalId : patch.approvalId, patch.sentMessageId === undefined ? current.sentMessageId : patch.sentMessageId, ctx.clock.now(), id, orgId);
  return getDraft(ctx, orgId, id);
}

// ---- send ledger (rate limits, duplicates)
export function recordSend(ctx: Ctx, orgId: string, conversationId: string, text: string): void {
  ctx.db.sql.prepare("INSERT INTO comm_sends (org_id, conversation_id, content_hash, at) VALUES (?, ?, ?, ?)").run(orgId, conversationId, contentHash(text), ctx.clock.now());
}
export const contentHash = (text: string): string => sha256(text.normalize("NFC").trim().replaceAll(/\s+/gu, " ").toLowerCase());
export function sendCounts(ctx: Ctx, orgId: string, conversationId: string, since: number): { conversation: number; org: number } {
  const conversation = (ctx.db.sql.prepare("SELECT COUNT(*) AS n FROM comm_sends WHERE org_id = ? AND conversation_id = ? AND at >= ?").get(orgId, conversationId, since) as { n: number }).n;
  const org = (ctx.db.sql.prepare("SELECT COUNT(*) AS n FROM comm_sends WHERE org_id = ? AND at >= ?").get(orgId, since) as { n: number }).n;
  return { conversation, org };
}
export function sentRecently(ctx: Ctx, orgId: string, conversationId: string, text: string, since: number): boolean {
  return Boolean(ctx.db.sql.prepare("SELECT 1 FROM comm_sends WHERE org_id = ? AND conversation_id = ? AND content_hash = ? AND at >= ? LIMIT 1").get(orgId, conversationId, contentHash(text), since));
}

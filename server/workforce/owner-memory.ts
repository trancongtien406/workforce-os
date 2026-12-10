// What an employee must not forget when its engine session fills up or starts fresh: what the owner told it (facts, rules,
// preferences, corrections about the business and product) and where each of its tasks stands. Both live in the
// WorkforceOS memory store (memory.ts: versioned, superseded rows stay as history, credentials refused) and are put back
// into the bot's standing instructions (its soul), which upstream sends with every turn of every session.
//
// The capture is a heuristic safety net (no model call): it keeps statement-like sentences with fact/rule/preference cues,
// drops questions, chit-chat and anything holding a secret. The employee is also told to call store_memory itself.
import type { TaskView } from "../../shared/workforce/types.ts";
import { listApprovals } from "./approvals.ts";
import type { Actor, Ctx } from "./core.ts";
import { remember, type MemoryKind } from "./memory.ts";
import { holdsSecret } from "./secrets.ts";
import { taskEvents } from "./tasks.ts";

export const PINNED_CAP = 2000;
export const PRESSURE_RATIO = 0.6;
const SYSTEM: Actor = { kind: "system", id: "owner-memory" };

/** Vietnamese words are not ASCII, so \\b does not bound them: bound by letters and digits instead. */
const cue = (alternatives: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(${alternatives})(?![\\p{L}\\p{N}])`, "iu");
const RULE = cue("luôn|không được|đừng|chớ|phải|hãy|nhớ là|nhớ rằng|cấm|chỉ được|ưu tiên|mỗi khi|khi nào");
const FACT = cue("là|tên|của (tôi|mình|anh|chị|em)|trang|sản phẩm|dịch vụ|giá|địa chỉ|số điện thoại|giờ mở cửa|khách hàng|khách sạn|homestay|thương hiệu|tính năng|công ty|website|fanpage|mình làm|tôi làm|chúng tôi");
const PREF = cue("thích|không thích|muốn|không muốn|ghét|ưa|giọng|văn phong|xưng hô");
const CORRECTION = cue("không phải|sửa lại|đúng ra|nhầm rồi|thực ra|chính xác là|đổi thành|thay vì");

export interface OwnerFact { content: string; kind: Extract<MemoryKind, "semantic" | "procedural">; correction: boolean }

const words = (text: string): string[] => text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
const overlap = (a: string, b: string): number => {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size);
};

/** Statement-like sentences of an owner message that look like facts, rules, preferences or corrections. */
export function extractOwnerFacts(text: string): OwnerFact[] {
  const out: OwnerFact[] = [];
  for (const raw of text.replace(/\r/g, "").split(/(?<=[.!?？;])\s+|\n+/u)) {
    const sentence = raw.trim().replace(/\s+/g, " ");
    if (sentence.length < 12 || sentence.length > 600 || /[?？]\s*$/.test(sentence)) continue;
    const correction = CORRECTION.test(sentence);
    const rule = RULE.test(sentence) || PREF.test(sentence);
    if (!correction && !rule && !FACT.test(sentence)) continue;
    out.push({ content: sentence, kind: rule ? "procedural" : "semantic", correction });
  }
  return out;
}

type Row = { id: string; kind: MemoryKind; key: string; content: string; source: string; updated_at: number; version: number };
function activeOwnerMemories(ctx: Ctx, orgId: string, employeeId: string, prefix = "owner:"): Row[] {
  return ctx.db.sql.prepare(`SELECT id, kind, key, content, source, updated_at, version FROM memories WHERE org_id = ? AND scope = 'employee' AND owner_id = ?
    AND key LIKE ? AND superseded_by IS NULL AND redacted = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at DESC`).all(orgId, employeeId, `${prefix}%`, ctx.clock.now()) as Row[];
}

export interface CaptureResult { stored: Array<{ key: string; content: string; superseded: boolean }>; skipped: number; refusedSecret: number }

/** Saves what an owner message says about the business, its rules and preferences; a correction supersedes the closest
 * earlier fact (the old version stays as history); a near-duplicate is skipped; a sentence holding a secret is dropped. */
export function captureOwnerMessage(ctx: Ctx, orgId: string, employeeId: string, message: { text: string; messageId: string; at: number }): CaptureResult {
  const result: CaptureResult = { stored: [], skipped: 0, refusedSecret: 0 };
  if (holdsSecret(message.text) || cue("mật khẩu|password|otp|mã xác nhận|mã xác thực|token|api key").test(message.text)) {
    // A message holding a credential is not mined at all: a fact next to a password is not worth the risk.
    result.refusedSecret = extractOwnerFacts(message.text).length || 1;
    return result;
  }
  // Mining is idempotent: a message already mined (its id is in a stored source, even superseded) is not mined again.
  const mined = ctx.db.sql.prepare("SELECT 1 FROM memories WHERE org_id = ? AND scope = 'employee' AND owner_id = ? AND source LIKE ? LIMIT 1").get(orgId, employeeId, `chat:${message.messageId}@%`);
  if (mined) return result;
  for (const fact of extractOwnerFacts(message.text)) {
    const existing = activeOwnerMemories(ctx, orgId, employeeId);
    const same = existing.find((row) => overlap(row.content, fact.content) >= 0.85);
    if (same && !fact.correction) { result.skipped++; continue; }
    const target = fact.correction ? existing.map((row) => ({ row, score: overlap(row.content, fact.content) })).filter((item) => item.score >= 0.3).sort((a, b) => b.score - a.score)[0]?.row : undefined;
    const key = target?.key ?? `owner:${message.messageId}:${result.stored.length}`;
    const kind = target?.kind ?? fact.kind;
    remember(ctx, orgId, SYSTEM, { kind, scope: "employee", ownerId: employeeId, key, content: fact.content, source: `chat:${message.messageId}@${new Date(message.at).toISOString()}`, confidence: 0.8 });
    result.stored.push({ key, content: fact.content, superseded: Boolean(target) });
  }
  return result;
}

/** The block put in the soul: owner rules first, then facts, newest first, cut at `cap` characters. */
export function pinnedBlock(ctx: Ctx, orgId: string, employeeId: string, cap = PINNED_CAP): string {
  const rows = [...activeOwnerMemories(ctx, orgId, employeeId), ...activeOwnerMemories(ctx, orgId, employeeId, "lesson:")];
  if (!rows.length) return "";
  const ordered = [...rows.filter((row) => row.kind === "procedural"), ...rows.filter((row) => row.kind !== "procedural")];
  const head = "Điều em biết chắc về chủ và công việc (lưu bền trong WorkforceOS, đúng nguyên văn; ưu tiên hơn trí nhớ của phiên):";
  const lines: string[] = [head];
  let size = head.length;
  for (const row of ordered) {
    const line = `• ${row.content}`;
    if (size + line.length + 1 > cap) break;
    lines.push(line); size += line.length + 1;
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

/** A task's checkpoint: goal, progress, exact approved texts and the next step, kept as the task's own memory. */
export function writeCheckpoint(ctx: Ctx, orgId: string, task: TaskView, extra: { next?: string | undefined; decisions?: string | undefined } = {}): string {
  if (!task.employeeId) return "";
  // A milestone without a new next step or decision keeps the ones the employee gave last time.
  const previous = checkpointOf(ctx, orgId, task.employeeId, task.id) ?? "";
  const carried = (label: string) => previous.split("\n").find((line) => line.startsWith(`${label}: `))?.slice(label.length + 2);
  const terminal = task.state === "COMPLETED" || task.state === "FAILED" || task.state === "CANCELLED";
  extra = { next: extra.next ?? (terminal ? undefined : carried("Bước tiếp theo")), decisions: extra.decisions ?? carried("Quyết định") };
  const progress = taskEvents(ctx, orgId, task.id).slice(-4).map((event) => `${event.to}${event.reason ? `: ${event.reason}` : ""}`).join(" → ");
  const approved = listApprovals(ctx, orgId).filter((approval) => approval.taskId === task.id && approval.status === "approved").map((approval) => approval.summary.slice(0, 400));
  const content = [
    `Việc "${task.title}" (${task.id}), trạng thái ${task.state}.`,
    task.description ? `Mục tiêu: ${task.description.slice(0, 300)}` : "",
    extra.decisions ? `Quyết định: ${extra.decisions.slice(0, 300)}` : "",
    progress ? `Tiến độ: ${progress.slice(0, 400)}` : "",
    approved.length ? `Đã duyệt nguyên văn: ${approved.join(" | ")}` : "",
    extra.next ? `Bước tiếp theo: ${extra.next.slice(0, 300)}` : "",
  ].filter(Boolean).join("\n");
  if (holdsSecret(content)) return "";
  remember(ctx, orgId, SYSTEM, { kind: "episodic", scope: "employee", ownerId: task.employeeId, key: `task:${task.id}`, content, source: `task:${task.id}@${new Date(ctx.clock.now()).toISOString()}`, confidence: 0.9 });
  return content;
}

export function checkpointOf(ctx: Ctx, orgId: string, employeeId: string, taskId: string): string | null {
  return activeOwnerMemories(ctx, orgId, employeeId, `task:${taskId}`)[0]?.content ?? null;
}

/** Checkpoints of the employee's open tasks, for the soul after a fresh start (capped). */
export function openCheckpoints(ctx: Ctx, orgId: string, employeeId: string, openTaskIds: readonly string[], cap = 1500): string {
  const parts: string[] = [];
  let size = 0;
  for (const id of openTaskIds) {
    const text = checkpointOf(ctx, orgId, employeeId, id);
    if (!text || size + text.length > cap) continue;
    parts.push(text); size += text.length;
  }
  return parts.length ? `Việc đang dở (điểm lưu):\n${parts.join("\n---\n")}` : "";
}

/** Context pressure from the engine's own reported reading; unknown (null) when it reported none. Never estimated. */
export function contextPressure(reading: { tokens?: number; window?: number } | undefined, threshold = PRESSURE_RATIO): { ratio: number | null; over: boolean } {
  const tokens = reading?.tokens, window = reading?.window;
  if (!(typeof tokens === "number" && tokens > 0 && typeof window === "number" && window > 0)) return { ratio: null, over: false };
  const ratio = tokens / window;
  return { ratio, over: ratio >= threshold };
}

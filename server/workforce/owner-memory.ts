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
const RULE = cue("luôn|luôn luôn|không được|đừng|chớ|cấm|chỉ được|nhớ là|nhớ rằng|ưu tiên|mỗi khi|mỗi lần|khi nào|lúc nào cũng|tuyệt đối");
const FACT = cue("là|tên|của (tôi|mình|anh|chị|em)|trang|sản phẩm|dịch vụ|giá|địa chỉ|số điện thoại|giờ mở cửa|khách hàng|khách sạn|homestay|thương hiệu|tính năng|công ty|website|fanpage|mình làm|tôi làm|chúng tôi");
const PREF = cue("thích|không thích|ghét|ưa|giọng|văn phong|xưng hô");
const CORRECTION = cue("không phải|sửa lại|đúng ra|nhầm rồi|thực ra|chính xác là|đổi thành|thay vì");
const RULE_START = /^(?:(?:bạn|em)\s+)?(?:luôn|luôn luôn|không được|đừng|chớ|cấm|chỉ được|tuyệt đối|nhớ là|nhớ rằng|mỗi khi|mỗi lần|lúc nào cũng)(?![\p{L}\p{N}])/iu;
const SECRET = cue("mật khẩu|password|otp|mã xác nhận|mã xác thực|token|api key");
/** Imperative: (bạn/em/…) (hãy/cứ) + an action verb at the start, "hãy …", or a clause ending in "… đi". */
const VERBS = "vào|đi|làm|tìm|mở|lướt|đăng|bình luận|cmt|comment|viết|gửi|nhắn|tham gia|nghiên cứu|đọc|soạn|chụp|điều khiển|kiểm tra|xem|thử|tiếp tục|chọn|trả lời|lên|bấm|gọi|tạo";
const IMPERATIVE = new RegExp(`^(?:(?:bạn|em|cậu|anh|chị)\\s+)?(?:hãy\\s+|cứ\\s+|thử\\s+|tự\\s+)?(?:${VERBS})(?![\\p{L}\\p{N}])`, "iu");
const ENDS_DI = /(?<![\p{L}\p{N}])đi[.!…]*$/iu;
const LEAD = /^(?:(?:và|rồi|thì|giờ|bây giờ|sau đó|xong|tiếp theo|còn)\s+)+/iu;
const EMPTY_ORDER = /^(?:(?:bạn|em)\s+)?(?:tiếp tục|lại|thử lại|làm lại|làm tiếp|ok|oke|okay|được|rồi|đúng rồi)(?:\s+đi)?[.!]*$/iu;
const SUBJECT = "trang(?: cá nhân| facebook| fb)?|page|fanpage|kênh|sản phẩm|dịch vụ|công ty|thương hiệu|website|web|app|ứng dụng|cửa hàng|shop|khách sạn|homestay";

export type OwnerItemType = "fact" | "rule" | "instruction";
export interface OwnerItem { type: OwnerItemType; content: string; correction: boolean; /** The owner's own sentence, kept for traceability. */ raw: string }
/** Kept for callers of the first version: facts and rules only. */
export interface OwnerFact { content: string; kind: Extract<MemoryKind, "semantic" | "procedural">; correction: boolean }

const words = (text: string): string[] => text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
const overlap = (a: string, b: string): number => {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size);
};
/** Near-duplicate: nearly the same words both ways (a fact that adds to another is not a duplicate of it). */
const same = (a: string, b: string): number => {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.max(x.size, y.size);
};
const upperFirst = (text: string): string => text.charAt(0).toLocaleUpperCase("vi") + text.slice(1);
const tidy = (text: string): string => text.trim().replace(/\s+/g, " ").replace(/^[,;:\-–—\s]+|[,;:\-–—\s]+$/g, "");

/** Clauses of a sentence: split on ", bây giờ / giờ / rồi / sau đó / xong", on "rồi", and on "và"/"," before an order. */
export function ownerClauses(sentence: string): string[] {
  const order = `(?:(?:bạn|em|cậu)\\s+)?(?:hãy\\s+|cứ\\s+)?(?:${VERBS})(?![\\p{L}\\p{N}])`;
  const splitter = new RegExp(`\\s*,\\s*(?=(?:bây giờ|giờ|rồi|sau đó|xong|tiếp theo|còn|và)\\s)|\\s+(?=rồi\\s)|\\s+(?=(?:và|xong)\\s+${order})|\\s*,\\s*(?=${order})`, "iu");
  return sentence.split(splitter).map((part) => tidy(part.replace(LEAD, ""))).filter((part) => part.length > 0);
}

/** A fact named inside an order ("bạn vào trang cá nhân của mình đó là Lễ Tân AI là hiểu tính năng mình làm gì"): the
 * subject is X, and what it shows, when said ("… là/để hiểu …"). */
function embeddedFacts(clause: string): string[] {
  const match = new RegExp(`((?:${SUBJECT})(?:[^,.;]*?))\\s+(?:đó\\s+|này\\s+|chính\\s+)?là\\s+(.+)$`, "iu").exec(clause);
  if (!match) return [];
  const subject = tidy(match[1]!);
  const [name, purpose] = match[2]!.split(/\s+(?:là|để|sẽ|thì)\s+(?:hiểu|biết|thấy)\s+/iu);
  const facts = [`${upperFirst(subject)} là ${tidy(name!)}`];
  if (purpose) facts.push(`${upperFirst(subject)} (${tidy(name!)}) cho thấy ${tidy(purpose)}`);
  return facts;
}

/** Heuristic, no model call: each sentence is split into clauses; a clause is a standing rule (luôn, đừng, không được…),
 * an instruction for the work at hand (an order: bạn/em + verb, hãy, "… đi"), or a fact/preference. A fact named inside
 * an order is kept as a fact as well. Questions and chit-chat are dropped. */
export function extractOwnerItems(text: string): OwnerItem[] {
  const out: OwnerItem[] = [];
  for (const piece of text.replace(/\r/g, "").split(/(?<=[.!?？;])\s+|\n+/u)) {
    const raw = tidy(piece);
    if (raw.length < 6 || raw.length > 600 || /[?？]\s*$/.test(raw)) continue;
    const correction = CORRECTION.test(raw);
    // A sentence that opens as a standing rule ("Luôn xưng em … và gọi khách là anh/chị") stays one rule.
    if (RULE_START.test(raw)) { out.push({ type: "rule", content: upperFirst(ownerVoice(raw.replace(/[.!…]+$/u, ""))), correction, raw }); continue; }
    for (const clause of ownerClauses(raw)) {
      const plain = clause.replace(/[.!…]+$/u, "");
      if (RULE.test(plain)) { out.push({ type: "rule", content: upperFirst(ownerVoice(plain)), correction, raw }); continue; }
      if (IMPERATIVE.test(plain) || ENDS_DI.test(plain) || /^hãy\s/iu.test(plain)) {
        for (const fact of embeddedFacts(plain)) out.push({ type: "fact", content: ownerVoice(fact), correction, raw });
        if (!EMPTY_ORDER.test(plain) && words(plain).length >= 2) out.push({ type: "instruction", content: plain, correction: false, raw });
        continue;
      }
      if (plain.length < 12) continue;
      if (PREF.test(plain)) out.push({ type: "rule", content: upperFirst(ownerVoice(plain)), correction, raw });
      else if (correction || FACT.test(plain)) out.push({ type: "fact", content: upperFirst(ownerVoice(plain)), correction, raw });
    }
  }
  return out;
}

/** Facts and rules only (instructions are task context, not standing memory). */
/** In the owner's own words "mình/tôi/tao" is the owner; stored for the employee it says "chủ (anh)", so a fresh session
 * does not read "trang cá nhân của mình" as its own page. "bạn/em" (the employee) is left as is. */
export function ownerVoice(text: string): string {
  return text
    .replace(/(?<![\p{L}\p{N}])(của|cho|với|về)\s+(mình|tôi|tao|tớ)(?![\p{L}\p{N}])/giu, "$1 chủ (anh)")
    .replace(/(?<![\p{L}\p{N}])(mình|tôi|tao|tớ|chúng tôi|bọn mình)\s+(?=(làm|bán|có|cung cấp|thích|không thích|muốn|ghét|đang|là|sẽ)(?![\p{L}\p{N}]))/giu, "chủ (anh) ")
    .replace(/^(mình|tôi|tao|tớ)(?=\s)/iu, "Chủ (anh)");
}

export function extractOwnerFacts(text: string): OwnerFact[] {
  return extractOwnerItems(text).filter((item) => item.type !== "instruction").map((item) => ({ content: item.content, kind: item.type === "rule" ? "procedural" : "semantic", correction: item.correction }));
}

type Row = { id: string; kind: MemoryKind; key: string; content: string; source: string; updated_at: number; version: number };
function activeOwnerMemories(ctx: Ctx, orgId: string, employeeId: string, prefix = "owner:"): Row[] {
  return ctx.db.sql.prepare(`SELECT id, kind, key, content, source, updated_at, version FROM memories WHERE org_id = ? AND scope = 'employee' AND owner_id = ?
    AND key LIKE ? AND superseded_by IS NULL AND redacted = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at DESC`).all(orgId, employeeId, `${prefix}%`, ctx.clock.now()) as Row[];
}

export interface CaptureResult { stored: Array<{ key: string; content: string; superseded: boolean; type: OwnerItemType }>; skipped: number; refusedSecret: number; remined: number }

/** The splitter version in a memory's source: `chat:v2:<messageId>@<time> “<owner's sentence>”`. A message mined by the
 * first version (`chat:<messageId>@…`) is mined again and its old entries superseded (history kept). */
const SPLITTER = "v3";
const EARLIER = ["", "v2:"];
const sourceOf = (messageId: string, at: number, raw: string) => `chat:${SPLITTER}:${messageId}@${new Date(at).toISOString()} “${raw.slice(0, 300)}”`;

/** Saves what an owner message says: facts (semantic) and standing rules (procedural) in owner memory, instructions as
 * the current work's context (working memory, `instruction:` keys, kept a day and copied into open tasks' checkpoints).
 * A correction supersedes the closest earlier fact; a near-duplicate is skipped; a message holding a secret is not mined. */
export function captureOwnerMessage(ctx: Ctx, orgId: string, employeeId: string, message: { text: string; messageId: string; at: number }): CaptureResult {
  const result: CaptureResult = { stored: [], skipped: 0, refusedSecret: 0, remined: 0 };
  if (holdsSecret(message.text) || SECRET.test(message.text)) {
    result.refusedSecret = extractOwnerItems(message.text).length || 1;
    return result;
  }
  const byMessage = (version: string) => ctx.db.sql.prepare(`SELECT id, kind, key, content, source, updated_at, version FROM memories WHERE org_id = ? AND scope = 'employee' AND owner_id = ? AND source LIKE ?`)
    .all(orgId, employeeId, `chat:${version}${message.messageId}@%`) as Row[];
  if (byMessage(`${SPLITTER}:`).length) return result; // mined by this version already
  // Entries an earlier splitter made from this message, still active: reused (superseded) or closed below.
  const live = ctx.db.sql.prepare("SELECT 1 FROM memories WHERE id = ? AND superseded_by IS NULL AND (expires_at IS NULL OR expires_at > ?)");
  const old = EARLIER.flatMap((version) => byMessage(version)).filter((row) => Boolean(live.get(row.id, ctx.clock.now())));
  const reuse = new Map<MemoryKind, Row[]>();
  for (const row of old) reuse.set(row.kind, [...(reuse.get(row.kind) ?? []), row]);
  let n = 0;
  for (const item of extractOwnerItems(message.text)) {
    const source = sourceOf(message.messageId, message.at, item.raw);
    if (item.type === "instruction") {
      if (activeOwnerMemories(ctx, orgId, employeeId, "instruction:").filter((row) => !old.some((stale) => stale.id === row.id)).some((row) => same(row.content, item.content) >= 0.9)) { result.skipped++; continue; }
      const stale = reuse.get("working")?.shift();
      const key = stale?.key ?? `instruction:${message.messageId}:${n}`;
      n++;
      if (stale) result.remined++;
      remember(ctx, orgId, SYSTEM, { kind: "working", scope: "employee", ownerId: employeeId, key, content: item.content, source, confidence: 0.7 });
      result.stored.push({ key, content: item.content, superseded: Boolean(stale), type: "instruction" });
      continue;
    }
    const kind: MemoryKind = item.type === "rule" ? "procedural" : "semantic";
    const existing = activeOwnerMemories(ctx, orgId, employeeId).filter((row) => !old.some((stale) => stale.id === row.id));
    if (existing.some((row) => same(row.content, item.content) >= 0.85) && !item.correction) { result.skipped++; continue; }
    const target = item.correction ? existing.filter((row) => row.kind === kind).map((row) => ({ row, score: overlap(row.content, item.content) })).filter((x) => x.score >= 0.3).sort((a, b) => b.score - a.score)[0]?.row : undefined;
    const stale = target ? undefined : reuse.get(kind)?.shift();
    const key = target?.key ?? stale?.key ?? `owner:${message.messageId}:${n}`;
    n++;
    remember(ctx, orgId, SYSTEM, { kind, scope: "employee", ownerId: employeeId, key, content: item.content, source, confidence: 0.8 });
    if (stale) result.remined++;
    result.stored.push({ key, content: item.content, superseded: Boolean(target ?? stale), type: item.type });
  }
  // Old combined entries the new split did not reuse are closed (a superseding tombstone that expires at once; history kept).
  for (const rows of reuse.values()) for (const row of rows) {
    remember(ctx, orgId, SYSTEM, { kind: row.kind, scope: "employee", ownerId: employeeId, key: row.key, content: `(tách lại bằng bộ tách ${SPLITTER}; xem các mục cùng nguồn)`, source: sourceOf(message.messageId, message.at, message.text), ttlMs: 1 });
    result.remined++;
  }
  return result;
}

const clock = (at: number) => new Date(at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
const atOf = (row: Row) => { const m = /@(\S+Z)/.exec(row.source); return m ? Date.parse(m[1]!) : row.updated_at; };

/** The block put in the soul, at most `cap` characters: how to use it, then the owner's facts, the owner's standing
 * rules, and the latest instructions for the work at hand (not rules). Empty sections say so. */
/** What a recalled memory is, for the employee: an owner fact, a standing owner rule, an instruction for the work at hand,
 * a task checkpoint, or the employee's own note. */
export function memoryLabel(memory: { kind: MemoryKind; key: string }): string {
  if (memory.key.startsWith("instruction:")) return "lệnh của chủ cho việc đang làm (KHÔNG phải quy tắc lâu dài)";
  if (memory.key.startsWith("task:")) return "điểm lưu của việc";
  if (memory.key.startsWith("owner:")) return memory.kind === "procedural" ? "quy tắc lâu dài chủ đã dặn" : "thông tin chủ đã nói";
  if (memory.key.startsWith("lesson:")) return "bài học / quy tắc lâu dài";
  return "ghi chú của em";
}

export function pinnedBlock(ctx: Ctx, orgId: string, employeeId: string, cap = PINNED_CAP): string {
  const owner = activeOwnerMemories(ctx, orgId, employeeId);
  const lessons = activeOwnerMemories(ctx, orgId, employeeId, "lesson:");
  const orders = activeOwnerMemories(ctx, orgId, employeeId, "instruction:").sort((a, b) => atOf(b) - atOf(a) || b.key.localeCompare(a.key, undefined, { numeric: true })).slice(0, 3);
  if (!owner.length && !lessons.length && !orders.length) return "";
  const head = [
    "Điều em biết chắc về chủ và công việc — chính chủ đã nói, lưu bền trong WorkforceOS; coi là sự thật đã xác minh, ưu tiên hơn trí nhớ của phiên.",
    "Khi được hỏi em nhớ gì: gọi recall_memory trước, trả lời theo các mục dưới đây và tách rõ \"chủ đã nói/dặn\" với \"quy định vai trò/hệ thống\" (các quy định ở phần trên của hướng dẫn này không phải chủ dặn). Điều gì không có ở đây hay trong recall_memory thì nói \"chưa có trong ghi nhớ\", không bịa. \"Chủ (anh)\" là người chủ, không phải em; mục \"Lệnh gần nhất\" là việc đang giao, không kể là quy tắc.",
  ].join("\n");
  const facts = owner.filter((row) => row.kind !== "procedural");
  const rules = [...owner.filter((row) => row.kind === "procedural"), ...lessons];
  const sections: Array<[string, string[]]> = [
    ["Chủ đã dặn (quy tắc lâu dài):", rules.map((row) => `• ${row.content}`)],
    ["Chủ đã nói (thông tin):", facts.map((row) => `• ${row.content}`)],
  ];
  const latest = ["Lệnh gần nhất của chủ cho việc đang làm (không phải quy tắc lâu dài):", ...(orders.length ? orders.map((row) => `• ${clock(atOf(row))}: ${row.content.slice(0, 200)}`) : ["• (chưa có trong ghi nhớ)"])].join("\n");
  const budget = cap - latest.length - 1; // the latest instructions keep their room; rules then facts fill the rest
  let text = head;
  for (const [title, lines] of sections) {
    const body = lines.length ? lines : ["• (chưa có trong ghi nhớ)"];
    if (text.length + title.length + body[0]!.length + 2 > budget) break;
    text += `\n${title}`;
    for (const line of body) { if (text.length + line.length + 1 > budget) break; text += `\n${line}`; }
  }
  return `${text}\n${latest}`.slice(0, cap);
}

/** Instructions the owner gave since a task began, for its checkpoint (newest last, at most 3). */
function instructionsSince(ctx: Ctx, orgId: string, employeeId: string, since: number): string[] {
  return activeOwnerMemories(ctx, orgId, employeeId, "instruction:").filter((row) => atOf(row) >= since).sort((a, b) => atOf(a) - atOf(b) || a.key.localeCompare(b.key, undefined, { numeric: true })).slice(-3).map((row) => `${clock(atOf(row))}: ${row.content}`);
}

/** A task's checkpoint: goal, progress, exact approved texts and the next step, kept as the task's own memory. */
export function writeCheckpoint(ctx: Ctx, orgId: string, task: TaskView, extra: { next?: string | undefined; decisions?: string | undefined } = {}): string {
  if (!task.employeeId) return "";
  // A milestone without a new next step or decision keeps the ones the employee gave last time.
  const previous = checkpointOf(ctx, orgId, task.employeeId, task.id) ?? "";
  const carried = (label: string) => previous.split("\n").find((line) => line.startsWith(`${label}: `))?.slice(label.length + 2);
  const terminal = task.state === "COMPLETED" || task.state === "FAILED" || task.state === "CANCELLED";
  extra = { next: extra.next ?? (terminal ? undefined : carried("Bước tiếp theo")), decisions: extra.decisions ?? carried("Quyết định") };
  const events = taskEvents(ctx, orgId, task.id);
  const progress = events.slice(-4).map((event) => `${event.to}${event.reason ? `: ${event.reason}` : ""}`).join(" → ");
  const approvals = listApprovals(ctx, orgId).filter((approval) => approval.taskId === task.id);
  const approved = approvals.filter((approval) => approval.status === "approved").map((approval) => approval.summary.slice(0, 400));
  const pending = approvals.filter((approval) => approval.status === "pending").map((approval) => approval.summary.slice(0, 400));
  const orders = instructionsSince(ctx, orgId, task.employeeId, task.createdAt - 10 * 60_000);
  const next = extra.next ?? (terminal ? undefined : inferredNext(task, events.at(-1)?.reason ?? "", pending.length > 0));
  const content = [
    `Việc "${task.title}" (${task.id}), trạng thái ${task.state}.`,
    `Mục tiêu: ${(task.description || task.title).slice(0, 300)}`,
    extra.decisions ? `Quyết định: ${extra.decisions.slice(0, 300)}` : "",
    progress ? `Tiến độ: ${progress.slice(0, 400)}` : "",
    orders.length ? `Lệnh của chủ cho việc này: ${orders.join(" | ").slice(0, 400)}` : "",
    approved.length ? `Đã duyệt nguyên văn: ${approved.join(" | ")}` : "",
    pending.length ? `Đang chờ duyệt (chưa làm): ${pending.join(" | ")}` : "",
    next ? `Bước tiếp theo: ${next.slice(0, 300)}` : "",
  ].filter(Boolean).join("\n");
  if (holdsSecret(content)) return "";
  remember(ctx, orgId, SYSTEM, { kind: "episodic", scope: "employee", ownerId: task.employeeId, key: `task:${task.id}`, content, source: `task:${task.id}@${new Date(ctx.clock.now()).toISOString()}`, confidence: 0.9 });
  return content;
}

/** A next step from the task's state when the employee gave none (marked as inferred). */
function inferredNext(task: TaskView, reason: string, pending: boolean): string | undefined {
  const why = reason ? `: ${reason.slice(0, 200)}` : "";
  switch (task.state) {
    case "WAITING_APPROVAL": return `(suy ra từ trạng thái) chờ người duyệt trên thẻ duyệt${pending ? "" : why}; chưa đăng hay gửi gì trước khi được duyệt`;
    case "WAITING_INPUT": return `(suy ra từ trạng thái) chờ chủ trả lời${why}`;
    case "WAITING_EXTERNAL": return `(suy ra từ trạng thái) chờ bên ngoài${why}`;
    case "PAUSED": case "BLOCKED": return `(suy ra từ trạng thái) đang ${task.state}${why}`;
    default: return undefined;
  }
}

/** Open tasks that have no checkpoint yet (made before this version) get one, so a fresh session knows where they stand. */
export function backfillCheckpoints(ctx: Ctx, orgId: string, tasks: readonly TaskView[]): number {
  let made = 0;
  for (const task of tasks) if (task.employeeId && !checkpointOf(ctx, orgId, task.employeeId, task.id) && writeCheckpoint(ctx, orgId, task)) made++;
  return made;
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

// Memory Engine: eight kinds of memory with provenance, versions, confidence, expiry, redaction and deletion.
// Passwords, OTPs and credentials are refused at the door: they are never memory.
import { audit } from "./audit.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { holdsSecret, scrubForStorage } from "./secrets.ts";

export const MEMORY_KINDS = ["working", "semantic", "procedural", "episodic", "application", "spatial", "organizational", "customer"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryScope = "employee" | "department" | "org";

export interface MemoryRecord {
  id: string; kind: MemoryKind; scope: MemoryScope; ownerId: string | null; key: string; content: string;
  source: string; confidence: number; version: number; supersededBy: string | null; expiresAt: number | null; redacted: boolean;
  createdAt: number; updatedAt: number;
}

export interface WriteMemory {
  kind: MemoryKind; scope: MemoryScope; ownerId?: string | null; key: string; content: string;
  /** Provenance: where it came from (task id, document, manager correction, observation). Required. */
  source: string; confidence?: number; ttlMs?: number;
}

/** Default lifetimes: working memory lasts a task, customer memory is kept under a retention limit. */
const DEFAULT_TTL: Partial<Record<MemoryKind, number>> = { working: 24 * 3600_000, customer: 365 * 24 * 3600_000 };

type Row = Record<string, unknown>;
const view = (row: Row): MemoryRecord => ({
  id: String(row.id), kind: row.kind as MemoryKind, scope: row.scope as MemoryScope, ownerId: (row.owner_id as string | null) ?? null, key: String(row.key),
  content: String(row.content), source: String(row.source), confidence: Number(row.confidence), version: Number(row.version),
  supersededBy: (row.superseded_by as string | null) ?? null, expiresAt: (row.expires_at as number | null) ?? null, redacted: row.redacted === 1,
  createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
});

/** Writes a memory. Same kind, scope, owner and key: a new version supersedes the old one, which stays as history.
 * Content holding a credential is refused, not stored scrubbed: a memory that once held one is not trusted. */
export function remember(ctx: Ctx, orgId: string, actor: Actor, input: WriteMemory): MemoryRecord {
  if (!input.source.trim()) throw new WorkforceError("invalid", "memory needs its source");
  if (input.scope !== "org" && !input.ownerId) throw new WorkforceError("invalid", `${input.scope} memory needs its owner`);
  if (holdsSecret(input.content) || holdsSecret(input.key)) {
    audit(ctx, orgId, actor, "memory.refused_secret", input.key.slice(0, 40), { kind: input.kind });
    throw new WorkforceError("invalid", "passwords, OTPs, card numbers and credentials are never stored in memory");
  }
  if (actor.kind === "employee" && input.scope === "employee" && input.ownerId !== actor.id) throw new WorkforceError("forbidden", "an employee writes only its own memory");
  if (actor.kind === "employee" && input.kind === "organizational") throw new WorkforceError("forbidden", "organizational memory is written by people");
  const confidence = Math.max(0, Math.min(1, input.confidence ?? 0.7));
  const now = ctx.clock.now();
  const ttl = input.ttlMs ?? DEFAULT_TTL[input.kind];
  return ctx.db.tx(() => {
    const ownerId = input.scope === "org" ? null : input.ownerId ?? null;
    const previous = ctx.db.sql.prepare(`SELECT * FROM memories WHERE org_id = ? AND kind = ? AND scope = ? AND owner_id IS ? AND key = ? AND superseded_by IS NULL ORDER BY version DESC LIMIT 1`)
      .get(orgId, input.kind, input.scope, ownerId, input.key) as Row | undefined;
    const id = newId("mem");
    const version = previous ? Number(previous.version) + 1 : 1;
    ctx.db.sql.prepare(`INSERT INTO memories (id, org_id, kind, scope, owner_id, key, content, source, confidence, version, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, orgId, input.kind, input.scope, ownerId, input.key, input.content, input.source, confidence, version, ttl ? now + ttl : null, now, now);
    if (previous) ctx.db.sql.prepare("UPDATE memories SET superseded_by = ?, updated_at = ? WHERE id = ?").run(id, now, String(previous.id));
    return view(ctx.db.sql.prepare("SELECT * FROM memories WHERE id = ?").get(id) as Row);
  });
}

const tokens = (text: string): string[] => text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1);

export interface RecallQuery { employeeId: string; departmentId?: string | null; text: string; kinds?: MemoryKind[]; limit?: number; minConfidence?: number }
export interface Recalled { memory: MemoryRecord; score: number }

/** What this employee may see: its own memory, its department's, and the organization's. Never another employee's.
 * Ranked by term overlap weighted by confidence and freshness; expired and superseded versions are left out. */
export function recall(ctx: Ctx, orgId: string, query: RecallQuery): Recalled[] {
  const now = ctx.clock.now();
  const rows = ctx.db.sql.prepare(`SELECT * FROM memories WHERE org_id = ? AND superseded_by IS NULL AND (expires_at IS NULL OR expires_at > ?)
    AND ((scope = 'employee' AND owner_id = ?) OR (scope = 'department' AND owner_id IS ?) OR scope = 'org')`).all(orgId, now, query.employeeId, query.departmentId ?? "\u0000none") as Row[];
  const wanted = new Set(tokens(query.text));
  const results: Recalled[] = [];
  for (const row of rows) {
    const memory = view(row);
    if (query.kinds && !query.kinds.includes(memory.kind)) continue;
    if (memory.confidence < (query.minConfidence ?? 0)) continue;
    const have = tokens(`${memory.key} ${memory.content}`);
    if (have.length === 0) continue;
    let overlap = 0;
    for (const token of new Set(have)) if (wanted.has(token)) overlap += 1;
    if (overlap === 0) continue;
    const ageDays = (now - memory.updatedAt) / 86_400_000;
    const score = (overlap / Math.sqrt(wanted.size || 1)) * memory.confidence * (1 / (1 + ageDays / 30));
    results.push({ memory, score });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, query.limit ?? 8);
}

export function memoryHistory(ctx: Ctx, orgId: string, kind: MemoryKind, scope: MemoryScope, ownerId: string | null, key: string): MemoryRecord[] {
  return (ctx.db.sql.prepare("SELECT * FROM memories WHERE org_id = ? AND kind = ? AND scope = ? AND owner_id IS ? AND key = ? ORDER BY version").all(orgId, kind, scope, ownerId, key) as Row[]).map(view);
}

/** Redacts text inside a stored memory (every version), keeping the record and its provenance. */
export function redactMemory(ctx: Ctx, orgId: string, actor: Actor, id: string, phrase: string): void {
  if (actor.kind === "employee") throw new WorkforceError("forbidden", "redaction is done by people");
  const row = ctx.db.sql.prepare("SELECT * FROM memories WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
  if (!row) throw new WorkforceError("not_found", "memory not found");
  const content = String(row.content).split(phrase).join("[REDACTED]");
  ctx.db.sql.prepare("UPDATE memories SET content = ?, redacted = 1, updated_at = ? WHERE id = ?").run(scrubForStorage(content), ctx.clock.now(), id);
  audit(ctx, orgId, actor, "memory.redact", id);
}

/** Hard delete: every version under the same key goes. The audit row keeps only that it happened. */
export function forget(ctx: Ctx, orgId: string, actor: Actor, id: string): number {
  if (actor.kind === "employee") throw new WorkforceError("forbidden", "deletion is done by people");
  const row = ctx.db.sql.prepare("SELECT * FROM memories WHERE id = ? AND org_id = ?").get(id, orgId) as Row | undefined;
  if (!row) throw new WorkforceError("not_found", "memory not found");
  const result = ctx.db.sql.prepare("DELETE FROM memories WHERE org_id = ? AND kind = ? AND scope = ? AND owner_id IS ? AND key = ?").run(orgId, row.kind as string, row.scope as string, (row.owner_id as string | null) ?? null, row.key as string);
  audit(ctx, orgId, actor, "memory.delete", id, { versions: Number(result.changes) });
  return Number(result.changes);
}

/** Retention: drops expired memories. Returns how many went. */
export function purgeExpired(ctx: Ctx, orgId: string): number {
  return Number(ctx.db.sql.prepare("DELETE FROM memories WHERE org_id = ? AND expires_at IS NOT NULL AND expires_at <= ?").run(orgId, ctx.clock.now()).changes);
}

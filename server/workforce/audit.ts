// Append-only audit log. Each row carries the hash of the one before it in its organization, so an edited or deleted row
// breaks the chain and verify() names where.
import { parse, json } from "./db.ts";
import { actorLabel, sha256, type Actor, type Ctx } from "./core.ts";
import { scrubForStorage } from "./secrets.ts";

export interface AuditRow { seq: number; orgId: string; actor: string; action: string; target: string; detail: unknown; hash: string; at: number }

export function audit(ctx: Ctx, orgId: string, actor: Actor, action: string, target: string, detail: unknown = {}): AuditRow {
  const at = ctx.clock.now();
  const actorText = actorLabel(actor);
  const detailText = scrubForStorage(json(detail));
  const prev = ctx.db.sql.prepare("SELECT hash FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT 1").get(orgId) as { hash: string } | undefined;
  const prevHash = prev?.hash ?? "genesis";
  const hash = sha256([prevHash, orgId, actorText, action, target, detailText, String(at)].join("\u001f"));
  const result = ctx.db.sql.prepare("INSERT INTO audit_events (org_id, actor, action, target, detail, prev_hash, hash, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(orgId, actorText, action, target, detailText, prevHash, hash, at);
  return { seq: Number(result.lastInsertRowid), orgId, actor: actorText, action, target, detail: parse(detailText, {}), hash, at };
}

export function auditTrail(ctx: Ctx, orgId: string, limit = 200): AuditRow[] {
  const rows = ctx.db.sql.prepare("SELECT * FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT ?").all(orgId, limit) as Array<Record<string, unknown>>;
  return rows.map((row) => ({ seq: Number(row.seq), orgId: String(row.org_id), actor: String(row.actor), action: String(row.action), target: String(row.target), detail: parse(row.detail, {}), hash: String(row.hash), at: Number(row.at) }));
}

export function verifyAuditChain(ctx: Ctx, orgId: string): { ok: true; rows: number } | { ok: false; brokenAt: number } {
  const rows = ctx.db.sql.prepare("SELECT * FROM audit_events WHERE org_id = ? ORDER BY seq ASC").all(orgId) as Array<Record<string, unknown>>;
  let prevHash = "genesis";
  for (const row of rows) {
    const expected = sha256([prevHash, orgId, String(row.actor), String(row.action), String(row.target), String(row.detail), String(row.at)].join("\u001f"));
    if (row.prev_hash !== prevHash || row.hash !== expected) return { ok: false, brokenAt: Number(row.seq) };
    prevHash = String(row.hash);
  }
  return { ok: true, rows: rows.length };
}

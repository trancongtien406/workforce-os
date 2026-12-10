// Computer Session Manager: one controller per desktop at a time. An AI employee holds a lease it must renew; a person can
// take over at any moment (upstream ComputerControl refuses the bot's hands while the person holds them) and hand back;
// an emergency stop ends every lease and aborts every run on the computer.
import { audit } from "./audit.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { requireUser } from "./org.ts";

/** The part of upstream's ComputerControl (server/computer-control.ts) a takeover drives. */
export interface HumanControlGate { take(key: string): unknown; release(key: string): unknown; snapshot(key: string): { held: boolean } }

export interface Lease { id: string; computerId: string; holderKind: "employee" | "human"; holderId: string; expiresAt: number }

export const LEASE_TTL_MS = 30_000;

type Row = { id: string; computer_id: string; holder_kind: "employee" | "human"; holder_id: string; lease_expires_at: number };
const lease = (row: Row): Lease => ({ id: row.id, computerId: row.computer_id, holderKind: row.holder_kind, holderId: row.holder_id, expiresAt: row.lease_expires_at });

export class ComputerSessionManager {
  private ctx: Ctx;
  private orgId: string;
  private gate: HumanControlGate | undefined;
  private aborts = new Map<string, Set<AbortController>>();

  constructor(ctx: Ctx, orgId: string, gate?: HumanControlGate) {
    this.ctx = ctx;
    this.orgId = orgId;
    this.gate = gate;
  }

  active(computerId: string): Lease | null {
    const row = this.ctx.db.sql.prepare("SELECT * FROM computer_sessions WHERE org_id = ? AND computer_id = ? AND released_at IS NULL AND lease_expires_at > ? ORDER BY created_at DESC LIMIT 1")
      .get(this.orgId, computerId, this.ctx.clock.now()) as Row | undefined;
    return row ? lease(row) : null;
  }

  /** Grants the computer to one employee. Refused while anyone else (an employee or a person) controls it. */
  acquire(computerId: string, employeeId: string, ttlMs = LEASE_TTL_MS): Lease {
    return this.ctx.db.tx(() => {
      if (this.gate?.snapshot(computerId).held) throw new WorkforceError("conflict", "a person is controlling this computer");
      const current = this.active(computerId);
      if (current && !(current.holderKind === "employee" && current.holderId === employeeId)) {
        throw new WorkforceError("conflict", `computer is controlled by ${current.holderKind} ${current.holderId}`);
      }
      const now = this.ctx.clock.now();
      if (current) {
        this.ctx.db.sql.prepare("UPDATE computer_sessions SET lease_expires_at = ? WHERE id = ?").run(now + ttlMs, current.id);
        return { ...current, expiresAt: now + ttlMs };
      }
      this.ctx.db.sql.prepare("UPDATE computer_sessions SET released_at = ?, release_reason = 'expired' WHERE org_id = ? AND computer_id = ? AND released_at IS NULL").run(now, this.orgId, computerId);
      const id = newId("cs");
      this.ctx.db.sql.prepare("INSERT INTO computer_sessions (id, org_id, computer_id, holder_kind, holder_id, lease_expires_at, created_at) VALUES (?, ?, ?, 'employee', ?, ?, ?)")
        .run(id, this.orgId, computerId, employeeId, now + ttlMs, now);
      audit(this.ctx, this.orgId, { kind: "employee", id: employeeId }, "computer.lease", computerId);
      return { id, computerId, holderKind: "employee", holderId: employeeId, expiresAt: now + ttlMs };
    });
  }

  /** True while this lease is still the computer's controller. The executor asks before every action. */
  holds(leaseId: string): boolean {
    const row = this.ctx.db.sql.prepare("SELECT * FROM computer_sessions WHERE id = ? AND org_id = ? AND released_at IS NULL AND lease_expires_at > ?").get(leaseId, this.orgId, this.ctx.clock.now()) as Row | undefined;
    return Boolean(row) && !(row && this.gate?.snapshot(row.computer_id).held);
  }

  renew(leaseId: string, ttlMs = LEASE_TTL_MS): boolean {
    if (!this.holds(leaseId)) return false;
    this.ctx.db.sql.prepare("UPDATE computer_sessions SET lease_expires_at = ? WHERE id = ?").run(this.ctx.clock.now() + ttlMs, leaseId);
    return true;
  }

  release(leaseId: string, reason = "done"): void {
    this.ctx.db.sql.prepare("UPDATE computer_sessions SET released_at = ?, release_reason = ? WHERE id = ? AND released_at IS NULL").run(this.ctx.clock.now(), reason, leaseId);
  }

  /** Registers a run's abort handle so takeover and emergency stop can cut it mid-step. */
  track(computerId: string, controller: AbortController): () => void {
    const set = this.aborts.get(computerId) ?? new Set();
    this.aborts.set(computerId, set);
    set.add(controller);
    return () => set.delete(controller);
  }

  private abortAll(computerId: string, why: string): number {
    const set = this.aborts.get(computerId);
    const live = [...(set ?? [])].filter((controller) => !controller.signal.aborted);
    for (const controller of live) controller.abort(new Error(why));
    set?.clear();
    return live.length;
  }

  /** A person takes the mouse and keyboard. Any employee lease ends and its runs are aborted at the next step boundary. */
  takeOver(computerId: string, actor: Actor): Lease {
    const user = requireUser(this.ctx, this.orgId, actor, "operator");
    return this.ctx.db.tx(() => {
      const now = this.ctx.clock.now();
      this.ctx.db.sql.prepare("UPDATE computer_sessions SET released_at = ?, release_reason = 'human_takeover' WHERE org_id = ? AND computer_id = ? AND released_at IS NULL").run(now, this.orgId, computerId);
      this.abortAll(computerId, "human takeover");
      this.gate?.take(computerId);
      const id = newId("cs");
      const expires = now + 24 * 3600_000;
      this.ctx.db.sql.prepare("INSERT INTO computer_sessions (id, org_id, computer_id, holder_kind, holder_id, lease_expires_at, created_at) VALUES (?, ?, ?, 'human', ?, ?, ?)").run(id, this.orgId, computerId, user.id, expires, now);
      audit(this.ctx, this.orgId, actor, "computer.takeover", computerId);
      return { id, computerId, holderKind: "human", holderId: user.id, expiresAt: expires };
    });
  }

  handBack(computerId: string, actor: Actor): void {
    requireUser(this.ctx, this.orgId, actor, "operator");
    const now = this.ctx.clock.now();
    this.ctx.db.sql.prepare("UPDATE computer_sessions SET released_at = ?, release_reason = 'handed_back' WHERE org_id = ? AND computer_id = ? AND holder_kind = 'human' AND released_at IS NULL").run(now, this.orgId, computerId);
    this.gate?.release(computerId);
    audit(this.ctx, this.orgId, actor, "computer.hand_back", computerId);
  }

  emergencyStop(computerId: string, actor: Actor): number {
    requireUser(this.ctx, this.orgId, actor, "operator");
    const aborted = this.abortAll(computerId, "emergency stop");
    this.ctx.db.sql.prepare("UPDATE computer_sessions SET released_at = ?, release_reason = 'emergency_stop' WHERE org_id = ? AND computer_id = ? AND released_at IS NULL").run(this.ctx.clock.now(), this.orgId, computerId);
    audit(this.ctx, this.orgId, actor, "computer.emergency_stop", computerId, { aborted });
    return aborted;
  }
}

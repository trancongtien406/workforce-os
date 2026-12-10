import { audit } from "./audit.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";

export const USER_ROLES = ["viewer", "operator", "manager", "admin", "owner"] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const roleRank = (role: UserRole): number => USER_ROLES.indexOf(role);

export interface Organization { id: string; name: string; killSwitch: boolean }
export interface User { id: string; orgId: string; name: string; role: UserRole }

export function createOrganization(ctx: Ctx, name: string, owner: { name: string }): { org: Organization; owner: User } {
  const now = ctx.clock.now();
  const org: Organization = { id: newId("org"), name, killSwitch: false };
  const user: User = { id: newId("usr"), orgId: org.id, name: owner.name, role: "owner" };
  ctx.db.tx(() => {
    ctx.db.sql.prepare("INSERT INTO organizations (id, name, kill_switch, created_at, updated_at) VALUES (?, ?, 0, ?, ?)").run(org.id, name, now, now);
    ctx.db.sql.prepare("INSERT INTO users (id, org_id, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(user.id, org.id, user.name, "owner", now, now);
    audit(ctx, org.id, { kind: "system", id: "bootstrap" }, "org.create", org.id, { name });
  });
  return { org, owner: user };
}

export function getOrganization(ctx: Ctx, orgId: string): Organization {
  const row = ctx.db.sql.prepare("SELECT id, name, kill_switch FROM organizations WHERE id = ?").get(orgId) as { id: string; name: string; kill_switch: number } | undefined;
  if (!row) throw new WorkforceError("not_found", "organization not found");
  return { id: row.id, name: row.name, killSwitch: row.kill_switch === 1 };
}

export function listOrganizations(ctx: Ctx): Organization[] {
  return (ctx.db.sql.prepare("SELECT id, name, kill_switch FROM organizations ORDER BY created_at").all() as Array<{ id: string; name: string; kill_switch: number }>)
    .map((row) => ({ id: row.id, name: row.name, killSwitch: row.kill_switch === 1 }));
}

export function addUser(ctx: Ctx, orgId: string, actor: Actor, input: { name: string; role: UserRole }): User {
  const by = requireUser(ctx, orgId, actor, "admin");
  if (roleRank(input.role) > roleRank(by.role)) throw new WorkforceError("forbidden", "cannot create a user above your own role");
  const now = ctx.clock.now();
  const user: User = { id: newId("usr"), orgId, name: input.name, role: input.role };
  ctx.db.sql.prepare("INSERT INTO users (id, org_id, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(user.id, orgId, user.name, user.role, now, now);
  audit(ctx, orgId, actor, "user.create", user.id, { role: input.role });
  return user;
}

export function getUser(ctx: Ctx, orgId: string, userId: string): User | null {
  const row = ctx.db.sql.prepare("SELECT id, org_id, name, role FROM users WHERE id = ? AND org_id = ?").get(userId, orgId) as { id: string; org_id: string; name: string; role: UserRole } | undefined;
  return row ? { id: row.id, orgId: row.org_id, name: row.name, role: row.role } : null;
}

/** The acting human with at least `min` role in this organization. An AI employee or a user of another tenant is refused. */
export function requireUser(ctx: Ctx, orgId: string, actor: Actor, min: UserRole): User {
  if (actor.kind !== "user") throw new WorkforceError("forbidden", `only a person with the ${min} role may do this; an AI employee may not`);
  const user = getUser(ctx, orgId, actor.id);
  if (!user) throw new WorkforceError("forbidden", "user is not a member of this organization");
  if (roleRank(user.role) < roleRank(min)) throw new WorkforceError("forbidden", `needs the ${min} role`);
  return user;
}

export function setKillSwitch(ctx: Ctx, orgId: string, actor: Actor, on: boolean): void {
  // Any operator may stop everything; turning work back on takes an admin.
  requireUser(ctx, orgId, actor, on ? "operator" : "admin");
  ctx.db.sql.prepare("UPDATE organizations SET kill_switch = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, ctx.clock.now(), orgId);
  audit(ctx, orgId, actor, on ? "org.kill_switch.on" : "org.kill_switch.off", orgId);
}

/** People need at least `min` to act; employees and the system are governed elsewhere (policy engine, state machines). */
export function requireRoleIfPerson(ctx: Ctx, orgId: string, actor: Actor, min: UserRole): void {
  if (actor.kind === "user") requireUser(ctx, orgId, actor, min);
}

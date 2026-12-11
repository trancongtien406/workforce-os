// Maps an app sign-in to a WorkforceOS user, so every request acts as a specific person with a WorkforceOS role.
// - The person at this computer (loopback) is the organization's owner.
// - A signed-in app session is looked up by its identity (email, else session id). An admin links identities to users
//   with a role; an unlinked session gets "admin" if the app gave it the admin scope, otherwise "viewer". A linked role
//   always wins, so an owner can make an app admin only an operator inside WorkforceOS.
import { audit } from "./audit.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { getUser, requireUser, roleRank, type User, type UserRole } from "./org.ts";

export type AppIdentity = { kind: "local" } | { kind: "session"; key: string; name: string; appAdmin: boolean };

export function identityKey(identity: AppIdentity): string {
  return identity.kind === "local" ? "local" : `session:${identity.key.toLowerCase()}`;
}

export function resolveActor(ctx: Ctx, orgId: string, ownerId: string, identity: AppIdentity): Actor {
  if (identity.kind === "local") return { kind: "user", id: ownerId };
  const key = identityKey(identity);
  const row = ctx.db.sql.prepare("SELECT user_id FROM user_identities WHERE org_id = ? AND identity = ?").get(orgId, key) as { user_id: string } | undefined;
  if (row && getUser(ctx, orgId, row.user_id)) return { kind: "user", id: row.user_id };
  const role: UserRole = identity.appAdmin ? "admin" : "viewer";
  const now = ctx.clock.now();
  const id = newId("usr");
  ctx.db.tx(() => {
    ctx.db.sql.prepare("INSERT INTO users (id, org_id, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, orgId, identity.name.slice(0, 120), role, now, now);
    ctx.db.sql.prepare("INSERT INTO user_identities (org_id, identity, user_id, created_at) VALUES (?, ?, ?, ?)").run(orgId, key, id, now);
    audit(ctx, orgId, { kind: "system", id: "identity" }, "user.first_sign_in", id, { identity: key, role });
  });
  return { kind: "user", id };
}

/** Sets the WorkforceOS role of an app identity (creating its user if needed). Admin+, never above your own role,
 * and never your own role (no self-promotion or self-lockout). */
export function setMemberRole(ctx: Ctx, orgId: string, actor: Actor, identity: string, name: string, role: UserRole): User {
  const by = requireUser(ctx, orgId, actor, "admin");
  if (roleRank(role) > roleRank(by.role)) throw new WorkforceError("forbidden", "cannot give a role above your own");
  if (!/^session:.{1,200}$/.test(identity)) throw new WorkforceError("invalid", "identity must be session:<email or id>");
  const key = identity.toLowerCase();
  const now = ctx.clock.now();
  return ctx.db.tx(() => {
    const row = ctx.db.sql.prepare("SELECT user_id FROM user_identities WHERE org_id = ? AND identity = ?").get(orgId, key) as { user_id: string } | undefined;
    if (row) {
      if (row.user_id === by.id) throw new WorkforceError("forbidden", "you cannot change your own role");
      const current = getUser(ctx, orgId, row.user_id)!;
      if (current.role === "owner") throw new WorkforceError("forbidden", "the owner's role is not changed here");
      if (roleRank(current.role) > roleRank(by.role)) throw new WorkforceError("forbidden", "cannot change someone above you");
      ctx.db.sql.prepare("UPDATE users SET role = ?, name = ?, updated_at = ? WHERE id = ?").run(role, name.slice(0, 120), now, row.user_id);
      audit(ctx, orgId, actor, "user.role", row.user_id, { identity: key, from: current.role, to: role });
      return { ...current, role, name };
    }
    const id = newId("usr");
    ctx.db.sql.prepare("INSERT INTO users (id, org_id, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, orgId, name.slice(0, 120), role, now, now);
    ctx.db.sql.prepare("INSERT INTO user_identities (org_id, identity, user_id, created_at) VALUES (?, ?, ?, ?)").run(orgId, key, id, now);
    audit(ctx, orgId, actor, "user.role", id, { identity: key, to: role });
    return { id, orgId, name, role };
  });
}

export function listMembers(ctx: Ctx, orgId: string): Array<User & { identity: string | null }> {
  return (ctx.db.sql.prepare("SELECT u.id, u.name, u.role, i.identity FROM users u LEFT JOIN user_identities i ON i.user_id = u.id AND i.org_id = u.org_id WHERE u.org_id = ? ORDER BY u.created_at").all(orgId) as Array<{ id: string; name: string; role: UserRole; identity: string | null }>)
    .map((row) => ({ id: row.id, orgId, name: row.name, role: row.role, identity: row.identity }));
}

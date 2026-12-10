// Credential references. WorkforceOS stores where a secret lives (a vault and its key), never the secret. A handle reaches
// the executor only, which asks the vault at the moment it fills a field; it never serializes into a model's context.
import { audit } from "./audit.ts";
import { json, parse } from "./db.ts";
import { newId, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { getEmployee } from "./employees.ts";
import { requireUser } from "./org.ts";
import { domainAllowed, normalizeDomainPattern } from "./scope.ts";

export interface CredentialRef { id: string; name: string; vault: string; vaultKey: string; allowedEmployees: string[]; allowedDomains: string[]; revoked: boolean }

const HANDLE = Symbol("workforce.credential");
export interface CredentialHandle { readonly [HANDLE]: true; readonly ref: CredentialRef; toJSON(): string; toString(): string }

/** Resolves a handle to its secret at fill time. Implemented over a real vault (upstream server/vault, 1Password, Bitwarden). */
export interface VaultResolver { resolve(vault: string, key: string): Promise<string> }

export function addCredentialRef(ctx: Ctx, orgId: string, actor: Actor, input: { name: string; vault: string; vaultKey: string; allowedEmployees: string[]; allowedDomains: string[] }): CredentialRef {
  requireUser(ctx, orgId, actor, "admin");
  if (!/^[a-z0-9_-]{1,32}$/i.test(input.vault) || input.vaultKey.length === 0 || input.vaultKey.length > 256) throw new WorkforceError("invalid", "invalid vault reference");
  for (const employeeId of input.allowedEmployees) getEmployee(ctx, orgId, employeeId);
  const id = newId("cred");
  const now = ctx.clock.now();
  const domains = input.allowedDomains.map(normalizeDomainPattern);
  ctx.db.sql.prepare("INSERT INTO credential_refs (id, org_id, name, vault, vault_key, allowed_employees, allowed_domains, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, orgId, input.name, input.vault, input.vaultKey, json(input.allowedEmployees), json(domains), now, now);
  audit(ctx, orgId, actor, "credential.add", id, { name: input.name, vault: input.vault, allowedDomains: domains });
  return { id, name: input.name, vault: input.vault, vaultKey: input.vaultKey, allowedEmployees: input.allowedEmployees, allowedDomains: domains, revoked: false };
}

export function revokeCredentialRef(ctx: Ctx, orgId: string, actor: Actor, id: string): void {
  requireUser(ctx, orgId, actor, "operator");
  const result = ctx.db.sql.prepare("UPDATE credential_refs SET revoked_at = ?, updated_at = ? WHERE id = ? AND org_id = ?").run(ctx.clock.now(), ctx.clock.now(), id, orgId);
  if (result.changes === 0) throw new WorkforceError("not_found", "credential not found");
  audit(ctx, orgId, actor, "credential.revoke", id);
}

/** A handle for this employee on this site, or a refusal. Every grant and refusal is audited. */
export function credentialFor(ctx: Ctx, orgId: string, employeeId: string, credentialId: string, target: string): CredentialHandle {
  const row = ctx.db.sql.prepare("SELECT * FROM credential_refs WHERE id = ? AND org_id = ?").get(credentialId, orgId) as Record<string, unknown> | undefined;
  const actor: Actor = { kind: "employee", id: employeeId };
  const refuse = (why: string): never => {
    audit(ctx, orgId, actor, "credential.refused", credentialId, { target, why });
    throw new WorkforceError("forbidden", why);
  };
  if (!row) return refuse("credential not found in this organization");
  const ref: CredentialRef = {
    id: String(row.id), name: String(row.name), vault: String(row.vault), vaultKey: String(row.vault_key),
    allowedEmployees: parse<string[]>(row.allowed_employees, []), allowedDomains: parse<string[]>(row.allowed_domains, []), revoked: row.revoked_at !== null,
  };
  if (ref.revoked) refuse("credential was revoked");
  if (!ref.allowedEmployees.includes(employeeId)) refuse("credential is not assigned to this employee");
  if (!domainAllowed(target, ref.allowedDomains)) refuse("credential may not be used on this site");
  audit(ctx, orgId, actor, "credential.use", credentialId, { target });
  const label = `[credential:${ref.name}]`;
  return Object.freeze({ [HANDLE]: true as const, ref, toJSON: () => label, toString: () => label });
}

export const isCredentialHandle = (value: unknown): value is CredentialHandle => typeof value === "object" && value !== null && HANDLE in value;

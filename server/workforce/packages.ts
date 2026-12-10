// Employee and Department packages: declarative manifests (JSON) validated against a schema, checked for integrity and
// for anything executable, and installed without granting anything. Requested permissions become a review list for an
// admin; packaged workflows install as drafts that must be tested and approved again.
import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { audit } from "./audit.ts";
import { newId, sha256, WorkforceError, type Actor, type Ctx } from "./core.ts";
import { json } from "./db.ts";
import { createEmployee } from "./employees.ts";
import { requireUser } from "./org.ts";
import { holdsSecret } from "./secrets.ts";
import type { WorkflowDefinition } from "./workflow/types.ts";
import { validateDefinition } from "./workflow/program.ts";
import { createWorkflow } from "./workflow/registry.ts";
import { remember } from "./memory.ts";

const schemaPath = (name: string) => new URL(`../../shared/workforce/schemas/${name}.schema.json`, import.meta.url);
const ajv = new Ajv({ allErrors: true, strict: false });
const validators = {
  employee: ajv.compile(JSON.parse(readFileSync(schemaPath("employee-package"), "utf8"))),
  department: ajv.compile(JSON.parse(readFileSync(schemaPath("department-package"), "utf8"))),
};

export interface EmployeePackage {
  kind: "employee"; schemaVersion: 1; id: string; version: string; name: string; description?: string; publisher: string; license: string; locale?: string;
  role: { template: "general_assistant" | "receptionist" | "accountant" | "sales" | "blank"; title: string; responsibilities?: string[]; skills?: string[] };
  permissions: { apps?: string[]; domains?: string[]; folders?: string[]; sensitiveActions?: string[] };
  workflows?: WorkflowDefinition[]; knowledge?: Array<{ key: string; content: string }>; evaluations?: Array<{ id: string; workflowId: string; params: Record<string, unknown>; expect: Record<string, unknown> }>;
  integrity: string;
}

export interface DepartmentPackage { kind: "department"; schemaVersion: 1; id: string; version: string; name: string; publisher: string; license: string; employees: Array<{ package: string; version: string; seat: string }>; handoffs?: Array<{ from: string; to: string; when: string }>; sharedKnowledge?: Array<{ key: string; content: string }>; integrity: string }

/** Canonical JSON (sorted keys) of everything except the integrity field. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter((key) => key !== "integrity").sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

export const integrityOf = (manifest: unknown): string => `sha256:${sha256(canonical(manifest))}`;

const EXECUTABLE_KEYS = /^(script|scripts|code|exec|command|shell|eval|hook|hooks|postinstall|preinstall|binary|wasm)$/i;
const EXECUTABLE_TEXT = /<script\b|\beval\s*\(|\bnew\s+Function\s*\(|\brequire\s*\(|\bimport\s*\(|child_process|\bcurl\s+[^|]*\|\s*(?:ba)?sh\b/i;

function findExecutable(value: unknown, path: string, out: string[]): void {
  if (typeof value === "string") { if (EXECUTABLE_TEXT.test(value)) out.push(`${path} looks like executable code`); return; }
  if (Array.isArray(value)) { value.forEach((item, index) => findExecutable(item, `${path}[${index}]`, out)); return; }
  if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
    if (EXECUTABLE_KEYS.test(key)) out.push(`${path}.${key} is not allowed: packages carry no executable code`);
    findExecutable(item, `${path}.${key}`, out);
  }
}

export function validatePackage(manifest: unknown): { ok: true; kind: "employee" | "department" } | { ok: false; errors: string[] } {
  const kind = (manifest as { kind?: unknown } | null)?.kind;
  if (kind !== "employee" && kind !== "department") return { ok: false, errors: ['kind must be "employee" or "department"'] };
  const validate = validators[kind];
  const errors: string[] = [];
  if (!validate(manifest)) errors.push(...(validate.errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`));
  findExecutable(manifest, "$", errors);
  if (holdsSecret(JSON.stringify(manifest))) errors.push("the package contains something that looks like a secret");
  for (const [index, definition] of ((manifest as { workflows?: unknown[] }).workflows ?? []).entries()) {
    const result = validateDefinition(definition as WorkflowDefinition);
    if (!result.ok) errors.push(...result.errors.map((error) => `/workflows/${index} ${error}`));
  }
  const claimed = (manifest as { integrity?: unknown }).integrity;
  if (typeof claimed === "string" && claimed !== integrityOf(manifest)) errors.push("integrity hash does not match the contents");
  return errors.length ? { ok: false, errors } : { ok: true, kind };
}

export interface InstallResult { installationId: string; employeeId: string; workflowIds: string[]; permissionsToReview: EmployeePackage["permissions"] }

export function installEmployeePackage(ctx: Ctx, orgId: string, actor: Actor, manifest: EmployeePackage, employeeName?: string): InstallResult {
  requireUser(ctx, orgId, actor, "admin");
  const check = validatePackage(manifest);
  if (!check.ok) throw new WorkforceError("invalid", check.errors.join("; "));
  if (check.kind !== "employee") throw new WorkforceError("invalid", "this is not an employee package");
  // The employee starts with no scope at all: the requested permissions are a review list, not a grant.
  const employee = createEmployee(ctx, orgId, actor, {
    name: employeeName ?? manifest.name, roleTemplate: manifest.role.template, roleTitle: manifest.role.title,
    ...(manifest.role.responsibilities ? { responsibilities: manifest.role.responsibilities } : {}), ...(manifest.role.skills ? { skills: manifest.role.skills } : {}),
    scope: { allowedApps: [], allowedDomains: [], allowedFolders: [] },
  });
  const workflowIds = (manifest.workflows ?? []).map((definition) => createWorkflow(ctx, orgId, actor, definition, "package", employee.id).id);
  for (const item of manifest.knowledge ?? []) remember(ctx, orgId, actor, { kind: "semantic", scope: "employee", ownerId: employee.id, key: item.key, content: item.content, source: `package:${manifest.id}@${manifest.version}` });
  const installationId = newId("inst");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO installations (id, org_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(installationId, orgId, `${manifest.id}@${manifest.version}`, json({ package: manifest.id, version: manifest.version, integrity: manifest.integrity, publisher: manifest.publisher, license: manifest.license, employeeId: employee.id, workflowIds, permissionsToReview: manifest.permissions }), now, now);
  audit(ctx, orgId, actor, "package.install", installationId, { package: manifest.id, version: manifest.version, integrity: manifest.integrity, employeeId: employee.id });
  return { installationId, employeeId: employee.id, workflowIds, permissionsToReview: manifest.permissions };
}

/** Exports an employee as a package skeleton: role and approved workflows, never memories about customers, credentials or audit. */
export function exportEmployeePackage(base: Omit<EmployeePackage, "integrity">): EmployeePackage {
  const manifest = { ...base, integrity: "" } as EmployeePackage;
  manifest.integrity = integrityOf(manifest);
  return manifest;
}

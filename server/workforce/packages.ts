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
import { roleTemplate } from "../../shared/workforce/templates.ts";
import { holdsSecret } from "./secrets.ts";
import type { AutonomyLevel, SensitiveAction } from "../../shared/workforce/types.ts";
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
  role: { template: "general_assistant" | "receptionist" | "accountant" | "sales" | "blank"; title: string; responsibilities?: string[]; skills?: string[]; autonomy?: AutonomyLevel };
  permissions: { apps?: string[]; domains?: string[]; folders?: string[]; sensitiveActions?: SensitiveAction[] };
  workflows?: WorkflowDefinition[]; knowledge?: Array<{ key: string; content: string }>; evaluations?: Array<{ id: string; workflowId?: string; scenario?: string; params?: Record<string, unknown>; expect: Record<string, unknown>; source?: string }>;
  assets?: Partial<Record<"jd" | "sops" | "policies" | "decisionRules" | "escalationRules" | "kpis" | "docPrompts" | "tools", PackageAsset[]>>;
  provenance?: Provenance[];
  integrity: string;
}

export interface PackageAsset { id: string; title: string; source?: string; needsLegalVerification?: boolean; legalRefs?: string[]; data?: Record<string, unknown> }
export interface Provenance { repo: string; license: string; copyright?: string; commit?: string; paths?: string[] }

export interface DepartmentPackage { kind: "department"; schemaVersion: 1; id: string; version: string; name: string; publisher: string; license: string; employees: Array<{ package: string; version: string; seat: string }>; handoffs?: Array<{ from: string; to: string; when: string }>; sharedKnowledge?: Array<{ key: string; content: string }>; structure?: Array<{ seat: string; title?: string; reportsTo?: string | null }>; provenance?: Provenance[]; integrity: string }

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

const AUTONOMY_RANK: Record<AutonomyLevel, number> = { supervised: 0, approval_for_sensitive: 1, autonomous_in_scope: 2 };

export function installEmployeePackage(ctx: Ctx, orgId: string, actor: Actor, manifest: EmployeePackage, options: string | { name?: string; departmentId?: string } = {}): InstallResult {
  const opts = typeof options === "string" ? { name: options } : options;
  requireUser(ctx, orgId, actor, "admin");
  const check = validatePackage(manifest);
  if (!check.ok) throw new WorkforceError("invalid", check.errors.join("; "));
  if (check.kind !== "employee") throw new WorkforceError("invalid", "this is not an employee package");
  const template = roleTemplate(manifest.role.template);
  // A package may only make the employee more careful: approvals are the union of the template's and the package's,
  // autonomy is the stricter of the two. The employee starts with no scope at all: requested permissions are a review
  // list, not a grant.
  const autonomy = manifest.role.autonomy && AUTONOMY_RANK[manifest.role.autonomy] < AUTONOMY_RANK[template.autonomy] ? manifest.role.autonomy : template.autonomy;
  const employee = createEmployee(ctx, orgId, actor, {
    name: opts.name ?? manifest.name, roleTemplate: manifest.role.template, roleTitle: manifest.role.title,
    ...(manifest.role.responsibilities ? { responsibilities: manifest.role.responsibilities } : {}), ...(manifest.role.skills ? { skills: manifest.role.skills } : {}),
    ...(opts.departmentId ? { departmentId: opts.departmentId } : {}),
    scope: { allowedApps: [], allowedDomains: [], allowedFolders: [] }, autonomy,
    approvalPolicy: { requireApprovalFor: [...new Set([...template.requireApprovalFor, ...(manifest.permissions.sensitiveActions ?? [])])] },
  });
  const source = `package:${manifest.id}@${manifest.version}`;
  const workflowIds = (manifest.workflows ?? []).map((definition) => createWorkflow(ctx, orgId, actor, definition, "package", employee.id).id);
  for (const item of manifest.knowledge ?? []) remember(ctx, orgId, actor, { kind: "semantic", scope: "employee", ownerId: employee.id, key: item.key, content: item.content, source });
  // Procedures, policies and rules become the employee's procedural memory, so recall can bring them into context.
  const procedural: Array<[string, PackageAsset]> = [
    ...(manifest.assets?.sops ?? []).map((a) => ["SOP", a] as [string, PackageAsset]), ...(manifest.assets?.policies ?? []).map((a) => ["Chính sách", a] as [string, PackageAsset]),
    ...(manifest.assets?.decisionRules ?? []).map((a) => ["Quy tắc quyết định", a] as [string, PackageAsset]), ...(manifest.assets?.escalationRules ?? []).map((a) => ["Leo thang", a] as [string, PackageAsset]),
  ];
  for (const [label, asset] of procedural.slice(0, 200)) {
    const note = asset.needsLegalVerification ? ` [CẦN XÁC MINH PHÁP LÝ: ${(asset.legalRefs ?? []).join(", ") || "đối chiếu văn bản hiện hành"}]` : "";
    remember(ctx, orgId, actor, { kind: "procedural", scope: "employee", ownerId: employee.id, key: `${label}: ${asset.title}`.slice(0, 200), content: `${JSON.stringify(asset.data ?? {}).slice(0, 18_000)}${note}`, source: asset.source ? `${source} ← ${asset.source}` : source, confidence: asset.needsLegalVerification ? 0.5 : 0.8 });
  }
  const installationId = newId("inst");
  const now = ctx.clock.now();
  ctx.db.sql.prepare("INSERT INTO installations (id, org_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(installationId, orgId, `${manifest.id}@${manifest.version}`, json({ package: manifest.id, version: manifest.version, integrity: manifest.integrity, publisher: manifest.publisher, license: manifest.license, provenance: manifest.provenance ?? [], employeeId: employee.id, workflowIds, permissionsToReview: manifest.permissions, kpis: manifest.assets?.kpis ?? [], evaluations: manifest.evaluations ?? [] }), now, now);
  audit(ctx, orgId, actor, "package.install", installationId, { package: manifest.id, version: manifest.version, integrity: manifest.integrity, employeeId: employee.id });
  return { installationId, employeeId: employee.id, workflowIds, permissionsToReview: manifest.permissions };
}

export interface DepartmentInstallResult { departmentId: string; seats: Array<{ seat: string; employeeId: string; reportsTo: string | null }>; installs: InstallResult[] }

/** Installs a department from its manifest and a bundle of the employee packages it references (exact id + version). */
export function installDepartmentPackage(ctx: Ctx, orgId: string, actor: Actor, manifest: DepartmentPackage, bundle: readonly EmployeePackage[]): DepartmentInstallResult {
  requireUser(ctx, orgId, actor, "admin");
  const check = validatePackage(manifest);
  if (!check.ok) throw new WorkforceError("invalid", check.errors.join("; "));
  if (check.kind !== "department") throw new WorkforceError("invalid", "this is not a department package");
  const resolved = manifest.employees.map((entry) => {
    const found = bundle.find((item) => item.id === entry.package && item.version === entry.version);
    if (!found) throw new WorkforceError("invalid", `the bundle lacks ${entry.package}@${entry.version}`);
    return { entry, found };
  });
  return ctx.db.tx(() => {
    const departmentId = newId("dept");
    const now = ctx.clock.now();
    ctx.db.sql.prepare("INSERT INTO departments (id, org_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(departmentId, orgId, manifest.name, "{}", now, now);
    const installs = resolved.map(({ entry, found }) => installEmployeePackage(ctx, orgId, actor, found, { name: entry.seat, departmentId }));
    const seats = resolved.map(({ entry }, index) => ({ seat: entry.seat, employeeId: installs[index]!.employeeId, reportsTo: manifest.structure?.find((item) => item.seat === entry.seat)?.reportsTo ?? null }));
    ctx.db.sql.prepare("UPDATE departments SET data = ? WHERE id = ?")
      .run(json({ package: manifest.id, version: manifest.version, integrity: manifest.integrity, seats, handoffs: manifest.handoffs ?? [], provenance: manifest.provenance ?? [] }), departmentId);
    for (const item of manifest.sharedKnowledge ?? []) remember(ctx, orgId, actor, { kind: "organizational", scope: "org", key: item.key, content: item.content, source: `package:${manifest.id}@${manifest.version}` });
    audit(ctx, orgId, actor, "package.install_department", departmentId, { package: manifest.id, version: manifest.version, seats: seats.length });
    return { departmentId, seats, installs };
  });
}

/** Exports an employee as a package skeleton: role and approved workflows, never memories about customers, credentials or audit. */
export function exportEmployeePackage(base: Omit<EmployeePackage, "integrity">): EmployeePackage {
  return sealPackage(base);
}

/** Adds the integrity hash to any manifest. */
export function sealPackage<T extends { integrity: string }>(base: Omit<T, "integrity">): T {
  const manifest = { ...base, integrity: "" } as T;
  manifest.integrity = integrityOf(manifest);
  return manifest;
}

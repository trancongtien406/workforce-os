// Workflow registry: versions, test results, approval, promotion and rollback. A learned workflow reaches production only
// as draft -> tested (a passing sandbox or regression run) -> approved (a person) -> production.
import { audit } from "../audit.ts";
import { json, parse } from "../db.ts";
import { newId, sha256, WorkforceError, type Actor, type Ctx } from "../core.ts";
import { requireUser } from "../org.ts";
import { validateDefinition } from "./program.ts";
import type { WorkflowDefinition } from "./types.ts";

export type VersionStatus = "draft" | "tested" | "approved" | "production" | "retired" | "rejected";
export interface WorkflowVersion { workflowId: string; version: number; status: VersionStatus; definition: WorkflowDefinition; digest: string; testResults: TestResult[]; approvedBy: string | null; source: string; createdAt: number }
export interface TestResult { passed: boolean; at: number; executionId?: string; detail: string }
export interface WorkflowRecord { id: string; name: string; intent: string; ownerEmployeeId: string | null; productionVersion: number | null }

type VRow = Record<string, unknown>;
const version = (row: VRow): WorkflowVersion => ({
  workflowId: String(row.workflow_id), version: Number(row.version), status: row.status as VersionStatus, definition: parse<WorkflowDefinition>(row.definition, {} as WorkflowDefinition),
  digest: String(row.digest), testResults: parse<TestResult[]>(row.test_results, []), approvedBy: (row.approved_by as string | null) ?? null, source: String(row.source), createdAt: Number(row.created_at),
});

export function createWorkflow(ctx: Ctx, orgId: string, actor: Actor, definition: WorkflowDefinition, source: "authored" | "recorded" | "saved_steps" | "package" | "adapted", ownerEmployeeId?: string): WorkflowRecord {
  const valid = validateDefinition(definition);
  if (!valid.ok) throw new WorkforceError("invalid", valid.errors.join("; "));
  const id = newId("wf");
  const now = ctx.clock.now();
  ctx.db.tx(() => {
    ctx.db.sql.prepare("INSERT INTO workflows (id, org_id, name, intent, owner_employee_id, production_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)")
      .run(id, orgId, definition.name, definition.intent, ownerEmployeeId ?? null, now, now);
    insertVersion(ctx, orgId, id, 1, valid.definition, source);
    audit(ctx, orgId, actor, "workflow.create", id, { intent: definition.intent, source });
  });
  return getWorkflow(ctx, orgId, id);
}

function insertVersion(ctx: Ctx, orgId: string, workflowId: string, number: number, definition: WorkflowDefinition, source: string): void {
  const text = json(definition);
  ctx.db.sql.prepare("INSERT INTO workflow_versions (workflow_id, version, org_id, status, definition, digest, source, created_at) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?)")
    .run(workflowId, number, orgId, text, sha256(text), source, ctx.clock.now());
}

export function addVersion(ctx: Ctx, orgId: string, actor: Actor, workflowId: string, definition: WorkflowDefinition, source: string): WorkflowVersion {
  const valid = validateDefinition(definition);
  if (!valid.ok) throw new WorkforceError("invalid", valid.errors.join("; "));
  return ctx.db.tx(() => {
    getWorkflow(ctx, orgId, workflowId);
    const max = ctx.db.sql.prepare("SELECT MAX(version) AS v FROM workflow_versions WHERE workflow_id = ? AND org_id = ?").get(workflowId, orgId) as { v: number };
    insertVersion(ctx, orgId, workflowId, max.v + 1, valid.definition, source);
    audit(ctx, orgId, actor, "workflow.version", workflowId, { version: max.v + 1, source });
    return getVersion(ctx, orgId, workflowId, max.v + 1);
  });
}

export function getWorkflow(ctx: Ctx, orgId: string, id: string): WorkflowRecord {
  const row = ctx.db.sql.prepare("SELECT * FROM workflows WHERE id = ? AND org_id = ?").get(id, orgId) as VRow | undefined;
  if (!row) throw new WorkforceError("not_found", "workflow not found");
  return { id: String(row.id), name: String(row.name), intent: String(row.intent), ownerEmployeeId: (row.owner_employee_id as string | null) ?? null, productionVersion: (row.production_version as number | null) ?? null };
}

export function listWorkflows(ctx: Ctx, orgId: string): WorkflowRecord[] {
  return (ctx.db.sql.prepare("SELECT id FROM workflows WHERE org_id = ? ORDER BY created_at").all(orgId) as Array<{ id: string }>).map((row) => getWorkflow(ctx, orgId, row.id));
}

export function getVersion(ctx: Ctx, orgId: string, workflowId: string, number: number): WorkflowVersion {
  const row = ctx.db.sql.prepare("SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ? AND org_id = ?").get(workflowId, number, orgId) as VRow | undefined;
  if (!row) throw new WorkforceError("not_found", "workflow version not found");
  const found = version(row);
  if (sha256(json(found.definition)) !== found.digest) throw new WorkforceError("conflict", "workflow version failed its integrity check");
  return found;
}

export function recordTest(ctx: Ctx, orgId: string, workflowId: string, number: number, result: Omit<TestResult, "at">): WorkflowVersion {
  return ctx.db.tx(() => {
    const current = getVersion(ctx, orgId, workflowId, number);
    const results = [...current.testResults, { ...result, at: ctx.clock.now() }];
    const status: VersionStatus = current.status === "draft" || current.status === "tested" ? (result.passed ? "tested" : "draft") : current.status;
    ctx.db.sql.prepare("UPDATE workflow_versions SET test_results = ?, status = ? WHERE workflow_id = ? AND version = ? AND org_id = ?").run(json(results), status, workflowId, number, orgId);
    return getVersion(ctx, orgId, workflowId, number);
  });
}

export function approveVersion(ctx: Ctx, orgId: string, actor: Actor, workflowId: string, number: number): WorkflowVersion {
  const user = requireUser(ctx, orgId, actor, "manager");
  return ctx.db.tx(() => {
    const current = getVersion(ctx, orgId, workflowId, number);
    if (current.status !== "tested") throw new WorkforceError("conflict", `only a tested version can be approved (this one is ${current.status})`);
    if (!current.testResults.at(-1)?.passed) throw new WorkforceError("conflict", "the latest test did not pass");
    ctx.db.sql.prepare("UPDATE workflow_versions SET status = 'approved', approved_by = ? WHERE workflow_id = ? AND version = ? AND org_id = ?").run(user.id, workflowId, number, orgId);
    audit(ctx, orgId, actor, "workflow.approve", workflowId, { version: number });
    return getVersion(ctx, orgId, workflowId, number);
  });
}

export function promote(ctx: Ctx, orgId: string, actor: Actor, workflowId: string, number: number): WorkflowRecord {
  requireUser(ctx, orgId, actor, "manager");
  return ctx.db.tx(() => {
    const current = getVersion(ctx, orgId, workflowId, number);
    if (current.status === "production") return getWorkflow(ctx, orgId, workflowId);
    if (current.status !== "approved" && current.status !== "retired") throw new WorkforceError("conflict", `only an approved version goes to production (this one is ${current.status})`);
    if (current.status === "retired" && !current.approvedBy) throw new WorkforceError("conflict", "a version that was never approved cannot be restored");
    ctx.db.sql.prepare("UPDATE workflow_versions SET status = 'retired' WHERE workflow_id = ? AND org_id = ? AND status = 'production'").run(workflowId, orgId);
    ctx.db.sql.prepare("UPDATE workflow_versions SET status = 'production' WHERE workflow_id = ? AND version = ? AND org_id = ?").run(workflowId, number, orgId);
    ctx.db.sql.prepare("UPDATE workflows SET production_version = ?, updated_at = ? WHERE id = ? AND org_id = ?").run(number, ctx.clock.now(), workflowId, orgId);
    audit(ctx, orgId, actor, "workflow.promote", workflowId, { version: number });
    return getWorkflow(ctx, orgId, workflowId);
  });
}

/** Rollback: puts a previously approved version back in production. */
export const rollback = (ctx: Ctx, orgId: string, actor: Actor, workflowId: string, toVersion: number): WorkflowRecord => promote(ctx, orgId, actor, workflowId, toVersion);

export interface WorkflowStats { runs: number; succeeded: number; successRate: number }
export function workflowStats(ctx: Ctx, orgId: string, workflowId: string, number?: number): WorkflowStats {
  const rows = ctx.db.sql.prepare(`SELECT status FROM workflow_executions WHERE org_id = ? AND workflow_id = ? ${number === undefined ? "" : "AND version = ?"} AND status IN ('completed','failed')`)
    .all(...(number === undefined ? [orgId, workflowId] : [orgId, workflowId, number])) as Array<{ status: string }>;
  const succeeded = rows.filter((row) => row.status === "completed").length;
  return { runs: rows.length, succeeded, successRate: rows.length ? succeeded / rows.length : 0 };
}

export function productionFor(ctx: Ctx, orgId: string, intent: string): WorkflowVersion | null {
  const row = ctx.db.sql.prepare("SELECT id, production_version FROM workflows WHERE org_id = ? AND intent = ? AND production_version IS NOT NULL ORDER BY updated_at DESC LIMIT 1").get(orgId, intent) as { id: string; production_version: number } | undefined;
  return row ? getVersion(ctx, orgId, row.id, row.production_version) : null;
}

export const newExecutionId = (): string => newId("wfx");

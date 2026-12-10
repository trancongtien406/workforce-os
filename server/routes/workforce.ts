// WorkforceOS HTTP API under /api/workforce. Unlisted in request-auth.ts, so the app requires its "admin" scope before a
// request gets here. Each request then acts as a specific WorkforceOS user (identity.ts): the person at this computer is
// the owner; a signed-in session maps to the user linked to its email, whose WorkforceOS role (viewer..owner) the
// engines enforce.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CreateEmployeeInput, EmployeeState, TaskState } from "../../shared/workforce/types.ts";
import { EMPLOYEE_STATES, TASK_STATES } from "../../shared/workforce/types.ts";
import { decideApproval, expireApprovals, listApprovals } from "../workforce/approvals.ts";
import { auditTrail, verifyAuditChain } from "../workforce/audit.ts";
import { createLog, SYSTEM_CLOCK, WorkforceError, type Actor, type Ctx } from "../workforce/core.ts";
import { openWorkforceDb } from "../workforce/db.ts";
import { createEmployee, deleteEmployee, getEmployee, listEmployees, setEmployeeState } from "../workforce/employees.ts";
import { computeMetrics } from "../workforce/metrics.ts";
import { createOrganization, getOrganization, listOrganizations, setKillSwitch } from "../workforce/org.ts";
import { createTask, getTask, listTasks, sweepTimeouts, taskEvents, transitionTask } from "../workforce/tasks.ts";
import { listWorkflows, workflowStats } from "../workforce/workflow/registry.ts";
import { identityKey, listMembers, resolveActor, setMemberRole, type AppIdentity } from "../workforce/identity.ts";
import { getUser, USER_ROLES, type UserRole } from "../workforce/org.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./pass.ts";
import { CommsHost, handleComms, syncApprovalDrafts } from "./workforce-comms.ts";

export const WORKFORCE_PREFIX = "/api/workforce";

export interface WorkforceRouteDeps { dataDir: string; ctx?: Ctx; orgName?: string }

export interface WorkforceHost { routes: RouteHandler; ctx(): Ctx; orgId(): string; actor(): Actor; comms: CommsHost }

const STATUS: Record<WorkforceError["code"], number> = { not_found: 404, forbidden: 403, invalid: 400, conflict: 409, killed: 423 };

export function createWorkforceRoutes(deps: WorkforceRouteDeps): WorkforceHost {
  let ctx: Ctx | undefined = deps.ctx;
  let orgId = "";
  let ownerId = "";
  const comms = new CommsHost();
  const boot = (): void => {
    if (orgId) return;
    if (!ctx) {
      const dir = join(deps.dataDir, "workforce");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      ctx = { db: openWorkforceDb(join(dir, "workforce.db")), clock: SYSTEM_CLOCK, log: createLog() };
    }
    const [existing] = listOrganizations(ctx);
    if (existing) {
      orgId = existing.id;
      const row = ctx.db.sql.prepare("SELECT id FROM users WHERE org_id = ? AND role = 'owner' ORDER BY created_at LIMIT 1").get(orgId) as { id: string } | undefined;
      if (!row) throw new WorkforceError("invalid", "the organization has no owner");
      ownerId = row.id;
    } else {
      const created = createOrganization(ctx, deps.orgName ?? "Tổ chức của tôi", { name: "Chủ sở hữu" });
      orgId = created.org.id;
      ownerId = created.owner.id;
    }
  };
  const actor = (): Actor => ({ kind: "user", id: ownerId });
  const identityOf = (auth: RequestAuth): AppIdentity => auth.kind === "loopback"
    ? { kind: "local" }
    : { kind: "session", key: auth.session.email ?? auth.session.id, name: auth.session.email ?? "Người dùng", appAdmin: auth.scopes.includes("admin") };

  const handle = async ({ req, res, path, method, url, json, readBody, auth }: RouteContext): Promise<void> => {
    boot();
    const c = ctx!;
    const identity = identityOf(auth);
    const me = resolveActor(c, orgId, ownerId, identity);
    const actor = (): Actor => me;
    const parts = path.slice(WORKFORCE_PREFIX.length).split("/").filter(Boolean).map(decodeURIComponent);
    const body = async () => (method === "GET" || method === "DELETE" ? {} : ((await readBody(req, 256_000)) ?? {})) as Record<string, unknown>;
    const [head, id, sub] = parts;

    if (!head && method === "GET") {
      expireApprovals(c, orgId);
      sweepTimeouts(c, orgId);
      return json(res, 200, { org: getOrganization(c, orgId), employees: listEmployees(c, orgId), tasks: listTasks(c, orgId, { limit: 200 }), approvals: listApprovals(c, orgId, "pending"), metrics: computeMetrics(c, orgId) });
    }
    if (head === "employees") {
      if (!id && method === "GET") return json(res, 200, { employees: listEmployees(c, orgId) });
      if (!id && method === "POST") return json(res, 201, { employee: createEmployee(c, orgId, actor(), (await body()) as unknown as CreateEmployeeInput) });
      if (id && !sub && method === "GET") return json(res, 200, { employee: getEmployee(c, orgId, id), tasks: listTasks(c, orgId, { employeeId: id, limit: 100 }) });
      if (id && !sub && method === "DELETE") { deleteEmployee(c, orgId, actor(), id); return json(res, 200, { ok: true }); }
      if (id && sub === "state" && method === "POST") {
        const input = await body();
        if (!EMPLOYEE_STATES.includes(input.state as EmployeeState)) throw new WorkforceError("invalid", "unknown employee state");
        return json(res, 200, { employee: setEmployeeState(c, orgId, id, input.state as EmployeeState, actor(), typeof input.reason === "string" ? input.reason : null) });
      }
    }
    if (head === "tasks") {
      if (!id && method === "GET") {
        const states = url.searchParams.get("state")?.split(",").filter((s): s is TaskState => TASK_STATES.includes(s as TaskState));
        const employeeId = url.searchParams.get("employee") ?? undefined;
        return json(res, 200, { tasks: listTasks(c, orgId, { ...(states?.length ? { states } : {}), ...(employeeId ? { employeeId } : {}), limit: 500 }) });
      }
      if (!id && method === "POST") {
        const { task, duplicate } = createTask(c, orgId, actor(), (await body()) as never);
        return json(res, duplicate ? 200 : 201, { task, duplicate });
      }
      if (id && !sub && method === "GET") return json(res, 200, { task: getTask(c, orgId, id), events: taskEvents(c, orgId, id) });
      if (id && sub === "transition" && method === "POST") {
        const input = await body();
        if (!TASK_STATES.includes(input.to as TaskState)) throw new WorkforceError("invalid", "unknown task state");
        if (typeof input.expectedVersion === "number" && getTask(c, orgId, id).version !== input.expectedVersion) throw new WorkforceError("conflict", "the task changed since you loaded it; reload and try again");
        return json(res, 200, { task: transitionTask(c, orgId, id, input.to as TaskState, actor(), typeof input.reason === "string" ? input.reason.slice(0, 500) : "by the manager") });
      }
    }
    if (head === "approvals") {
      if (!id && method === "GET") return json(res, 200, { approvals: listApprovals(c, orgId) });
      if (id && sub === "decide" && method === "POST") {
        const input = await body();
        if (typeof input.approve !== "boolean") throw new WorkforceError("invalid", "approve must be true or false");
        const approval = decideApproval(c, orgId, id, actor(), input.approve, typeof input.reason === "string" ? input.reason : "");
        syncApprovalDrafts(c, orgId, id);
        return json(res, 200, { approval });
      }
    }
    if (head === "comms" && await handleComms(comms, c, orgId, actor(), parts, method, body, json, res)) return;
    if (head === "me" && method === "GET") return json(res, 200, { user: getUser(c, orgId, me.id), identity: identityKey(identity) });
    if (head === "members") {
      if (method === "GET") return json(res, 200, { members: listMembers(c, orgId) });
      if (method === "POST") {
        const input = await body();
        if (!USER_ROLES.includes(input.role as UserRole)) throw new WorkforceError("invalid", "unknown role");
        return json(res, 200, { user: setMemberRole(c, orgId, me, String(input.identity ?? ""), String(input.name ?? input.identity ?? ""), input.role as UserRole) });
      }
    }
    if (head === "workflows" && method === "GET") return json(res, 200, { workflows: listWorkflows(c, orgId).map((wf) => ({ ...wf, stats: workflowStats(c, orgId, wf.id) })) });
    if (head === "metrics" && method === "GET") return json(res, 200, { metrics: computeMetrics(c, orgId) });
    if (head === "kill-switch" && method === "POST") {
      const input = await body();
      setKillSwitch(c, orgId, actor(), input.on === true);
      return json(res, 200, { org: getOrganization(c, orgId) });
    }
    if (head === "audit" && method === "GET") return json(res, 200, { verify: verifyAuditChain(c, orgId), events: auditTrail(c, orgId, 200) });
    throw new WorkforceError("not_found", "no such WorkforceOS endpoint");
  };

  const routes: RouteHandler = async (route) => {
    if (route.path !== WORKFORCE_PREFIX && !route.path.startsWith(`${WORKFORCE_PREFIX}/`)) return PASS;
    try {
      await handle(route);
    } catch (error) {
      if (error instanceof WorkforceError) return route.json(route.res, STATUS[error.code], { error: error.message, code: error.code });
      ctx?.log.write({ at: Date.now(), level: "error", event: "workforce.route_failed", path: route.path, error: (error as Error).message });
      return route.json(route.res, 500, { error: "WorkforceOS could not do that." });
    }
  };
  return { routes, ctx: () => { boot(); return ctx!; }, orgId: () => { boot(); return orgId; }, actor: () => { boot(); return actor(); }, comms };
}

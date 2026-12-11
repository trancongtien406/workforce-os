// WorkforceOS HTTP API under /api/workforce. Unlisted in request-auth.ts, so the app requires its "admin" scope before a
// request gets here. Each request then acts as a specific WorkforceOS user (identity.ts): the person at this computer is
// the owner; a signed-in session maps to the user linked to its email, whose WorkforceOS role (viewer..owner) the
// engines enforce.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CreateEmployeeInput, EmployeeState, TaskState } from "../../shared/workforce/types.ts";
import { EMPLOYEE_STATES, TASK_STATES } from "../../shared/workforce/types.ts";
import { decideApproval, getApproval, expireApprovals, listApprovals, requestApproval } from "../workforce/approvals.ts";
import { auditTrail, verifyAuditChain } from "../workforce/audit.ts";
import { createLog, SYSTEM_CLOCK, WorkforceError, type Actor, type Ctx } from "../workforce/core.ts";
import { openWorkforceDb } from "../workforce/db.ts";
import { createEmployee, deleteEmployee, getEmployee, listEmployees, setEmployeeState } from "../workforce/employees.ts";
import { computeMetrics } from "../workforce/metrics.ts";
import { createOrganization, getOrganization, listOrganizations, requireRoleIfPerson, setKillSwitch } from "../workforce/org.ts";
import { addEvidence, createTask, getTask, listTasks, sweepTimeouts, taskEvents, transitionTask } from "../workforce/tasks.ts";
import { listWorkflows, workflowStats } from "../workforce/workflow/registry.ts";
import { identityKey, listMembers, resolveActor, setMemberRole, type AppIdentity } from "../workforce/identity.ts";
import { getUser, USER_ROLES, type UserRole } from "../workforce/org.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./pass.ts";
import { CommsHost, handleComms, syncApprovalDrafts } from "./workforce-comms.ts";
import { ChatBridge, type BridgeStore } from "../workforce/chat-bridge.ts";
import { chooseEngine, engineViews, type DetectedEngine } from "../workforce/engines.ts";
import { learnFromCorrection, workflowSuggestions } from "../workforce/learning.ts";
import type { EngineLimit } from "../../shared/limit-reset.ts";
import { getAutonomy, setAutonomy } from "../workforce/autonomy.ts";
import { answerMcp, employeeForToken, WORKFORCE_MCP_PATH, type ComputerLease, type McpServerHost, type ToolDeps } from "../workforce/agent-tools.ts";
import { checkEmployeeInput } from "../workforce/employees.ts";
import { bearerToken } from "../request-auth.ts";
import { getDraft, listDrafts as listCommDrafts } from "../workforce/messaging/store.ts";
import { dispatchDraft } from "../workforce/messaging/hub.ts";
import { createZaloCallRoute, ZALO_CALL_PREFIX } from "./zalo-call.ts";
import { startZaloCallSupervisor } from "./zalo-call-supervisor.ts";

export const WORKFORCE_PREFIX = "/api/workforce";

export interface WorkforceRouteDeps {
  dataDir: string; ctx?: Ctx; orgName?: string;
  /** Upstream's store. With it, every employee is an upstream bot you chat with, and the engines report into that chat. */
  store?: BridgeStore;
  /** Upstream's stored MCP servers: with them, each employee's bot gets its WorkforceOS tools (agent-tools.ts). */
  mcp?: McpServerHost;
  /** Upstream's own send into a bot's thread, as the person who answered a card: how a decided approval gets the employee's next turn. */
  resume?: (botId: string, threadId: string, text: string, auth: RequestAuth) => void;
  /** Opens the computer an employee's bot may drive now (upstream's gated "this computer"), for run_workflow; null when none is. */
  computer?: (botId: string, threadId: string) => Promise<ComputerLease | null>;
  /** The AI engines upstream detected (provider registry) and its plan-usage limits, for L3/L4 routing (engines.ts). */
  engines?: () => { engines: DetectedEngine[]; limits: EngineLimit[] };
}

export interface WorkforceHost { routes: RouteHandler; resolveCard(threadId: string, requestId: string, behavior: string, message: unknown, auth?: RequestAuth): { status: number; body: unknown } | null;
  /** New bot's WorkforceOS fields (bots-create.ts deps.workforce). */
  newBot: { check(raw: unknown): { ok: true; input: unknown } | { ok: false; error: string }; adopt(bot: { id: string; name: string }, input: unknown, auth: RequestAuth): { employeeId: string } }; bridge(): ChatBridge | null; ctx(): Ctx; orgId(): string; actor(): Actor; comms: CommsHost }

const STATUS: Record<WorkforceError["code"], number> = { not_found: 404, forbidden: 403, invalid: 400, conflict: 409, killed: 423 };

export function createWorkforceRoutes(deps: WorkforceRouteDeps): WorkforceHost {
  let ctx: Ctx | undefined = deps.ctx;
  let orgId = "";
  let ownerId = "";
  const comms = new CommsHost();
  let bridge: ChatBridge | null = null;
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
    if (deps.store && !bridge) {
      bridge = new ChatBridge(ctx, orgId, deps.store, deps.mcp);
      // A message draft waits on an approval like any other: deciding it from the chat card releases the send.
      bridge.onApprovalDecided = (approvalId, approved) => {
        syncApprovalDrafts(ctx!, orgId, approvalId);
        if (!approved) {
          // Learning engine: a decline with a reason becomes the employee's lesson (learning.ts).
          const decided = getApproval(ctx!, orgId, approvalId);
          if (decided.employeeId) try { learnFromCorrection(ctx!, orgId, { kind: "user", id: decided.decidedBy ?? ownerId }, { employeeId: decided.employeeId, approvalId, action: decided.action, status: decided.status, note: decided.reason, summary: decided.summary }); } catch (error) { ctx!.log.write({ at: ctx!.clock.now(), level: "warn", event: "workforce.learn_failed", error: (error as Error).message }); }
          return;
        }
        for (const draft of listCommDrafts(ctx!, orgId)) {
          if (draft.approvalId !== approvalId || getDraft(ctx!, orgId, draft.id).status !== "approved") continue;
          const connectionId = (ctx!.db.sql.prepare("SELECT connection_id FROM comm_conversations WHERE id = ? AND org_id = ?").get(draft.conversationId, orgId) as { connection_id: string } | undefined)?.connection_id;
          if (!connectionId) continue;
          void dispatchDraft(ctx!, orgId, { kind: "user", id: ownerId }, draft.id, comms.adapterFor(ctx!, orgId, connectionId)).catch((error: Error) => ctx!.log.write({ at: ctx!.clock.now(), level: "warn", event: "comms.dispatch_failed", error: error.message }));
        }
      };
      bridge.attach();
      for (const employee of listEmployees(ctx, orgId)) bridge.attachBot(employee);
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
    if (head === "learning" && !id && method === "GET") return json(res, 200, { suggestions: workflowSuggestions(c, orgId) });
    if (head === "engines" && !id && method === "GET") {
      // L3/L4 routing: every detected engine with its usage (tokens "unknown" unless reported), and per employee the
      // engine each LLM level would take now.
      const read = deps.engines?.() ?? { engines: [], limits: [] };
      const views = engineViews(read.engines, read.limits);
      const routing = listEmployees(c, orgId).map((employee) => {
        const link = bridge?.linkFor(employee.id);
        const own = link ? deps.store?.bot(link.botId)?.modelSelection : undefined;
        const mine = own?.instanceId && own.model ? { instanceId: own.instanceId, model: own.model } : undefined;
        return { employeeId: employee.id, L3: chooseEngine("L3", views, mine), L4: chooseEngine("L4", views, mine) };
      });
      return json(res, 200, { engines: views, routing });
    }
    if (head === "employees") {
      if (!id && method === "GET") return json(res, 200, { employees: listEmployees(c, orgId) });
      if (!id && method === "POST") {
        const input = (await body()) as unknown as CreateEmployeeInput;
        if (!bridge) return json(res, 201, { employee: createEmployee(c, orgId, actor(), input) });
        const made = bridge.createEmployeeWithBot(actor(), input);
        return json(res, 201, { employee: made.employee, bot: { id: made.link.botId, threadId: made.link.threadId } });
      }
      if (id && !sub && method === "GET") return json(res, 200, { employee: getEmployee(c, orgId, id), tasks: listTasks(c, orgId, { employeeId: id, limit: 100 }) });
      if (id && !sub && method === "DELETE") { deleteEmployee(c, orgId, actor(), id); return json(res, 200, { ok: true }); }
      // Auto mode (autonomy.ts): GET the setting; PUT { mode: "approval" | "auto", allow: [{ action, app? }], maxPerHour }.
      // Turning it on answers the pending requests it covers, as the policy, and resumes those tasks.
      if (id && sub === "autonomy" && method === "GET") return json(res, 200, { autonomy: getAutonomy(c, orgId, id) });
      if (id && sub === "autonomy" && (method === "PUT" || method === "POST")) {
        const input = await body();
        const autonomy = setAutonomy(c, orgId, me, id, { mode: input.mode, allow: input.allow, maxPerHour: input.maxPerHour });
        const resume = deps.resume ? (botId: string, thread: string, text: string) => deps.resume!(botId, thread, text, auth) : undefined;
        const applied = autonomy.mode === "auto" && bridge ? bridge.applyAutonomy(id, resume) : [];
        return json(res, 200, { autonomy, applied });
      }
      if (id && sub === "state" && method === "POST") {
        const input = await body();
        if (!EMPLOYEE_STATES.includes(input.state as EmployeeState)) throw new WorkforceError("invalid", "unknown employee state");
        return json(res, 200, { employee: setEmployeeState(c, orgId, id, input.state as EmployeeState, actor(), typeof input.reason === "string" ? input.reason : null) });
      }
    }
    // The bot settings panel (WorkforceAutonomyCard) reaches an employee's auto mode by its bot: GET / PUT
    // /api/workforce/bots/:botId/autonomy. A bot that is not an employee answers 404 and the card stays hidden.
    if (head === "bots" && id && sub === "autonomy") {
      const row = c.db.sql.prepare("SELECT employee_id FROM employee_bots WHERE org_id = ? AND bot_id = ?").get(orgId, id) as { employee_id: string } | undefined;
      if (!row) throw new WorkforceError("not_found", "that bot is not an AI employee");
      if (method === "GET") return json(res, 200, { employeeId: row.employee_id, autonomy: getAutonomy(c, orgId, row.employee_id) });
      if (method === "PUT" || method === "POST") {
        const input = await body();
        const autonomy = setAutonomy(c, orgId, me, row.employee_id, { mode: input.mode, allow: input.allow, maxPerHour: input.maxPerHour });
        const resume = deps.resume ? (botId: string, thread: string, text: string) => deps.resume!(botId, thread, text, auth) : undefined;
        const applied = autonomy.mode === "auto" && bridge ? bridge.applyAutonomy(row.employee_id, resume) : [];
        return json(res, 200, { employeeId: row.employee_id, autonomy, applied });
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
      if (id && sub === "evidence" && method === "POST") {
        requireRoleIfPerson(c, orgId, actor(), "operator");
        const input = await body();
        const kinds = ["app_state", "output", "screenshot", "verification", "human_confirmation", "workflow_execution"] as const;
        if (!kinds.includes(input.kind as never) || typeof input.summary !== "string" || !input.summary.trim()) throw new WorkforceError("invalid", "evidence needs a kind and a summary");
        return json(res, 201, { task: addEvidence(c, orgId, id, { kind: input.kind as (typeof kinds)[number], summary: input.summary.slice(0, 500), ...(input.data === undefined ? {} : { data: input.data }) }) });
      }
      if (id && sub === "transition" && method === "POST") {
        const input = await body();
        if (!TASK_STATES.includes(input.to as TaskState)) throw new WorkforceError("invalid", "unknown task state");
        if (typeof input.expectedVersion === "number" && getTask(c, orgId, id).version !== input.expectedVersion) throw new WorkforceError("conflict", "the task changed since you loaded it; reload and try again");
        return json(res, 200, { task: transitionTask(c, orgId, id, input.to as TaskState, actor(), typeof input.reason === "string" ? input.reason.slice(0, 500) : "by the manager") });
      }
    }
    if (head === "approvals") {
      if (!id && method === "GET") return json(res, 200, { approvals: listApprovals(c, orgId) });
      if (!id && method === "POST") {
        // A person asks for sign-off on a task's next step (an AI employee's own requests go through the Decision Engine).
        const input = await body();
        const taskId = typeof input.taskId === "string" ? getTask(c, orgId, input.taskId).id : undefined;
        const approval = requestApproval(c, orgId, { ...(taskId ? { taskId } : {}), ...(typeof input.employeeId === "string" ? { employeeId: input.employeeId } : {}), action: String(input.action ?? "approval").slice(0, 80), summary: String(input.summary ?? "").slice(0, 2000), requiredRole: USER_ROLES.includes(input.requiredRole as UserRole) ? input.requiredRole as UserRole : "manager" }, actor());
        return json(res, 201, { approval });
      }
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

  const toolDeps: ToolDeps = { onAutoApproved: (approval) => bridge?.noteAutoApproved(approval), computer: async (employeeId) => {
    const link = bridge?.linkFor(employeeId);
    return link && deps.computer ? await deps.computer(link.botId, link.threadId) : null;
  } };
  /** The employee agents' MCP endpoint (agent-tools.ts). Its bearer is the employee's own token, checked here. */
  const mcpRoute: RouteHandler = async ({ req, res, method, json, readBody }) => {
    if (method !== "POST") { res.writeHead(405, { allow: "POST" }); res.end(); return; }
    boot();
    const who = employeeForToken(ctx!, bearerToken(req.headers.authorization));
    if (!who || who.orgId !== orgId) return json(res, 401, { error: "not a WorkforceOS employee token" });
    const raw = await readBody(req, 256_000);
    const frames = Array.isArray(raw) ? raw : [raw];
    const answers = (await Promise.all(frames.map((frame) => answerMcp(ctx!, who, frame as never, toolDeps)))).filter((answer) => answer !== undefined);
    if (!answers.length) { res.writeHead(202); res.end(); return; }
    return json(res, 200, Array.isArray(raw) ? answers : answers[0]);
  };

  // The app itself runs the Zalo call watch job (so macOS permissions are the app's); no-op unless voice/zalo-call is installed on macOS.
  const zaloSupervisor = startZaloCallSupervisor();
  const zaloCall = createZaloCallRoute(undefined, () => zaloSupervisor);
  const routes: RouteHandler = async (route) => {
    if (route.path !== WORKFORCE_MCP_PATH && route.path !== WORKFORCE_PREFIX && !route.path.startsWith(`${WORKFORCE_PREFIX}/`)) return PASS;
    try {
      if (route.path === WORKFORCE_MCP_PATH) return await mcpRoute(route);
      if (route.path === ZALO_CALL_PREFIX || route.path.startsWith(`${ZALO_CALL_PREFIX}/`)) return await zaloCall(route); // Zalo call test section
      await handle(route);
    } catch (error) {
      if (error instanceof WorkforceError) return route.json(route.res, STATUS[error.code], { error: error.message, code: error.code });
      ctx?.log.write({ at: Date.now(), level: "error", event: "workforce.route_failed", path: route.path, error: (error as Error).message });
      return route.json(route.res, 500, { error: "WorkforceOS could not do that." });
    }
  };
  /** A card answer acts as the person who answered, with their WorkforceOS role (identity.ts), never as the owner by default. */
  const resolveCard: WorkforceHost["resolveCard"] = (threadId, requestId, behavior, message, auth) => {
    boot();
    if (!bridge || !requestId.startsWith("wf-apr-")) return null;
    if (!auth) return { status: 403, body: { error: "Không xác định được người trả lời." } };
    try {
      const resume = deps.resume ? (botId: string, thread: string, text: string) => deps.resume!(botId, thread, text, auth) : undefined;
      return bridge.resolveCard(threadId, requestId, behavior, message, resolveActor(ctx!, orgId, ownerId, identityOf(auth)), resume);
    } catch (error) {
      if (error instanceof WorkforceError) return { status: STATUS[error.code], body: { error: error.message, code: error.code } };
      throw error;
    }
  };
  const newBot: WorkforceHost["newBot"] = {
    check: (raw) => checkEmployeeInput({ name: "x", ...(raw && typeof raw === "object" ? raw : {}) }),
    adopt: (bot, input, auth) => {
      boot();
      if (!bridge) throw new WorkforceError("invalid", "WorkforceOS chat is not available");
      return { employeeId: bridge.adoptBot(resolveActor(ctx!, orgId, ownerId, identityOf(auth)), bot.id, { ...(input as CreateEmployeeInput), name: bot.name }).employee.id };
    },
  };
  return { routes, resolveCard, newBot, bridge: () => { boot(); return bridge; }, ctx: () => { boot(); return ctx!; }, orgId: () => { boot(); return orgId; }, actor: () => { boot(); return actor(); }, comms };
}

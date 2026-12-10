// WorkforceOS tools for an employee's own upstream agent. The agent decides from the conversation what is work; these tools
// let it record that through the engines, and the engines (not the model) enforce what it may do:
//   - it acts as {kind:"employee"}, only on tasks assigned to itself, never on another employee's;
//   - it can ask for an approval but never decide one (decideApproval needs a person), and the role an approval needs is
//     set here from the action, not by the model;
//   - it cannot change its scope, permissions, autonomy or policies (no tool does), and it writes memory only to its own
//     employee scope;
//   - it runs only a workflow version that people promoted to production, through the executor and its policy checks.
// The tools are served as an MCP server over upstream's own mechanism for bot tools: a stored URL MCP server that belongs to
// the employee's bot (mcp-registry `bot`), at /api/internal/workforce-mcp, whose bearer the handler checks (request-auth
// lets /api/internal/* through for exactly that). One token per employee, kept only as its hash here.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ApprovalView, EmployeeView, SensitiveAction, TaskState } from "../../shared/workforce/types.ts";
import type { UserRole } from "./org.ts";
import { getApproval, requestApproval } from "./approvals.ts";
import { approveByPolicy, autoDecision } from "./autonomy.ts";
import { WorkforceError, type Actor, type Ctx } from "./core.ts";
import { getEmployee } from "./employees.ts";
import { evaluate } from "./governance.ts";
import { MEMORY_KINDS, recall, remember, type MemoryKind } from "./memory.ts";
import { checkpointOf, memoryLabel, writeCheckpoint } from "./owner-memory.ts";
import { addEvidence, createTask, getTask, listTasks, transitionTask, type Evidence } from "./tasks.ts";
import type { ComputerCaller } from "../saved-steps/resolve.ts";
import { ComputerSessionManager } from "./sessions.ts";
import { CuaComputerDriver } from "./workflow/driver.ts";
import { WorkflowExecutor } from "./workflow/executor.ts";
import { getWorkflow, listWorkflows } from "./workflow/registry.ts";

export const WORKFORCE_MCP_PATH = "/api/internal/workforce-mcp";
export const WORKFORCE_MCP_PREFIX = "workforceos-";
const PROTOCOL_VERSION = "2025-06-18";

// ---- tokens: one per employee; only its hash is stored here
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function mintEmployeeToken(ctx: Ctx, orgId: string, employeeId: string, serverName: string): string {
  const token = `wfo_emp_${randomBytes(24).toString("base64url")}`;
  ctx.db.sql.prepare(`INSERT INTO employee_tool_tokens (org_id, employee_id, token_hash, server_name, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (org_id, employee_id) DO UPDATE SET token_hash = excluded.token_hash, server_name = excluded.server_name, created_at = excluded.created_at`)
    .run(orgId, employeeId, hash(token), serverName, ctx.clock.now());
  return token;
}

export function employeeForToken(ctx: Ctx, token: string | undefined): { orgId: string; employeeId: string } | null {
  if (!token || !token.startsWith("wfo_emp_")) return null;
  const wanted = hash(token);
  const row = ctx.db.sql.prepare("SELECT org_id, employee_id, token_hash FROM employee_tool_tokens WHERE token_hash = ?").get(wanted) as { org_id: string; employee_id: string; token_hash: string } | undefined;
  if (!row || !timingSafeEqual(Buffer.from(row.token_hash), Buffer.from(wanted))) return null;
  return { orgId: row.org_id, employeeId: row.employee_id };
}

export function hasToolServer(ctx: Ctx, orgId: string, employeeId: string): string | null {
  const row = ctx.db.sql.prepare("SELECT server_name FROM employee_tool_tokens WHERE org_id = ? AND employee_id = ?").get(orgId, employeeId) as { server_name: string } | undefined;
  return row?.server_name ?? null;
}

/** Upstream's stored MCP servers (cfg.mcpServers and its persist), as index.ts hands them over. */
export interface McpServerHost {
  servers(): Readonly<Record<string, unknown>>;
  persist(next: Record<string, unknown>): void;
  /** This server's own address, e.g. http://127.0.0.1:8799. */
  baseUrl(): string;
  /** Upstream's managed-policy check for a stored MCP server (index.ts mcpPolicyRefusal): a refusal mounts nothing. */
  refusal?(name: string, server: object): string | undefined;
}

/** The stored server entry for an employee's bot: a URL server only that bot reaches. */
export function employeeServerEntry(baseUrl: string, botId: string, token: string): Record<string, unknown> {
  return { type: "http", url: `${baseUrl}${WORKFORCE_MCP_PATH}`, headers: { Authorization: `Bearer ${token}` }, enabled: true, bot: botId };
}

/** Upstream server names are /^[a-z][a-z0-9_-]{0,31}$/: a short stable digest of the bot id. */
export const employeeServerName = (botId: string): string => `${WORKFORCE_MCP_PREFIX}${hash(`bot:${botId}`).slice(0, 16)}`;

/** Gives the employee's bot its WorkforceOS tools (idempotent: an employee that has its server keeps it). A bot with an
 * explicit MCP server selection gets this server added to it; one the managed policy refuses is not mounted (null). */
export function mountEmployeeTools(ctx: Ctx, orgId: string, employeeId: string, bot: { id: string; mcpServers?: string[] | null }, host: McpServerHost,
  patchBot?: (botId: string, patch: { mcpServers: string[] }) => unknown): string | null {
  const name = employeeServerName(bot.id);
  const select = () => { if (Array.isArray(bot.mcpServers) && !bot.mcpServers.includes(name)) patchBot?.(bot.id, { mcpServers: [...bot.mcpServers, name] }); };
  if (hasToolServer(ctx, orgId, employeeId) === name && host.servers()[name]) { select(); return name; }
  const probe = employeeServerEntry(host.baseUrl(), bot.id, "wfo_emp_policy_check");
  const refused = host.refusal?.(name, probe);
  if (refused) {
    ctx.log.write({ at: ctx.clock.now(), level: "warn", event: "workforce.tools_refused_by_policy", employeeId, reason: refused });
    return null;
  }
  const token = mintEmployeeToken(ctx, orgId, employeeId, name);
  host.persist({ ...host.servers(), [name]: employeeServerEntry(host.baseUrl(), bot.id, token) });
  select();
  return name;
}

/** Takes the tools away again (the bot was deleted): the stored server and its token go. */
export function unmountEmployeeTools(ctx: Ctx, orgId: string, employeeId: string, host: McpServerHost): void {
  const name = hasToolServer(ctx, orgId, employeeId);
  ctx.db.sql.prepare("DELETE FROM employee_tool_tokens WHERE org_id = ? AND employee_id = ?").run(orgId, employeeId);
  if (name && Object.hasOwn(host.servers(), name)) {
    const { [name]: _gone, ...rest } = host.servers();
    host.persist(rest);
  }
}

// ---- the tools
const AGENT_STATES = ["QUEUED", "PLANNING", "RUNNING", "WAITING_INPUT", "WAITING_EXTERNAL", "PAUSED", "BLOCKED"] as const satisfies readonly TaskState[];
const EVIDENCE_KINDS = ["app_state", "output", "screenshot", "verification", "workflow_execution"] as const;
// "human_confirmation" is a person's to give; "organizational" memory is the organization's to write.
const AGENT_MEMORY_KINDS = MEMORY_KINDS.filter((kind) => kind !== "organizational") as Exclude<(typeof MEMORY_KINDS)[number], "organizational">[];
/** The role an approval needs is the platform's call, never the model's. */
const ADMIN_ACTIONS: ReadonlySet<string> = new Set<SensitiveAction>(["permission_change", "policy_change", "data_delete", "sensitive_data_export"]);
const MANAGER_ACTIONS: ReadonlySet<string> = new Set<SensitiveAction>(["payment", "money_transfer", "refund", "contract_sign", "commitment_beyond_authority", "irreversible"]);
/** Actions that put words in public or in front of someone outside (a comment, a post, a message, an email). They always
 * need an approved approval for that task, the words sent are the words approved, and the act is recorded. */
export const EXTERNAL_ACTIONS: ReadonlySet<string> = new Set(["post_comment", "post_public", "send_message", "send_email", "reply_review"]);
export const requiredRoleFor = (action: string): UserRole => ADMIN_ACTIONS.has(action) ? "admin" : MANAGER_ACTIONS.has(action) || EXTERNAL_ACTIONS.has(action) ? "manager" : "operator";
const squash = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim();
/** The task's approvals for outside actions, newest first. */
const externalApprovals = (ctx: Ctx, orgId: string, taskId: string) =>
  (ctx.db.sql.prepare("SELECT id FROM approvals WHERE org_id = ? AND task_id = ? ORDER BY requested_at DESC").all(orgId, taskId) as Array<{ id: string }>)
    .map((row) => getApproval(ctx, orgId, row.id)).filter((approval) => EXTERNAL_ACTIONS.has(approval.action));
const recordedExternal = (task: { evidence: unknown[] }): Array<{ approvalId: string }> =>
  task.evidence.map((item) => (item as { data?: { externalAction?: { approvalId?: string } } }).data?.externalAction).filter((item): item is { approvalId: string } => Boolean(item?.approvalId));

const schemas = {
  create_task: z.object({ title: z.string().trim().min(1).max(300), description: z.string().max(12_000).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).optional(), requestKey: z.string().min(1).max(200).optional() }).strict(),
  update_task: z.object({ taskId: z.string().min(1), state: z.enum(AGENT_STATES), reason: z.string().max(1000).default(""), next: z.string().max(500).optional(), decisions: z.string().max(500).optional() }).strict(),
  request_approval: z.object({ taskId: z.string().min(1), action: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), summary: z.string().trim().min(1).max(1000) }).strict(),
  attach_evidence: z.object({ taskId: z.string().min(1), kind: z.enum(EVIDENCE_KINDS), summary: z.string().trim().min(1).max(2000), data: z.unknown().optional() }).strict(),
  complete_task: z.object({ taskId: z.string().min(1), summary: z.string().trim().min(1).max(2000), evidence: z.array(z.object({ kind: z.enum(EVIDENCE_KINDS), summary: z.string().trim().min(1).max(2000), data: z.unknown().optional() }).strict()).max(20).default([]) }).strict(),
  fail_task: z.object({ taskId: z.string().min(1), reason: z.string().trim().min(1).max(1000) }).strict(),
  recall_memory: z.object({ query: z.string().trim().min(1).max(500), kinds: z.array(z.enum(MEMORY_KINDS)).max(8).optional(), limit: z.number().int().min(1).max(20).optional() }).strict(),
  store_memory: z.object({ kind: z.enum(AGENT_MEMORY_KINDS as [typeof AGENT_MEMORY_KINDS[number], ...typeof AGENT_MEMORY_KINDS]), key: z.string().trim().min(1).max(200), content: z.string().trim().min(1).max(8000) }).strict(),
  run_workflow: z.object({ workflowId: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}), taskId: z.string().min(1), runKey: z.string().min(1).max(200) }).strict(),
  list_my_tasks: z.object({}).strict(),
  check_approval: z.object({ taskId: z.string().min(1), approvalId: z.string().min(1) }).strict(),
  record_external_action: z.object({ taskId: z.string().min(1), approvalId: z.string().min(1), text: z.string().trim().min(1).max(1000), where: z.string().trim().min(1).max(500), screenshot: z.string().trim().max(2000).optional() }).strict(),
} as const;
export type WorkforceToolName = keyof typeof schemas;

const DESCRIPTIONS: Record<WorkforceToolName, string> = {
  create_task: "Record a piece of work you were asked to do in this conversation as a tracked task assigned to you. Use it when the message is a real request, not small talk. Returns the task id.",
  update_task: "Move one of your tasks to a working state (QUEUED, PLANNING, RUNNING, WAITING_INPUT, WAITING_EXTERNAL, PAUSED, BLOCKED) with a short reason. A new task is QUEUED: move it to PLANNING or RUNNING before waiting states. Do not use this to wait for an approval; request_approval moves the task to WAITING_APPROVAL itself. Give `next` (the next concrete step) and `decisions` (what was decided) so the task's checkpoint survives a fresh session.",
  request_approval: "Ask a person to approve a sensitive action on one of your tasks (payment, refund, contract_sign, data_delete, ...). The task waits; the chat shows Duyệt / Từ chối. You cannot approve it yourself. Exception: if the owner turned on auto mode for this kind of outside action, the answer comes back at once with status approved (decidedBy policy:auto): then do it now with the exact quoted text.",
  attach_evidence: "Attach evidence (what you observed or produced) to one of your tasks.",
  complete_task: "Finish one of your tasks. Requires evidence (attached before or passed here); a claim without evidence is refused.",
  fail_task: "Mark one of your tasks failed, with the reason.",
  check_approval: "Check whether an approval you asked for on your task is approved. Call it right before an approved outside action (posting, commenting, sending); act only when status is approved, with the exact text in approvedSummary.",
  record_external_action: "After you did an approved outside action (post_comment, post_public, send_message, send_email, reply_review), record it: the approval id, the exact text you sent (must be the approved text) and where (author + link). Refused without an approved approval of this task.",
  recall_memory: "Search what you, your department and the organization remember.",
  store_memory: "Remember something in your own memory (not the organization's). What the owner tells you about themselves, their business, product, rules or preferences: kind semantic (facts) or procedural (rules), key \"owner:<short topic>\"; to correct it, store again under the same key (the old version stays as history). Never store passwords, OTPs, card numbers or tokens.",
  run_workflow: "Run a workflow that people approved for production, for one of your tasks. Draft or tested versions are refused.",
  list_my_tasks: "List your open tasks.",
};

function jsonSchema(name: WorkforceToolName): Record<string, unknown> {
  const schema = z.toJSONSchema(schemas[name], { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

export function workforceTools(): Array<{ name: WorkforceToolName; description: string; inputSchema: Record<string, unknown> }> {
  return (Object.keys(schemas) as WorkforceToolName[]).map((name) => ({ name, description: DESCRIPTIONS[name], inputSchema: jsonSchema(name) }));
}

/** A computer an employee's workflow may drive now: upstream's own gated "this computer" (or a fixture in tests). */
export interface ComputerLease { computerId: string; caller: ComputerCaller; close(): Promise<void> }
export interface ToolDeps {
  executor?: WorkflowExecutor;
  /** Opens the employee's computer for one run, or null when none is ready (no desktop app, permissions missing,
   * the bot is not set to This computer). The run goes through upstream's control gate, so a person can take over. */
  computer?: (employeeId: string) => Promise<ComputerLease | null>;
  /** Tells the chat that the owner's auto mode answered a request (the bridge posts a note in the employee's thread). */
  onAutoApproved?: (approval: ApprovalView) => void;
}

const ACTIVE_FOR_TOOLS = new Set(["Offline", "Paused", "HumanControlled", "Error"]);

export async function callWorkforceTool(ctx: Ctx, orgId: string, employeeId: string, name: string, raw: unknown, deps: ToolDeps = {}): Promise<unknown> {
  if (!(name in schemas)) throw new WorkforceError("not_found", `no tool ${name}`);
  const parsed = schemas[name as WorkforceToolName].safeParse(raw ?? {});
  if (!parsed.success) throw new WorkforceError("invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
  const input = parsed.data as Record<string, unknown>;
  const employee = getEmployee(ctx, orgId, employeeId);
  const me: Actor = { kind: "employee", id: employee.id };
  const mine = (taskId: unknown) => {
    const task = getTask(ctx, orgId, String(taskId));
    if (task.employeeId !== employee.id) throw new WorkforceError("forbidden", "that task is not assigned to you");
    return task;
  };
  const toward = (taskId: string, to: TaskState, reason: string) => transitionTask(ctx, orgId, taskId, to, me, reason);
  switch (name as WorkforceToolName) {
    case "create_task": {
      if (ACTIVE_FOR_TOOLS.has(employee.state)) throw new WorkforceError("conflict", `you are ${employee.state} and take no new work`);
      const made = createTask(ctx, orgId, me, {
        title: String(input.title), description: (input.description as string | undefined) ?? "", source: "human", priority: (input.priority as "normal" | undefined) ?? "normal",
        employeeId: employee.id, ...(input.requestKey ? { idempotencyKey: `chat:${employee.id}:${String(input.requestKey)}` } : {}),
      });
      if (!made.duplicate) toward(made.task.id, "QUEUED", "nhận việc từ cuộc trò chuyện");
      return { taskId: made.task.id, state: getTask(ctx, orgId, made.task.id).state, duplicate: made.duplicate };
    }
    case "update_task": {
      mine(input.taskId);
      const moved = toward(String(input.taskId), input.state as TaskState, String(input.reason ?? ""));
      // The task's checkpoint (owner-memory.ts) keeps goal, progress, approved texts and the next step past a fresh session.
      const checkpoint = writeCheckpoint(ctx, orgId, moved, { ...(input.next ? { next: String(input.next) } : {}), ...(input.decisions ? { decisions: String(input.decisions) } : {}) });
      return { task: brief(moved), checkpoint };
    }
    case "request_approval": {
      const task = mine(input.taskId);
      const action = String(input.action);
      const approval = requestApproval(ctx, orgId, { taskId: task.id, employeeId: employee.id, action, summary: String(input.summary), requiredRole: requiredRoleFor(action) }, me);
      // Auto mode (autonomy.ts): the owner's setting may answer an allowlisted outside action at once. The task never waits;
      // it is recorded as the policy's decision, and record_external_action still checks the exact text.
      const decision = autoDecision(ctx, orgId, employee.id, action, String(input.summary));
      if (decision.auto) {
        const approved = approveByPolicy(ctx, orgId, approval.id, decision.rule);
        let now = task.state;
        if (now === "RECEIVED") { toward(task.id, "QUEUED", "nhận việc"); now = "QUEUED"; }
        if (now === "QUEUED") { toward(task.id, "PLANNING", "chuẩn bị"); now = "PLANNING"; }
        if (now !== "RUNNING") toward(task.id, "RUNNING", `tự duyệt theo chế độ tự động: ${action}`);
        deps.onAutoApproved?.(approved);
        return { approvalId: approved.id, requiredRole: requiredRoleFor(action), status: approved.status, decidedBy: approved.decidedBy,
          note: "Auto-approved by the owner's auto-mode setting (not a person). Do exactly what the summary says now, with the exact quoted text, verify it appears, then record_external_action, attach_evidence and complete_task." };
      }
      // RECEIVED -> QUEUED -> PLANNING -> WAITING_APPROVAL; RUNNING, PLANNING and VALIDATING wait for it directly.
      let state = task.state;
      if (state === "RECEIVED") { toward(task.id, "QUEUED", "nhận việc"); state = "QUEUED"; }
      if (state === "QUEUED") { toward(task.id, "PLANNING", "chuẩn bị xin duyệt"); state = "PLANNING"; }
      if (state !== "WAITING_APPROVAL") toward(task.id, "WAITING_APPROVAL", `chờ duyệt: ${action}`);
      return { approvalId: approval.id, requiredRole: requiredRoleFor(action), status: approval.status, note: "A person decides this in the chat. Wait for it; do not act before it is approved." };
    }
    case "attach_evidence": {
      mine(input.taskId);
      return { task: brief(addEvidence(ctx, orgId, String(input.taskId), evidenceOf(input))) };
    }
    case "complete_task": {
      const task = mine(input.taskId);
      if (task.evidence.length === 0 && (input.evidence as unknown[]).length === 0) throw new WorkforceError("invalid", "attach evidence first (what you observed or produced); a summary alone is not evidence");
      // An outside action asked for on this task must have been approved and recorded (record_external_action) before it is done.
      const outside = externalApprovals(ctx, orgId, task.id);
      if (outside.some((approval) => approval.status === "pending")) throw new WorkforceError("conflict", "an outside action on this task still waits for approval");
      if (outside.length > 0 && !outside.some((approval) => approval.status === "approved" && recordedExternal(task).some((item) => item.approvalId === approval.id))) {
        throw new WorkforceError("conflict", "no approved outside action was recorded on this task: call record_external_action after doing it, or fail_task");
      }
      for (const item of input.evidence as Array<Record<string, unknown>>) addEvidence(ctx, orgId, task.id, evidenceOf(item));
      addEvidence(ctx, orgId, task.id, { kind: "output", summary: String(input.summary) });
      let state = getTask(ctx, orgId, task.id).state;
      if (state === "QUEUED" || state === "PLANNING" || state === "WAITING_INPUT" || state === "PAUSED" || state === "RETRYING" || state === "WAITING_EXTERNAL") { toward(task.id, "RUNNING", "đang hoàn tất"); state = "RUNNING"; }
      if (state === "RUNNING") toward(task.id, "VALIDATING", "kiểm tra bằng chứng");
      const done = toward(task.id, "COMPLETED", String(input.summary).slice(0, 300));
      return { task: brief(done) };
    }
    case "fail_task": {
      mine(input.taskId);
      return { task: brief(toward(String(input.taskId), "FAILED", String(input.reason))) };
    }
    case "recall_memory": {
      const found = recall(ctx, orgId, { employeeId: employee.id, departmentId: employee.departmentId, text: String(input.query), ...(input.kinds ? { kinds: input.kinds as never } : {}), limit: (input.limit as number | undefined) ?? 8 });
      return { note: "Answer from these only; say \"chưa có trong ghi nhớ\" for anything not here. In the owner's words \"mình/tôi\" means the owner, not you. Keep the labels: an instruction for the work at hand is not a standing rule.",
        memories: found.map(({ memory, score }) => ({ label: memoryLabel(memory), kind: memory.kind, scope: memory.scope, key: memory.key, content: memory.content, confidence: memory.confidence, score: Number(score.toFixed(3)) })) };
    }
    case "store_memory": {
      const memory = remember(ctx, orgId, me, { kind: input.kind as MemoryKind, scope: "employee", ownerId: employee.id, key: String(input.key), content: String(input.content), source: `chat@${new Date(ctx.clock.now()).toISOString()}` });
      return { memoryId: memory.id, version: memory.version };
    }
    case "run_workflow": {
      const task = mine(input.taskId);
      const workflow = getWorkflow(ctx, orgId, String(input.workflowId));
      if (workflow.ownerEmployeeId && workflow.ownerEmployeeId !== employee.id) throw new WorkforceError("forbidden", "that workflow belongs to another employee");
      if (workflow.productionVersion === null) throw new WorkforceError("conflict", "that workflow has no approved production version");
      const runInput = { workflowId: workflow.id, version: workflow.productionVersion, params: input.params as Record<string, unknown>, runKey: `${employee.id}:${String(input.runKey)}`, employeeId: employee.id, taskId: task.id };
      let run;
      if (deps.executor) {
        if (!employee.computerId) throw new WorkforceError("conflict", "you have no computer assigned");
        run = await deps.executor.start({ ...runInput, computerId: employee.computerId });
      } else {
        const lease = deps.computer ? await deps.computer(employee.id) : null;
        if (!lease) throw new WorkforceError("conflict", "no computer is ready for workflows (Requires a computer session: the desktop app with This computer chosen for this bot and macOS Accessibility + Screen Recording granted)");
        try {
          // One computer session per run (sessions.ts): the employee holds the lease while the steps run.
          const executor = new WorkflowExecutor({ ctx, orgId, sessions: new ComputerSessionManager(ctx, orgId), driver: () => new CuaComputerDriver(lease.caller),
            // Each action step is checked against the employee's scope and policies (governance.ts): an app outside its
            // allowed apps stops the run; a policy that gates the app asks a person mid-run.
            authorize: (step) => evaluate(ctx, { orgId, employeeId: employee.id, kind: "app.use", resource: step.target.app.name ?? step.target.app.bundleId ?? "", origin: "employee_plan" }) });
          run = await executor.start({ ...runInput, computerId: lease.computerId });
        } finally { await lease.close().catch(() => {}); }
      }
      if (run.status === "completed") addEvidence(ctx, orgId, task.id, { kind: "workflow_execution", summary: `Chạy quy trình “${workflow.name}” v${workflow.productionVersion}: xong`, data: { executionId: run.id } });
      return { executionId: run.id, status: run.status, error: run.error, steps: run.evidence.length };
    }
    case "check_approval": {
      const task = mine(input.taskId);
      const approval = getApproval(ctx, orgId, String(input.approvalId));
      if (approval.taskId !== task.id) throw new WorkforceError("forbidden", "that approval is not for this task");
      return { approvalId: approval.id, action: approval.action, status: approval.status, approvedSummary: approval.status === "approved" ? approval.summary : null,
        note: approval.status === "approved" ? "Approved: do exactly what the summary says, with the exact text it quotes, then record_external_action." : "Not approved: do not act." };
    }
    case "record_external_action": {
      // Governance: an outside act is recorded only under an approved approval of this task, with the words that were approved.
      const task = mine(input.taskId);
      const approval = getApproval(ctx, orgId, String(input.approvalId));
      if (approval.taskId !== task.id) throw new WorkforceError("forbidden", "that approval is not for this task");
      if (!EXTERNAL_ACTIONS.has(approval.action)) throw new WorkforceError("invalid", `${approval.action} is not an outside action`);
      if (approval.status !== "approved") throw new WorkforceError("forbidden", `approval is ${approval.status}: an outside action needs an approved approval first`);
      if (!squash(approval.summary).includes(squash(String(input.text)))) throw new WorkforceError("forbidden", "the text sent is not the text that was approved; ask again with request_approval");
      if (recordedExternal(task).some((item) => item.approvalId === approval.id)) throw new WorkforceError("conflict", "this approval was already used once; one approval covers one outside action");
      const recorded = addEvidence(ctx, orgId, task.id, { kind: "app_state", summary: `${approval.action} tại ${String(input.where)}: “${String(input.text)}”`,
        data: { externalAction: { approvalId: approval.id, action: approval.action, where: String(input.where), text: String(input.text) }, ...(input.screenshot ? { screenshot: String(input.screenshot) } : {}) } });
      return { task: brief(recorded) };
    }
    case "list_my_tasks": {
      return { tasks: listTasks(ctx, orgId, { employeeId: employee.id, limit: 50 }).filter((task) => !["COMPLETED", "FAILED", "CANCELLED"].includes(task.state)).map((task) => ({ ...brief(task), checkpoint: checkpointOf(ctx, orgId, employee.id, task.id) })), workflows: listWorkflows(ctx, orgId).filter((wf) => wf.productionVersion !== null && (!wf.ownerEmployeeId || wf.ownerEmployeeId === employee.id)).map((wf) => ({ id: wf.id, name: wf.name, intent: wf.intent })) };
    }
  }
}

const brief = (task: { id: string; title: string; state: string; evidence: unknown[] }) => ({ id: task.id, title: task.title, state: task.state, evidence: task.evidence.length });
const evidenceOf = (input: Record<string, unknown>): Evidence => ({ kind: input.kind as Evidence["kind"], summary: String(input.summary), ...(input.data === undefined ? {} : { data: input.data }) });

// ---- MCP JSON-RPC (Streamable HTTP, JSON answers)
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: string; arguments?: unknown } & Record<string, unknown> };

export async function answerMcp(ctx: Ctx, who: { orgId: string; employeeId: string }, frame: Rpc, deps: ToolDeps = {}): Promise<unknown> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: frame.id ?? null, result });
  const isRequest = frame && Object.hasOwn(frame, "id");
  switch (frame?.method) {
    case "initialize": return reply({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "WorkforceOS", version: "1" }, instructions: INSTRUCTIONS });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: workforceTools() });
    case "tools/call": {
      try {
        const result = await callWorkforceTool(ctx, who.orgId, who.employeeId, String(frame.params?.name ?? ""), frame.params?.arguments, deps);
        return reply({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false });
      } catch (error) {
        const message = error instanceof WorkforceError ? `${error.code}: ${error.message}` : "WorkforceOS could not do that.";
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      if (!isRequest) return undefined; // notifications (notifications/initialized) get no answer
      return { jsonrpc: "2.0", id: frame.id ?? null, error: { code: -32601, message: "method not found" } };
  }
}

const INSTRUCTIONS = [
  "WorkforceOS tracks your work as an AI employee. When someone in this chat asks you to do something real, call create_task first, then report progress with update_task,",
  "attach_evidence for what you observed, and complete_task (with evidence) or fail_task (with the reason) when it ends. Small talk and questions you answer at once are not tasks.",
  "Sensitive actions need request_approval; wait until a person approves it in the chat. You cannot approve, change your permissions, or write organization memory.",
].join(" ");

export function employeeOf(ctx: Ctx, orgId: string, employeeId: string): EmployeeView { return getEmployee(ctx, orgId, employeeId); }

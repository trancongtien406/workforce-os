// Metrics from what was recorded. A task whose provider gave no token counts makes token metrics null ("unknown");
// estimates are never substituted.
import type { MetricsView } from "../../shared/workforce/types.ts";
import { newId, type Ctx } from "./core.ts";

export interface UsageRecord { taskId?: string; employeeId?: string; level: string; provider?: string; model?: string; llmCalls: number; inputTokens?: number | null; outputTokens?: number | null; durationMs?: number; workflowReused?: boolean; humanIntervention?: boolean }

export function recordUsage(ctx: Ctx, orgId: string, usage: UsageRecord): void {
  const known = usage.llmCalls === 0 || (typeof usage.inputTokens === "number" && typeof usage.outputTokens === "number");
  ctx.db.sql.prepare(`INSERT INTO usage_metrics (id, org_id, task_id, employee_id, level, provider, model, llm_calls, input_tokens, output_tokens, tokens_known, duration_ms, workflow_reused, human_intervention, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(newId("use"), orgId, usage.taskId ?? null, usage.employeeId ?? null, usage.level, usage.provider ?? null, usage.model ?? null,
    usage.llmCalls, known ? usage.inputTokens ?? 0 : null, known ? usage.outputTokens ?? 0 : null, known ? 1 : 0, usage.durationMs ?? 0, usage.workflowReused ? 1 : 0, usage.humanIntervention ? 1 : 0, ctx.clock.now());
}

export function computeMetrics(ctx: Ctx, orgId: string): MetricsView {
  const tasks = ctx.db.sql.prepare("SELECT id, state FROM tasks WHERE org_id = ?").all(orgId) as Array<{ id: string; state: string }>;
  const completed = new Set(tasks.filter((task) => task.state === "COMPLETED").map((task) => task.id));
  const usage = ctx.db.sql.prepare("SELECT * FROM usage_metrics WHERE org_id = ? AND task_id IS NOT NULL").all(orgId) as Array<Record<string, number | string | null>>;
  const byTask = new Map<string, { calls: number; tokens: number; known: boolean; reused: boolean; human: boolean }>();
  for (const row of usage) {
    const id = String(row.task_id);
    const entry = byTask.get(id) ?? { calls: 0, tokens: 0, known: true, reused: false, human: false };
    entry.calls += Number(row.llm_calls);
    entry.known &&= row.tokens_known === 1;
    entry.tokens += Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0);
    entry.reused ||= row.workflow_reused === 1;
    entry.human ||= row.human_intervention === 1;
    byTask.set(id, entry);
  }
  const done = [...completed].map((id) => byTask.get(id) ?? { calls: 0, tokens: 0, known: false, reused: false, human: false });
  // Only completed tasks with usage records say anything about model use; a task with none is unknown, not zero.
  const measuredDone = [...completed].filter((id) => byTask.has(id)).map((id) => byTask.get(id)!);
  const measured = [...byTask.values()];
  const tokensKnown = done.length > 0 && done.every((entry) => entry.known);
  const llmCalls = measured.reduce((sum, entry) => sum + entry.calls, 0);
  return {
    tasksTotal: tasks.length,
    tasksCompleted: completed.size,
    tasksFailed: tasks.filter((task) => task.state === "FAILED").length,
    llmCalls,
    tokensKnown,
    tokensPerSuccessfulTask: tokensKnown ? done.reduce((sum, entry) => sum + entry.tokens, 0) / done.length : null,
    llmCallsPerTask: measured.length ? llmCalls / measured.length : null,
    zeroLlmCompletionRate: measuredDone.length ? measuredDone.filter((entry) => entry.calls === 0).length / measuredDone.length : null,
    workflowReuseRate: measured.length ? measured.filter((entry) => entry.reused).length / measured.length : null,
    humanInterventionRate: measured.length ? measured.filter((entry) => entry.human).length / measured.length : null,
  };
}

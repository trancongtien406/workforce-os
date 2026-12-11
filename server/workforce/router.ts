// Cognitive Router: picks the lowest level that can do the work safely, and climbs one rung at a time when a level fails.
import { COGNITIVE_LEVELS, type CognitiveLevel } from "../../shared/workforce/types.ts";

export interface RouteInput {
  /** A deterministic rule (L0) already knows what to do. */
  ruleMatch: boolean;
  /** A production workflow for this intent, if one exists. */
  workflow?: { id: string; version: number; status: string; successRate: number; runs: number; preconditionsMet: boolean };
  /** The step needs to see the screen or read a document. */
  needsPerception: boolean;
  local: { accessibility: boolean; ocr: boolean; classifier: boolean };
  novelty: "known" | "similar" | "new";
  complexity: "simple" | "moderate" | "complex";
  risk: "low" | "sensitive" | "high";
  outsideScope: boolean;
  identityVerification: boolean;
  /** null: unlimited or unknown. 0: exhausted. */
  budget: { llmCallsRemaining: number | null };
  failed: CognitiveLevel[];
}

export interface RouteDecision { level: CognitiveLevel; reason: string; requiresApproval: boolean; usesLlm: boolean; considered: Array<{ level: CognitiveLevel; ok: boolean; why: string }> }

export const MIN_WORKFLOW_SUCCESS = 0.9;
export const MIN_WORKFLOW_RUNS = 3;
const rank = (level: CognitiveLevel) => COGNITIVE_LEVELS.indexOf(level);
export const usesLlm = (level: CognitiveLevel): boolean => level === "L3" || level === "L4";

export function route(input: RouteInput): RouteDecision {
  const considered: RouteDecision["considered"] = [];
  const requiresApproval = input.risk === "sensitive";
  const human = (why: string): RouteDecision => ({ level: "L5", reason: why, requiresApproval: true, usesLlm: false, considered: [...considered, { level: "L5", ok: true, why }] });
  if (input.risk === "high") return human("high-risk action");
  if (input.outsideScope) return human("outside the employee's authorized scope");
  if (input.identityVerification) return human("identity verification needs a person");

  const floor = input.failed.length ? Math.max(...input.failed.map(rank)) + 1 : 0;
  const checks: Array<[CognitiveLevel, () => string | null]> = [
    ["L0", () => (input.ruleMatch ? null : "no deterministic rule matches")],
    ["L1", () => {
      const wf = input.workflow;
      if (!wf) return "no learned workflow for this intent";
      if (wf.status !== "production") return `workflow is ${wf.status}, not production`;
      if (wf.runs < MIN_WORKFLOW_RUNS) return `workflow has ${wf.runs} verified runs (needs ${MIN_WORKFLOW_RUNS})`;
      if (wf.successRate < MIN_WORKFLOW_SUCCESS) return `workflow success ${(wf.successRate * 100).toFixed(0)}% is below ${MIN_WORKFLOW_SUCCESS * 100}%`;
      if (!wf.preconditionsMet) return "workflow preconditions are not met";
      return null;
    }],
    ["L2", () => {
      if (input.novelty === "new") return "new kind of task";
      if (input.complexity !== "simple") return `${input.complexity} task`;
      if (input.needsPerception && !(input.local.accessibility || input.local.ocr)) return "no local perception available";
      if (!input.needsPerception && !input.local.classifier) return "no local classifier available";
      return null;
    }],
    ["L3", () => (input.novelty === "new" || input.complexity === "complex" ? "needs deep reasoning" : null)],
    ["L4", () => null],
  ];
  for (const [level, check] of checks) {
    if (rank(level) < floor) { considered.push({ level, ok: false, why: "already failed at or above this level" }); continue; }
    const why = check();
    considered.push({ level, ok: why === null, why: why ?? "sufficient" });
    if (why !== null) continue;
    if (usesLlm(level) && input.budget.llmCallsRemaining === 0) return human("LLM budget exhausted");
    return { level, reason: `lowest sufficient level: ${level}`, requiresApproval, usesLlm: usesLlm(level), considered };
  }
  return human("every automatic level failed");
}

/** Mid-run escalation: the level that just failed is excluded together with everything below it. */
export const escalate = (input: RouteInput, failedAt: CognitiveLevel): RouteDecision => route({ ...input, failed: [...input.failed, failedAt] });

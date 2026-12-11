// Runtime routing for the Cognitive Router's LLM levels (router.ts L3/L4): which of the AI engines upstream already runs
// (its provider registry: Codex, Claude, Grok, OpenCode, ...) takes a step. Nothing here starts or signs in an engine;
// it reads what upstream detected. Token counts are never guessed: upstream's plan usage gives only a used percent per
// window, so tokens stay "unknown" unless an engine reports them.
import type { CognitiveLevel } from "../../shared/workforce/types.ts";
import type { EngineLimit } from "../../shared/limit-reset.ts";

export interface DetectedEngine {
  instanceId: string;
  driver: string;
  name: string;
  /** Upstream's last status read: signed in and runnable. */
  available: boolean;
  reason?: string;
  /** Models upstream lists for it, best first when known. */
  models: string[];
}

export interface EngineUsage {
  /** 0–100 of the fullest window, or "unknown". */
  usedPercent: number | "unknown";
  /** Held by a limit refusal or a full window. */
  blocked: boolean;
  resetsAt: number | null;
  /** Upstream reports no token numbers for plan engines: "unknown" unless an engine gives them. */
  tokensUsed: number | "unknown";
  tokensRemaining: number | "unknown";
}

export interface EngineView extends DetectedEngine { usage: EngineUsage }

export interface EngineChoice {
  level: CognitiveLevel;
  instanceId: string | null;
  model: string | null;
  reason: string;
  usage: EngineUsage | null;
  considered: Array<{ instanceId: string; ok: boolean; why: string }>;
}

const UNKNOWN: EngineUsage = { usedPercent: "unknown", blocked: false, resetsAt: null, tokensUsed: "unknown", tokensRemaining: "unknown" };

export function usageFor(instanceId: string, limits: readonly EngineLimit[]): EngineUsage {
  const limit = limits.find((one) => one.engine === instanceId);
  if (!limit) return UNKNOWN;
  return { usedPercent: limit.usedPercent ?? "unknown", blocked: limit.blocked, resetsAt: limit.resetsAt, tokensUsed: "unknown", tokensRemaining: "unknown" };
}

export function engineViews(engines: readonly DetectedEngine[], limits: readonly EngineLimit[]): EngineView[] {
  return engines.map((engine) => ({ ...engine, usage: usageFor(engine.instanceId, limits) }));
}

/** Deep reasoning (L4) prefers these drivers in order; L3 stays on the employee's own engine when it can. */
const DEEP_ORDER = ["codex", "claude", "grokBuild", "grok", "antigravity", "opencode"];
const deepRank = (driver: string) => { const at = DEEP_ORDER.indexOf(driver); return at === -1 ? DEEP_ORDER.length : at; };

/**
 * Picks the engine for an L3 or L4 step. L3 (a known kind of task that needs some reasoning) runs on the employee bot's
 * own engine, so the chat stays on one AI; L4 (new or complex work) takes the strongest available engine, the bot's own
 * first when it ties. An engine that is not available or is held by its limit is skipped. Levels without an LLM get null.
 */
export function chooseEngine(level: CognitiveLevel, engines: readonly EngineView[], own?: { instanceId: string; model: string }): EngineChoice {
  const considered: EngineChoice["considered"] = [];
  if (level !== "L3" && level !== "L4") return { level, instanceId: null, model: null, reason: `${level} uses no AI engine`, usage: null, considered };
  const usable = engines.filter((engine) => {
    const why = !engine.available ? `unavailable${engine.reason ? `: ${engine.reason}` : ""}` : engine.usage.blocked ? "held by its usage limit" : null;
    considered.push({ instanceId: engine.instanceId, ok: why === null, why: why ?? "usable" });
    return why === null;
  });
  const mine = own ? usable.find((engine) => engine.instanceId === own.instanceId) : undefined;
  if (level === "L3" && mine) return { level, instanceId: mine.instanceId, model: own!.model, reason: "L3 stays on the employee's own engine", usage: mine.usage, considered };
  const ranked = [...usable].sort((a, b) => deepRank(a.driver) - deepRank(b.driver) || Number(b.instanceId === own?.instanceId) - Number(a.instanceId === own?.instanceId));
  const pick = level === "L4" ? ranked[0] : mine ?? ranked[0];
  if (!pick) return { level, instanceId: null, model: null, reason: "no AI engine is available: a person takes it (L5)", usage: null, considered };
  const model = pick.instanceId === own?.instanceId ? own.model : pick.models[0] ?? null;
  return { level, instanceId: pick.instanceId, model, reason: level === "L4" ? `L4 takes the strongest available engine (${pick.name})` : `the employee's own engine is not usable; ${pick.name} takes it`, usage: pick.usage, considered };
}

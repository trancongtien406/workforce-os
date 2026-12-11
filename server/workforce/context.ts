// Context Engine: decides what a model sees, under a budget. Token counts here are estimates (characters / 4) used only
// for budgeting; usage metrics record the provider's own numbers or "unknown", never these.
import type { Recalled } from "./memory.ts";
import { fenceUntrusted, type UntrustedSource } from "./untrusted.ts";
import { scrubForStorage } from "./secrets.ts";

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export interface SkillSummary { id: string; summary: string; load(): string }

export interface ContextInput {
  budgetTokens: number;
  instructions: string;
  task: string;
  memories: Recalled[];
  skills: SkillSummary[];
  /** Skill ids the decision engine selected: only these load their body. */
  selectedSkills: string[];
  untrusted: Array<{ source: UntrustedSource; text: string }>;
  history: Array<{ role: "person" | "employee"; text: string }>;
  toolOutputs: string[];
}

export interface ContextBundle { parts: Array<{ label: string; text: string; tokens: number }>; tokens: number; dropped: string[]; injectionSignals: number }

export function compressToolOutput(text: string, maxChars = 1200): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n…[${text.length - maxChars} chars omitted]…\n${text.slice(-tail)}`;
}

/** Keeps the last turns verbatim and reduces older ones to their first sentence. Extractive: no model call. */
export function summarizeHistory(history: ContextInput["history"], keep = 6): string {
  const older = history.slice(0, Math.max(0, history.length - keep));
  const recent = history.slice(-keep);
  const summary = older.length ? `Earlier (${older.length} turns): ${older.map((turn) => `${turn.role}: ${turn.text.split(/(?<=[.!?。])\s/u)[0]!.slice(0, 120)}`).join(" | ")}\n` : "";
  return summary + recent.map((turn) => `${turn.role}: ${turn.text}`).join("\n");
}

export function buildContext(input: ContextInput): ContextBundle {
  const parts: ContextBundle["parts"] = [];
  const dropped: string[] = [];
  let used = 0;
  const add = (label: string, raw: string, required = false) => {
    const text = scrubForStorage(raw);
    const tokens = estimateTokens(text);
    if (!required && used + tokens > input.budgetTokens) { dropped.push(label); return; }
    parts.push({ label, text, tokens });
    used += tokens;
  };
  add("instructions", input.instructions, true);
  add("task", input.task, true);
  for (const skill of input.skills) {
    if (input.selectedSkills.includes(skill.id)) add(`skill:${skill.id}`, skill.load());
    else add(`skill-summary:${skill.id}`, `${skill.id}: ${skill.summary}`);
  }
  for (const { memory } of input.memories) add(`memory:${memory.id}`, `[${memory.kind} v${memory.version}, confidence ${memory.confidence}, from ${memory.source}] ${memory.key}: ${memory.content}`);
  if (input.history.length) add("history", summarizeHistory(input.history));
  let injectionSignals = 0;
  input.untrusted.forEach((item, index) => {
    const fenced = fenceUntrusted(item.source, item.text, 4000);
    injectionSignals += fenced.signals.length;
    add(`untrusted:${index}`, fenced.text);
  });
  input.toolOutputs.forEach((output, index) => add(`tool:${index}`, fenceUntrusted("tool_result", compressToolOutput(output)).text));
  return { parts, tokens: used, dropped, injectionSignals };
}

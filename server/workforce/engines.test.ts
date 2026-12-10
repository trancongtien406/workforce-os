import { describe, expect, it } from "vitest";
import { chooseEngine, engineViews, type DetectedEngine } from "./engines.ts";

const codex: DetectedEngine = { instanceId: "codex", driver: "codex", name: "Codex", available: true, models: ["gpt-5.6-luna"] };
const claude: DetectedEngine = { instanceId: "claude", driver: "claude", name: "Claude", available: true, models: ["claude-sonnet-5"] };
const grok: DetectedEngine = { instanceId: "grok", driver: "grok", name: "Grok", available: false, reason: "not signed in", models: [] };

describe("L3/L4 runtime routing over upstream's detected engines", () => {
  it("marks token numbers unknown and carries upstream's used percent when it has one", () => {
    const views = engineViews([codex, claude], [{ engine: "codex", name: "Codex", driver: "codex", window: "5-hour", usedPercent: 42, resetsAt: 1, blocked: false, windows: [] } as never]);
    expect(views[0]!.usage).toMatchObject({ usedPercent: 42, tokensUsed: "unknown", tokensRemaining: "unknown" });
    expect(views[1]!.usage).toMatchObject({ usedPercent: "unknown", tokensUsed: "unknown" });
  });
  it("L3 stays on the employee's own engine; L4 takes the strongest available one; L0-L2 and L5 use none", () => {
    const views = engineViews([claude, codex, grok], []);
    expect(chooseEngine("L3", views, { instanceId: "claude", model: "claude-sonnet-5" })).toMatchObject({ instanceId: "claude", model: "claude-sonnet-5" });
    expect(chooseEngine("L4", views, { instanceId: "claude", model: "claude-sonnet-5" })).toMatchObject({ instanceId: "codex", model: "gpt-5.6-luna" });
    expect(chooseEngine("L1", views).instanceId).toBeNull();
    expect(chooseEngine("L4", views).considered.find((c) => c.instanceId === "grok")).toMatchObject({ ok: false, why: "unavailable: not signed in" });
  });
  it("skips an engine held by its limit and hands to a person when none is left", () => {
    const held = engineViews([codex], [{ engine: "codex", name: "Codex", driver: "codex", window: "weekly", usedPercent: 100, resetsAt: 5, blocked: true, windows: [] } as never]);
    const choice = chooseEngine("L3", held, { instanceId: "codex", model: "gpt-5.6-luna" });
    expect(choice.instanceId).toBeNull();
    expect(choice.reason).toContain("L5");
    expect(chooseEngine("L3", engineViews([codex, claude], [{ engine: "codex", blocked: true, usedPercent: 100 } as never]), { instanceId: "codex", model: "m" }).instanceId).toBe("claude");
  });
});

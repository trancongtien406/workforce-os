// How a workflow touches a computer. CuaComputerDriver speaks upstream's Cua Driver tool protocol through a ComputerCaller
// (server/saved-steps/computer-client.ts opens one behind the computer's control gate) and resolves semantic targets with
// upstream's resolver, the same code Saved Steps replays with.
import { elementPath, treeElements, wholeTree, type WireElement } from "../../saved-steps/driver-wire.ts";
import { matchApp, matchElement, matchWindow, resolveStepSoon, type ComputerCaller, type Patience } from "../../saved-steps/resolve.ts";
import type { ActionTool, RecipeStep } from "../../saved-steps/rules.ts";
import type { ElementTarget, SemanticTarget } from "./types.ts";

export type ActOutcome = { ok: true } | { ok: false; error: string; missing?: boolean; gate?: boolean };

export interface ComputerDriver {
  readonly kind: string;
  act(tool: ActionTool, target: SemanticTarget, args: Record<string, unknown>, signal: AbortSignal): Promise<ActOutcome>;
  exists(target: SemanticTarget, signal: AbortSignal): Promise<boolean>;
  /** The element's text value, when the accessibility tree exposes it. */
  read(target: SemanticTarget, signal: AbortSignal): Promise<string | undefined>;
}

const toRecipeStep = (tool: ActionTool, target: SemanticTarget, args: Record<string, unknown>, element?: ElementTarget): RecipeStep => ({
  tool, args, app: target.app, ...(target.window ? { window: target.window } : {}), ...((element ?? target.element) ? { element: element ?? target.element } : {}),
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export class CuaComputerDriver implements ComputerDriver {
  readonly kind = "cua";
  private caller: ComputerCaller;
  private patience: Patience | undefined;
  constructor(caller: ComputerCaller, patience?: Patience) {
    this.caller = caller;
    this.patience = patience;
  }

  async act(tool: ActionTool, target: SemanticTarget, args: Record<string, unknown>, signal: AbortSignal): Promise<ActOutcome> {
    const resolved = await resolveStepSoon(toRecipeStep(tool, target, args), this.caller, signal, this.patience);
    if (!resolved.ok) return { ok: false, error: resolved.error, ...("missing" in resolved && resolved.missing ? { missing: true } : {}), ...(resolved.gate ? { gate: true } : {}) };
    const outcome = await this.caller.call(tool, resolved.args, signal);
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.error, ...(outcome.gate ? { gate: true } : {}) };
  }

  private async elements(target: SemanticTarget, signal: AbortSignal): Promise<WireElement[] | null> {
    const apps = await this.caller.call("list_apps", {}, signal);
    if (!apps.ok) return null;
    const pid = matchApp(apps.structured.apps, target.app);
    if (!pid.ok || !target.window) return null;
    const windows = await this.caller.call("list_windows", { pid: pid.value, on_screen_only: false }, signal);
    if (!windows.ok) return null;
    const windowId = matchWindow(windows.structured.windows, pid.value, target.window);
    if (!windowId.ok) return null;
    const state = await this.caller.call("get_window_state", { pid: pid.value, window_id: windowId.value, include_screenshot: false, tree_format: "elements" }, signal);
    if (!state.ok || !wholeTree(state.structured)) return null;
    return (treeElements(state.structured) ?? []) as WireElement[];
  }

  async exists(target: SemanticTarget, signal: AbortSignal): Promise<boolean> {
    const elements = await this.elements(target, signal);
    if (!elements) return false;
    if (!target.element) return true;
    return matchElement(elements, target.element).ok;
  }

  async read(target: SemanticTarget, signal: AbortSignal): Promise<string | undefined> {
    const elements = await this.elements(target, signal);
    if (!elements || !target.element) return undefined;
    const found = matchElement(elements, target.element);
    if (!found.ok) return undefined;
    const raw = elements.find((element) => element.element_index === found.value.element_index) as unknown;
    return isRecord(raw) && typeof raw.value === "string" ? raw.value : undefined;
  }
}

/** Every element whose role and label match, with its path: adaptive recovery uses it to look for a moved or renamed target. */
export function candidates(elements: readonly WireElement[], role: string): Array<{ label: string; path: string[] }> {
  return elements.filter((element) => element.role === role).map((element) => ({ label: element.label ?? "", path: elementPath(elements, element) ?? [] }));
}

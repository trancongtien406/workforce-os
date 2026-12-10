// Behavior recorder: what a person or an agent did, as semantic events. Secure fields and secret-looking values are
// replaced by a credential placeholder before anything is kept; coordinates and live handles are dropped.
import type { ActionTool } from "../../saved-steps/rules.ts";
import { holdsSecret } from "../secrets.ts";
import type { ElementTarget, SemanticTarget } from "./types.ts";

export interface RawEvent {
  tool: ActionTool;
  app: { bundleId?: string; name?: string };
  window?: { title: string };
  element?: ElementTarget & { secure?: boolean };
  args: Record<string, unknown>;
  /** Elements seen right after the action (a confirmation, the next screen): candidates for postconditions. */
  after?: ElementTarget[];
  durationMs?: number;
  error?: string;
  modelCalls?: number;
}

export interface RecordedEvent { tool: ActionTool; target: SemanticTarget; args: Record<string, unknown>; after: ElementTarget[]; secret: boolean; semantic: boolean; durationMs: number; error?: string; modelCalls: number }

const DROPPED = new Set(["x", "y", "element_token", "element_index", "pid", "window_id", "session", "screenshot"]);
const SECURE_ROLE = /secure|password/i;
export const CREDENTIAL_PLACEHOLDER = "{{credential}}";

export class BehaviorRecorder {
  private events: RecordedEvent[] = [];

  record(raw: RawEvent): RecordedEvent {
    const args: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw.args)) if (!DROPPED.has(key)) args[key] = value;
    const secureField = Boolean(raw.element?.secure || (raw.element && SECURE_ROLE.test(raw.element.role)) || (raw.element && /mật khẩu|password|otp|passcode|pin\b/i.test(raw.element.label)));
    let secret = false;
    for (const key of ["value", "text"]) {
      const value = args[key];
      if (typeof value === "string" && (secureField || holdsSecret(value))) { args[key] = CREDENTIAL_PLACEHOLDER; secret = true; }
    }
    const element = raw.element ? { role: raw.element.role, label: raw.element.label, path: raw.element.path } : undefined;
    const semantic = raw.tool === "launch_app" || raw.tool === "press_key" || raw.tool === "hotkey" || raw.tool === "bring_to_front" || element !== undefined;
    const event: RecordedEvent = {
      tool: raw.tool, target: { app: raw.app, ...(raw.window ? { window: raw.window } : {}), ...(element ? { element } : {}) }, args, after: raw.after ?? [],
      secret, semantic, durationMs: raw.durationMs ?? 0, ...(raw.error ? { error: raw.error } : {}), modelCalls: raw.modelCalls ?? 0,
    };
    this.events.push(event);
    return event;
  }

  recording(): readonly RecordedEvent[] { return this.events; }
}

// Workflow compiler: turns a recording (or an upstream Saved Steps recipe) into a parameterized, semantic workflow
// definition with pre- and postconditions. The result is a draft: it runs in production only after a test and approval.
import type { Recipe } from "../../saved-steps/rules.ts";
import { CREDENTIAL_PLACEHOLDER, type RecordedEvent } from "./recorder.ts";
import type { ArgValue, Condition, ParamSpec, SemanticTarget, Step, WorkflowDefinition } from "./types.ts";
import { validateDefinition, type ValidationResult } from "./program.ts";

export interface CompileInput {
  name: string;
  intent: string;
  recording: readonly RecordedEvent[];
  /** The values the demonstration used for each input, so they become {{params}} instead of constants. */
  exampleInputs: Record<string, string>;
  /** Read steps to append: what the workflow reports back. */
  reads?: Array<{ into: string; target: SemanticTarget; pattern?: string }>;
  sideEffectTools?: readonly string[];
}

export interface CompileReport { result: ValidationResult; dropped: string[]; params: string[] }

const SIDE_EFFECT_LABEL = /(?:^|[^\p{L}])(save|submit|send|confirm|book|pay|delete|create|lưu|gửi|xác nhận|đặt|thanh toán|xóa|tạo)(?=$|[^\p{L}])/iu;

export function compileRecording(input: CompileInput): CompileReport {
  const dropped: string[] = [];
  const steps: Step[] = [];
  const valueToParam = new Map(Object.entries(input.exampleInputs).filter(([, value]) => value.length > 0).map(([name, value]) => [value, name]));
  const usedParams = new Set<string>();
  let credentialParams = 0;
  let previousWindow: string | undefined;

  input.recording.forEach((event, index) => {
    if (event.error) { dropped.push(`#${index} ${event.tool}: failed during recording`); return; }
    if (!event.semantic) { dropped.push(`#${index} ${event.tool}: no semantic target (coordinates only)`); return; }
    const last = steps.at(-1);
    // Typing into the same field twice: only the final value matters.
    if (last?.kind === "action" && last.tool === "set_value" && event.tool === "set_value" && sameTarget(last.target, event.target)) steps.pop();
    if (last?.kind === "action" && last.tool === "bring_to_front" && event.tool === "bring_to_front" && sameTarget(last.target, event.target)) return;
    const args: Record<string, ArgValue> = {};
    for (const [key, value] of Object.entries(event.args)) {
      if (typeof value === "string") {
        if (value === CREDENTIAL_PLACEHOLDER) {
          const name = `credential_${++credentialParams}`;
          args[key] = `{{${name}}}`;
          usedParams.add(name);
          continue;
        }
        const param = valueToParam.get(value);
        if (param) { args[key] = `{{${param}}}`; usedParams.add(param); continue; }
        args[key] = value;
      } else if (typeof value === "number" || typeof value === "boolean" || (Array.isArray(value) && value.every((item) => typeof item === "string"))) {
        args[key] = value as ArgValue;
      }
    }
    const windowKey = event.target.window ? `${event.target.app.bundleId ?? event.target.app.name}|${event.target.window.title}` : undefined;
    const pre: Condition[] = [];
    if (windowKey && windowKey !== previousWindow && event.target.element) pre.push({ kind: "element_exists", target: event.target });
    previousWindow = windowKey ?? previousWindow;
    const post: Condition[] = event.after.slice(0, 1).map((element) => ({ kind: "element_exists", target: { ...event.target, element } }));
    const sideEffect = (input.sideEffectTools ?? ["click", "press_key", "hotkey"]).includes(event.tool) && SIDE_EFFECT_LABEL.test(event.target.element?.label ?? "");
    steps.push({
      kind: "action", id: `s${index + 1}`, tool: event.tool, target: event.target, args, retry: { max: 2, backoffMs: 500 },
      ...(pre.length ? { pre } : {}), ...(post.length ? { post } : {}), ...(sideEffect ? { sideEffect: true, idempotencyKey: `{{run_key}}:s${index + 1}` } : {}),
    });
  });
  for (const read of input.reads ?? []) steps.push({ kind: "read", id: `read_${read.into}`, target: read.target, into: read.into });

  const params: ParamSpec[] = [...usedParams].map((name) => ({ name, type: "string", required: true, ...(name.startsWith("credential_") ? { description: "credential reference id, resolved by the vault at fill time" } : {}) }));
  params.push({ name: "run_key", type: "string", required: true, description: "unique key of this run" });
  const apps = [...new Set(input.recording.map((event) => event.target.app.name ?? event.target.app.bundleId ?? "").filter(Boolean))];
  const definition: WorkflowDefinition = {
    name: input.name, intent: input.intent, apps, params, steps,
    outputs: (input.reads ?? []).map((read) => ({ name: read.into, ...(read.pattern ? { pattern: read.pattern } : {}) })),
  };
  return { result: validateDefinition(definition), dropped, params: params.map((param) => param.name) };
}

const sameTarget = (a: SemanticTarget, b: SemanticTarget) => JSON.stringify(a) === JSON.stringify(b);

/** Lifts an upstream Saved Steps recipe (already semantic and secret-free) into a WorkforceOS workflow draft. */
export function fromSavedStepsRecipe(recipe: Recipe, intent: string): ValidationResult {
  const steps: Step[] = recipe.steps.map((step, index) => ({
    kind: "action", id: `r${index + 1}`, tool: step.tool,
    target: { app: step.app ?? { name: "unknown" }, ...(step.window ? { window: step.window } : {}), ...(step.element ? { element: step.element } : {}) },
    args: Object.fromEntries(Object.entries(step.args).filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")) as Record<string, ArgValue>,
    retry: { max: 1, backoffMs: 500 },
  }));
  return validateDefinition({ name: recipe.request.slice(0, 200) || "Saved steps", intent, apps: [...new Set(recipe.steps.map((step) => step.app?.name ?? step.app?.bundleId ?? "").filter(Boolean))], params: [], steps, outputs: [] });
}

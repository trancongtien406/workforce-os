// Validates a workflow definition and lowers it to a flat program, so the executor's whole state is one program counter
// plus variables: a checkpoint restores exactly where a crash left off.
import { z } from "zod";
import { holdsSecret } from "../secrets.ts";
import type { Condition, Op, Program, Step, WorkflowDefinition } from "./types.ts";

const element = z.object({ role: z.string().min(1), label: z.string(), path: z.array(z.string()) });
const target = z.object({
  app: z.object({ bundleId: z.string().optional(), name: z.string().optional() }).refine((app) => Boolean(app.bundleId || app.name), "target needs its app"),
  window: z.object({ title: z.string() }).optional(),
  element: element.optional(),
  alternates: z.array(element).optional(),
}).strict();
const condition: z.ZodType<Condition> = z.lazy(() => z.union([
  z.object({ kind: z.literal("element_exists"), target }),
  z.object({ kind: z.literal("element_absent"), target }),
  z.object({ kind: z.literal("var_equals"), name: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }),
  z.object({ kind: z.literal("var_matches"), name: z.string(), pattern: z.string() }),
  z.object({ kind: z.literal("not"), condition }),
]));
const argValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const COORDINATE_ARGS = ["x", "y", "element_token", "element_index", "pid", "window_id"];
const id = z.string().regex(/^[a-z0-9_-]{1,64}$/i);
const step: z.ZodType<Step> = z.lazy(() => z.union([
  z.object({
    kind: z.literal("action"), id, tool: z.enum(["click", "double_click", "right_click", "type_text", "set_value", "press_key", "scroll", "launch_app", "bring_to_front", "hotkey"]),
    target, args: z.record(z.string(), argValue).optional().refine((args) => !args || Object.keys(args).every((key) => !COORDINATE_ARGS.includes(key)), "workflows address elements semantically, never by coordinates or live handles"),
    sideEffect: z.boolean().optional(), idempotencyKey: z.string().optional(), retry: z.object({ max: z.number().int().min(0).max(5), backoffMs: z.number().int().min(0).max(60_000) }).optional(),
    pre: z.array(condition).optional(), post: z.array(condition).optional(), compensate: z.array(step).optional(),
  }).strict(),
  z.object({ kind: z.literal("read"), id, target, into: z.string().regex(/^[a-z_][a-z0-9_]*$/i) }).strict(),
  z.object({ kind: z.literal("wait"), id, until: condition, timeoutMs: z.number().int().positive().max(600_000), pollMs: z.number().int().positive().optional() }).strict(),
  z.object({ kind: z.literal("assert"), id, condition, message: z.string() }).strict(),
  z.object({ kind: z.literal("approval"), id, action: z.string(), summary: z.string() }).strict(),
  z.object({ kind: z.literal("checkpoint"), id }).strict(),
  z.object({ kind: z.literal("branch"), id, if: condition, whenTrue: z.array(step), whenFalse: z.array(step).optional() }).strict(),
  z.object({ kind: z.literal("loop"), id, over: z.string(), as: z.string(), body: z.array(step), maxIterations: z.number().int().positive().max(1000) }).strict(),
]));
export const definitionSchema = z.object({
  name: z.string().min(1).max(200), intent: z.string().regex(/^[a-z0-9_.-]{1,100}$/), description: z.string().max(4000).optional(),
  apps: z.array(z.string()).max(20),
  params: z.array(z.object({ name: z.string().regex(/^[a-z_][a-z0-9_]*$/i), type: z.enum(["string", "number", "boolean", "string[]"]), required: z.boolean(), pattern: z.string().optional(), description: z.string().optional(), secret: z.literal(false).optional() })),
  steps: z.array(step).min(1),
  outputs: z.array(z.object({ name: z.string(), pattern: z.string().optional() })),
});

export type ValidationResult = { ok: true; definition: WorkflowDefinition } | { ok: false; errors: string[] };

export function validateDefinition(raw: unknown): ValidationResult {
  const parsed = definitionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) };
  const definition = parsed.data as WorkflowDefinition;
  const errors: string[] = [];
  if (holdsSecret(JSON.stringify(definition))) errors.push("a workflow may not embed passwords, OTPs or credentials; use a credential reference parameter");
  const ids = new Set<string>();
  const declared = new Set(definition.params.map((param) => param.name));
  const visit = (steps: Step[], scope: Set<string>) => {
    for (const s of steps) {
      if (ids.has(s.id)) errors.push(`duplicate step id ${s.id}`);
      ids.add(s.id);
      if (s.kind === "action") {
        for (const value of Object.values(s.args ?? {})) for (const ref of templateRefs(value)) if (!scope.has(ref)) errors.push(`step ${s.id} uses undeclared {{${ref}}}`);
        if (s.compensate) visit(s.compensate, scope);
      }
      if (s.kind === "read") scope.add(s.into);
      if (s.kind === "branch") { visit(s.whenTrue, new Set(scope)); visit(s.whenFalse ?? [], new Set(scope)); }
      if (s.kind === "loop") { if (!scope.has(s.over)) errors.push(`loop ${s.id} iterates undeclared ${s.over}`); visit(s.body, new Set([...scope, s.as])); }
    }
  };
  visit(definition.steps, new Set(declared));
  return errors.length ? { ok: false, errors } : { ok: true, definition };
}

export function templateRefs(value: unknown): string[] {
  const text = Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "";
  return [...text.matchAll(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi)].map((match) => match[1]!);
}

export function compileProgram(definition: WorkflowDefinition): Program {
  const ops: Op[] = [];
  const emit = (steps: Step[]) => {
    for (const s of steps) {
      switch (s.kind) {
        case "action": ops.push({ op: "action", step: s }); break;
        case "read": ops.push({ op: "read", step: s }); break;
        case "wait": ops.push({ op: "wait", step: s }); break;
        case "assert": ops.push({ op: "assert", step: s }); break;
        case "approval": ops.push({ op: "approval", step: s }); break;
        case "checkpoint": ops.push({ op: "checkpoint", id: s.id }); break;
        case "branch": {
          const jump: Op = { op: "jump_unless", condition: s.if, target: -1, id: s.id };
          ops.push(jump);
          emit(s.whenTrue);
          if (s.whenFalse?.length) {
            const skip: Op = { op: "jump", target: -1, id: `${s.id}:end` };
            ops.push(skip);
            jump.target = ops.length;
            emit(s.whenFalse);
            skip.target = ops.length;
          } else {
            jump.target = ops.length;
          }
          break;
        }
        case "loop": {
          const head = ops.length;
          const next: Op = { op: "loop_next", id: s.id, over: s.over, as: s.as, maxIterations: s.maxIterations, exit: -1 };
          ops.push(next);
          emit(s.body);
          ops.push({ op: "jump", target: head, id: `${s.id}:repeat` });
          next.exit = ops.length;
          break;
        }
      }
    }
  };
  emit(definition.steps);
  return { ops, definition };
}

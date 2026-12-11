// Workflow definitions (what a person or the compiler writes) and programs (what the executor runs).
import type { ActionTool } from "../../saved-steps/rules.ts";

export interface ElementTarget { role: string; label: string; path: string[] }
/** A semantic UI target: app, window and accessibility element. Never screen coordinates. */
export interface SemanticTarget {
  app: { bundleId?: string; name?: string };
  window?: { title: string };
  element?: ElementTarget;
  /** Fallback element identities adaptive recovery may try when the primary one is gone (a renamed button). */
  alternates?: ElementTarget[];
}

export type Condition =
  | { kind: "element_exists"; target: SemanticTarget }
  | { kind: "element_absent"; target: SemanticTarget }
  | { kind: "var_equals"; name: string; value: string | number | boolean }
  | { kind: "var_matches"; name: string; pattern: string }
  | { kind: "not"; condition: Condition };

export type ArgValue = string | number | boolean | string[];

export type Step =
  | { kind: "action"; id: string; tool: ActionTool; target: SemanticTarget; args?: Record<string, ArgValue>; sideEffect?: boolean;
      /** Template for the side-effect key ({{param}} allowed). Two runs with the same key never repeat the effect. */
      idempotencyKey?: string; retry?: { max: number; backoffMs: number }; pre?: Condition[]; post?: Condition[];
      /** Steps that undo this one if the workflow fails after it ran. */
      compensate?: Step[] }
  | { kind: "read"; id: string; target: SemanticTarget; into: string }
  | { kind: "wait"; id: string; until: Condition; timeoutMs: number; pollMs?: number }
  | { kind: "assert"; id: string; condition: Condition; message: string }
  | { kind: "approval"; id: string; action: string; summary: string }
  | { kind: "checkpoint"; id: string }
  | { kind: "branch"; id: string; if: Condition; whenTrue: Step[]; whenFalse?: Step[] }
  | { kind: "loop"; id: string; over: string; as: string; body: Step[]; maxIterations: number };

export interface ParamSpec { name: string; type: "string" | "number" | "boolean" | "string[]"; required: boolean; pattern?: string; description?: string; secret?: false }

export interface WorkflowDefinition {
  name: string;
  intent: string;
  description?: string;
  apps: string[];
  params: ParamSpec[];
  steps: Step[];
  /** Variables (from read steps) that must exist and match before the run counts as done. */
  outputs: Array<{ name: string; pattern?: string }>;
}

export type Op =
  | { op: "action"; step: Extract<Step, { kind: "action" }> }
  | { op: "read"; step: Extract<Step, { kind: "read" }> }
  | { op: "wait"; step: Extract<Step, { kind: "wait" }> }
  | { op: "assert"; step: Extract<Step, { kind: "assert" }> }
  | { op: "approval"; step: Extract<Step, { kind: "approval" }> }
  | { op: "checkpoint"; id: string }
  | { op: "jump_unless"; condition: Condition; target: number; id: string }
  | { op: "jump"; target: number; id: string }
  | { op: "loop_next"; id: string; over: string; as: string; maxIterations: number; exit: number };

export interface Program { ops: Op[]; definition: WorkflowDefinition }

// WorkforceOS wire types shared by the server (server/workforce/) and the UI (src/workforce/).
// Copyright 2026 Tiến Trần Công and WorkforceOS contributors. Licensed under the Apache License, Version 2.0.

export const TASK_STATES = [
  "RECEIVED", "QUEUED", "PLANNING", "WAITING_INPUT", "WAITING_APPROVAL", "RUNNING", "WAITING_EXTERNAL", "PAUSED",
  "BLOCKED", "RETRYING", "VALIDATING", "ESCALATED", "COMPLETED", "FAILED", "CANCELLED",
] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const TERMINAL_TASK_STATES: readonly TaskState[] = ["COMPLETED", "FAILED", "CANCELLED"];

export const EMPLOYEE_STATES = [
  "Offline", "Starting", "Idle", "Observing", "Working", "WaitingInput", "WaitingApproval", "WaitingExternal", "Paused",
  "HumanControlled", "Blocked", "Error",
] as const;
export type EmployeeState = (typeof EMPLOYEE_STATES)[number];

export const COGNITIVE_LEVELS = ["L0", "L1", "L2", "L3", "L4", "L5"] as const;
export type CognitiveLevel = (typeof COGNITIVE_LEVELS)[number];

export const AUTONOMY_LEVELS = ["supervised", "approval_for_sensitive", "autonomous_in_scope"] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const SENSITIVE_ACTIONS = [
  "payment", "money_transfer", "refund", "contract_sign", "data_delete", "permission_change", "sensitive_data_export",
  "policy_change", "commitment_beyond_authority", "irreversible",
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];

export const ROLE_TEMPLATE_IDS = ["general_assistant", "receptionist", "accountant", "sales", "blank"] as const;
export type RoleTemplateId = (typeof ROLE_TEMPLATE_IDS)[number];

export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface WorkSchedule {
  timezone: string;
  /** Days 0 (Sunday) to 6, each with "HH:MM-HH:MM" shifts; empty means always on. */
  shifts: Array<{ days: number[]; start: string; end: string }>;
}

export interface EmployeeScope {
  allowedApps: string[];
  allowedDomains: string[];
  allowedFolders: string[];
}

export interface EmployeeView {
  id: string;
  orgId: string;
  name: string;
  avatar: string;
  roleTemplate: RoleTemplateId;
  roleTitle: string;
  roleDescription: string;
  responsibilities: string[];
  skills: string[];
  departmentId: string | null;
  runtime: { engine: string; model: string };
  computerId: string | null;
  schedule: WorkSchedule;
  scope: EmployeeScope;
  autonomy: AutonomyLevel;
  approvalPolicy: { requireApprovalFor: SensitiveAction[] };
  state: EmployeeState;
  stateReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateEmployeeInput {
  name: string;
  avatar?: string;
  roleTemplate: RoleTemplateId;
  roleTitle?: string;
  roleDescription?: string;
  responsibilities?: string[];
  skills?: string[];
  departmentId?: string | null;
  runtime?: { engine: string; model: string };
  computerId?: string | null;
  schedule?: WorkSchedule;
  scope?: Partial<EmployeeScope>;
  autonomy?: AutonomyLevel;
  approvalPolicy?: { requireApprovalFor: SensitiveAction[] };
}

export interface TaskEventView {
  seq: number;
  at: number;
  from: TaskState | null;
  to: TaskState;
  reason: string;
  actor: string;
}

export interface TaskView {
  id: string;
  orgId: string;
  /** Optimistic concurrency: bumps on every change. */
  version: number;
  title: string;
  description: string;
  source: string;
  priority: TaskPriority;
  state: TaskState;
  employeeId: string | null;
  parentId: string | null;
  dependsOn: string[];
  deadlineAt: number | null;
  slaMs: number | null;
  level: CognitiveLevel | null;
  attempts: number;
  checkpoint: unknown;
  evidence: unknown[];
  output: unknown;
  idempotencyKey: string | null;
  stateEnteredAt: number;
  createdAt: number;
  updatedAt: number;
  events?: TaskEventView[];
}

export interface ApprovalView {
  id: string;
  orgId: string;
  taskId: string | null;
  employeeId: string | null;
  action: string;
  summary: string;
  /** The lowest role that may decide it. */
  requiredRole: "viewer" | "operator" | "manager" | "admin" | "owner";
  status: "pending" | "approved" | "rejected" | "expired";
  requestedAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  reason: string | null;
}

export interface MetricsView {
  tasksTotal: number;
  tasksCompleted: number;
  tasksFailed: number;
  llmCalls: number;
  /** null when any completed task's provider gave no token usage: never estimated. */
  tokensPerSuccessfulTask: number | null;
  tokensKnown: boolean;
  llmCallsPerTask: number | null;
  zeroLlmCompletionRate: number | null;
  workflowReuseRate: number | null;
  humanInterventionRate: number | null;
}

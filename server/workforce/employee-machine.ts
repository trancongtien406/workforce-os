import type { EmployeeState } from "../../shared/workforce/types.ts";

const SUPERVISION: EmployeeState[] = ["Paused", "HumanControlled", "Error", "Offline"];

export const EMPLOYEE_TRANSITIONS: Readonly<Record<EmployeeState, readonly EmployeeState[]>> = {
  Offline: ["Starting"],
  Starting: ["Idle", "Error", "Offline", "Paused"],
  Idle: ["Observing", "Working", "Blocked", ...SUPERVISION],
  Observing: ["Idle", "Working", "Blocked", ...SUPERVISION],
  Working: ["Idle", "Observing", "WaitingInput", "WaitingApproval", "WaitingExternal", "Blocked", ...SUPERVISION],
  WaitingInput: ["Working", "Idle", "Blocked", ...SUPERVISION],
  WaitingApproval: ["Working", "Idle", "Blocked", ...SUPERVISION],
  WaitingExternal: ["Working", "Idle", "Blocked", ...SUPERVISION],
  Paused: ["Idle", "Offline", "HumanControlled"],
  HumanControlled: ["Idle", "Working", "Paused", "Offline"],
  Blocked: ["Idle", "Working", ...SUPERVISION],
  Error: ["Starting", "Offline", "Paused"],
};

export const canEmployeeTransition = (from: EmployeeState, to: EmployeeState): boolean => EMPLOYEE_TRANSITIONS[from].includes(to);

/** States in which the employee's hands are off the computer: no action may be dispatched for it. */
export const HANDS_OFF: ReadonlySet<EmployeeState> = new Set(["Offline", "Starting", "Paused", "HumanControlled", "Error"]);

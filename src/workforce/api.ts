// Calls to the WorkforceOS server API (/api/workforce). Errors carry the server's own message.
import { serverFetch } from "@/lib/relay-server";
import type { ConnectionView, ControlMode, ConversationView, DraftView, MessageView, MessagingPolicy } from "../../shared/workforce/messaging";
import type { TaskEventView, ApprovalView, CreateEmployeeInput, EmployeeState, EmployeeView, MetricsView, TaskPriority, TaskState, TaskView } from "../../shared/workforce/types";

export interface Overview { org: { id: string; name: string; killSwitch: boolean }; employees: EmployeeView[]; tasks: TaskView[]; approvals: ApprovalView[]; metrics: MetricsView }

export interface CommsOverview { connections: ConnectionView[]; conversations: ConversationView[]; policy: MessagingPolicy; drafts: DraftView[] }
export interface ConversationDetail { conversation: ConversationView; messages: MessageView[]; drafts: DraftView[]; connection: ConnectionView }

async function call<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const response = await serverFetch(`/api/workforce${path}`, init ? { method: init.method, headers: { "content-type": "application/json" }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) } : undefined);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

export const workforceApi = {
  overview: () => call<Overview>(""),
  me: () => call<{ user: { id: string; name: string; role: string } | null; identity: string }>("/me"),
  task: (id: string) => call<{ task: TaskView; events: TaskEventView[] }>(`/tasks/${encodeURIComponent(id)}`),
  createEmployee: (input: CreateEmployeeInput) => call<{ employee: EmployeeView }>("/employees", { method: "POST", body: input }),
  setEmployeeState: (id: string, state: EmployeeState) => call<{ employee: EmployeeView }>(`/employees/${encodeURIComponent(id)}/state`, { method: "POST", body: { state } }),
  createTask: (input: { title: string; employeeId?: string; priority: TaskPriority }) => call<{ task: TaskView }>("/tasks", { method: "POST", body: input }),
  transitionTask: (task: TaskView, to: TaskState) => call<{ task: TaskView }>(`/tasks/${encodeURIComponent(task.id)}/transition`, { method: "POST", body: { to, expectedVersion: task.version, reason: "quản lý thao tác trên Trung tâm công việc" } }),
  decideApproval: (id: string, approve: boolean) => call<{ approval: ApprovalView }>(`/approvals/${encodeURIComponent(id)}/decide`, { method: "POST", body: { approve } }),
  comms: () => call<CommsOverview>("/comms"),
  conversation: (id: string) => call<ConversationDetail>(`/comms/conversations/${encodeURIComponent(id)}`),
  createDraft: (conversationId: string, text: string) => call<{ draft: DraftView }>(`/comms/conversations/${encodeURIComponent(conversationId)}/drafts`, { method: "POST", body: { text } }),
  submitDraft: (id: string) => call<{ draft: DraftView }>(`/comms/drafts/${encodeURIComponent(id)}/submit`, { method: "POST" }),
  sendDraft: (id: string) => call<{ draft: DraftView }>(`/comms/drafts/${encodeURIComponent(id)}/send`, { method: "POST" }),
  setControl: (conversationId: string, control: ControlMode) => call<{ conversation: ConversationView }>(`/comms/conversations/${encodeURIComponent(conversationId)}/control`, { method: "POST", body: { control, reason: "quản lý đổi trên Không gian tin nhắn" } }),
  killSwitch: (on: boolean) => call<{ org: Overview["org"] }>("/kill-switch", { method: "POST", body: { on } }),
};

/** The next state a manager's button moves an employee to, following the employee state machine. */
export function employeeControls(state: EmployeeState): Array<{ label: "start" | "pause" | "resume" | "stop"; to: EmployeeState }> {
  switch (state) {
    case "Offline": return [{ label: "start", to: "Starting" }];
    case "Starting": return [{ label: "start", to: "Idle" }, { label: "stop", to: "Offline" }];
    case "Paused": return [{ label: "resume", to: "Idle" }, { label: "stop", to: "Offline" }];
    case "Error": case "Blocked": return [{ label: "stop", to: "Offline" }];
    case "HumanControlled": return [];
    default: return [{ label: "pause", to: "Paused" }];
  }
}

import { useState } from "react";
import type { ApprovalView, EmployeeView, TaskPriority, TaskState, TaskView } from "../../shared/workforce/types";
import { TASK_PRIORITIES, TERMINAL_TASK_STATES } from "../../shared/workforce/types";
import { PRIORITY_VI, TASK_STATE_VI, VI } from "./strings";

const GROUPS: Array<{ label: string; states: TaskState[] }> = [
  { label: "Đang xử lý", states: ["PLANNING", "RUNNING", "VALIDATING", "RETRYING"] },
  { label: "Đang chờ", states: ["RECEIVED", "QUEUED", "WAITING_INPUT", "WAITING_APPROVAL", "WAITING_EXTERNAL", "PAUSED", "BLOCKED", "ESCALATED"] },
  { label: "Đã xong", states: ["COMPLETED", "FAILED", "CANCELLED"] },
];

/** Buttons the manager gets on a task, each a legal move of the task state machine. */
export function taskActions(task: TaskView): Array<{ label: string; to: TaskState }> {
  if ((TERMINAL_TASK_STATES as readonly TaskState[]).includes(task.state)) return [];
  const actions: Array<{ label: string; to: TaskState }> = [];
  if (task.state === "RECEIVED") actions.push({ label: "Đưa vào hàng đợi", to: "QUEUED" });
  if (["QUEUED", "PLANNING", "RUNNING", "WAITING_INPUT", "WAITING_APPROVAL", "WAITING_EXTERNAL", "RETRYING", "BLOCKED", "ESCALATED", "VALIDATING"].includes(task.state)) actions.push({ label: VI.pause, to: "PAUSED" });
  if (task.state === "PAUSED") actions.push({ label: VI.resume, to: "QUEUED" });
  actions.push({ label: VI.cancel, to: "CANCELLED" });
  return actions;
}

export function TaskCenter({ tasks, employees, approvals, onTransition, onDecide, onCreate, onOpen }: {
  tasks: TaskView[]; employees: EmployeeView[]; approvals: ApprovalView[];
  onTransition: (task: TaskView, to: TaskState) => void; onDecide: (approval: ApprovalView, approve: boolean) => void;
  onCreate: (input: { title: string; employeeId?: string; priority: TaskPriority }) => void;
  onOpen?: (task: TaskView) => void;
}) {
  const [title, setTitle] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const names = new Map(employees.map((employee) => [employee.id, employee.name]));
  return (
    <div data-workforce-tasks="" className="flex flex-col gap-5">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (!title.trim()) return; onCreate({ title: title.trim(), priority, ...(employeeId ? { employeeId } : {}) }); setTitle(""); }}>
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[12px] text-ink-secondary">{VI.taskTitle}
          <input value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} className="ui-input rounded-lg px-3 py-2 text-[14px] text-ink" placeholder="Trả lời khách hỏi phòng trống ngày 20/12" />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">{VI.assignTo}
          <select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} className="ui-input rounded-lg px-2 py-2 text-[13px] text-ink">
            <option value="">{VI.unassigned}</option>
            {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">{VI.priority}
          <select value={priority} onChange={(event) => setPriority(event.target.value as TaskPriority)} className="ui-input rounded-lg px-2 py-2 text-[13px] text-ink">
            {TASK_PRIORITIES.map((value) => <option key={value} value={value}>{PRIORITY_VI[value]}</option>)}
          </select>
        </label>
        <button type="submit" disabled={!title.trim()} className="ui-button ui-button-sm ui-button-primary rounded-full px-3">{VI.newTask}</button>
      </form>
      {approvals.length > 0 && (
        <section data-workforce-approvals="" className="flex flex-col gap-2">
          <h3 className="text-[13px] font-semibold text-ink">{VI.tabs.approvals}</h3>
          {approvals.map((approval) => (
            <div key={approval.id} data-approval={approval.id} className="flex items-center gap-3 rounded-xl border border-warning/40 bg-warning/5 px-3 py-2">
              <p className="min-w-0 flex-1 truncate text-[13px] text-ink">{approval.summary}{approval.employeeId ? ` · ${names.get(approval.employeeId) ?? ""}` : ""}</p>
              <button type="button" onClick={() => onDecide(approval, true)} className="ui-button ui-button-sm ui-button-primary rounded-full px-3 text-[12px]">{VI.approve}</button>
              <button type="button" onClick={() => onDecide(approval, false)} className="ui-button ui-button-sm rounded-full px-3 text-[12px]">{VI.reject}</button>
            </div>
          ))}
        </section>
      )}
      {!tasks.length ? <p data-workforce-empty="tasks" className="px-6 py-10 text-center text-[14px] text-ink-secondary">{VI.noTasks}</p> : GROUPS.map((group) => {
        const rows = tasks.filter((task) => group.states.includes(task.state));
        if (!rows.length) return null;
        return (
          <section key={group.label} className="flex flex-col gap-1">
            <h3 className="text-[13px] font-semibold text-ink">{group.label} <span className="font-normal text-ink-secondary">({rows.length})</span></h3>
            <ul className="flex flex-col divide-y divide-hairline/40 rounded-2xl border border-hairline/50 bg-card/40">
              {rows.map((task) => (
                <li key={task.id} data-task={task.id} data-task-state={task.state} className="flex items-center gap-3 px-3 py-2.5">
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${task.priority === "urgent" || task.priority === "high" ? "bg-danger/15 text-danger" : "bg-ink/[0.06] text-ink-secondary"}`}>{PRIORITY_VI[task.priority]}</span>
                  <div className="min-w-0 flex-1">
                    <button type="button" data-open-task={task.id} onClick={() => onOpen?.(task)} className="block max-w-full truncate text-start text-[13px] text-ink hover:underline">{task.title}</button>
                    <p className="truncate text-[11px] text-ink-secondary">{TASK_STATE_VI[task.state]} · {task.employeeId ? names.get(task.employeeId) ?? task.employeeId : VI.unassigned}</p>
                  </div>
                  {taskActions(task).map((action) => <button key={action.to} type="button" onClick={() => onTransition(task, action.to)} className="ui-button ui-button-sm rounded-full px-2.5 text-[12px]">{action.label}</button>)}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

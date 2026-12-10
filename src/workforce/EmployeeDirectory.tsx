import type { EmployeeState, EmployeeView, TaskView } from "../../shared/workforce/types";
import { roleTemplate } from "../../shared/workforce/templates";
import { employeeControls } from "./api";
import { ROLE_ICONS } from "./icons";
import { EMPLOYEE_STATE_VI, TASK_STATE_VI, VI } from "./strings";

const STATE_TONE: Partial<Record<EmployeeState, string>> = { Working: "bg-accent/15 text-accent", Idle: "bg-success/15 text-success", Error: "bg-danger/15 text-danger", Blocked: "bg-danger/15 text-danger", Paused: "bg-warning/15 text-warning", WaitingApproval: "bg-warning/15 text-warning" };

export function EmployeeDirectory({ employees, tasks, onState, busy }: { employees: EmployeeView[]; tasks: TaskView[]; onState: (employee: EmployeeView, to: EmployeeState) => void; busy?: string | null }) {
  if (!employees.length) return <p data-workforce-empty="employees" className="px-6 py-16 text-center text-[14px] text-ink-secondary">{VI.noEmployees}</p>;
  return (
    <ul data-workforce-directory="" className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
      {employees.map((employee) => {
        const template = roleTemplate(employee.roleTemplate);
        const Icon = ROLE_ICONS[template.icon];
        const current = tasks.find((task) => task.employeeId === employee.id && !["COMPLETED", "FAILED", "CANCELLED"].includes(task.state));
        return (
          <li key={employee.id} data-employee={employee.id} className="flex flex-col gap-3 rounded-2xl border border-hairline/50 bg-card/40 p-4">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent"><Icon size={18} aria-hidden="true" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold text-ink">{employee.name}</p>
                <p className="truncate text-[12px] text-ink-secondary">{employee.roleTitle}</p>
              </div>
              <span data-employee-state={employee.state} className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${STATE_TONE[employee.state] ?? "bg-ink/[0.06] text-ink-secondary"}`}>{EMPLOYEE_STATE_VI[employee.state]}</span>
            </div>
            <p className="line-clamp-2 min-h-[2lh] text-[12px] text-ink-secondary">{current ? `${TASK_STATE_VI[current.state]}: ${current.title}` : employee.responsibilities.slice(0, 3).join(" · ")}</p>
            <div className="flex flex-wrap gap-2">
              {employeeControls(employee.state).map((control) => (
                <button key={control.to} type="button" disabled={busy === employee.id} onClick={() => onState(employee, control.to)} className="ui-button ui-button-sm rounded-full px-3 text-[12px]">{VI[control.label]}</button>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

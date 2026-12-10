import { useCallback, useEffect, useState, type ReactNode } from "react";
import { OctagonX, Plus, UsersRound } from "lucide-react";
import type { MetricsView } from "../../shared/workforce/types";
import { workforceApi, type Overview } from "./api";
import { CreateEmployeeDialog } from "./CreateEmployeeDialog";
import { EmployeeDirectory } from "./EmployeeDirectory";
import { VI } from "./strings";
import { TaskCenter } from "./TaskCenter";
import { TaskDetail } from "./TaskDetail";
import { CommsWorkspace } from "./CommsWorkspace";

export type WorkforceTab = "employees" | "tasks" | "messages";
import type { TaskEventView, TaskView } from "../../shared/workforce/types";

const POLL_MS = 5000;

export function MetricsStrip({ metrics }: { metrics: MetricsView }) {
  const percent = (value: number | null) => (value === null ? VI.metrics.unknown : `${Math.round(value * 100)}%`);
  const items: Array<[string, string]> = [
    [VI.metrics.completed, String(metrics.tasksCompleted)],
    [VI.metrics.failed, String(metrics.tasksFailed)],
    [VI.metrics.llmCalls, String(metrics.llmCalls)],
    // Never estimated: unknown when a provider gave no token counts.
    [VI.metrics.tokens, metrics.tokensPerSuccessfulTask === null ? VI.metrics.unknown : String(Math.round(metrics.tokensPerSuccessfulTask))],
    [VI.metrics.zeroLlm, percent(metrics.zeroLlmCompletionRate)],
  ];
  return (
    <dl data-workforce-metrics="" className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
      {items.map(([label, value]) => <div key={label} className="rounded-xl border border-hairline/50 bg-card/40 px-3 py-2"><dt className="text-[11px] text-ink-secondary">{label}</dt><dd className="text-[16px] font-semibold text-ink">{value}</dd></div>)}
    </dl>
  );
}

export const ROLE_VI: Record<string, string> = { owner: "Chủ sở hữu", admin: "Quản trị", manager: "Quản lý", operator: "Vận hành", viewer: "Chỉ xem" };

export function WorkforceView({ data, tab, onTab, messages, onCreateOpen, actions, me, detail, onOpenTask, onCloseTask }: {
  data: Overview; tab: WorkforceTab; onTab: (tab: WorkforceTab) => void; messages?: ReactNode; onCreateOpen: () => void;
  me?: { name: string; role: string } | null; detail?: { task: TaskView; events: TaskEventView[] } | null; onOpenTask?: (task: TaskView) => void; onCloseTask?: () => void;
  actions: { state: Parameters<typeof EmployeeDirectory>[0]["onState"]; transition: Parameters<typeof TaskCenter>[0]["onTransition"]; decide: Parameters<typeof TaskCenter>[0]["onDecide"]; create: Parameters<typeof TaskCenter>[0]["onCreate"]; kill: (on: boolean) => void };
}) {
  return (
    <div data-workforce-page="" className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-6">
      <header className="flex flex-wrap items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-2xl bg-accent/10 text-accent"><UsersRound size={18} aria-hidden="true" /></span>
        <div className="min-w-0 flex-1"><h1 className="text-[18px] font-semibold text-ink">{VI.title} · {data.org.name}</h1><p className="text-[13px] text-ink-secondary">{VI.subtitle}{me ? ` · Bạn: ${me.name} (${ROLE_VI[me.role] ?? me.role})` : ""}</p></div>
        <button type="button" onClick={() => actions.kill(!data.org.killSwitch)} className="ui-button ui-button-sm flex items-center gap-1.5 rounded-full px-3 text-[12px] text-danger"><OctagonX size={14} aria-hidden="true" />{data.org.killSwitch ? VI.killSwitchOff : VI.killSwitchOn}</button>
        <button type="button" onClick={onCreateOpen} className="ui-button ui-button-sm ui-button-primary flex items-center gap-1.5 rounded-full px-3 text-[12px]"><Plus size={14} aria-hidden="true" />{VI.createEmployee}</button>
      </header>
      {data.org.killSwitch && <p role="alert" className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger">{VI.killSwitchActive}</p>}
      <MetricsStrip metrics={data.metrics} />
      <div role="tablist" className="flex gap-1 border-b border-hairline/50">
        {(["employees", "tasks", "messages"] as const).map((id) => (
          <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => onTab(id)} className={`-mb-px border-b-2 px-3 py-2 text-[13px] ${tab === id ? "border-accent font-medium text-ink" : "border-transparent text-ink-secondary"}`}>
            {VI.tabs[id]}{id === "tasks" && data.approvals.length ? ` · ${data.approvals.length} ${VI.tabs.approvals.toLowerCase()}` : ""}
          </button>
        ))}
      </div>
      {tab === "messages" ? messages : tab === "employees"
        ? <EmployeeDirectory employees={data.employees} tasks={data.tasks} onState={actions.state} />
        : (
          <div className={detail ? "grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]" : ""}>
            <TaskCenter tasks={data.tasks} employees={data.employees} approvals={data.approvals} onTransition={actions.transition} onDecide={actions.decide} onCreate={actions.create} {...(onOpenTask ? { onOpen: onOpenTask } : {})} />
            {detail && <TaskDetail task={detail.task} events={detail.events} employeeName={data.employees.find((employee) => employee.id === detail.task.employeeId)?.name ?? null} onClose={() => onCloseTask?.()} />}
          </div>
        )}
    </div>
  );
}

export function WorkforcePage({ initialTab = "employees", initialTask, initialConversation }: { initialTab?: WorkforceTab; initialTask?: string; initialConversation?: string } = {}) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<WorkforceTab>(initialTab);
  const [creating, setCreating] = useState(false);
  const [me, setMe] = useState<{ name: string; role: string } | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(initialTask ?? null);
  const [detail, setDetail] = useState<{ task: TaskView; events: TaskEventView[] } | null>(null);
  useEffect(() => { void workforceApi.me().then((result) => setMe(result.user), () => setMe(null)); }, []);
  const load = useCallback(async () => {
    try {
      setData(await workforceApi.overview());
      setError(null);
    } catch (failure) {
      setError((failure as Error).message);
    }
  }, []);
  useEffect(() => {
    if (!openTask) { setDetail(null); return; }
    void workforceApi.task(openTask).then(setDetail, (failure: Error) => setError(failure.message));
  }, [openTask, data]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  const run = (work: Promise<unknown>) => void work.then(load, (failure: Error) => setError(failure.message));
  if (!data) return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-[14px] text-ink-secondary">
      {error ? <span>{VI.loadFailed} {error} <button type="button" className="ui-button ui-button-sm rounded-full px-3" onClick={() => void load()}>{VI.retry}</button></span> : "…"}
    </div>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {error && <p role="alert" className="mx-auto mt-4 max-w-5xl rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</p>}
      <WorkforceView data={data} tab={tab} onTab={setTab} messages={<CommsWorkspace employees={data.employees} {...(initialConversation ? { initialConversation } : {})} />} onCreateOpen={() => setCreating(true)} me={me} detail={detail} onOpenTask={(task) => setOpenTask(task.id)} onCloseTask={() => setOpenTask(null)} actions={{
        state: (employee, to) => run(workforceApi.setEmployeeState(employee.id, to)),
        transition: (task, to) => run(workforceApi.transitionTask(task, to)),
        decide: (approval, approve) => run(workforceApi.decideApproval(approval.id, approve)),
        create: (input) => run(workforceApi.createTask(input)),
        kill: (on) => run(workforceApi.killSwitch(on)),
      }} />
      {creating && <CreateEmployeeDialog onClose={() => setCreating(false)} onCreate={async (input) => { await workforceApi.createEmployee(input); await load(); }} />}
    </div>
  );
}

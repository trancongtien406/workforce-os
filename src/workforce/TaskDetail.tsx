import { X } from "lucide-react";
import type { TaskEventView, TaskView } from "../../shared/workforce/types";
import { PRIORITY_VI, TASK_STATE_VI, VI } from "./strings";

const EVIDENCE_VI: Record<string, string> = { app_state: "Trạng thái ứng dụng", output: "Kết quả", screenshot: "Ảnh màn hình", verification: "Kiểm tra", human_confirmation: "Người xác nhận", workflow_execution: "Lượt chạy quy trình" };

export const formatTime = (at: number) => new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Ho_Chi_Minh" }).format(at);

function actorVi(actor: string): string {
  if (actor.startsWith("user:")) return "Người dùng";
  if (actor.startsWith("employee:")) return "Nhân viên AI";
  return "Hệ thống";
}

/** One task: its timeline of state changes (who, when, why) and the evidence it completed on. */
export function TaskDetail({ task, events, employeeName, onClose }: { task: TaskView; events: TaskEventView[]; employeeName: string | null; onClose: () => void }) {
  const evidence = task.evidence.filter((item): item is { kind: string; summary?: string; at?: number } => typeof item === "object" && item !== null && "kind" in item);
  return (
    <aside data-workforce-task-detail={task.id} aria-label={task.title} className="flex flex-col gap-4 rounded-2xl border border-hairline/50 bg-card/60 p-4">
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold text-ink">{task.title}</h3>
          <p className="text-[12px] text-ink-secondary">{TASK_STATE_VI[task.state]} · {PRIORITY_VI[task.priority]} · {employeeName ?? VI.unassigned}{task.level ? ` · ${task.level}` : ""} · lần thử {task.attempts}</p>
        </div>
        <button type="button" aria-label="Đóng" onClick={onClose} className="ui-button ui-button-sm rounded-full p-1.5"><X size={14} aria-hidden="true" /></button>
      </header>
      {task.description && task.description !== task.title && <p className="text-[13px] text-ink-secondary">{task.description}</p>}
      <section>
        <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">Bằng chứng</h4>
        {evidence.length ? (
          <ul className="flex flex-col gap-1.5">
            {evidence.map((item, index) => <li key={index} data-evidence={item.kind} className="rounded-lg bg-success/10 px-3 py-1.5 text-[12px] text-ink"><span className="font-medium">{EVIDENCE_VI[item.kind] ?? item.kind}:</span> {item.summary ?? ""}{item.at ? <span className="text-ink-secondary"> · {formatTime(item.at)}</span> : null}</li>)}
          </ul>
        ) : <p className="text-[12px] text-ink-secondary">Chưa có bằng chứng. Công việc chỉ hoàn thành khi có trạng thái hoặc kết quả quan sát được.</p>}
      </section>
      <section>
        <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">Dòng thời gian</h4>
        <ol data-workforce-timeline="" className="relative flex flex-col gap-2 border-s border-hairline/60 ps-4">
          {events.map((event) => (
            <li key={event.seq} data-event-to={event.to} className="relative">
              <span aria-hidden="true" className="absolute -start-[21px] top-1.5 size-2 rounded-full bg-accent" />
              <p className="text-[13px] text-ink">{event.from ? `${TASK_STATE_VI[event.from]} → ` : ""}{TASK_STATE_VI[event.to]}</p>
              <p className="text-[11px] text-ink-secondary">{formatTime(event.at)} · {actorVi(event.actor)}{event.reason ? ` · ${event.reason}` : ""}</p>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}

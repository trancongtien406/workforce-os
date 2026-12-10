// Communication Workspace ("Tin nhắn"): conversations from every connected channel, who handles each, its history,
// drafts and approvals, handoff, and honest connection states.
import { useCallback, useEffect, useState } from "react";
import { MessageSquareText, ShieldCheck, UserRound } from "lucide-react";
import type { ConnectionView, ConversationView, DraftView } from "../../shared/workforce/messaging";
import type { EmployeeView } from "../../shared/workforce/types";
import { workforceApi, type CommsOverview, type ConversationDetail } from "./api";
import { COMMS_VI } from "./strings";

const time = (at: number | null) => at === null ? COMMS_VI.never : new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }).format(new Date(at));
const TONE: Record<string, string> = { connected: "bg-success/10 text-success", sandbox: "bg-accent/10 text-accent", requires_authentication: "bg-warning/10 text-warning", disconnected: "bg-danger/10 text-danger", unsupported: "bg-ink/5 text-ink-secondary" };

export function ConnectionList({ connections }: { connections: ConnectionView[] }) {
  return (
    <ul data-comms-connections="" className="flex flex-wrap gap-2">
      {connections.map((c) => (
        <li key={c.id} className="rounded-xl border border-hairline/50 bg-card/40 px-3 py-2 text-[12px]">
          <div className="flex items-center gap-2"><span className="font-medium text-ink">{c.name}</span><span className="text-ink-secondary">{COMMS_VI.channel[c.channel]}</span>
            <span data-connection-status={c.status} className={`rounded-full px-2 py-0.5 text-[11px] ${TONE[c.status] ?? ""}`}>{COMMS_VI.status[c.status]}</span></div>
          <div className="text-[11px] text-ink-secondary">{c.detail} · {COMMS_VI.lastChecked} {time(c.checkedAt)}{c.requiresCredentials && c.status !== "connected" ? ` · ${COMMS_VI.requiresCredentials}` : ""}</div>
        </li>
      ))}
    </ul>
  );
}

export function ConversationPane({ detail, employeeName, onDraft, onSubmit, onSend, onControl }: {
  detail: ConversationDetail; employeeName: string | null;
  onDraft: (text: string) => void; onSubmit: (draft: DraftView) => void; onSend: (draft: DraftView) => void; onControl: (control: ConversationView["control"]) => void;
}) {
  const [text, setText] = useState("");
  const { conversation: conv, messages, drafts } = detail;
  const human = conv.control === "human_controlled";
  return (
    <section data-conversation={conv.id} className="flex flex-col gap-3 rounded-2xl border border-hairline/50 bg-card/30 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <UserRound size={16} aria-hidden="true" />
        <h2 className="text-[15px] font-semibold text-ink">{conv.customerName || conv.externalId}</h2>
        <span className="text-[12px] text-ink-secondary">{COMMS_VI.channel[conv.channel]} · {COMMS_VI.conversationStatus[conv.status]} · {COMMS_VI.assigned}: {employeeName ?? COMMS_VI.unassigned}</span>
        <span data-control={conv.control} className="ml-auto rounded-full bg-ink/5 px-2 py-0.5 text-[11px]">{COMMS_VI.control[conv.control]}</span>
        <button type="button" className="ui-button ui-button-sm rounded-full px-3 text-[12px]" onClick={() => onControl(human ? "approval_required" : "human_controlled")}>{human ? COMMS_VI.returnToAi : COMMS_VI.handoff}</button>
      </header>
      <h3 className="text-[11px] font-semibold uppercase text-ink-secondary">{COMMS_VI.history}</h3>
      <ol className="flex flex-col gap-1.5">
        {messages.map((m) => (
          <li key={m.id} data-direction={m.direction} className={`max-w-[80%] rounded-xl px-3 py-1.5 text-[13px] ${m.direction === "outbound" ? "ml-auto bg-accent/10" : "bg-ink/5"}`}>
            <div>{m.text}</div>
            <div className="text-[10px] text-ink-secondary">{m.author} · {time(m.at)}{m.direction === "outbound" ? ` · ${COMMS_VI.messageStatus[m.status]}` : ""}{m.byHuman ? ` · ${COMMS_VI.byHuman}` : ""}{m.injectionSuspected ? ` · ⚠ ${COMMS_VI.injection}` : ""}</div>
          </li>
        ))}
      </ol>
      <h3 className="text-[11px] font-semibold uppercase text-ink-secondary">{COMMS_VI.drafts}</h3>
      <ul className="flex flex-col gap-1.5">
        {drafts.map((d) => (
          <li key={d.id} data-draft-status={d.status} className="rounded-xl border border-hairline/50 px-3 py-2 text-[12px]">
            <div className="flex items-center gap-2"><ShieldCheck size={13} aria-hidden="true" /><span className="font-medium">{COMMS_VI.draftStatus[d.status]}</span><span className="truncate text-ink-secondary">{d.text}</span>
              {d.status === "draft" && <button type="button" className="ui-button ui-button-sm ml-auto rounded-full px-2" onClick={() => onSubmit(d)}>{COMMS_VI.submit}</button>}
              {d.status === "approved" && <button type="button" className="ui-button ui-button-sm ui-button-primary ml-auto rounded-full px-2" onClick={() => onSend(d)}>{COMMS_VI.send}</button>}</div>
            {d.reasons.length > 0 && <div className="text-[11px] text-ink-secondary">{d.reasons.join(" · ")}</div>}
          </li>
        ))}
      </ul>
      {!human && (
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { onDraft(text); setText(""); } }}>
          <input aria-label={COMMS_VI.writeReply} placeholder={COMMS_VI.writeReply} value={text} onChange={(event) => setText(event.target.value)} className="flex-1 rounded-xl border border-hairline/60 bg-transparent px-3 py-1.5 text-[13px]" />
          <button type="submit" className="ui-button ui-button-sm rounded-full px-3 text-[12px]">{COMMS_VI.saveDraft}</button>
        </form>
      )}
    </section>
  );
}

export function CommsView({ data, employees, selected, detail, onSelect, actions }: {
  data: CommsOverview; employees: EmployeeView[]; selected: string | null; detail: ConversationDetail | null; onSelect: (id: string) => void;
  actions: Omit<Parameters<typeof ConversationPane>[0], "detail" | "employeeName">;
}) {
  const nameOf = (id: string | null) => employees.find((e) => e.id === id)?.name ?? null;
  return (
    <div data-comms-workspace="" className="flex flex-col gap-4">
      <div><h2 className="mb-2 text-[12px] font-semibold text-ink-secondary">{COMMS_VI.connections}</h2><ConnectionList connections={data.connections} /></div>
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <ul aria-label={COMMS_VI.conversations} className="flex flex-col gap-1">
          {data.conversations.length === 0 && <li className="text-[13px] text-ink-secondary">{COMMS_VI.noConversations}</li>}
          {data.conversations.map((c) => (
            <li key={c.id}><button type="button" onClick={() => onSelect(c.id)} className={`w-full rounded-xl px-3 py-2 text-left ${selected === c.id ? "bg-accent/10" : "hover:bg-ink/5"}`}>
              <div className="flex items-center gap-2 text-[13px]"><MessageSquareText size={13} aria-hidden="true" /><span className="font-medium text-ink">{c.customerName || c.externalId}</span>{c.unread > 0 && <span className="rounded-full bg-danger px-1.5 text-[10px] text-white">{c.unread}</span>}<span className="ml-auto text-[10px] text-ink-secondary">{COMMS_VI.control[c.control]}</span></div>
              <div className="truncate text-[11px] text-ink-secondary">{COMMS_VI.channel[c.channel]} · {COMMS_VI.conversationStatus[c.status]} · {nameOf(c.employeeId) ?? COMMS_VI.unassigned} · {c.lastPreview}</div>
            </button></li>
          ))}
        </ul>
        {detail ? <ConversationPane detail={detail} employeeName={nameOf(detail.conversation.employeeId)} {...actions} /> : <p className="text-[13px] text-ink-secondary">{COMMS_VI.pickConversation}</p>}
      </div>
    </div>
  );
}

export function CommsWorkspace({ employees, initialConversation }: { employees: EmployeeView[]; initialConversation?: string }) {
  const [data, setData] = useState<CommsOverview | null>(null);
  const [selected, setSelected] = useState<string | null>(initialConversation ?? null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await workforceApi.comms());
      if (selected) setDetail(await workforceApi.conversation(selected));
      setError(null);
    } catch (failure) { setError((failure as Error).message); }
  }, [selected]);
  useEffect(() => { void load(); const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 5000); return () => clearInterval(timer); }, [load]);
  const run = (work: Promise<unknown>) => void work.then(load, (failure: Error) => setError(failure.message));
  if (!data) return <p className="text-[13px] text-ink-secondary">{error ?? "…"}</p>;
  return (
    <>
      {error && <p role="alert" className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger">{error}</p>}
      <CommsView data={data} employees={employees} selected={selected} detail={detail} onSelect={setSelected} actions={{
        onDraft: (text) => run(workforceApi.createDraft(selected!, text)),
        onSubmit: (draft) => run(workforceApi.submitDraft(draft.id)),
        onSend: (draft) => run(workforceApi.sendDraft(draft.id)),
        onControl: (control) => run(workforceApi.setControl(selected!, control)),
      }} />
    </>
  );
}

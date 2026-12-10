import { useState } from "react";
import type { CreateEmployeeInput, RoleTemplateId } from "../../shared/workforce/types";
import { ROLE_TEMPLATES, roleTemplate } from "../../shared/workforce/templates";
import { ROLE_ICONS } from "./icons";
import { SENSITIVE_VI, VI } from "./strings";

/** The form inside the dialog, stateless, so it renders and tests without a DOM. */
export function CreateEmployeeForm({ template, name, title, error, busy, onTemplate, onName, onTitle, onSubmit, onCancel }: {
  template: RoleTemplateId; name: string; title: string; error: string | null; busy: boolean;
  onTemplate: (id: RoleTemplateId) => void; onName: (value: string) => void; onTitle: (value: string) => void; onSubmit: () => void; onCancel: () => void;
}) {
  const chosen = roleTemplate(template);
  return (
    <form data-workforce-create="" className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[12px] font-medium text-ink-secondary">{VI.role}</legend>
        <div className="grid grid-cols-2 gap-2">
          {ROLE_TEMPLATES.map((option) => {
            const Icon = ROLE_ICONS[option.icon];
            const selected = option.id === template;
            return (
              <button key={option.id} type="button" data-role-template={option.id} aria-pressed={selected} onClick={() => onTemplate(option.id)}
                className={`flex items-start gap-2 rounded-xl border p-3 text-start ${selected ? "border-accent bg-accent/10" : "border-hairline/50 hover:bg-ink/[0.04]"}`}>
                <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-accent" />
                <span className="min-w-0"><span className="block text-[13px] font-medium text-ink">{option.title.vi}</span><span className="line-clamp-2 block text-[11px] text-ink-secondary">{option.description.vi}</span></span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">{VI.name}
        <input required maxLength={80} value={name} onChange={(event) => onName(event.target.value)} className="ui-input rounded-lg px-3 py-2 text-[14px] text-ink" placeholder="Lan" />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">{VI.roleTitle}
        <input maxLength={120} value={title} onChange={(event) => onTitle(event.target.value)} className="ui-input rounded-lg px-3 py-2 text-[14px] text-ink" placeholder={chosen.title.vi} />
      </label>
      <p className="text-[12px] text-ink-secondary">{VI.approvalsNeeded} {chosen.requireApprovalFor.map((action) => SENSITIVE_VI[action] ?? action).join(", ")}</p>
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="ui-button ui-button-sm rounded-full px-3">{VI.cancel}</button>
        <button type="submit" disabled={busy || !name.trim()} className="ui-button ui-button-sm ui-button-primary rounded-full px-3">{busy ? VI.creating : VI.create}</button>
      </div>
    </form>
  );
}

export function CreateEmployeeDialog({ onCreate, onClose }: { onCreate: (input: CreateEmployeeInput) => Promise<void>; onClose: () => void }) {
  const [template, setTemplate] = useState<RoleTemplateId>("receptionist");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onCreate({ name: name.trim(), roleTemplate: template, ...(title.trim() ? { roleTitle: title.trim() } : {}) });
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="dialog" aria-modal="true" aria-label={VI.createEmployee} className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
      <div className="w-full max-w-lg rounded-2xl border border-hairline/50 bg-surface p-5 shadow-xl">
        <h2 className="mb-4 text-[16px] font-semibold text-ink">{VI.createEmployee}</h2>
        <CreateEmployeeForm template={template} name={name} title={title} error={error} busy={busy} onTemplate={setTemplate} onName={setName} onTitle={setTitle} onSubmit={() => void submit()} onCancel={onClose} />
      </div>
    </div>
  );
}

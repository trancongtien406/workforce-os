// WorkforceOS in upstream's New bot flow: the bot you are making can be an AI employee. Pick a role template (it only
// pre-fills editable defaults), its skills, the apps, domains and folders it may use, its autonomy and what always needs
// a person's approval. Creating the bot creates the linked employee (bots-create.ts body.workforce).
import { ROLE_TEMPLATES, roleTemplate } from "../../../shared/workforce/templates";
import { AUTONOMY_LEVELS, SENSITIVE_ACTIONS, type AutonomyLevel, type RoleTemplateId, type SensitiveAction } from "../../../shared/workforce/types";
import { Select } from "../Select";
import { inputCls } from "./field";

export interface WorkforceForm {
  roleTemplate: RoleTemplateId;
  skills: string;
  apps: string;
  domains: string;
  folders: string;
  autonomy: AutonomyLevel;
  requireApprovalFor: SensitiveAction[];
}

const AUTONOMY_VI: Record<AutonomyLevel, string> = {
  supervised: "Có giám sát: mọi hành động cần duyệt",
  approval_for_sensitive: "Tự làm, hành động nhạy cảm cần duyệt",
  autonomous_in_scope: "Tự chủ trong phạm vi cho phép",
};
const ACTION_VI: Record<SensitiveAction, string> = {
  payment: "Thanh toán", money_transfer: "Chuyển tiền", refund: "Hoàn tiền", contract_sign: "Ký hợp đồng", data_delete: "Xóa dữ liệu",
  permission_change: "Đổi quyền", sensitive_data_export: "Xuất dữ liệu nhạy cảm", policy_change: "Đổi chính sách",
  commitment_beyond_authority: "Cam kết vượt thẩm quyền", irreversible: "Hành động không hoàn tác được",
};

export function workforceFormFor(id: RoleTemplateId): WorkforceForm {
  const template = roleTemplate(id);
  return { roleTemplate: id, skills: template.skills.join(", "), apps: template.allowedApps.join("\n"), domains: "", folders: "", autonomy: template.autonomy, requireApprovalFor: [...template.requireApprovalFor] };
}

const lines = (text: string) => text.split(/[\n,]/).map((part) => part.trim()).filter(Boolean);

/** What New bot sends as body.workforce. */
export function workforceBody(form: WorkforceForm) {
  return {
    roleTemplate: form.roleTemplate, skills: lines(form.skills),
    scope: { allowedApps: lines(form.apps), allowedDomains: lines(form.domains), allowedFolders: lines(form.folders) },
    autonomy: form.autonomy, approvalPolicy: { requireApprovalFor: form.requireApprovalFor },
  };
}

const heading = "text-[15px] font-medium text-ink";
const hint = "mt-0.5 text-[13px] text-ink-secondary";

export function WorkforceSection({ form, onChange, onRole }: { form: WorkforceForm | null; onChange(next: WorkforceForm | null): void; onRole?(id: RoleTemplateId): void }) {
  return <div className="space-y-5" data-new-bot-workforce={form ? form.roleTemplate : "off"}>
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-1 accent-accent" checked={form !== null}
        onChange={(event) => { onChange(event.target.checked ? workforceFormFor("general_assistant") : null); if (event.target.checked) onRole?.("general_assistant"); }} />
      <span className="min-w-0">
        <span className={`block ${heading}`}>Làm nhân viên AI (WorkforceOS)</span>
        <span className={`block ${hint}`}>Bạn vẫn giao việc bằng cách nhắn tin cho bot. Tiến độ, kết quả và yêu cầu duyệt hiện ngay trong cuộc trò chuyện.</span>
      </span>
    </label>
    {form && <>
      <label className="block">
        <span className={`block ${heading}`}>Mẫu vai trò</span>
        <span className={`block ${hint}`}>{roleTemplate(form.roleTemplate).description.vi}</span>
        <Select size="lg" className="mt-2 w-full" value={form.roleTemplate} onChange={(event) => { const id = event.target.value as RoleTemplateId; onChange(workforceFormFor(id)); onRole?.(id); }}>
          {ROLE_TEMPLATES.map((template) => <option key={template.id} value={template.id}>{template.title.vi}</option>)}
        </Select>
      </label>
      <label className="block">
        <span className={`block ${heading}`}>Kỹ năng</span>
        <span className={`block ${hint}`}>Cách nhau bằng dấu phẩy.</span>
        <input className={`${inputCls} mt-2`} value={form.skills} onChange={(event) => onChange({ ...form, skills: event.target.value })} />
      </label>
      <div>
        <div className={heading}>Phạm vi được dùng</div>
        <div className={hint}>Nhân viên chỉ được chạm vào những mục này. Mỗi dòng một mục.</div>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {([["apps", "Ứng dụng"], ["domains", "Tên miền"], ["folders", "Thư mục"]] as const).map(([key, label]) =>
            <label key={key} className="block text-[13px] text-ink-secondary">{label}
              <textarea rows={3} className={`${inputCls} mt-1.5`} value={form[key]} onChange={(event) => onChange({ ...form, [key]: event.target.value })} />
            </label>)}
        </div>
      </div>
      <label className="block">
        <span className={`block ${heading}`}>Mức tự chủ</span>
        <Select size="lg" className="mt-2 w-full" value={form.autonomy} onChange={(event) => onChange({ ...form, autonomy: event.target.value as AutonomyLevel })}>
          {AUTONOMY_LEVELS.map((level) => <option key={level} value={level}>{AUTONOMY_VI[level]}</option>)}
        </Select>
      </label>
      <fieldset>
        <legend className={heading}>Luôn cần người duyệt</legend>
        <div className={hint}>Nhân viên dừng lại và hỏi bạn trong cuộc trò chuyện trước khi làm những việc này.</div>
        <div className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {SENSITIVE_ACTIONS.map((action) => {
            const fixed = action === "permission_change" || action === "policy_change";
            return <label key={action} className="flex items-center gap-2 text-[13px] text-ink">
              <input type="checkbox" className="accent-accent" disabled={fixed} checked={fixed || form.requireApprovalFor.includes(action)}
                onChange={(event) => onChange({ ...form, requireApprovalFor: event.target.checked ? [...form.requireApprovalFor, action] : form.requireApprovalFor.filter((one) => one !== action) })} />
              {ACTION_VI[action]}{fixed ? <span className="text-ink-secondary"> · luôn bật</span> : null}
            </label>;
          })}
        </div>
      </fieldset>
    </>}
  </div>;
}

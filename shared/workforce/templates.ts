// Role templates for the create-employee dialog. A template only pre-fills editable defaults; it carries no business data.
import type { AutonomyLevel, RoleTemplateId, SensitiveAction } from "./types.ts";

export interface RoleTemplate {
  id: RoleTemplateId;
  title: { vi: string; en: string };
  description: { vi: string; en: string };
  responsibilities: string[];
  skills: string[];
  allowedApps: string[];
  autonomy: AutonomyLevel;
  requireApprovalFor: SensitiveAction[];
  icon: "assistant" | "reception" | "ledger" | "sales" | "blank";
}

const ALWAYS_APPROVE: SensitiveAction[] = [
  "payment", "money_transfer", "refund", "contract_sign", "data_delete", "permission_change", "sensitive_data_export", "policy_change",
  "commitment_beyond_authority", "irreversible",
];

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: "general_assistant",
    title: { vi: "Trợ lý đa năng", en: "General assistant" },
    description: { vi: "Hỗ trợ tra cứu, soạn thảo, sắp xếp lịch và xử lý công việc văn phòng hằng ngày.", en: "Research, drafting, scheduling and everyday office work." },
    responsibilities: ["Tra cứu thông tin", "Soạn thảo tài liệu", "Quản lý lịch", "Tổng hợp báo cáo"],
    skills: ["research", "document_processing", "scheduling", "report_generation", "knowledge_retrieval"],
    allowedApps: ["browser", "office"],
    autonomy: "approval_for_sensitive",
    requireApprovalFor: ALWAYS_APPROVE,
    icon: "assistant",
  },
  {
    id: "receptionist",
    title: { vi: "Lễ tân", en: "Receptionist" },
    description: { vi: "Trực tin nhắn, kiểm tra phòng trống và giá trên phần mềm quản lý, tiếp nhận yêu cầu đặt phòng.", en: "Answers messages, checks availability and rates in the management software, takes booking requests." },
    responsibilities: ["Trả lời khách", "Kiểm tra phòng trống", "Kiểm tra giá", "Tiếp nhận đặt phòng", "Chuyển người thật khi vượt thẩm quyền"],
    skills: ["communication", "reception", "knowledge_retrieval", "information_extraction", "escalation"],
    allowedApps: ["browser", "pms", "messaging"],
    autonomy: "approval_for_sensitive",
    requireApprovalFor: ALWAYS_APPROVE,
    icon: "reception",
  },
  {
    id: "accountant",
    title: { vi: "Kế toán", en: "Accountant" },
    description: { vi: "Xuất báo cáo, đọc bảng tính, đối soát và chuẩn bị báo cáo tài chính nội bộ.", en: "Exports reports, reads spreadsheets, reconciles and prepares internal financial reports." },
    responsibilities: ["Xuất báo cáo", "Đối soát thanh toán", "Phân loại chi phí", "Chuẩn bị báo cáo nội bộ"],
    skills: ["accounting_assistance", "data_analysis", "file_processing", "data_validation", "report_generation"],
    allowedApps: ["browser", "office", "accounting"],
    autonomy: "supervised",
    requireApprovalFor: ALWAYS_APPROVE,
    icon: "ledger",
  },
  {
    id: "sales",
    title: { vi: "Bán hàng", en: "Sales" },
    description: { vi: "Tư vấn sản phẩm, báo giá theo bảng giá được duyệt và theo dõi khách hàng tiềm năng.", en: "Advises on products, quotes from approved price lists and follows up leads." },
    responsibilities: ["Tư vấn sản phẩm", "Báo giá", "Theo dõi khách hàng tiềm năng", "Cập nhật CRM"],
    skills: ["communication", "sales", "knowledge_retrieval", "task_management"],
    allowedApps: ["browser", "crm", "messaging"],
    autonomy: "approval_for_sensitive",
    requireApprovalFor: ALWAYS_APPROVE,
    icon: "sales",
  },
  {
    id: "blank",
    title: { vi: "Nhân viên trống", en: "Blank employee" },
    description: { vi: "", en: "" },
    responsibilities: [],
    skills: [],
    allowedApps: [],
    autonomy: "supervised",
    requireApprovalFor: ALWAYS_APPROVE,
    icon: "blank",
  },
];

export const SKILL_GROUPS: ReadonlyArray<{ id: string; title: { vi: string; en: string }; skills: string[] }> = [
  { id: "universal", title: { vi: "Kỹ năng chung", en: "Universal" }, skills: ["communication", "research", "information_extraction", "translation", "knowledge_retrieval", "data_analysis", "document_processing", "report_generation", "task_management", "scheduling", "escalation", "file_processing", "data_validation"] },
  { id: "professional", title: { vi: "Kỹ năng nghề nghiệp", en: "Professional" }, skills: ["reception", "customer_support", "sales", "marketing", "accounting_assistance", "human_resources", "administrative_work", "operations"] },
];

export const SKILL_LABELS: Readonly<Record<string, string>> = {
  communication: "Giao tiếp", research: "Nghiên cứu", information_extraction: "Trích xuất thông tin", translation: "Dịch thuật",
  knowledge_retrieval: "Tra cứu kiến thức", data_analysis: "Phân tích dữ liệu", document_processing: "Xử lý tài liệu",
  report_generation: "Lập báo cáo", task_management: "Quản lý công việc", scheduling: "Lên lịch", escalation: "Chuyển cấp",
  file_processing: "Xử lý tệp", data_validation: "Kiểm tra dữ liệu", reception: "Lễ tân", customer_support: "Chăm sóc khách hàng",
  sales: "Bán hàng", marketing: "Tiếp thị", accounting_assistance: "Hỗ trợ kế toán", human_resources: "Nhân sự",
  administrative_work: "Hành chính", operations: "Vận hành",
};

export const roleTemplate = (id: RoleTemplateId): RoleTemplate => ROLE_TEMPLATES.find((template) => template.id === id) ?? ROLE_TEMPLATES[4]!;

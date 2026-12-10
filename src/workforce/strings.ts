// WorkforceOS strings (Vietnamese first). Kept apart from the upstream i18n catalog so upstream merges stay clean.
import type { EmployeeState, TaskPriority, TaskState } from "../../shared/workforce/types";

export const VI = {
  title: "Nhân viên số",
  subtitle: "Quản lý nhân viên AI, công việc và phê duyệt của tổ chức",
  tabs: { employees: "Nhân viên", tasks: "Công việc", messages: "Tin nhắn", approvals: "Phê duyệt" },
  createEmployee: "Tạo nhân viên",
  noEmployees: "Chưa có nhân viên nào. Tạo nhân viên đầu tiên từ một mẫu vai trò.",
  noTasks: "Chưa có công việc nào.",
  noApprovals: "Không có yêu cầu phê duyệt nào đang chờ.",
  name: "Tên nhân viên",
  role: "Vai trò",
  roleTitle: "Chức danh",
  cancel: "Hủy",
  create: "Tạo",
  creating: "Đang tạo…",
  approve: "Duyệt",
  reject: "Từ chối",
  start: "Khởi động",
  pause: "Tạm dừng",
  resume: "Tiếp tục",
  stop: "Dừng",
  killSwitchOn: "Dừng khẩn cấp toàn bộ",
  killSwitchOff: "Gỡ dừng khẩn cấp",
  killSwitchActive: "Đang dừng khẩn cấp: không nhân viên nào được hành động.",
  newTask: "Giao việc",
  taskTitle: "Nội dung công việc",
  assignTo: "Giao cho",
  unassigned: "Chưa giao",
  priority: "Ưu tiên",
  loadFailed: "Không tải được dữ liệu WorkforceOS.",
  retry: "Thử lại",
  approvalsNeeded: "Hành động nhạy cảm luôn cần người duyệt:",
  metrics: { completed: "Đã hoàn thành", failed: "Thất bại", llmCalls: "Lượt gọi mô hình", tokens: "Token / việc thành công", unknown: "không rõ", zeroLlm: "Hoàn thành không cần mô hình" },
  all: "Tất cả",
} as const;

export const EMPLOYEE_STATE_VI: Record<EmployeeState, string> = {
  Offline: "Ngoại tuyến", Starting: "Đang khởi động", Idle: "Sẵn sàng", Observing: "Đang theo dõi", Working: "Đang làm việc",
  WaitingInput: "Chờ thông tin", WaitingApproval: "Chờ duyệt", WaitingExternal: "Chờ bên ngoài", Paused: "Tạm dừng",
  HumanControlled: "Người đang điều khiển", Blocked: "Bị chặn", Error: "Lỗi",
};

export const TASK_STATE_VI: Record<TaskState, string> = {
  RECEIVED: "Đã nhận", QUEUED: "Trong hàng đợi", PLANNING: "Đang lập kế hoạch", WAITING_INPUT: "Chờ thông tin", WAITING_APPROVAL: "Chờ duyệt",
  RUNNING: "Đang chạy", WAITING_EXTERNAL: "Chờ bên ngoài", PAUSED: "Tạm dừng", BLOCKED: "Bị chặn", RETRYING: "Đang thử lại",
  VALIDATING: "Đang kiểm tra", ESCALATED: "Chuyển người xử lý", COMPLETED: "Hoàn thành", FAILED: "Thất bại", CANCELLED: "Đã hủy",
};

export const PRIORITY_VI: Record<TaskPriority, string> = { low: "Thấp", normal: "Bình thường", high: "Cao", urgent: "Khẩn cấp" };

export const SENSITIVE_VI: Record<string, string> = {
  payment: "Thanh toán", money_transfer: "Chuyển tiền", refund: "Hoàn tiền", contract_sign: "Ký hợp đồng", data_delete: "Xóa dữ liệu",
  permission_change: "Đổi quyền", sensitive_data_export: "Xuất dữ liệu nhạy cảm", policy_change: "Đổi chính sách",
  commitment_beyond_authority: "Cam kết vượt thẩm quyền", irreversible: "Hành động không hoàn tác được",
};

/** Communication Workspace labels. Every state has a plain Vietnamese name; nothing is shown as connected unless a
 * live check said so. */
export const COMMS_VI = {
  connections: "Kênh kết nối",
  conversations: "Hội thoại",
  noConversations: "Chưa có hội thoại nào. Tin nhắn mới từ kênh đã kết nối sẽ hiện ở đây.",
  pickConversation: "Chọn một hội thoại để xem lịch sử, bản nháp và phê duyệt.",
  history: "Lịch sử",
  drafts: "Bản nháp và phê duyệt",
  writeReply: "Soạn trả lời",
  saveDraft: "Lưu nháp",
  submit: "Gửi duyệt / kiểm tra chính sách",
  send: "Gửi qua kênh",
  handoff: "Chuyển cho người",
  returnToAi: "Trả lại cho AI (cần duyệt)",
  assigned: "Phụ trách",
  unassigned: "Chưa giao",
  customer: "Khách hàng",
  byHuman: "người gửi trực tiếp",
  injection: "nghi chứa lệnh lạ",
  requiresCredentials: "Cần chủ sở hữu tự đăng nhập",
  lastChecked: "Kiểm tra lúc",
  never: "chưa kiểm tra",
  status: {
    connected: "Đã kết nối", disconnected: "Mất kết nối", requires_authentication: "Cần đăng nhập", unsupported: "Chưa hỗ trợ", sandbox: "Sandbox",
  } as Record<string, string>,
  control: {
    manual: "Thủ công", approval_required: "Cần phê duyệt", automatic: "Tự động", human_controlled: "Người đang xử lý",
  } as Record<string, string>,
  conversationStatus: {
    open: "Đang mở", waiting_approval: "Chờ duyệt", waiting_customer: "Chờ khách", handed_off: "Đã chuyển người", closed: "Đã đóng",
  } as Record<string, string>,
  draftStatus: {
    draft: "Nháp", pending_approval: "Chờ duyệt", approved: "Đã duyệt", rejected: "Bị từ chối", blocked: "Bị chặn", sent: "Đã gửi", failed: "Gửi lỗi",
  } as Record<string, string>,
  messageStatus: { received: "Đã nhận", sent: "Đã gửi", verified: "Đã xác minh", failed: "Lỗi" } as Record<string, string>,
  channel: { zalo_web: "Zalo Web", email: "Email", sandbox: "Sandbox" } as Record<string, string>,
};

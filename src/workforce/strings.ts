// WorkforceOS strings (Vietnamese first). Kept apart from the upstream i18n catalog so upstream merges stay clean.
import type { EmployeeState, TaskPriority, TaskState } from "../../shared/workforce/types";

export const VI = {
  title: "Nhân viên số",
  subtitle: "Quản lý nhân viên AI, công việc và phê duyệt của tổ chức",
  tabs: { employees: "Nhân viên", tasks: "Công việc", approvals: "Phê duyệt" },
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
  payment: "Thanh toán", money_transfer: "Chuyển tiền", contract_signing: "Ký hợp đồng", customer_data_export: "Xuất dữ liệu khách hàng",
  data_deletion: "Xóa dữ liệu", credential_change: "Đổi thông tin đăng nhập", permission_change: "Đổi quyền", policy_change: "Đổi chính sách",
  external_message: "Gửi tin ra ngoài", purchase: "Mua hàng", refund: "Hoàn tiền",
};

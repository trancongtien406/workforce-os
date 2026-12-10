// Vietnamese wording for what an employee says in its chat. Plain strings; no business data.
import type { TaskState } from "../../shared/workforce/types.ts";

export const TASK_STATE_VI: Record<TaskState, string> = {
  RECEIVED: "Đã nhận", QUEUED: "Trong hàng đợi", PLANNING: "Đang lập kế hoạch", WAITING_INPUT: "Chờ thông tin", WAITING_APPROVAL: "Chờ duyệt",
  RUNNING: "Đang chạy", WAITING_EXTERNAL: "Chờ bên ngoài", PAUSED: "Tạm dừng", BLOCKED: "Bị chặn", RETRYING: "Đang thử lại",
  VALIDATING: "Đang kiểm tra", ESCALATED: "Chuyển người xử lý", COMPLETED: "Hoàn thành", FAILED: "Thất bại", CANCELLED: "Đã hủy",
};

export const APPROVAL_OPTIONS = ["Duyệt", "Từ chối"] as const;

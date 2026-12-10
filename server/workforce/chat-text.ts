// Vietnamese wording for what an employee says in its chat. Plain strings; no business data.
import type { TaskState } from "../../shared/workforce/types.ts";

export const TASK_STATE_VI: Record<TaskState, string> = {
  RECEIVED: "Đã nhận", QUEUED: "Trong hàng đợi", PLANNING: "Đang lập kế hoạch", WAITING_INPUT: "Chờ thông tin", WAITING_APPROVAL: "Chờ duyệt",
  RUNNING: "Đang chạy", WAITING_EXTERNAL: "Chờ bên ngoài", PAUSED: "Tạm dừng", BLOCKED: "Bị chặn", RETRYING: "Đang thử lại",
  VALIDATING: "Đang kiểm tra", ESCALATED: "Chuyển người xử lý", COMPLETED: "Hoàn thành", FAILED: "Thất bại", CANCELLED: "Đã hủy",
};

export const APPROVAL_OPTIONS = ["Duyệt", "Từ chối"] as const;
/** Third choice on an outside-action card (autonomy.ts): approve this one and let the employee do this kind of action on
 * this site without a card from now on (auto mode, owner/admin only). */
export const AUTO_OPTION = "Duyệt & từ nay tự duyệt loại này";

/** What an approval asks for, in the words a manager reads (unknown actions keep their name). */
export const ACTION_VI: Record<string, string> = {
  payment: "Thanh toán", money_transfer: "Chuyển tiền", refund: "Hoàn tiền", contract_sign: "Ký hợp đồng", data_delete: "Xóa dữ liệu",
  permission_change: "Đổi quyền", sensitive_data_export: "Xuất dữ liệu nhạy cảm", policy_change: "Đổi chính sách",
  commitment_beyond_authority: "Cam kết vượt thẩm quyền", irreversible: "Hành động không hoàn tác được",
  post_comment: "Đăng bình luận", post_public: "Đăng bài công khai", send_message: "Gửi tin nhắn", send_email: "Gửi email", reply_review: "Trả lời đánh giá",
};
export const actionVi = (action: string): string => ACTION_VI[action] ?? action.replace(/_/g, " ");

/** The lowest role that may decide, as people say it. */
export const ROLE_VI: Record<string, string> = { viewer: "người xem", operator: "nhân viên vận hành", manager: "quản lý", admin: "quản trị viên", owner: "chủ sở hữu" };
export const roleVi = (role: string): string => ROLE_VI[role] ?? role;

/** The question an approval card asks. Upstream's question card shows this line as its title (or expands it when long):
 * what needs approval, the summary, and who may decide. */
export const approvalQuestion = (approval: { action: string; summary: string; requiredRole: string }): string =>
  `${actionVi(approval.action)}: ${approval.summary} (cần ${roleVi(approval.requiredRole)} trở lên duyệt)`;

// Communication Workspace types shared by the server and the UI. Every state here is meant to be honest: a connection
// is "connected" only after a check against the real surface succeeded, never because it was configured.

export const CHANNELS = ["zalo_web", "email", "sandbox"] as const;
export type Channel = (typeof CHANNELS)[number];

/** What WorkforceOS knows about a channel connection right now. */
export const CONNECTION_STATUSES = ["connected", "disconnected", "requires_authentication", "unsupported", "sandbox"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** Who may reply in a conversation. "approval_required" is the default for every new conversation. */
export const CONTROL_MODES = ["manual", "approval_required", "automatic", "human_controlled"] as const;
export type ControlMode = (typeof CONTROL_MODES)[number];

export const CONVERSATION_STATUSES = ["open", "waiting_approval", "waiting_customer", "handed_off", "closed"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export type Consent = "unknown" | "granted" | "revoked";

export const DRAFT_STATUSES = ["draft", "pending_approval", "approved", "rejected", "blocked", "sent", "failed"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export interface ConnectionView {
  id: string;
  channel: Channel;
  name: string;
  status: ConnectionStatus;
  /** Why it is in that status, in plain words (e.g. "QR login page shown"). */
  detail: string;
  checkedAt: number | null;
  /** True when live use needs the owner to sign in themselves (never automated). */
  requiresCredentials: boolean;
}

export interface ConversationView {
  id: string;
  connectionId: string;
  channel: Channel;
  externalId: string;
  customerName: string;
  customerRef: string | null;
  employeeId: string | null;
  status: ConversationStatus;
  control: ControlMode;
  consent: Consent;
  unread: number;
  lastMessageAt: number | null;
  lastPreview: string;
  taskId: string | null;
}

export interface MessageView {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  externalId: string | null;
  author: string;
  text: string;
  at: number;
  /** Outbound only: sent = handed to the channel; verified = seen in the channel afterwards. */
  status: "received" | "sent" | "verified" | "failed";
  /** Outbound sent by a person directly in the channel (not by WorkforceOS). */
  byHuman: boolean;
  injectionSuspected: boolean;
}

export interface DraftView {
  id: string;
  conversationId: string;
  taskId: string | null;
  employeeId: string | null;
  text: string;
  status: DraftStatus;
  approvalId: string | null;
  reasons: string[];
  createdAt: number;
  sentMessageId: string | null;
}

export interface MessagingPolicy {
  allowedChannels: Channel[];
  /** Glob patterns over "<channel>:<conversation external id>"; empty = any recipient with consent. */
  allowedRecipients: string[];
  blockedRecipients: string[];
  /** Local working hours in the org timezone; outside them sends are held for a person. */
  workingHours: { timezone: string; days: number[]; start: string; end: string } | null;
  /** Content that may never be sent (regex sources, case-insensitive), e.g. bank numbers or promises of refunds. */
  blockedContent: string[];
  maxLength: number;
  /** Per conversation and per org. */
  rateLimit: { perConversationPerHour: number; perOrgPerHour: number };
  /** If true, a conversation must have consent "granted" before any outbound message. */
  requireConsent: boolean;
  /** Same text to the same conversation inside this window is refused as a duplicate. */
  duplicateWindowMs: number;
  /** Default control mode for new conversations. */
  defaultControl: ControlMode;
  /** Inbound text that hands the conversation to a person at once. */
  handoffKeywords: string[];
}

export const DEFAULT_MESSAGING_POLICY: MessagingPolicy = {
  allowedChannels: ["zalo_web", "sandbox"],
  allowedRecipients: [],
  blockedRecipients: [],
  workingHours: { timezone: "Asia/Ho_Chi_Minh", days: [1, 2, 3, 4, 5, 6, 0], start: "07:00", end: "22:00" },
  blockedContent: ["\\b\\d{9,16}\\b", "mật khẩu|password|OTP"],
  maxLength: 2000,
  rateLimit: { perConversationPerHour: 10, perOrgPerHour: 200 },
  requireConsent: false,
  duplicateWindowMs: 10 * 60_000,
  defaultControl: "approval_required",
  handoffKeywords: ["gặp người thật", "gặp quản lý", "nhân viên thật", "khiếu nại", "human", "manager"],
};

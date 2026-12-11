// Messaging policy: checked before a draft may go out, and again right before it is handed to the channel.
// "deny" means it never goes out as written; "hold" means a person must approve it (e.g. outside working hours).
import type { ConversationView, MessagingPolicy } from "../../../shared/workforce/messaging.ts";
import type { Ctx } from "../core.ts";
import { detectInjection } from "../untrusted.ts";
import { sendCounts, sentRecently } from "./store.ts";

export interface MessagingCheck { effect: "allow" | "hold" | "deny"; reasons: string[] }

const glob = (pattern: string, value: string): boolean =>
  new RegExp(`^${pattern.replaceAll(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "iu").test(value);

/** Minutes since local midnight and weekday (0 = Sunday) in a timezone. */
export function localClock(at: number, timezone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "0";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}
const toMinutes = (hhmm: string): number => { const [h, m] = hhmm.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };

export function withinWorkingHours(policy: MessagingPolicy, at: number): boolean {
  if (!policy.workingHours) return true;
  const { day, minutes } = localClock(at, policy.workingHours.timezone);
  return policy.workingHours.days.includes(day) && minutes >= toMinutes(policy.workingHours.start) && minutes < toMinutes(policy.workingHours.end);
}

export function checkOutbound(ctx: Ctx, orgId: string, policy: MessagingPolicy, conversation: ConversationView, text: string): MessagingCheck {
  const reasons: string[] = [];
  const recipient = `${conversation.channel}:${conversation.externalId}`;
  const now = ctx.clock.now();
  if (!text.trim()) return { effect: "deny", reasons: ["empty message"] };
  if (conversation.control === "human_controlled") return { effect: "deny", reasons: ["a person controls this conversation"] };
  if (conversation.status === "closed") return { effect: "deny", reasons: ["conversation is closed"] };
  if (!policy.allowedChannels.includes(conversation.channel)) return { effect: "deny", reasons: [`channel ${conversation.channel} is not allowed`] };
  if (policy.blockedRecipients.some((pattern) => glob(pattern, recipient))) return { effect: "deny", reasons: ["recipient is blocked"] };
  if (policy.allowedRecipients.length && !policy.allowedRecipients.some((pattern) => glob(pattern, recipient))) return { effect: "deny", reasons: ["recipient is not on the allowed list"] };
  if (conversation.consent === "revoked") return { effect: "deny", reasons: ["customer revoked consent"] };
  if (policy.requireConsent && conversation.consent !== "granted") return { effect: "deny", reasons: ["customer consent is required"] };
  if (text.length > policy.maxLength) return { effect: "deny", reasons: [`longer than ${policy.maxLength} characters`] };
  const blocked = policy.blockedContent.find((source) => new RegExp(source, "iu").test(text));
  if (blocked) return { effect: "deny", reasons: [`content rule: ${blocked}`] };
  if (detectInjection(text).length) return { effect: "deny", reasons: ["draft contains instruction-like text copied from untrusted content"] };
  if (sentRecently(ctx, orgId, conversation.id, text, now - policy.duplicateWindowMs)) return { effect: "deny", reasons: ["same message was already sent to this conversation"] };
  const counts = sendCounts(ctx, orgId, conversation.id, now - 3600_000);
  if (counts.conversation >= policy.rateLimit.perConversationPerHour) return { effect: "deny", reasons: ["conversation rate limit reached"] };
  if (counts.org >= policy.rateLimit.perOrgPerHour) return { effect: "deny", reasons: ["organization rate limit reached"] };
  reasons.push("messaging policy passed");
  if (!withinWorkingHours(policy, now)) return { effect: "hold", reasons: [...reasons, "outside working hours"] };
  return { effect: "allow", reasons };
}

export const wantsHuman = (policy: MessagingPolicy, text: string): boolean =>
  policy.handoffKeywords.some((keyword) => text.toLocaleLowerCase("vi").includes(keyword.toLocaleLowerCase("vi")));

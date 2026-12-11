// A channel adapter is how WorkforceOS touches a messaging surface. The Zalo Web Application Skill implements it on top
// of a real browser page; nothing here sends a message without going through hub.ts (policy, approval, verification).
import type { Channel, ConnectionStatus } from "../../../shared/workforce/messaging.ts";

export interface ChannelThread { externalId: string; name: string; preview: string; unread: number }
export interface ChannelMessage { externalId: string | null; author: string; text: string; direction: "inbound" | "outbound"; time?: string; pending?: boolean; failed?: boolean }

export interface ChannelAdapter {
  readonly channel: Channel;
  /** Checks the live surface: connected only when it is signed in and usable. */
  status(): Promise<{ status: ConnectionStatus; detail: string }>;
  detectNew(): Promise<ChannelThread[]>;
  readConversation(externalId: string): Promise<ChannelMessage[]>;
  search(query: string): Promise<ChannelThread[]>;
  send(externalId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
  verifySent(externalId: string, text: string): Promise<{ verified: boolean; detail: string }>;
  /** A person is replying in the channel directly: outbound messages WorkforceOS did not send, or text in the composer
   * WorkforceOS did not type. */
  detectHumanTakeover(externalId: string, sentByWorkforce: readonly string[]): Promise<{ takenOver: boolean; reason: string }>;
}

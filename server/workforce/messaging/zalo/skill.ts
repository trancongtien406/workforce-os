// Zalo Web Application Skill: semantic actions over the Zalo web app (chat.zalo.me) in a page the owner signed in to
// themselves. The selectors below describe the structure WorkforceOS expects (conversation list, chat pane, composer).
// They are tested against a local fixture page that mimics that structure, NOT against the live Zalo site, whose markup
// changes without notice: live use is "Requires Credentials" and the selectors must be calibrated on a real session.
// This skill never logs in, never solves a QR/CAPTCHA, and never hides that it is automation.
import type { ConnectionStatus } from "../../../../shared/workforce/messaging.ts";
import type { ChannelAdapter, ChannelMessage, ChannelThread } from "../adapter.ts";
import type { PageDriver } from "./cdp.ts";

export interface ZaloSelectors {
  loginMarker: string;
  appReady: string;
  conversationItem: string;
  itemName: string;
  itemPreview: string;
  itemUnread: string;
  searchInput: string;
  searchResult: string;
  chatHeader: string;
  message: string;
  messageText: string;
  messageAuthor: string;
  messageTime: string;
  outgoingClass: string;
  messageStatus: string;
  composer: string;
  sendButton: string;
}

export const DEFAULT_ZALO_SELECTORS: ZaloSelectors = {
  loginMarker: "[data-zalo='qr-login']",
  appReady: "[data-zalo='conversation-list']",
  conversationItem: "[data-zalo='conv-item']",
  itemName: "[data-zalo='conv-name']",
  itemPreview: "[data-zalo='conv-preview']",
  itemUnread: "[data-zalo='unread']",
  searchInput: "[data-zalo='search-input']",
  searchResult: "[data-zalo='search-result']",
  chatHeader: "[data-zalo='chat-header']",
  message: "[data-zalo='message']",
  messageText: "[data-zalo='message-text']",
  messageAuthor: "[data-zalo='message-author']",
  messageTime: "[data-zalo='message-time']",
  outgoingClass: "me",
  messageStatus: "[data-zalo='message-status']",
  composer: "[data-zalo='composer']",
  sendButton: "[data-zalo='send']",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ZaloWebSkill implements ChannelAdapter {
  readonly channel = "zalo_web" as const;
  private page: PageDriver;
  private s: ZaloSelectors;
  private patienceMs: number;

  constructor(page: PageDriver, selectors: Partial<ZaloSelectors> = {}, patienceMs = 3000) {
    this.page = page;
    this.s = { ...DEFAULT_ZALO_SELECTORS, ...selectors };
    this.patienceMs = patienceMs;
  }

  private q = (value: string) => JSON.stringify(value);

  private async waitFor<T>(probe: () => Promise<T | null | false>, what: string): Promise<T> {
    const until = Date.now() + this.patienceMs;
    for (;;) {
      const value = await probe();
      if (value) return value;
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await sleep(50);
    }
  }

  async status(): Promise<{ status: ConnectionStatus; detail: string }> {
    const state = await this.page.evaluate<{ login: boolean; ready: boolean; host: string }>(`({ login: !!document.querySelector(${this.q(this.s.loginMarker)}), ready: !!document.querySelector(${this.q(this.s.appReady)}), host: location.host })`);
    if (state.login) return { status: "requires_authentication", detail: "Zalo is showing its sign-in (QR) page; the owner must sign in themselves" };
    if (state.ready) return { status: "connected", detail: `conversation list visible on ${state.host}` };
    return { status: "disconnected", detail: `page at ${state.host} does not look like the Zalo web app` };
  }

  private async requireReady(): Promise<void> {
    const { status, detail } = await this.status();
    if (status !== "connected") throw new Error(detail);
  }

  /** Conversations with an unread badge. Read-only: nothing is clicked. */
  async detectNew(): Promise<ChannelThread[]> {
    await this.requireReady();
    // The open conversation shows no unread badge for messages that arrive while it is open, so it is always included;
    // dedup downstream makes re-reading it harmless.
    return this.page.evaluate<ChannelThread[]>(`(() => { const active = document.querySelector(${this.q(this.s.chatHeader)})?.getAttribute("data-id"); return [...document.querySelectorAll(${this.q(this.s.conversationItem)})].map((el) => ({
      externalId: el.getAttribute("data-id") ?? "",
      name: el.querySelector(${this.q(this.s.itemName)})?.textContent?.trim() ?? "",
      preview: el.querySelector(${this.q(this.s.itemPreview)})?.textContent?.trim() ?? "",
      unread: Number(el.querySelector(${this.q(this.s.itemUnread)})?.textContent?.trim() || 0),
    })).filter((t) => t.externalId && (t.unread > 0 || t.externalId === active)); })()`);
  }

  private async open(externalId: string): Promise<void> {
    await this.requireReady();
    const header = () => this.page.evaluate<string | null>(`document.querySelector(${this.q(this.s.chatHeader)})?.getAttribute("data-id") ?? null`);
    if (await header() === externalId) return;
    const clicked = await this.page.click(`${this.s.conversationItem}[data-id=${this.q(externalId)}]`);
    if (!clicked) throw new Error(`conversation ${externalId} is not in the list`);
    await this.waitFor(async () => (await header()) === externalId, `conversation ${externalId} to open`);
  }

  async readConversation(externalId: string): Promise<ChannelMessage[]> {
    await this.open(externalId);
    return this.page.evaluate<ChannelMessage[]>(`[...document.querySelectorAll(${this.q(this.s.message)})].map((el) => {
      const status = el.querySelector(${this.q(this.s.messageStatus)})?.getAttribute("data-state") ?? "";
      return {
        externalId: el.getAttribute("data-id"),
        author: el.querySelector(${this.q(this.s.messageAuthor)})?.textContent?.trim() ?? "",
        text: el.querySelector(${this.q(this.s.messageText)})?.textContent ?? "",
        time: el.querySelector(${this.q(this.s.messageTime)})?.textContent?.trim() ?? undefined,
        direction: el.classList.contains(${this.q(this.s.outgoingClass)}) ? "outbound" : "inbound",
        pending: status === "sending",
        failed: status === "error",
      };
    })`);
  }

  async search(query: string): Promise<ChannelThread[]> {
    await this.requireReady();
    if (!(await this.page.click(this.s.searchInput))) throw new Error("search box not found");
    await this.page.evaluate(`(() => { const el = document.querySelector(${this.q(this.s.searchInput)}); el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await this.page.insertText(query);
    await sleep(100);
    return this.page.evaluate<ChannelThread[]>(`[...document.querySelectorAll(${this.q(this.s.searchResult)})].map((el) => ({ externalId: el.getAttribute("data-id") ?? "", name: el.textContent?.trim() ?? "", preview: "", unread: 0 }))`);
  }

  private composerText(): Promise<string> {
    return this.page.evaluate<string>(`document.querySelector(${this.q(this.s.composer)})?.textContent ?? ""`);
  }

  async send(externalId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      await this.open(externalId);
      if ((await this.composerText()).trim()) return { ok: false, error: "the composer already has text someone else typed" };
      if (!(await this.page.click(this.s.composer))) return { ok: false, error: "composer not found" };
      await this.page.insertText(text);
      if ((await this.composerText()) !== text) return { ok: false, error: "composer text does not match the draft" };
      await this.page.press("Enter");
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  /** The last outgoing message in the open conversation has the draft's text and is not sending or failed. */
  async verifySent(externalId: string, text: string): Promise<{ verified: boolean; detail: string }> {
    try {
      const last = await this.waitFor(async () => {
        const messages = (await this.readConversation(externalId)).filter((m) => m.direction === "outbound");
        const mine = messages.at(-1);
        return mine && mine.text === text && !mine.pending ? mine : null;
      }, "the sent message to appear");
      return last.failed ? { verified: false, detail: "Zalo shows the message as not delivered" } : { verified: true, detail: "message visible in the conversation" };
    } catch (error) {
      return { verified: false, detail: (error as Error).message };
    }
  }

  async detectHumanTakeover(externalId: string, sentByWorkforce: readonly string[]): Promise<{ takenOver: boolean; reason: string }> {
    const ours = new Set(sentByWorkforce);
    const messages = await this.readConversation(externalId);
    const foreign = messages.filter((m) => m.direction === "outbound" && !ours.has(m.text));
    if (foreign.length) return { takenOver: true, reason: `a person sent "${foreign.at(-1)!.text.slice(0, 60)}" in Zalo` };
    if ((await this.composerText()).trim()) return { takenOver: true, reason: "a person is typing in the Zalo composer" };
    return { takenOver: false, reason: "" };
  }
}

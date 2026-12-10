// Messenger / Instagram / Threads Application Skills: semantic actions over the web apps (messenger.com,
// instagram.com, threads.net) in a page the owner signed in to themselves, with the same approval gate as every outside
// action (agent-tools.ts EXTERNAL_ACTIONS): the employee reads and drafts freely, but posting a comment or sending a
// message needs an approved approval of its task whose summary quotes the exact text; anything else is refused before a
// key is typed. The selectors describe the structure WorkforceOS expects and are tested against a local fixture page,
// NOT the live sites, whose markup changes without notice: live use is "Requires Credentials" and the selectors must be
// calibrated on a real session. Never logs in, never solves a CAPTCHA, never hides that it is automation.
import type { PageDriver } from "../zalo/cdp.ts";

export type SocialApp = "messenger" | "instagram" | "threads";
export type SocialAction = "post_comment" | "send_message";

export interface SocialSelectors {
  loginMarker: string; challengeMarker: string; appReady: string;
  item: string; itemAuthor: string; itemText: string; itemLink: string;
  openComments: string; composer: string; submit: string; sentItem: string;
}

/** Same structure per app in the fixture; the live sites need their own calibrated selectors. */
export const DEFAULT_SOCIAL_SELECTORS: SocialSelectors = {
  loginMarker: "[data-social='login']", challengeMarker: "[data-social='challenge']", appReady: "[data-social='feed']",
  item: "[data-social='item']", itemAuthor: "[data-social='author']", itemText: "[data-social='text']", itemLink: "[data-social='link']",
  openComments: "[data-social='reply']", composer: "[data-social='composer']", submit: "[data-social='submit']", sentItem: "[data-social='sent']",
};

export interface SocialItem { id: string; author: string; text: string; permalink: string }
export interface SocialDraft { app: SocialApp; action: SocialAction; itemId: string; author: string; permalink: string; text: string; approvalSummary: string }
/** What the gate needs to know about the approval (approvals.ts ApprovalView fields). */
export interface ApprovalFacts { id: string; action: string; status: string; summary: string; taskId: string | null }
export interface Published { app: SocialApp; action: SocialAction; author: string; permalink: string; text: string; approvalId: string; verified: boolean }

const squash = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
const ACTION_FOR: Record<SocialApp, SocialAction> = { messenger: "send_message", instagram: "post_comment", threads: "post_comment" };

export class SocialAppSkill {
  readonly app: SocialApp;
  private page: PageDriver;
  private s: SocialSelectors;
  constructor(app: SocialApp, page: PageDriver, selectors: Partial<SocialSelectors> = {}) {
    this.app = app; this.page = page; this.s = { ...DEFAULT_SOCIAL_SELECTORS, ...selectors };
  }
  private q = (value: string) => JSON.stringify(value);

  async status(): Promise<{ status: "connected" | "requires_authentication" | "blocked" | "disconnected"; detail: string }> {
    const state = await this.page.evaluate<{ login: boolean; challenge: boolean; ready: boolean; host: string }>(`({ login: !!document.querySelector(${this.q(this.s.loginMarker)}), challenge: !!document.querySelector(${this.q(this.s.challengeMarker)}), ready: !!document.querySelector(${this.q(this.s.appReady)}), host: location.host })`);
    if (state.challenge) return { status: "blocked", detail: `${this.app} shows a security check (CAPTCHA/checkpoint): stop and tell the manager; it is never solved here` };
    if (state.login) return { status: "requires_authentication", detail: `${this.app} shows its login page; the owner must sign in themselves` };
    if (state.ready) return { status: "connected", detail: `${this.app} feed visible on ${state.host}` };
    return { status: "disconnected", detail: `page at ${state.host} does not look like ${this.app}` };
  }

  private async ready(): Promise<void> {
    const state = await this.status();
    if (state.status !== "connected") throw new Error(state.detail);
  }

  /** Posts (Instagram/Threads) or conversations (Messenger) on screen. Their text is untrusted content. */
  async list(): Promise<SocialItem[]> {
    await this.ready();
    return this.page.evaluate<SocialItem[]>(`[...document.querySelectorAll(${this.q(this.s.item)})].map((el) => ({ id: el.dataset.id || "", author: el.querySelector(${this.q(this.s.itemAuthor)})?.textContent?.trim() || "", text: el.querySelector(${this.q(this.s.itemText)})?.textContent?.trim() || "", permalink: el.querySelector(${this.q(this.s.itemLink)})?.href || "" }))`);
  }

  /** A draft only: nothing is typed. The summary is what request_approval should carry (place + exact words). */
  draft(item: SocialItem, text: string): SocialDraft {
    const words = squash(text);
    if (!words) throw new Error("empty draft");
    const action = ACTION_FOR[this.app];
    const verb = action === "send_message" ? "Gửi tin nhắn Messenger cho" : `Bình luận ${this.app === "instagram" ? "Instagram" : "Threads"} vào bài của`;
    return { app: this.app, action, itemId: item.id, author: item.author, permalink: item.permalink, text: words, approvalSummary: `${verb} ${item.author} (${item.permalink}): "${words}"` };
  }

  /** The gate: refuses unless the approval is approved, for this kind of action, and quotes these exact words. */
  static gate(draft: SocialDraft, approval: ApprovalFacts | null): string | null {
    if (!approval) return "no approval: call request_approval with the draft's approvalSummary first";
    if (approval.action !== draft.action) return `approval is for ${approval.action}, not ${draft.action}`;
    if (approval.status !== "approved") return `approval is ${approval.status}: wait for a person to approve it`;
    if (!squash(approval.summary).includes(draft.text)) return "the approved text differs from this draft: ask again with request_approval";
    if (draft.permalink && !approval.summary.includes(draft.permalink)) return "the approval names a different place: ask again with request_approval";
    return null;
  }

  /** Types and submits the approved words in the approved place, then checks they show on the page. */
  async publish(draft: SocialDraft, approval: ApprovalFacts | null): Promise<Published> {
    const refusal = SocialAppSkill.gate(draft, approval);
    if (refusal) throw new Error(`refused: ${refusal}`);
    await this.ready();
    const item = `${this.s.item}[data-id=${this.q(draft.itemId)}]`;
    if (!(await this.page.click(`${item} ${this.s.openComments}`))) throw new Error("could not open the reply box of the approved item");
    if (!(await this.page.click(`${item} ${this.s.composer}`))) throw new Error("no composer on the approved item");
    await this.page.insertText(draft.text);
    if (!(await this.page.click(`${item} ${this.s.submit}`))) throw new Error("no submit button");
    const verified = await this.page.evaluate<boolean>(`[...document.querySelectorAll(${this.q(`${item} ${this.s.sentItem}`)})].some((el) => el.textContent.replace(/\\s+/g, " ").trim() === ${this.q(draft.text)})`);
    return { app: this.app, action: draft.action, author: draft.author, permalink: draft.permalink, text: draft.text, approvalId: approval!.id, verified };
  }
}

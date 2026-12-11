// The Sandbox channel: a real, in-process channel with no outside customers. Its status is always "sandbox". People use
// it to try replies, approvals and handoff before connecting a live channel; tests and the preview use it too.
import type { ChannelAdapter, ChannelMessage, ChannelThread } from "./adapter.ts";

export class SandboxChannel implements ChannelAdapter {
  readonly channel = "sandbox" as const;
  private threads = new Map<string, { name: string; messages: ChannelMessage[]; unread: number; composer: string }>();
  private seq = 0;

  async status() { return { status: "sandbox" as const, detail: "sandbox channel: no real customers" }; }

  /** A (pretend) customer writes in. */
  receive(externalId: string, name: string, text: string): void {
    const thread = this.threads.get(externalId) ?? { name, messages: [], unread: 0, composer: "" };
    thread.messages.push({ externalId: `sbx${++this.seq}`, author: name, text, direction: "inbound" });
    thread.unread += 1;
    this.threads.set(externalId, thread);
  }
  /** A person replies directly in the channel (outside WorkforceOS). */
  personReplies(externalId: string, text: string): void {
    this.threads.get(externalId)?.messages.push({ externalId: `sbx${++this.seq}`, author: "", text, direction: "outbound" });
  }

  async detectNew(): Promise<ChannelThread[]> {
    return [...this.threads].filter(([, t]) => t.unread > 0).map(([externalId, t]) => ({ externalId, name: t.name, preview: t.messages.at(-1)?.text ?? "", unread: t.unread }));
  }
  async readConversation(externalId: string): Promise<ChannelMessage[]> {
    const thread = this.threads.get(externalId);
    if (!thread) throw new Error(`no sandbox conversation ${externalId}`);
    thread.unread = 0;
    return [...thread.messages];
  }
  async search(query: string): Promise<ChannelThread[]> {
    return [...this.threads].filter(([, t]) => t.name.toLocaleLowerCase("vi").includes(query.toLocaleLowerCase("vi"))).map(([externalId, t]) => ({ externalId, name: t.name, preview: "", unread: 0 }));
  }
  async send(externalId: string, text: string) {
    const thread = this.threads.get(externalId);
    if (!thread) return { ok: false as const, error: `no sandbox conversation ${externalId}` };
    thread.messages.push({ externalId: `sbx${++this.seq}`, author: "", text, direction: "outbound" });
    return { ok: true as const };
  }
  async verifySent(externalId: string, text: string) {
    const last = this.threads.get(externalId)?.messages.filter((m) => m.direction === "outbound").at(-1);
    return last?.text === text ? { verified: true, detail: "message visible in the sandbox conversation" } : { verified: false, detail: "not found in the sandbox conversation" };
  }
  async detectHumanTakeover(externalId: string, known: readonly string[]) {
    const thread = this.threads.get(externalId);
    const foreign = thread?.messages.filter((m) => m.direction === "outbound" && !known.includes(m.text)) ?? [];
    if (foreign.length) return { takenOver: true, reason: `a person sent "${foreign.at(-1)!.text.slice(0, 60)}"` };
    return thread?.composer ? { takenOver: true, reason: "a person is typing" } : { takenOver: false, reason: "" };
  }
}

// Email awareness source over IMAP (RFC 9051/3501 subset): LOGIN or AUTHENTICATE XOAUTH2 (Gmail-style), SELECT,
// UID SEARCH, UID FETCH of a few headers. It only reads: it fetches with BODY.PEEK so nothing is marked read, and it
// never fetches bodies. New mail becomes Awareness signals; the cursor (UIDVALIDITY + last UID) is stored per mailbox,
// so a restart neither repeats nor floods. Credentials come from a provider at poll time and are never stored or logged.
import { connect as tcpConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Signal, Watcher } from "../awareness.ts";
import type { Ctx } from "../core.ts";
import { detectInjection } from "../untrusted.ts";

export interface ImapAuth { kind: "login"; user: string; password: string }
export interface ImapOAuth { kind: "xoauth2"; user: string; accessToken: string }

export interface EmailWatcherOptions {
  id: string;
  host: string;
  port: number;
  /** "tls" (implicit TLS, port 993) is required except for loopback hosts, where "plain" is allowed for local fixtures. */
  security: "tls" | "plain";
  mailbox?: string;
  /** Called at each poll; resolve it from the credential vault. The result is used for this connection only. */
  auth: () => Promise<ImapAuth | ImapOAuth>;
  minIntervalMs?: number;
  maxIntervalMs?: number;
  /** On the very first poll, how many of the newest messages to report (default 0: start from now). */
  backfill?: number;
  timeoutMs?: number;
  maxPerPoll?: number;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

interface Response { tag: string; status: "OK" | "NO" | "BAD"; text: string; untagged: string[]; literals: string[] }

/** A minimal IMAP connection: one command at a time, literals handled. */
export class ImapConnection {
  private socket: Socket;
  private buffer = Buffer.alloc(0);
  private waiting: ((error?: Error) => void) | null = null;
  private seq = 0;
  private closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => { this.buffer = Buffer.concat([this.buffer, chunk]); this.waiting?.(); });
    socket.on("error", (error) => { this.closed = true; this.waiting?.(error); });
    socket.on("close", () => { this.closed = true; this.waiting?.(new Error("connection closed")); });
  }

  static async open(options: Pick<EmailWatcherOptions, "host" | "port" | "security" | "timeoutMs">): Promise<ImapConnection> {
    if (options.security === "plain" && !LOOPBACK.has(options.host)) throw new Error("plain IMAP is allowed only to a loopback host; use TLS");
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = options.security === "tls" ? tlsConnect({ host: options.host, port: options.port, servername: options.host }, () => resolve(s)) : tcpConnect({ host: options.host, port: options.port }, () => resolve(s));
      s.once("error", reject);
      s.setTimeout(options.timeoutMs ?? 15_000, () => s.destroy(new Error("IMAP timeout")));
    });
    const connection = new ImapConnection(socket);
    const greeting = await connection.readLine();
    if (!/^\* (OK|PREAUTH)/i.test(greeting)) throw new Error("unexpected IMAP greeting");
    return connection;
  }

  private async wait(): Promise<void> {
    if (this.closed) throw new Error("connection closed");
    await new Promise<void>((resolve, reject) => { this.waiting = (error) => { this.waiting = null; if (error) reject(error); else resolve(); }; });
  }

  private async readLine(): Promise<string> {
    for (;;) {
      const end = this.buffer.indexOf("\r\n");
      if (end >= 0) { const line = this.buffer.subarray(0, end).toString("utf8"); this.buffer = this.buffer.subarray(end + 2); return line; }
      await this.wait();
    }
  }

  private async readBytes(count: number): Promise<string> {
    while (this.buffer.length < count) await this.wait();
    const out = this.buffer.subarray(0, count).toString("utf8");
    this.buffer = this.buffer.subarray(count);
    return out;
  }

  /** Sends a command and collects untagged lines (with any literals) until its tagged reply. */
  async command(text: string, onContinue?: () => string): Promise<Response> {
    const tag = `W${++this.seq}`;
    this.socket.write(`${tag} ${text}\r\n`);
    const untagged: string[] = [];
    const literals: string[] = [];
    for (;;) {
      let line = await this.readLine();
      if (line.startsWith("+")) { this.socket.write(`${onContinue ? onContinue() : ""}\r\n`); continue; }
      while (/\{(\d+)\}$/.test(line)) {
        const size = Number(line.match(/\{(\d+)\}$/)![1]);
        literals.push(await this.readBytes(size));
        line += `{literal:${literals.length - 1}}${await this.readLine()}`;
      }
      if (line.startsWith(`${tag} `)) {
        const [, status, rest] = line.match(/^\S+ (OK|NO|BAD)\s?(.*)$/i) ?? [];
        return { tag, status: (status?.toUpperCase() ?? "BAD") as Response["status"], text: rest ?? line, untagged, literals };
      }
      untagged.push(line);
    }
  }

  close(): void { if (!this.closed) { this.socket.write("Z LOGOUT\r\n"); this.socket.end(); } }
}

const quote = (value: string) => `"${value.replace(/["\\]/g, (c) => `\\${c}`)}"`;

/** Decodes RFC 2047 encoded words (=?charset?B|Q?...?=) for UTF-8 and Latin-1 subjects and names. */
export function decodeMimeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (_all, charset: string, encoding: string, text: string) => {
    const bytes = encoding.toUpperCase() === "B" ? Buffer.from(text, "base64") : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1");
    return /utf-?8/i.test(charset) ? bytes.toString("utf8") : bytes.toString("latin1");
  });
}

export function parseHeaders(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\r\n[ \t]+/g, " ").split(/\r\n/)) {
    const match = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (match) out[match[1]!.toLowerCase()] = decodeMimeWords(match[2]!.trim());
  }
  return out;
}

const threadOf = (subject: string) => subject.replace(/^\s*((re|fw|fwd|tl|trả lời|chuyển tiếp)\s*:\s*)+/iu, "").trim().toLowerCase();
const URGENT = /\b(gấp|khẩn|urgent|asap)\b/iu;

export function createEmailWatcher(ctx: Ctx, orgId: string, options: EmailWatcherOptions): Watcher {
  const mailbox = options.mailbox ?? "INBOX";
  const account = `${options.id}:${mailbox}`;
  return {
    id: options.id,
    minIntervalMs: options.minIntervalMs ?? 60_000,
    maxIntervalMs: options.maxIntervalMs ?? 15 * 60_000,
    async poll(): Promise<Signal[]> {
      const connection = await ImapConnection.open(options);
      try {
        const auth = await options.auth();
        const login = auth.kind === "login"
          ? await connection.command(`LOGIN ${quote(auth.user)} ${quote(auth.password)}`)
          : await connection.command(`AUTHENTICATE XOAUTH2 ${Buffer.from(`user=${auth.user}\u0001auth=Bearer ${auth.accessToken}\u0001\u0001`).toString("base64")}`, () => "");
        if (login.status !== "OK") throw new Error("IMAP sign-in was refused");
        const select = await connection.command(`EXAMINE ${quote(mailbox)}`);
        if (select.status !== "OK") throw new Error(`cannot open mailbox ${mailbox}`);
        const validity = Number(select.untagged.join(" ").match(/UIDVALIDITY (\d+)/i)?.[1] ?? 0);
        const uidNext = Number(select.untagged.join(" ").match(/UIDNEXT (\d+)/i)?.[1] ?? 0);
        const row = ctx.db.sql.prepare("SELECT uid_validity, last_uid FROM email_seen WHERE org_id = ? AND mailbox = ?").get(orgId, account) as { uid_validity: number; last_uid: number } | undefined;
        // First poll, or the server renumbered the mailbox: start from now (or a small backfill), never from the beginning.
        let last = row && row.uid_validity === validity ? row.last_uid : Math.max(0, (uidNext || 1) - 1 - (options.backfill ?? 0));
        const search = await connection.command(`UID SEARCH UID ${last + 1}:*`);
        const uids = search.untagged.filter((line) => /^\* SEARCH/i.test(line)).flatMap((line) => line.replace(/^\* SEARCH\s*/i, "").split(/\s+/)).map(Number).filter((uid) => uid > last).sort((a, b) => a - b).slice(0, options.maxPerPoll ?? 50);
        const signals: Signal[] = [];
        if (uids.length) {
          const fetched = await connection.command(`UID FETCH ${uids.join(",")} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID DATE)])`);
          for (const line of fetched.untagged) {
            const uid = Number(line.match(/UID (\d+)/i)?.[1]);
            const literal = line.match(/\{literal:(\d+)\}/)?.[1];
            if (!uid || literal === undefined) continue;
            const headers = parseHeaders(fetched.literals[Number(literal)]!);
            const subject = (headers.subject ?? "(không tiêu đề)").slice(0, 300);
            const from = (headers.from ?? "").slice(0, 200);
            const injection = detectInjection(`${from} ${subject}`);
            signals.push({
              source: `email:${options.id}`, kind: "email", key: headers["message-id"] ?? `${validity}:${uid}`,
              summary: `${from.replace(/\s*<[^>]+>/, "") || from}: ${subject}`, priorityHint: URGENT.test(subject) ? "high" : "normal",
              payload: { mailbox, uid, from, subject, date: headers.date ?? null, thread: threadOf(subject), untrusted: true, injectionSuspected: injection.length > 0 },
              at: ctx.clock.now(),
            });
            last = Math.max(last, uid);
          }
        }
        ctx.db.sql.prepare("INSERT INTO email_seen (org_id, mailbox, uid_validity, last_uid, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(org_id, mailbox) DO UPDATE SET uid_validity = excluded.uid_validity, last_uid = excluded.last_uid, updated_at = excluded.updated_at")
          .run(orgId, account, validity, last, ctx.clock.now());
        return signals;
      } finally {
        connection.close();
      }
    },
  };
}

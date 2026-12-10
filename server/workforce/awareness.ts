// Awareness Engine: lightweight watchers turn environment changes into signals. No model is ever called here: watchers
// poll cheap sources (an unread badge, a folder, an inbox count) or receive pushes, and the engine dedupes, debounces,
// rate-limits and bounds what reaches the Attention Engine.
import type { Ctx } from "./core.ts";
import { sha256 } from "./core.ts";

export interface Signal {
  source: string;
  kind: "message" | "call" | "email" | "notification" | "file" | "schedule" | "business_event" | "agent_event" | "user_request" | "app_state";
  /** Stable identity of the underlying event (message id, file path + mtime). Two signals with the same key are one event. */
  key: string;
  summary: string;
  priorityHint?: "low" | "normal" | "high" | "urgent";
  payload?: Record<string, unknown>;
  at: number;
}

export interface Watcher {
  id: string;
  /** Returns new signals since the last poll. Must be cheap: no model calls. */
  poll(): Promise<Signal[]>;
  minIntervalMs: number;
  maxIntervalMs: number;
}

export interface WatcherHealth { id: string; healthy: boolean; consecutiveFailures: number; intervalMs: number; nextPollAt: number; lastError: string | null; polls: number }

export interface AwarenessOptions {
  dedupTtlMs?: number;
  /** Signals with the same source and kind arriving inside this window are folded into one. */
  debounceMs?: number;
  /** Token bucket per source. */
  ratePerMinute?: number;
  /** Bounded queue: past it, the lowest-priority signals are dropped and counted. */
  maxQueue?: number;
}

const RANK = { low: 0, normal: 1, high: 2, urgent: 3 } as const;

export class AwarenessEngine {
  private ctx: Ctx;
  private orgId: string;
  private options: Required<AwarenessOptions>;
  private watchers = new Map<string, { watcher: Watcher; health: WatcherHealth }>();
  private queue: Signal[] = [];
  private pendingDebounce = new Map<string, { signal: Signal; count: number; due: number }>();
  private buckets = new Map<string, { tokens: number; at: number }>();
  stats = { received: 0, duplicates: 0, debounced: 0, rateLimited: 0, dropped: 0, delivered: 0 };

  constructor(ctx: Ctx, orgId: string, options: AwarenessOptions = {}) {
    this.ctx = ctx;
    this.orgId = orgId;
    this.options = { dedupTtlMs: 24 * 3600_000, debounceMs: 2000, ratePerMinute: 30, maxQueue: 500, ...options };
  }

  addWatcher(watcher: Watcher): void {
    this.watchers.set(watcher.id, { watcher, health: { id: watcher.id, healthy: true, consecutiveFailures: 0, intervalMs: watcher.minIntervalMs, nextPollAt: this.ctx.clock.now(), lastError: null, polls: 0 } });
  }

  health(): WatcherHealth[] { return [...this.watchers.values()].map((entry) => ({ ...entry.health })); }

  /** Polls every watcher that is due. Adaptive: an empty poll doubles the interval up to the max; a signal resets it to
   * the min; a failure backs off exponentially and marks the watcher unhealthy after three in a row. */
  async tick(): Promise<void> {
    const now = this.ctx.clock.now();
    for (const { watcher, health } of this.watchers.values()) {
      if (health.nextPollAt > now) continue;
      health.polls += 1;
      try {
        const signals = await watcher.poll();
        health.consecutiveFailures = 0;
        health.healthy = true;
        health.lastError = null;
        health.intervalMs = signals.length ? watcher.minIntervalMs : Math.min(watcher.maxIntervalMs, health.intervalMs * 2);
        for (const signal of signals) this.ingest(signal);
      } catch (error) {
        health.consecutiveFailures += 1;
        health.lastError = (error as Error).message;
        health.healthy = health.consecutiveFailures < 3;
        health.intervalMs = Math.min(watcher.maxIntervalMs, watcher.minIntervalMs * 2 ** health.consecutiveFailures);
      }
      health.nextPollAt = now + health.intervalMs;
    }
    this.flushDebounced();
  }

  /** Push path (OS notifications, webhooks, accessibility events). */
  ingest(signal: Signal): void {
    this.stats.received += 1;
    const now = this.ctx.clock.now();
    const fingerprint = sha256(`${signal.source}|${signal.kind}|${signal.key}`);
    const seen = this.ctx.db.sql.prepare("SELECT expires_at FROM awareness_seen WHERE org_id = ? AND fingerprint = ?").get(this.orgId, fingerprint) as { expires_at: number } | undefined;
    if (seen && seen.expires_at > now) { this.stats.duplicates += 1; return; }
    this.ctx.db.sql.prepare("INSERT INTO awareness_seen (org_id, fingerprint, seen_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(org_id, fingerprint) DO UPDATE SET seen_at = excluded.seen_at, expires_at = excluded.expires_at")
      .run(this.orgId, fingerprint, now, now + this.options.dedupTtlMs);
    const group = `${signal.source}|${signal.kind}|${String(signal.payload?.thread ?? "")}`;
    const pending = this.pendingDebounce.get(group);
    if (pending) {
      this.stats.debounced += 1;
      pending.count += 1;
      pending.signal = { ...signal, summary: `${signal.summary} (+${pending.count - 1} more)`, priorityHint: maxPriority(pending.signal.priorityHint, signal.priorityHint) };
      return;
    }
    this.pendingDebounce.set(group, { signal, count: 1, due: now + this.options.debounceMs });
  }

  private flushDebounced(): void {
    const now = this.ctx.clock.now();
    for (const [group, pending] of this.pendingDebounce) {
      if (pending.due > now) continue;
      this.pendingDebounce.delete(group);
      if (!this.take(pending.signal.source)) { this.stats.rateLimited += 1; continue; }
      this.enqueue(pending.signal);
    }
  }

  private take(source: string): boolean {
    const now = this.ctx.clock.now();
    const bucket = this.buckets.get(source) ?? { tokens: this.options.ratePerMinute, at: now };
    bucket.tokens = Math.min(this.options.ratePerMinute, bucket.tokens + ((now - bucket.at) / 60_000) * this.options.ratePerMinute);
    bucket.at = now;
    this.buckets.set(source, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  private enqueue(signal: Signal): void {
    this.queue.push(signal);
    if (this.queue.length > this.options.maxQueue) {
      let lowest = 0;
      for (let index = 1; index < this.queue.length; index += 1) if (RANK[this.queue[index]!.priorityHint ?? "normal"] < RANK[this.queue[lowest]!.priorityHint ?? "normal"]) lowest = index;
      this.queue.splice(lowest, 1);
      this.stats.dropped += 1;
    }
  }

  /** Hands queued signals to the Attention Engine, oldest first. */
  drain(max = 50): Signal[] {
    this.flushDebounced();
    const out = this.queue.splice(0, max);
    this.stats.delivered += out.length;
    return out;
  }

  /** True when nothing is due and nothing waits: an idle employee costs no model tokens and no polling beyond the max interval. */
  idle(): boolean {
    return this.queue.length === 0 && this.pendingDebounce.size === 0;
  }
}

function maxPriority(a: Signal["priorityHint"], b: Signal["priorityHint"]): Signal["priorityHint"] {
  return RANK[a ?? "normal"] >= RANK[b ?? "normal"] ? a ?? "normal" : b ?? "normal";
}

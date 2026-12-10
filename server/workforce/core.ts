import { createHash, randomUUID } from "node:crypto";
import type { WorkforceDb } from "./db.ts";

export interface Clock { now(): number }
export const SYSTEM_CLOCK: Clock = { now: () => Date.now() };

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Who acts. A human user, an AI employee, or the system itself (sweepers, recovery). */
export type Actor = { kind: "user"; id: string } | { kind: "employee"; id: string } | { kind: "system"; id: string };
export const actorLabel = (actor: Actor): string => `${actor.kind}:${actor.id}`;

export class WorkforceError extends Error {
  readonly code: "not_found" | "forbidden" | "invalid" | "conflict" | "killed";
  constructor(code: WorkforceError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface Ctx { db: WorkforceDb; clock: Clock; log: StructuredLog }

export interface LogLine { at: number; level: "info" | "warn" | "error"; event: string; orgId?: string; [key: string]: unknown }
export interface StructuredLog { write(line: LogLine): void; lines(): readonly LogLine[] }

/** Structured JSON log kept in a bounded ring; `sink` forwards each line (stderr in the server). */
export function createLog(sink?: (line: string) => void, capacity = 2000): StructuredLog {
  const ring: LogLine[] = [];
  return {
    write(line) {
      ring.push(line);
      if (ring.length > capacity) ring.shift();
      sink?.(JSON.stringify(line));
    },
    lines: () => ring,
  };
}

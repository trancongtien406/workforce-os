import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, type Migration } from "./migrations.ts";

export interface WorkforceDb {
  sql: DatabaseSync;
  /** Nested calls join the outer transaction through a savepoint. */
  tx<T>(fn: () => T): T;
  close(): void;
}

/** Opens (or creates) the WorkforceOS database, `:memory:` for tests, and applies pending migrations in order. */
export function openWorkforceDb(path: string, migrations: readonly Migration[] = MIGRATIONS): WorkforceDb {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sql = new DatabaseSync(path);
  if (path !== ":memory:") {
    try { chmodSync(path, 0o600); } catch { /* Windows has no POSIX modes */ }
    sql.exec("PRAGMA journal_mode = WAL");
  }
  sql.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  let depth = 0;
  const tx = <T>(fn: () => T): T => {
    const savepoint = `wf_${depth}`;
    if (depth === 0) sql.exec("BEGIN IMMEDIATE"); else sql.exec(`SAVEPOINT ${savepoint}`);
    depth += 1;
    try {
      const result = fn();
      depth -= 1;
      if (depth === 0) sql.exec("COMMIT"); else sql.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      depth -= 1;
      if (depth === 0) sql.exec("ROLLBACK"); else sql.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    }
  };
  migrate(sql, tx, migrations);
  return { sql, tx, close: () => sql.close() };
}

export function migrate(sql: DatabaseSync, tx: <T>(fn: () => T) => T, migrations: readonly Migration[]): number[] {
  sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)");
  const applied = new Set((sql.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map((row) => row.version));
  const ran: number[] = [];
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const migration of ordered) {
    if (applied.has(migration.version)) continue;
    tx(() => {
      sql.exec(migration.sql);
      sql.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(migration.version, migration.name, Date.now());
    });
    ran.push(migration.version);
  }
  return ran;
}

export const json = (value: unknown): string => JSON.stringify(value ?? null);
export function parse<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string") return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

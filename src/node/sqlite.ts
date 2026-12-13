// D1 and KV on one SQLite file (node:sqlite), so the Worker code runs unchanged on Node.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Like, D1StatementLike } from "../index/d1.js";
import type { KvLike } from "../worker/env.js";

export function openDb(path: string, migrationsDir: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, metadata TEXT, expires_at INTEGER)");
  const done = new Set((db.prepare("SELECT name FROM _migrations").all() as { name: string }[]).map((r) => r.name));
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(join(migrationsDir, f), "utf8"));
      db.prepare("INSERT INTO _migrations (name) VALUES (?)").run(f);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }
  return db;
}

const arg = (v: unknown): SQLInputValue => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : (v as SQLInputValue));

class Stmt implements D1StatementLike {
  constructor(private readonly db: DatabaseSync, readonly sql: string, readonly values: unknown[] = []) {}
  bind(...values: unknown[]): D1StatementLike {
    return new Stmt(this.db, this.sql, values);
  }
  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.values.map(arg)) as T[] };
  }
  async run(): Promise<unknown> {
    return this.db.prepare(this.sql).run(...this.values.map(arg));
  }
}

/** The part of the D1 API that D1Index uses. batch() runs in one transaction, as D1 does. */
export class SqliteD1 implements D1Like {
  constructor(private readonly db: DatabaseSync) {}
  prepare(sql: string): D1StatementLike {
    return new Stmt(this.db, sql);
  }
  async batch(stmts: D1StatementLike[]): Promise<unknown[]> {
    this.db.exec("BEGIN");
    try {
      const out: unknown[] = [];
      for (const s of stmts) out.push(await s.run());
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

interface PutOpts {
  expirationTtl?: number;
  expiration?: number;
  metadata?: unknown;
}
interface ListOpts {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

/** The part of the Workers KV API that the OAuth provider and bot tokens use. Expired keys read as missing. */
export class SqliteKv implements KvLike {
  constructor(private readonly db: DatabaseSync) {}
  private now = () => Math.floor(Date.now() / 1000);

  async get(key: string, opts?: { type?: string } | string): Promise<any> {
    const r = this.db.prepare("SELECT value, expires_at FROM kv WHERE key = ?").get(key) as { value: string; expires_at: number | null } | undefined;
    if (!r) return null;
    if (r.expires_at !== null && r.expires_at <= this.now()) {
      this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
      return null;
    }
    const type = typeof opts === "string" ? opts : opts?.type;
    return type === "json" ? JSON.parse(r.value) : r.value;
  }

  async put(key: string, value: string, opts: PutOpts = {}): Promise<void> {
    const exp = opts.expiration ?? (opts.expirationTtl ? this.now() + opts.expirationTtl : null);
    this.db
      .prepare("INSERT INTO kv (key, value, metadata, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, metadata = excluded.metadata, expires_at = excluded.expires_at")
      .run(key, value, opts.metadata === undefined ? null : JSON.stringify(opts.metadata), exp);
  }

  async delete(key: string): Promise<void> {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
  }

  async list(opts: ListOpts = {}): Promise<{ keys: { name: string; expiration?: number; metadata?: unknown }[]; list_complete: boolean; cursor?: string }> {
    const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 1000);
    const rows = this.db
      .prepare("SELECT key, metadata, expires_at FROM kv WHERE key >= ? AND key < ? AND key > ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?")
      .all(opts.prefix ?? "", (opts.prefix ?? "") + "￿", opts.cursor ?? "", this.now(), limit + 1) as { key: string; metadata: string | null; expires_at: number | null }[];
    const page = rows.slice(0, limit);
    const keys = page.map((r) => ({ name: r.key, ...(r.expires_at !== null ? { expiration: r.expires_at } : {}), ...(r.metadata ? { metadata: JSON.parse(r.metadata) } : {}) }));
    const more = rows.length > limit;
    return { keys, list_complete: !more, ...(more ? { cursor: page[page.length - 1].key } : {}) };
  }

  /** Drops expired keys. Called on a timer. */
  sweep(): void {
    this.db.prepare("DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?").run(this.now());
  }
}

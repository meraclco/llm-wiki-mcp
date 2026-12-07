// D1Index: the page index in Cloudflare D1 with FTS5. Schema: migrations/0001_pages.sql.
import { pageMeta } from "../core/header.js";
import { keyTerms, pageDate, phraseOf, rankHits, snippetOf, hasPhrase, type BodyRow, type PageIndex, type PageRow, type SearchHit, type SearchOptions } from "../core/pageindex.js";
import { stem } from "../core/paths.js";

/** The part of the D1 API this module uses. */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
  batch(stmts: D1StatementLike[]): Promise<unknown[]>;
}
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

const marks = (n: number) => Array(n).fill("?").join(", ");
const quote = (t: string) => `"${t.replace(/"/g, '""')}"*`;

interface Row {
  kb: string;
  path: string;
  title: string;
  summary: string;
  tags: string;
  meta: string;
  body: string;
  page_date: string;
  phrase?: number;
  snippet?: string;
}

export class D1Index implements PageIndex {
  constructor(private readonly db: D1Like) {}

  private upsertStmt(kb: string, path: string, text: string): D1StatementLike {
    const m = pageMeta(text);
    return this.db
      .prepare(
        `INSERT INTO pages (kb, path, title, summary, tags, meta, body, page_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT (kb, path) DO UPDATE SET title = excluded.title, summary = excluded.summary, tags = excluded.tags,
           meta = excluded.meta, body = excluded.body, page_date = excluded.page_date, updated_at = excluded.updated_at`,
      )
      .bind(kb, path, m.title || stem(path), m.summary, m.tags.join(" "), JSON.stringify(m.frontmatter ?? {}), text, pageDate(text));
  }

  async upsert(kb: string, path: string, text: string): Promise<void> {
    await this.upsertStmt(kb, path, text).run();
  }

  async upsertMany(kb: string, pages: { path: string; text: string }[]): Promise<void> {
    for (let i = 0; i < pages.length; i += 50) {
      await this.db.batch(pages.slice(i, i + 50).map((p) => this.upsertStmt(kb, p.path, p.text)));
    }
  }

  async remove(kb: string, path: string): Promise<void> {
    await this.db.prepare("DELETE FROM pages WHERE kb = ? AND path = ?").bind(kb, path).run();
  }

  /** Delete rows of `kb` whose path is not in `keep`. Returns the number deleted. */
  async prune(kb: string, keep: Set<string>): Promise<number> {
    const { results } = await this.db.prepare("SELECT path FROM pages WHERE kb = ?").bind(kb).all<{ path: string }>();
    const gone = results.map((r) => r.path).filter((p) => !keep.has(p));
    for (let i = 0; i < gone.length; i += 50) {
      await this.db.batch(gone.slice(i, i + 50).map((p) => this.db.prepare("DELETE FROM pages WHERE kb = ? AND path = ?").bind(kb, p)));
    }
    return gone.length;
  }

  async list(kb: string, prefix: string): Promise<PageRow[]> {
    const { results } = await this.db
      .prepare("SELECT kb, path, title, summary, tags, meta FROM pages WHERE kb = ? AND substr(path, 1, length(?)) = ? ORDER BY path")
      .bind(kb, prefix, prefix)
      .all<Row>();
    return results.map((r) => ({ kb: r.kb, path: r.path, title: r.title, summary: r.summary, tags: r.tags ? r.tags.split(" ") : [], meta: safeJson(r.meta) }));
  }

  private async match(kbs: string[], expr: string, dir: string, limit: number, phrase: string): Promise<Row[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.kb, p.path, p.title, p.summary, p.page_date, snippet(pages_fts, 3, '', '', '…', 16) AS snippet,
           (? != '' AND instr(lower(p.title || ' ' || p.summary || ' ' || p.body), ?) > 0) AS phrase
         FROM pages_fts JOIN pages p ON p.id = pages_fts.rowid
         WHERE pages_fts MATCH ? AND p.kb IN (${marks(kbs.length)}) AND substr(p.path, 1, length(?)) = ?
         ORDER BY bm25(pages_fts, 10.0, 4.0, 2.0, 1.0) LIMIT ?`,
      )
      .bind(phrase, phrase, expr, ...kbs, dir, dir, limit)
      .all<Row>();
    return results;
  }

  async search(kbs: string[], query: string, opts: SearchOptions): Promise<SearchHit[]> {
    const ts = keyTerms(query);
    if (!ts.length || !kbs.length) return [];
    const dir = opts.dir ? opts.dir.replace(/\/?$/, "/") : "";
    const phrase = phraseOf(query);
    const pool = Math.max(100, opts.max * 5);
    const { results: exact } = await this.db
      .prepare(`SELECT kb, path, title, summary, body, page_date FROM pages WHERE kb IN (${marks(kbs.length)}) AND lower(title) = lower(?) AND substr(path, 1, length(?)) = ?`)
      .bind(...kbs, query.trim(), dir, dir)
      .all<Row>();
    // Every term first. When that gives fewer than max hits, top up with pages that hold any term.
    let rows = await this.match(kbs, ts.map(quote).join(" "), dir, pool, phrase);
    if (rows.length < opts.max && ts.length > 1) rows = [...rows, ...(await this.match(kbs, ts.map(quote).join(" OR "), dir, pool, phrase))];
    const seen = new Set<string>();
    const merged: (SearchHit & { phrase: boolean; date: string })[] = [];
    const all = [...exact.map((e) => ({ ...e, snippet: snippetOf(e.body, query), phrase: hasPhrase(e.body, phrase) ? 1 : 0 })), ...rows];
    for (const r of all) {
      const k = `${r.kb}:${r.path}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push({ kb: r.kb, path: r.path, title: r.title, summary: r.summary, snippet: (r.snippet ?? "").replace(/\s+/g, " ").trim(), phrase: !!r.phrase, date: r.page_date ?? "" });
    }
    return rankHits(query, merged)
      .slice(0, opts.max)
      .map(({ kb, path, title, summary, snippet }) => ({ kb, path, title, summary, snippet }));
  }

  async candidates(kbs: string[], needle: string, limit: number, dir = ""): Promise<BodyRow[]> {
    if (!kbs.length) return [];
    const d = dir ? dir.replace(/\/?$/, "/") : "";
    const { results } = await this.db
      .prepare(
        `SELECT kb, path, title, body, page_date FROM pages WHERE kb IN (${marks(kbs.length)}) AND instr(lower(body), lower(?)) > 0
           AND substr(path, 1, length(?)) = ? ORDER BY page_date DESC, path LIMIT ?`,
      )
      .bind(...kbs, needle, d, d, limit)
      .all<Row>();
    return results.map((r) => ({ kb: r.kb, path: r.path, title: r.title, body: r.body, date: r.page_date }));
  }
}

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

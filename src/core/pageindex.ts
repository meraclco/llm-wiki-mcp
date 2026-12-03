// The page index serves map, search, project lists and backlinks.
// The Worker keeps it in D1. The local server computes it from the files.

export interface PageRow {
  kb: string;
  path: string;
  title: string;
  summary: string;
  tags: string[];
  meta: Record<string, unknown>;
}

export interface SearchHit {
  kb: string;
  path: string;
  title: string;
  summary: string;
  snippet: string;
}

export interface BodyRow {
  kb: string;
  path: string;
  title: string;
  body: string;
}

export interface SearchOptions {
  dir?: string;
  max: number;
}

export interface PageIndex {
  upsert(kb: string, path: string, text: string): Promise<void>;
  remove(kb: string, path: string): Promise<void>;
  search(kbs: string[], query: string, opts: SearchOptions): Promise<SearchHit[]>;
  /** Markdown pages whose path starts with `prefix` ("" for all). */
  list(kb: string, prefix: string): Promise<PageRow[]>;
  /** Pages in `kbs` whose text contains `needle`, case-insensitive. */
  candidates(kbs: string[], needle: string, limit: number): Promise<BodyRow[]>;
}

export function terms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((t) => t.length > 0);
}

/** 0 exact title, 1 every term in the title, 2 some term in the title, 3 body only. */
export function tier(query: string, title: string): number {
  const t = title.toLowerCase();
  if (t.trim() === query.trim().toLowerCase()) return 0;
  const ts = terms(query);
  if (!ts.length) return 3;
  const tt = new Set(terms(title));
  const inTitle = ts.filter((x) => tt.has(x) || t.includes(x)).length;
  if (inTitle === ts.length) return 1;
  if (inTitle > 0) return 2;
  return 3;
}

/** Stable sort by tier; rows keep their incoming order (relevance) inside a tier. */
export function rankByTitle<T extends { title: string }>(query: string, rows: T[]): T[] {
  return rows.map((r, i) => ({ r, i, k: tier(query, r.title) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r);
}

/** A short excerpt around the first term found in the text. */
export function snippetOf(text: string, query: string, width = 160): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms(query)) {
    at = lower.indexOf(t);
    if (at >= 0) break;
  }
  if (at < 0) return text.slice(0, width).replace(/\s+/g, " ").trim();
  const start = Math.max(0, at - Math.floor(width / 3));
  const s = text.slice(start, start + width).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + s + (start + width < text.length ? "…" : "");
}

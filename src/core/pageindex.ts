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
  /** YYYY-MM-DD from pageDate, or "". */
  date?: string;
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
  /** Pages in `kbs` (under `dir`, if given) whose text contains `needle`, case-insensitive. Newest first. */
  candidates(kbs: string[], needle: string, limit: number, dir?: string): Promise<BodyRow[]>;
}

export function terms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((t) => t.length > 0);
}

// Words that carry no meaning in a search. A query of only such words keeps them.
const STOP = new Set(
  (
    "a an the of on in at to for and or is are was were be been by with from as it its this that these those what which who whom " +
    "do does did we you i my our your me us about how when where why have has had not no there their they them he she his her " +
    "into over up out if then than so can could would should will any some all " +
    "и в во на не что как по к ко с со у о об от до за из для это мы вы я он она они ли же бы был была были есть ещё уже"
  ).split(" "),
);

/** The terms that must match: `terms` without stop words. */
export function keyTerms(query: string): string[] {
  const ts = terms(query);
  const kept = ts.filter((t) => !STOP.has(t));
  return kept.length ? kept : ts;
}

/** A rough English stem for the local scan: drops -ing, -ed, -es, -s from words of 5+ letters. */
export function looseStem(t: string): string {
  if (t.length < 5) return t;
  return t.replace(/(ing|ed|es|s)$/, "");
}

/** The query as one lowercase phrase with single spaces, or "" for a one-word query. */
export function phraseOf(query: string): string {
  const ts = terms(query);
  return ts.length > 1 ? ts.join(" ") : "";
}

/** True when `text` holds the phrase, ignoring case and runs of spaces or punctuation. */
export function hasPhrase(text: string, phrase: string): boolean {
  if (!phrase) return false;
  return terms(text).join(" ").includes(phrase);
}

/**
 * The date a page last changed, as YYYY-MM-DD: its **Last Updated** line,
 * or for a log the newest `## [YYYY-MM-DD]` heading. "" when neither exists.
 */
export function pageDate(text: string): string {
  const lu = text.match(/^\*\*Last Updated\*\*:\s*(\d{4}-\d{2}-\d{2})/m);
  if (lu) return lu[1];
  let best = "";
  for (const m of text.matchAll(/^##\s*\[(\d{4}-\d{2}-\d{2})\]/gm)) if (m[1] > best) best = m[1];
  return best;
}

/** 0 exact title, 1 every term in the title, 2 some term in the title, 3 body only. */
export function tier(query: string, title: string): number {
  const t = title.toLowerCase();
  if (t.trim() === query.trim().toLowerCase()) return 0;
  const ts = keyTerms(query);
  if (!ts.length) return 3;
  const tt = new Set(terms(title));
  const inTitle = ts.filter((x) => tt.has(x) || t.includes(x)).length;
  if (inTitle === ts.length) return 1;
  if (inTitle > 0) return 2;
  return 3;
}

export interface Rankable {
  title: string;
  /** The page text holds the query as a phrase. */
  phrase: boolean;
  /** YYYY-MM-DD from pageDate, or "". */
  date: string;
}

const DAY = 86_400_000;

/**
 * Rank hits. Groups: 0 exact title, 1 every term in the title, 2 the phrase in the text,
 * 3 some term in the title, 4 the rest. Inside a group, rows keep their incoming
 * (relevance) order, and a page changed in the last 14 days moves up 10 places,
 * in the last 60 days 4 places.
 */
export function rankHits<T extends Rankable>(query: string, rows: T[], now = Date.now()): T[] {
  const group = (r: T): number => {
    const t = tier(query, r.title);
    if (t <= 1) return t;
    if (r.phrase) return 2;
    return t === 2 ? 3 : 4;
  };
  const boost = (date: string): number => {
    const at = date ? Date.parse(date) : NaN;
    if (Number.isNaN(at)) return 0;
    const age = (now - at) / DAY;
    return age <= 14 ? 10 : age <= 60 ? 4 : 0;
  };
  const seen = new Map<number, number>();
  return rows
    .map((r, i) => {
      const g = group(r);
      const pos = seen.get(g) ?? 0; // place inside the group, in relevance order
      seen.set(g, pos + 1);
      return { r, g, k: pos - boost(r.date), i };
    })
    .sort((a, b) => a.g - b.g || a.k - b.k || a.i - b.i)
    .map((x) => x.r);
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

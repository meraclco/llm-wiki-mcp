// ScanIndex: computes map, search and backlinks from the files on every call.
// The local server uses it, so it needs no database. Fine for KBs of a few thousand pages.
import { pageMeta } from "../core/header.js";
import { hasPhrase, keyTerms, looseStem, pageDate, phraseOf, rankHits, snippetOf, type BodyRow, type PageIndex, type PageRow, type SearchHit, type SearchOptions } from "../core/pageindex.js";
import { isMarkdown, stem } from "../core/paths.js";
import type { Storage } from "../core/storage.js";

export class ScanIndex implements PageIndex {
  constructor(private readonly storages: Map<string, Storage>) {}

  private async pages(kb: string, prefix: string): Promise<{ path: string; text: string }[]> {
    const s = this.storages.get(kb);
    if (!s) return [];
    const dir = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
    const files = (await s.list(dir)).filter((f) => isMarkdown(f.path) && f.path.startsWith(prefix) && !f.path.startsWith("skills/"));
    const out: { path: string; text: string }[] = [];
    for (const f of files) {
      const r = await s.read(f.path);
      if (r) out.push({ path: f.path, text: r.text });
    }
    return out;
  }

  async upsert(): Promise<void> {}
  async remove(): Promise<void> {}

  async list(kb: string, prefix: string): Promise<PageRow[]> {
    return (await this.pages(kb, prefix)).map(({ path, text }) => {
      const m = pageMeta(text);
      return { kb, path, title: m.title || stem(path), summary: m.summary, tags: m.tags, meta: m.frontmatter };
    });
  }

  async search(kbs: string[], query: string, opts: SearchOptions): Promise<SearchHit[]> {
    const ts = keyTerms(query);
    if (!ts.length) return [];
    const phrase = phraseOf(query);
    const all: (SearchHit & { score: number; text: string; phrase: boolean; date: string })[] = [];
    for (const kb of kbs) {
      for (const { path, text } of await this.pages(kb, opts.dir ? opts.dir.replace(/\/?$/, "/") : "")) {
        const lower = text.toLowerCase();
        const found = ts.filter((t) => lower.includes(t) || lower.includes(looseStem(t))).length;
        if (!found) continue;
        const m = pageMeta(text);
        all.push({ kb, path, title: m.title || stem(path), summary: m.summary, snippet: "", score: found, text, phrase: hasPhrase(text, phrase), date: pageDate(text) });
      }
    }
    // Every term first; then pages with fewer terms, most terms first.
    all.sort((a, b) => b.score - a.score);
    let hits = all.filter((h) => h.score === ts.length);
    if (hits.length < opts.max && ts.length > 1) hits = all;
    return rankHits(query, hits)
      .slice(0, opts.max)
      .map(({ kb, path, title, summary, text }) => ({ kb, path, title, summary, snippet: snippetOf(text, query) }));
  }

  async candidates(kbs: string[], needle: string, limit: number, dir = ""): Promise<BodyRow[]> {
    const n = needle.toLowerCase();
    const out: BodyRow[] = [];
    for (const kb of kbs) {
      for (const { path, text } of await this.pages(kb, dir ? dir.replace(/\/?$/, "/") : "")) {
        if (text.toLowerCase().includes(n)) out.push({ kb, path, title: pageMeta(text).title || stem(path), body: text, date: pageDate(text) });
      }
    }
    out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.path.localeCompare(b.path));
    return out.slice(0, limit);
  }
}

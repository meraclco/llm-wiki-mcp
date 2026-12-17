// The tools. Each method takes plain arguments and returns the reply text.
// No MCP, file system or network code here: storage and index come in through interfaces.
import { matchRepo } from "./repomatch.js";
import { parseDocument } from "yaml";
import { Access, type Config } from "./config.js";
import { conflict, KbError, notFound } from "./errors.js";
import { isWikiPage, nowIso, pageMeta, splitFrontmatter, stampWikiPage } from "./header.js";
import { assertLinksAllowed, extractLinks, linkHits, mentions } from "./links.js";
import type { PageIndex, PageRow } from "./pageindex.js";
import { assertWritable, isMarkdown, normalizePath, splitPrefix, stem } from "./paths.js";
import { context, findSection } from "./sections.js";
import type { Skills } from "./skills.js";
import { commitMessage, type ReadResult, type Storage } from "./storage.js";

/** Told to the agent on every miss: a miss is not proof that the notes lack it. */
export const MISS_HINT =
  "A miss does not prove the notes lack it. Before you tell the user so: try other words or one key word, grep a short phrase, and read the project hub and log.md.";

export interface LocalFeatures {
  /** Map a working folder to the project whose `repo:` frontmatter contains it. */
  projectForCwd(cwd: string, projects: PageRow[]): Promise<PageRow | null>;
  vaultFind(vault: string | undefined, query: string, max: number): Promise<string>;
}

export interface ServiceDeps {
  config: Config;
  storages: Map<string, Storage>;
  index: PageIndex;
  skills: Skills;
  /** Commit trailer value, for example "bot/nightly" or "local". */
  client: string;
  local?: LocalFeatures;
  /** Minutes east of UTC for header and log dates. Default: the runtime's local offset. */
  tzOffsetMinutes?: number;
}

export type EditOp =
  | { op: "replace"; old_string?: string; new_string?: string; old_text?: string; new_text?: string }
  | { op: "append"; text: string }
  | { op: "replace_section"; section: string; content: string }
  | { op: "insert_after_section"; section: string; content: string }
  | { op: "set_metadata"; fields: Record<string, string | string[] | null> };

const RETRIES = 3;

/** Reminders in write replies: a client may skip the guide, so the next step travels with the write itself. */
export const NEXT_AFTER_NEW_PAGE =
  "Next: call index_entry for this page and link it from a related page. Before your final reply, call append_log once for this session.";
export const NEXT_AFTER_WRITE =
  "Before your final reply, call append_log once for this session. If a project's state changed, pass project and status.";

/** log.md and index.md are the bookkeeping files: a write there needs no reminder. */
const needsReminder = (path: string) => path !== "log.md" && path !== "index.md";

export class KbService {
  readonly access: Access;
  constructor(private readonly d: ServiceDeps) {
    this.access = new Access(d.config);
  }

  private now(): string {
    return this.d.tzOffsetMinutes === undefined ? nowIso() : nowIso(new Date(), this.d.tzOffsetMinutes);
  }

  private storage(kb: string): Storage {
    const s = this.d.storages.get(kb);
    if (!s) throw new KbError("KB_UNKNOWN", `KB "${kb}" has no storage in this server.`, `use one of: ${[...this.d.storages.keys()].join(", ")}.`);
    return s;
  }

  /** Resolve `work:wiki/x.md`, `work:Page Title`, `wiki/x.md` or `Page Title` for a session in `kb`. */
  private async resolve(kb: string, ref: string): Promise<{ kb: string; path: string }> {
    const { kb: pre, rest } = splitPrefix(String(ref ?? "").trim(), (id) => this.access.has(id));
    const target = pre ?? kb;
    this.access.assertReadable(kb, target);
    const r = rest.trim();
    if (!r.includes("/") && !isMarkdown(r)) {
      const want = r.toLowerCase();
      const hits = (await this.d.index.list(target, "")).filter((p) => stem(p.path).toLowerCase() === want || p.title.toLowerCase() === want);
      if (!hits.length) throw notFound(`A page titled "${r}" in ${target}`, `call search with kb "${kb}" to find it.`);
      hits.sort((a, b) => Number(!a.path.startsWith("wiki/")) - Number(!b.path.startsWith("wiki/")));
      return { kb: target, path: hits[0].path };
    }
    let path = normalizePath(r);
    if (!isMarkdown(path) && !path.includes(".")) path += ".md";
    return { kb: target, path };
  }

  private writePath(kb: string, ref: string): string {
    const { kb: pre, rest } = splitPrefix(String(ref ?? "").trim(), (id) => this.access.has(id));
    if (pre && pre !== kb) throw new KbError("PATH_REFUSED", `A session in "${kb}" writes only to "${kb}".`, `call the tool with kb "${pre}" to write there.`);
    return normalizePath(rest);
  }

  private async readText(storage: Storage, kb: string, path: string): Promise<ReadResult> {
    const r = await storage.read(path);
    if (!r) throw notFound(`${kb}:${path}`);
    return r;
  }

  // ---------- read tools ----------

  async guide(kb?: string): Promise<string> {
    const out: string[] = [];
    out.push("KBs (pass one as `kb` to every tool):");
    for (const k of this.d.config.kbs) out.push(`- ${k.id}${k.reads.length ? ` (also reads: ${k.reads.join(", ")})` : ""}`);
    out.push("Link to a page in another KB with a prefix: [[kb:Page Title]]. A KB may link only to KBs it reads.");
    if (!kb) {
      for (const k of this.d.config.kbs) {
        const sk = await this.d.skills.summaries(k.id);
        if (sk.length) out.push(`\nSkills in ${k.id}:`, ...sk.map((s) => `- ${s.name}: ${s.description} (${s.uri})`));
      }
      out.push("\nCall guide again with `kb` for that KB's guide text, projects and recent log.");
      return out.join("\n");
    }
    this.access.kb(kb);
    const sk = await this.d.skills.summaries(kb);
    out.push(`\nSkills in ${kb}:`, ...(sk.length ? sk.map((s) => `- ${s.name}: ${s.description} (${s.uri})`) : ["(none)"]));
    const g = sk.find((s) => s.name.endsWith("-guide"));
    if (g) {
      const r = await this.storage(kb).read(`skills/${g.name}/SKILL.md`);
      if (r) out.push(`\n## Guide skill: ${g.name}\n`, splitFrontmatter(r.text).body.trim());
    }
    out.push(`\n## Projects in ${kb}\n`, await this.project(kb));
    const log = await this.storage(kb).read("log.md");
    if (log) {
      const entries = log.text.split(/\n(?=## \[)/).filter((e) => e.startsWith("## ["));
      out.push(`\n## Last ${Math.min(10, entries.length)} log entries\n`, entries.slice(-10).map((e) => e.trim()).join("\n\n"));
    }
    return out.join("\n");
  }

  async map(kb: string, dir?: string): Promise<string> {
    this.access.kb(kb);
    const { kb: target, rest } = splitPrefix(dir ?? "wiki", (id) => this.access.has(id));
    const t = target ?? kb;
    this.access.assertReadable(kb, t);
    const d = normalizePath(rest, { allowRoot: true });
    const rows = await this.d.index.list(t, d ? d + "/" : "");
    if (!rows.length) throw notFound(`The folder ${t}:${d || "/"} or any page in it`, `call map with kb "${kb}" and no dir to see the wiki folder.`);
    const lines = rows.map((r) => (r.summary ? `${r.path} — ${r.summary.slice(0, 220)}` : r.path));
    return `${t !== kb ? t + ":" : ""}${d || "."}/ (${rows.length} pages)\n${lines.join("\n")}`;
  }

  async search(kb: string, query: string, opts: { dir?: string; max?: number; include_readable?: boolean } = {}): Promise<string> {
    this.access.kb(kb);
    if (!query?.trim()) throw new KbError("BAD_INPUT", "The query is empty.", "pass words to find, for example 'pricing'.");
    const kbs = opts.include_readable === false ? [kb] : this.access.readable(kb);
    const dir = opts.dir ? normalizePath(opts.dir, { allowRoot: true }) : undefined;
    const hits = await this.d.index.search(kbs, query, { dir, max: Math.min(Math.max(opts.max ?? 20, 1), 100) });
    if (!hits.length) return `No matches for "${query}" in ${kbs.join(", ")}. ${MISS_HINT}`;
    const max = Math.min(Math.max(opts.max ?? 20, 1), 100);
    const out = hits
      .map((h) => `${h.kb}:${h.path} — ${h.title || stem(h.path)}${h.summary ? ` — ${h.summary.slice(0, 200)}` : ""}\n    ${h.snippet}`)
      .join("\n");
    return hits.length >= max ? `${out}\n(${hits.length} hits shown. More may exist: raise max, set dir, or grep a short phrase.)` : out;
  }

  /** Lines that contain `text`, case-insensitive, newest pages first. */
  async grep(kb: string, text: string, opts: { dir?: string; max?: number; include_readable?: boolean } = {}): Promise<string> {
    this.access.kb(kb);
    const needle = text?.trim();
    if (!needle) throw new KbError("BAD_INPUT", "The text is empty.", "pass a word or a short phrase, for example 'LinkedIn post'.");
    const kbs = opts.include_readable === false ? [kb] : this.access.readable(kb);
    const dir = opts.dir ? normalizePath(opts.dir, { allowRoot: true }) : "";
    const max = Math.min(Math.max(opts.max ?? 50, 1), 500);
    const n = needle.toLowerCase();
    const rows = await this.d.index.candidates(kbs, needle, 300, dir);
    if (!rows.length) return `No line contains "${needle}" in ${kbs.join(", ")}. ${MISS_HINT}`;
    const out: string[] = [];
    let total = 0;
    for (const r of rows) {
      r.body.split("\n").forEach((line, i) => {
        if (!line.toLowerCase().includes(n)) return;
        total++;
        if (out.length < max) out.push(`${r.kb}:${r.path}:${i + 1}: ${line.trim().slice(0, 400)}`);
      });
    }
    const head = `${total} lines in ${rows.length} pages${rows.length >= 300 ? " (first 300 pages)" : ""}, newest pages first.`;
    const tail = total > out.length ? `\n(${total - out.length} more lines: raise max, set dir, or use a longer phrase.)` : "";
    return `${head}\n${out.join("\n")}${tail}`;
  }

  async read(kb: string, ref: string, opts: { section?: string; offset?: number; limit?: number } = {}): Promise<string> {
    this.access.kb(kb);
    const { kb: t, path } = await this.resolve(kb, ref);
    const r = await this.readText(this.storage(t), t, path);
    let lines = r.text.split("\n");
    let base = 0;
    if (opts.section) {
      const s = findSection(lines, opts.section);
      lines = lines.slice(s.start, s.end);
      base = s.start;
    }
    const limit = Math.min(Math.max(opts.limit ?? 400, 1), 5000);
    const start = Math.max(1, opts.offset ?? 1);
    const end = Math.min(lines.length, start + limit - 1);
    const more = end < lines.length ? `\n… lines ${base + end + 1}–${base + lines.length} not shown. Call read with offset ${end + 1}${opts.section ? " and the same section" : ""}.` : "";
    return `${t}:${path} sha=${r.sha} (lines ${base + start}–${base + end} of ${r.text.split("\n").length})\n` + lines.slice(start - 1, end).join("\n") + more;
  }

  private async projects(kb: string): Promise<PageRow[]> {
    const rows = await this.d.index.list(kb, "wiki/projects/");
    return rows.filter((r) => {
      const parts = r.path.slice("wiki/projects/".length).split("/");
      return parts.length === 1 || (parts.length === 2 && parts[1] === parts[0] + ".md");
    });
  }

  async project(kb: string, name?: string, cwd?: string, repo?: string): Promise<string> {
    this.access.kb(kb);
    const all = await this.projects(kb);
    if (!name && !cwd && !repo) {
      if (!all.length) return `No project pages in ${kb}:wiki/projects/.`;
      return all
        .map((p) => {
          const m = p.meta;
          const tag = m.kind || m.status ? ` [${m.kind ?? "?"}/${m.status ?? "?"}]` : "";
          return `- ${stem(p.path)}${tag}${m.remote ? ` remote: ${m.remote}` : m.repo ? ` repo: ${m.repo}` : ""} — ${p.summary.slice(0, 160)}`;
        })
        .join("\n");
    }
    let p: PageRow | null | undefined;
    if (name) p = all.find((x) => stem(x.path).toLowerCase() === name.toLowerCase() || x.title.toLowerCase() === name.toLowerCase());
    else if (repo) {
      const hits = matchRepo(repo, all);
      if (hits.length > 1) {
        throw new KbError("BAD_INPUT", `${hits.length} projects match ${repo}: ${hits.map((h) => stem(h.path)).join(", ")}.`, "pass the project `name` instead.");
      }
      p = hits[0];
    } else if (cwd) {
      if (!this.d.local) throw new KbError("BAD_INPUT", "`cwd` works only in the local server.", "pass the project `name` instead.");
      p = await this.d.local.projectForCwd(cwd, all);
    }
    if (!p) {
      throw notFound(
        `A project page for ${name ?? repo ?? cwd}`,
        repo
          ? `if this repo is a new project, create its hub now: write_page "wiki/projects/<Name>/<Name>.md" with frontmatter (type: project, status: active, remote: ${repo}) and sections "## Status" and "## Next steps", then index_entry. If it belongs to a listed project, add \`remote: ${repo}\` to that hub's frontmatter. Call project with no name to list the projects.`
          : "call project with no name to list the projects, or add `remote:` with the git remote URL to the hub frontmatter.",
      );
    }
    const hub = await this.readText(this.storage(kb), kb, p.path);
    let sub = "";
    const folder = p.path.split("/").length === 4;
    if (folder) {
      const dir = p.path.slice(0, p.path.lastIndexOf("/") + 1);
      const pages = (await this.d.index.list(kb, dir)).filter((x) => x.path !== p!.path);
      if (pages.length) sub = `\n\n---\nSubpages (open them with read):\n` + pages.map((x) => `- ${x.path}${x.summary ? " — " + x.summary.slice(0, 200) : ""}`).join("\n");
    }
    const footer = `\n\n---\nBefore you finish: if this session changes ${stem(p.path)}'s state, call append_log with project "${stem(p.path)}" and status (the new Status paragraph).`;
    return `${kb}:${p.path} sha=${hub.sha}\n\n${hub.text}${sub}${footer}`;
  }

  async backlinks(kb: string, page: string): Promise<string> {
    this.access.kb(kb);
    const { kb: t, path } = await this.resolve(kb, page);
    const r = await this.storage(t).read(path);
    const title = r ? pageMeta(r.text).title || stem(path) : stem(path);
    const { linked, mentioned } = await this.linksTo(kb, t, path, title);
    const fmt = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "(none)");
    return `Backlinks to ${t}:${path} ("${title}")\n\nPages that link to it:\n${fmt(linked)}\n\nPages that name "${title}" without a link:\n${fmt(mentioned)}`;
  }

  private async linksTo(session: string, kb: string, path: string, title: string): Promise<{ linked: string[]; mentioned: string[] }> {
    // Scan only KBs the session may read, and of those only KBs that may link to `kb`.
    const kbs = this.access.readable(session).filter((x) => x === kb || this.access.readable(x).includes(kb));
    const needles = [...new Set([stem(path), title].filter(Boolean))];
    const rows = new Map<string, { kb: string; path: string; body: string }>();
    for (const n of needles) for (const row of await this.d.index.candidates(kbs, n, 300)) rows.set(`${row.kb}:${row.path}`, row);
    const linked: string[] = [];
    const mentioned: string[] = [];
    for (const [key, row] of rows) {
      if (row.kb === kb && row.path === path) continue;
      const links = extractLinks(row.body, (id) => this.access.has(id));
      if (links.some((l) => linkHits(l, row.kb, kb, path, title))) linked.push(key);
      else if (mentions(row.body, title)) mentioned.push(key);
    }
    return { linked: linked.sort(), mentioned: mentioned.sort() };
  }

  // ---------- write tools ----------

  private async commitFile(kb: string, path: string, content: string, expectedSha: string | null, message: string) {
    const res = await this.storage(kb).write(path, content, { expectedSha, message: commitMessage(message, this.d.client) });
    if (isMarkdown(path)) await this.d.index.upsert(kb, path, content);
    return res;
  }

  private prepare(kb: string, path: string, content: string, isNew: boolean): string {
    let c = content.endsWith("\n") ? content : content + "\n";
    if (isWikiPage(path)) c = stampWikiPage(c, isNew, this.now());
    assertLinksAllowed(kb, c, this.access);
    return c;
  }

  async writePage(kb: string, ref: string, content: string, opts: { sha?: string; overwrite?: boolean; message?: string } = {}): Promise<string> {
    this.access.kb(kb);
    const path = this.writePath(kb, ref);
    if (typeof content !== "string") throw new KbError("BAD_INPUT", "`content` is missing.", "pass the full page text as content.");
    const cur = await this.storage(kb).read(path);
    assertWritable(path, !!cur);
    if (cur) {
      if (!opts.overwrite) throw new KbError("OVERWRITE_REFUSED", `${kb}:${path} exists.`, "use edit_page for a change, or pass overwrite: true with the sha from read to replace the page.");
      if (!opts.sha) throw new KbError("OVERWRITE_REFUSED", `Replacing ${kb}:${path} needs its sha.`, "call read, then pass sha and overwrite: true.");
      if (opts.sha !== cur.sha) throw conflict(`${kb}:${path}`);
    } else if (opts.sha) throw conflict(`${kb}:${path}`);
    const c = this.prepare(kb, path, content, !cur);
    const res = await this.commitFile(kb, path, c, cur?.sha ?? null, opts.message || `mcp: ${cur ? "update" : "create"} ${path}`);
    let reply = `${cur ? "Updated" : "Created"} ${kb}:${path}. Commit ${res.commit.slice(0, 12)}. New sha=${res.sha}.`;
    if (isWikiPage(path)) {
      const title = pageMeta(c).title || stem(path);
      const { linked, mentioned } = await this.linksTo(kb, kb, path, title);
      reply += `\nBacklinks: ${linked.join(", ") || "(none)"}`;
      reply += `\nUnlinked mentions of "${title}": ${mentioned.join(", ") || "(none)"}. Consider linking them with edit_page.`;
    }
    if (needsReminder(path)) reply += `\n${!cur && isWikiPage(path) ? NEXT_AFTER_NEW_PAGE : NEXT_AFTER_WRITE}`;
    return reply;
  }

  async editPage(kb: string, ref: string, sha: string, edit: EditOp, message?: string): Promise<string> {
    this.access.kb(kb);
    const path = this.writePath(kb, ref);
    const cur = await this.storage(kb).read(path);
    assertWritable(path, !!cur);
    if (!cur) throw notFound(`${kb}:${path}`, "use write_page to create it.");
    if (!sha) throw new KbError("BAD_INPUT", "edit_page needs the page's sha.", "call read and pass the sha it returns.");
    if (sha !== cur.sha) throw conflict(`${kb}:${path}`);
    const next = this.prepare(kb, path, applyEdit(cur.text, edit), false);
    const res = await this.commitFile(kb, path, next, cur.sha, message || `mcp: edit ${path}`);
    const [a, b] = changedRange(cur.text.split("\n"), next.split("\n"));
    const reply = `Edited ${kb}:${path} (${edit.op}). Commit ${res.commit.slice(0, 12)}. New sha=${res.sha}.\n${context(next.split("\n"), a, b)}`;
    return needsReminder(path) ? `${reply}\n${NEXT_AFTER_WRITE}` : reply;
  }

  /** Read-modify-write with retries on REVISION_CONFLICT, for shared files. */
  private async retry(kb: string, path: string, change: (text: string | null) => string, message: string): Promise<string> {
    let last: unknown;
    for (let i = 0; i < RETRIES; i++) {
      const cur = await this.storage(kb).read(path);
      const next = change(cur?.text ?? null);
      assertLinksAllowed(kb, next, this.access);
      try {
        const res = await this.commitFile(kb, path, next, cur?.sha ?? null, message);
        return res.commit;
      } catch (e) {
        if (e instanceof KbError && e.code === "REVISION_CONFLICT") {
          last = e;
          continue;
        }
        throw e;
      }
    }
    throw last;
  }

  async appendLog(kb: string, type: string, title: string, bullets: string[], pages: string[] = [], project?: string, status?: string): Promise<string> {
    this.access.kb(kb);
    if (status?.trim() && !project?.trim()) throw new KbError("BAD_INPUT", "`status` needs `project`.", "pass the project name (the hub page title) with status.");
    let hubNote = "";
    if (project?.trim()) {
      const hub = (await this.projects(kb)).find((x) => stem(x.path).toLowerCase() === project.trim().toLowerCase() || x.title.toLowerCase() === project.trim().toLowerCase());
      if (!hub) throw notFound(`A project page for ${project}`, "call project with no name to list the projects, or create the hub first.");
      if (status?.trim()) {
        const date = this.now().slice(0, 10);
        const c = await this.retry(kb, hub.path, (text) => this.prepare(kb, hub.path, setStatus(text ?? "", /^\d{4}-\d\d-\d\d\b/.test(status.trim()) ? status.trim() : `${date}: ${status.trim()}`), false), `status: ${stem(hub.path)}`);
        hubNote = ` Status of ${stem(hub.path)} updated, commit ${c.slice(0, 12)}.`;
      }
      if (!pages.some((x) => x.replace(/^\[\[|\]\]$/g, "").toLowerCase() === stem(hub.path).toLowerCase())) pages = [stem(hub.path), ...pages];
    }
    if (!/^[a-z][a-z-]{0,23}$/.test(type ?? "")) throw new KbError("BAD_INPUT", `type "${type}" is not a lowercase word.`, "use a type such as ingest, query, lint or note.");
    if (!title?.trim() || !bullets?.length) throw new KbError("BAD_INPUT", "A log entry needs a title and at least one bullet.", "pass title and bullets.");
    const date = this.now().slice(0, 10);
    const lines = [`## [${date}] ${type} | ${title.trim()}`, ...bullets.map((b) => `- ${String(b).replace(/^-\s*/, "").trim()}`)];
    if (pages.length) lines.push(`- pages touched: ${pages.map((p) => `[[${p.replace(/^\[\[|\]\]$/g, "")}]]`).join(", ")}`);
    const commit = await this.retry(kb, "log.md", (text) => (text ?? "# Log\n").replace(/\n*$/, "\n\n") + lines.join("\n") + "\n", `${type}: ${title.trim()}`);
    return `Logged in ${kb}:log.md. Commit ${commit.slice(0, 12)}.${hubNote}`;
  }

  async indexEntry(kb: string, page: string, summary: string, section: string, tags: string[] = []): Promise<string> {
    this.access.kb(kb);
    if (!page?.trim() || !summary?.trim() || !section?.trim()) throw new KbError("BAD_INPUT", "index_entry needs page, summary and section.", "pass all three.");
    let replaced = false;
    const commit = await this.retry(
      kb,
      "index.md",
      (text) => {
        if (text === null) throw notFound(`${kb}:index.md`, "ask the KB owner to add index.md.");
        const r = upsertIndexLine(text, page.trim(), summary.trim(), section.trim(), tags);
        replaced = r.replaced;
        return r.text;
      },
      `mcp: index ${page.trim()}`,
    );
    return `${replaced ? "Replaced" : "Added"} the index entry for [[${page.trim()}]] in ${kb}:index.md. Commit ${commit.slice(0, 12)}.`;
  }

  async vaultFind(vault: string | undefined, query: string, max = 50): Promise<string> {
    if (!this.d.local) {
      const ids = this.d.config.vaults.map((v) => v.id);
      throw new KbError("VAULT_LOCAL_ONLY", `Vaults${ids.length ? ` (${ids.join(", ")})` : ""} are local to the owner's machine.`, `ask the user to run vault_find in the local server${vault ? ` for vault "${vault}"` : ""}.`);
    }
    if (!query?.trim()) throw new KbError("BAD_INPUT", "The query is empty.", "pass words from the file name.");
    return this.d.local.vaultFind(vault, query, max);
  }
}

// ---------- pure helpers (exported for tests) ----------

export function applyEdit(text: string, edit: EditOp): string {
  switch (edit.op) {
    case "replace": {
      const oldS = edit.old_string ?? edit.old_text;
      const newS = edit.new_string ?? edit.new_text;
      if (typeof oldS !== "string" || !oldS || typeof newS !== "string") throw new KbError("BAD_INPUT", "replace needs old_string and new_string.", "pass both, or old_text and new_text.");
      const n = text.split(oldS).length - 1;
      if (n === 0) throw new KbError("NOT_FOUND", "old_string does not occur in the page.", "read the page and copy the text exactly.");
      if (n > 1) throw new KbError("BAD_INPUT", `old_string occurs ${n} times.`, "add surrounding text so it occurs once.");
      return text.replace(oldS, () => newS);
    }
    case "append": {
      if (typeof edit.text !== "string" || !edit.text) throw new KbError("BAD_INPUT", "append needs text.", "pass the text to add at the end.");
      return text.replace(/\n*$/, "\n") + (edit.text.startsWith("\n") ? "" : "\n") + edit.text.replace(/\n*$/, "\n");
    }
    case "replace_section":
    case "insert_after_section": {
      if (!edit.section || typeof edit.content !== "string") throw new KbError("BAD_INPUT", `${edit.op} needs section and content.`, "pass the heading text as section.");
      const lines = text.split("\n");
      const s = findSection(lines, edit.section);
      const content = edit.content.replace(/\n*$/, "").split("\n");
      if (edit.op === "replace_section") {
        // Keep the heading line. Keep one blank line before the next heading.
        lines.splice(s.start + 1, s.end - s.start - 1, ...content, ...(s.end < lines.length ? [""] : []));
      } else {
        let at = s.end;
        while (at > s.start + 1 && lines[at - 1].trim() === "") at--;
        lines.splice(at, 0, "", ...content);
      }
      return lines.join("\n");
    }
    case "set_metadata":
      return setMetadata(text, edit.fields ?? {});
    default:
      throw new KbError("BAD_INPUT", `Unknown op "${(edit as { op: string }).op}".`, "use replace, append, replace_section, insert_after_section or set_metadata.");
  }
}

const HEADER_FIELDS: Record<string, string> = { summary: "Summary", tags: "Tags" };

function setMetadata(text: string, fields: Record<string, string | string[] | null>): string {
  let t = text;
  const fm: Record<string, string | string[] | null> = {};
  for (const [k, v] of Object.entries(fields)) {
    const hk = HEADER_FIELDS[k.toLowerCase()];
    if (hk) {
      const val = Array.isArray(v) ? v.map((x) => (x.startsWith("#") ? x : "#" + x)).join(" ") : String(v ?? "");
      const re = new RegExp(`^\\*\\*${hk}\\*\\*:.*$`, "m");
      if (!re.test(t)) throw new KbError("HEADER_MISSING", `The page has no '**${hk}**:' line.`, "add the header with edit_page replace first.");
      t = t.replace(re, () => `**${hk}**: ${val}`);
    } else if (/^(created|last updated|last_updated)$/i.test(k)) {
      throw new KbError("BAD_INPUT", `${k} is set by the server.`, "leave it out of fields.");
    } else fm[k] = v;
  }
  if (!Object.keys(fm).length) return t;
  const { fm: raw, body } = splitFrontmatter(t);
  const doc = parseDocument(raw ?? "");
  for (const [k, v] of Object.entries(fm)) {
    if (v === null) doc.delete(k);
    else doc.set(k, v);
  }
  const y = String(doc).replace(/\n*$/, "\n");
  return `---\n${y}---\n${raw === null ? "\n" : ""}${body}`;
}

function changedRange(a: string[], b: string[]): [number, number] {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return [i, Math.max(i + 1, b.length - j)];
}

export function upsertIndexLine(text: string, page: string, summary: string, section: string, tags: string[]): { text: string; replaced: boolean } {
  const lines = text.split("\n");
  const want = section.replace(/^#+\s*/, "").trim();
  const h = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, "").trim() === want);
  if (h < 0) {
    const hs = lines.filter((l) => /^#{2,6} /.test(l)).map((l) => l.replace(/^#+ /, "").trim());
    throw new KbError("NOT_FOUND", `index.md has no heading "${section}".`, `use one of: ${hs.join(", ") || "(no headings)"}.`);
  }
  let end = h + 1;
  while (end < lines.length && !/^#{1,6} /.test(lines[end])) end++;
  const tagStr = tags.map((t) => (t.startsWith("#") ? t : "#" + t)).join(" ");
  const entry = `- [[${page}]] — ${summary}${tagStr ? ` (${tagStr})` : ""}`;
  const at = lines.slice(h + 1, end).findIndex((l) => l.startsWith(`- [[${page}]]`) || l.startsWith(`- [[${page}|`));
  if (at >= 0) {
    lines[h + 1 + at] = entry;
    return { text: lines.join("\n"), replaced: true };
  }
  const nameOf = (l: string) => (l.match(/^- \[\[([^\]|]+)/) || [])[1] || "";
  let i = h + 1;
  while (i < end && !(lines[i].startsWith("- [[") && nameOf(lines[i]).localeCompare(page, "en", { sensitivity: "base" }) > 0)) i++;
  if (i === end) while (i > h + 1 && !lines[i - 1].trim()) i--;
  lines.splice(i, 0, entry);
  return { text: lines.join("\n"), replaced: false };
}

/** Puts `body` on top of the page's "## Status" section and keeps the `keep` most recent older paragraphs; a paragraph with the same date as `body` is replaced. Adds the section before the first "## " heading if it is missing. */
export function setStatus(text: string, body: string, keep = 4): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^##\s+Status\s*$/i.test(l));
  if (start >= 0) {
    let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
    if (end < 0) end = lines.length;
    const day = body.match(/^(\d{4}-\d\d-\d\d)/)?.[1];
    // A same-day update replaces that day's paragraph instead of stacking a second one.
    const old = lines.slice(start + 1, end).join("\n").split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !(day && p.startsWith(day))).slice(0, keep);
    return [...lines.slice(0, start + 1), [body, ...old].join("\n\n"), "", ...lines.slice(end)].join("\n");
  }
  const first = lines.findIndex((l) => /^##\s/.test(l));
  const at = first >= 0 ? first : lines.length;
  return [...lines.slice(0, at), "## Status", body, "", ...lines.slice(at)].join("\n");
}

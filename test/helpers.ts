import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseConfig, type Config } from "../src/core/config.js";
import type { D1Like, D1StatementLike } from "../src/index/d1.js";

export const page = (title: string, body = "", fm = "") =>
  `${fm}# ${title}\n\n**Summary**: About ${title}.\n**Tags**: #test\n**Created**: 2026-01-01T00:00:00+00:00\n**Last Updated**: 2026-01-01T00:00:00+00:00\n\n---\n\n## Content\n${body || `Hello ${title}.`}\n\n## Related\n\n## Sources\n- test\n`;

export const WORK_FILES: Record<string, string> = {
  "index.md": "# Index\n\n## wiki/\n\n### wiki/projects/\n- [[Alpha]] — a (#x)\n- [[Zeta]] — z (#x)\n\n### wiki/topics/\n",
  "log.md": "# Log\n\n## [2026-01-01] note | First entry\n- one\n",
  "wiki/topics/Pricing.md": page("Pricing", "Starter plan costs 49 per month."),
  "wiki/topics/Notes.md": page("Notes", "See [[Pricing]] for plans. Pricing review is due."),
  "wiki/topics/Pricing History.md": page("Pricing History", "Old plans. Pricing changed twice."),
  "wiki/topics/Unlinked.md": page("Unlinked", "The Pricing page is long."),
  "wiki/projects/Alpha/Alpha.md": page("Alpha", "Alpha hub.", "---\ntype: project\nkind: product\nstatus: active\nrepo: REPO_PLACEHOLDER\n---\n\n"),
  "wiki/projects/Alpha/Alpha Plan.md": page("Alpha Plan", "Plan for alpha."),
  "wiki/projects/Small.md": page("Small", "Small project.", "---\ntype: project\nkind: client\nstatus: paused\n---\n\n"),
  "sources/notes/2026-01-01 Raw.md": "raw source\n",
  "skills/work-guide/SKILL.md": "---\nname: work-guide\ndescription: How to work in the work KB.\nlicense: MIT\n---\n\n# Work guide\n\nAlways log. See references/rules.md.\n",
  "skills/work-guide/references/rules.md": "# Rules\n\nRule one.\n",
  "skills/bad-name/SKILL.md": "---\nname: other-name\ndescription: Name does not match the folder.\n---\nBody\n",
  "CLAUDE.md": "schema\n",
};

export const LIFE_FILES: Record<string, string> = {
  "index.md": "# Index\n\n### wiki/topics/\n",
  "log.md": "# Log\n",
  "wiki/topics/Health.md": page("Health", "Budget uses [[work:Pricing]]. Secret life text."),
  "skills/life-guide/SKILL.md": "---\nname: life-guide\ndescription: How to work in the life KB.\n---\n\n# Life guide\n",
};

export const CONFIG = (root: string): Config =>
  parseConfig({
    kbs: [
      { id: "work", repo: "owner/work-kb", path: path.join(root, "work"), reads: [] },
      { id: "life", repo: "owner/life-kb", path: path.join(root, "life"), reads: ["work"], about: "Personal life: family, health, money." },
    ],
    vaults: [{ id: "vault", kind: "local", path: path.join(root, "vault") }],
  });

export function writeTree(dir: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

export const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });

/** Two KB clones (work, life), a code repo and a vault in a temp folder. */
export function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "llm-wiki-mcp-"));
  const repo = path.join(root, "code", "app");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  const work = { ...WORK_FILES, "wiki/projects/Alpha/Alpha.md": WORK_FILES["wiki/projects/Alpha/Alpha.md"].replace("REPO_PLACEHOLDER", repo) };
  for (const [name, files] of [["work", work], ["life", LIFE_FILES]] as const) {
    const dir = path.join(root, name);
    writeTree(dir, files);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "test@example.invalid");
    git(dir, "config", "user.name", "test");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "init");
  }
  writeTree(path.join(root, "vault"), { "scans/2026 Lease Contract.pdf": "%PDF", "photos/cat.jpg": "x" });
  return { root, repo, config: CONFIG(root), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** D1 API over node:sqlite, for tests. */
export function d1(): D1Like & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const dir = path.join(import.meta.dirname, "..", "migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
  const stmt = (sql: string, args: unknown[] = []): D1StatementLike => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(args as never[])),
  });
  return {
    db,
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: D1StatementLike[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

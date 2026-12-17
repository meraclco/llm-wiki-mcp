import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NEXT_AFTER_NEW_PAGE, NEXT_AFTER_WRITE, type KbService } from "../src/core/service.js";
import { buildLocal } from "../src/local/build.js";
import { git, makeFixture, page } from "./helpers.js";

let fx: ReturnType<typeof makeFixture>;
let svc: KbService;

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected an error");
};
const shaOf = (out: string) => out.match(/sha=([0-9a-f]{40})/)![1];
const file = (kb: string, rel: string) => fs.readFileSync(path.join(fx.root, kb, rel), "utf8");

beforeAll(() => {
  fx = makeFixture();
  svc = buildLocal(fx.config, "bot/test").service;
});
afterAll(() => fx.cleanup());

describe("kb argument", () => {
  it("refuses a call without kb", async () => {
    expect(await err(svc.map(undefined as never))).toMatch(/^KB_REQUIRED: .* Try instead: call guide/);
  });
  it("refuses an unknown kb", async () => {
    expect(await err(svc.search("nope", "x"))).toMatch(/^KB_UNKNOWN/);
  });
});

describe("read tools", () => {
  it("guide lists KBs, skills, guide text, projects and log", async () => {
    const g = await svc.guide("work");
    expect(g).toContain("- life (also reads: work)");
    expect(g).toContain("work-guide: How to work in the work KB. (skill://work/work-guide/SKILL.md)");
    expect(g).toContain("Always log.");
    expect(g).toMatch(/Alpha \[product\/active\]/);
    expect(g).toContain("## [2026-01-01] note | First entry");
    expect(g).not.toContain("bad-name");
    expect(await svc.guide()).toContain("Skills in life:");
  });

  it("map lists pages with summaries", async () => {
    const m = await svc.map("work");
    expect(m).toContain("wiki/topics/Pricing.md — About Pricing.");
    expect(m).not.toContain("Health");
    expect(await svc.map("life", "work:wiki/projects")).toContain("wiki/projects/Small.md");
  });

  it("search ranks exact title, then title hits, then body hits", async () => {
    const s = (await svc.search("work", "pricing")).split("\n").filter((l) => !l.startsWith(" "));
    expect(s[0]).toMatch(/^work:wiki\/topics\/Pricing\.md/);
    expect(s[1]).toMatch(/^work:wiki\/topics\/Pricing History\.md/);
    expect(s.slice(2).join("\n")).toContain("Notes.md");
  });

  it("search falls back to OR for a multi-word query", async () => {
    expect(await svc.search("work", "starter zebra")).toContain("Pricing.md");
  });

  it("search tells the agent that a miss is not proof", async () => {
    expect(await svc.search("work", "zebra")).toContain("A miss does not prove the notes lack it");
    expect(await svc.search("work", "pricing", { max: 1 })).toContain("More may exist");
  });

  it("grep returns matching lines with kb, path and line number", async () => {
    const g = await svc.grep("work", "starter plan");
    expect(g).toMatch(/^1 lines in 1 pages/);
    expect(g).toMatch(/^work:wiki\/topics\/Pricing\.md:\d+: Starter plan costs 49 per month\.$/m);
    expect(await svc.grep("life", "starter plan")).toContain("work:wiki/topics/Pricing.md");
    expect(await svc.grep("life", "starter plan", { include_readable: false })).toContain("No line contains");
    expect(await svc.grep("work", "pricing", { dir: "wiki/projects" })).toContain("No line contains");
    expect(await svc.grep("work", "pricing", { max: 1 })).toContain("more lines");
  });

  it("search includes readable KBs one way only", async () => {
    expect(await svc.search("life", "pricing")).toContain("work:wiki/topics/Pricing.md");
    expect(await svc.search("life", "pricing", { include_readable: false })).not.toMatch(/^work:/m);
    expect(await svc.search("work", "secret life")).not.toMatch(/^life:/m);
  });

  it("read returns text, sha, section and prefixed titles", async () => {
    const r = await svc.read("work", "wiki/topics/Pricing.md");
    expect(r).toMatch(/^work:wiki\/topics\/Pricing\.md sha=[0-9a-f]{40}/);
    expect(r).toContain("Starter plan");
    const sec = await svc.read("work", "wiki/topics/Pricing.md", { section: "Related" });
    expect(sec).toContain("## Related");
    expect(sec).not.toContain("Starter plan");
    expect(await svc.read("life", "work:Pricing")).toContain("Starter plan");
    expect(await svc.read("work", "Pricing")).toContain("Starter plan");
  });

  it("a work session cannot read life", async () => {
    expect(await err(svc.read("work", "life:Health"))).toMatch(/^KB_NOT_READABLE/);
    expect(await err(svc.read("work", "life:wiki/topics/Health.md"))).toMatch(/^KB_NOT_READABLE/);
    expect(await err(svc.map("work", "life:wiki"))).toMatch(/^KB_NOT_READABLE/);
    expect(await err(svc.backlinks("work", "life:Health"))).toMatch(/^KB_NOT_READABLE/);
  });

  it("read refuses paths outside the KB", async () => {
    expect(await err(svc.read("work", "../life/wiki/topics/Health.md"))).toMatch(/^PATH_OUTSIDE_KB/);
    expect(await err(svc.read("work", "/etc/passwd"))).toMatch(/^PATH_OUTSIDE_KB/);
    expect(await err(svc.read("work", ".git/config"))).toMatch(/^PATH_REFUSED/);
    expect(await err(svc.read("work", "wiki/topics/Missing.md"))).toMatch(/^NOT_FOUND/);
  });

  it("project lists, finds by name and by cwd", async () => {
    const list = await svc.project("work");
    expect(list).toMatch(/- Alpha \[product\/active\] repo: /);
    expect(list).toMatch(/- Small \[client\/paused\]/);
    const a = await svc.project("work", "alpha");
    expect(a).toContain("Alpha hub.");
    expect(a).toContain("wiki/projects/Alpha/Alpha Plan.md — About Alpha Plan.");
    expect(await svc.project("work", undefined, path.join(fx.repo, "src"))).toContain("Alpha hub.");
    expect(await err(svc.project("work", undefined, fx.root))).toMatch(/^NOT_FOUND/);
    expect(await svc.project("work", undefined, undefined, `git@github.com:someone/${path.basename(fx.repo)}.git`)).toContain("Alpha hub.");
    expect(await err(svc.project("work", undefined, undefined, "git@github.com:someone/nothing.git"))).toMatch(/^NOT_FOUND/);
  });

  it("backlinks shows links and unlinked mentions, scoped to readable KBs", async () => {
    const w = await svc.backlinks("work", "Pricing");
    expect(w).toMatch(/link to it:\n- work:wiki\/topics\/Notes\.md/);
    expect(w).toContain("work:wiki/topics/Unlinked.md");
    expect(w).not.toContain("life:");
    const l = await svc.backlinks("life", "work:Pricing");
    expect(l).toContain("life:wiki/topics/Health.md");
  });

  it("vault_find matches file paths in local vaults", async () => {
    expect(await svc.vaultFind(undefined, "lease")).toContain("vault:scans/2026 Lease Contract.pdf");
    expect(await err(svc.vaultFind("nope", "x"))).toMatch(/^NOT_FOUND/);
  });
});

describe("write tools", () => {
  it("write_page creates, stamps the header and commits only that file", async () => {
    fs.appendFileSync(path.join(fx.root, "work", "CLAUDE.md"), "local edit\n");
    const out = await svc.writePage("work", "wiki/topics/New Page.md", "# New Page\n\n**Summary**: n.\n**Tags**: #t\n\n---\nPricing link: [[Pricing]]\n", { message: "test: new" });
    expect(out).toMatch(/^Created work:wiki\/topics\/New Page\.md\. Commit [0-9a-f]{12}\. New sha=[0-9a-f]{40}\./);
    const t = file("work", "wiki/topics/New Page.md");
    expect(t).toMatch(/\*\*Created\*\*: 20\d\d-\d\d-\d\dT/);
    expect(t).toMatch(/\*\*Last Updated\*\*: 20\d\d-/);
    const log = git(path.join(fx.root, "work"), "log", "-1", "--format=%B", "--name-only");
    expect(log).toContain("test: new");
    expect(log).toContain("Client: bot/test");
    expect(log).toContain("wiki/topics/New Page.md");
    expect(log).not.toContain("CLAUDE.md");
    expect(git(path.join(fx.root, "work"), "status", "--porcelain")).toContain("CLAUDE.md");
    // the new page is searchable at once
    expect(await svc.search("work", "new page")).toContain("New Page.md");
  });

  it("write_page refuses overwrite without sha, and stale sha", async () => {
    const p = "wiki/topics/Pricing.md";
    expect(await err(svc.writePage("work", p, page("Pricing")))).toMatch(/^OVERWRITE_REFUSED/);
    expect(await err(svc.writePage("work", p, page("Pricing"), { overwrite: true }))).toMatch(/^OVERWRITE_REFUSED/);
    expect(await err(svc.writePage("work", p, page("Pricing"), { overwrite: true, sha: "0".repeat(40) }))).toMatch(/^REVISION_CONFLICT: .* Try instead: read/);
    const sha = shaOf(await svc.read("work", p));
    expect(await svc.writePage("work", p, page("Pricing", "Starter plan costs 59."), { overwrite: true, sha })).toMatch(/^Updated/);
    expect(file("work", p)).toContain("costs 59");
  });

  it("checks the wiki page header", async () => {
    expect(await err(svc.writePage("work", "wiki/topics/Bad.md", "no header"))).toMatch(/^HEADER_MISSING/);
    expect(await err(svc.writePage("work", "wiki/topics/Bad.md", "# Bad\n\n**Tags**: #x\n"))).toMatch(/^HEADER_MISSING.*Summary/);
  });

  it("path rules", async () => {
    expect(await err(svc.writePage("work", "skills/work-guide/SKILL.md", "x"))).toMatch(/^SKILLS_READ_ONLY/);
    expect(await err(svc.writePage("work", "skills/new/SKILL.md", "x"))).toMatch(/^SKILLS_READ_ONLY/);
    expect(await err(svc.writePage("work", "documents/scan.pdf", "x"))).toMatch(/^BINARY_REFUSED/);
    expect(await err(svc.writePage("work", "wiki/image.png", "x"))).toMatch(/^BINARY_REFUSED/);
    expect(await err(svc.writePage("work", "CLAUDE.md", "x"))).toMatch(/^PATH_REFUSED/);
    expect(await err(svc.writePage("work", "../escape.md", "x"))).toMatch(/^PATH_OUTSIDE_KB/);
    expect(await err(svc.writePage("work", "wiki/.hidden.md", "x"))).toMatch(/^PATH_REFUSED/);
    expect(await err(svc.writePage("work", "life:wiki/x.md", "x"))).toMatch(/^PATH_REFUSED/);
    expect(await err(svc.writePage("work", "sources/notes/2026-01-01 Raw.md", "changed", { overwrite: true, sha: "x" }))).toMatch(/^PATH_REFUSED/);
    expect(await svc.writePage("work", "sources/notes/2026-02-02 New.md", "raw new\n")).toMatch(/^Created/);
    expect(await svc.writePage("work", "documents/bundle/README.md", "# Bundle\n")).toMatch(/^Created/);
  });

  it("refuses symlinks", async () => {
    fs.symlinkSync(path.join(fx.root, "life", "wiki"), path.join(fx.root, "work", "wiki", "linked"));
    expect(await err(svc.read("work", "wiki/linked/topics/Health.md"))).toMatch(/^PATH_REFUSED/);
    expect(await err(svc.writePage("work", "wiki/linked/topics/X.md", page("X")))).toMatch(/^PATH_REFUSED/);
    fs.unlinkSync(path.join(fx.root, "work", "wiki", "linked"));
  });

  it("refuses a link to a KB the page's KB cannot read", async () => {
    expect(await err(svc.writePage("work", "wiki/topics/Leak.md", page("Leak", "See [[life:Health]]")))).toMatch(/^KB_NOT_READABLE/);
    expect(await svc.writePage("life", "wiki/topics/Ok.md", page("Ok", "See [[work:Pricing]]"))).toMatch(/^Created/);
  });

  it("write replies remind the next step, except for log.md and index.md", async () => {
    const created = await svc.writePage("work", "wiki/topics/Remind.md", page("Remind", "x"));
    expect(created).toContain(NEXT_AFTER_NEW_PAGE);
    const edited = await svc.editPage("work", "wiki/topics/Remind.md", shaOf(created), { op: "append", text: "y" });
    expect(edited).toContain(NEXT_AFTER_WRITE);
    const replaced = await svc.writePage("work", "wiki/topics/Remind.md", page("Remind", "z"), { sha: shaOf(edited), overwrite: true });
    expect(replaced).toContain(NEXT_AFTER_WRITE);
    expect(replaced).not.toContain(NEXT_AFTER_NEW_PAGE);
    const doc = await svc.writePage("work", "documents/Remind Doc.md", "# Remind Doc\n");
    expect(doc).toContain(NEXT_AFTER_WRITE);
    const before = file("work", "index.md");
    const out = await svc.editPage("work", "index.md", shaOf(await svc.read("work", "index.md")), { op: "append", text: "- [[Remind]] — r" });
    expect(out).not.toContain(NEXT_AFTER_WRITE);
    await svc.writePage("work", "index.md", before, { sha: shaOf(out), overwrite: true });
  });

  it("edit_page ops", async () => {
    const p = "wiki/topics/Notes.md";
    let sha = shaOf(await svc.read("work", p));
    let out = await svc.editPage("work", p, sha, { op: "replace", old_string: "Pricing review is due.", new_string: "Pricing review is done." });
    expect(out).toMatch(/^Edited work:wiki\/topics\/Notes\.md \(replace\)/);
    expect(out).toContain("Pricing review is done.");
    expect(await err(svc.editPage("work", p, sha, { op: "append", text: "x" }))).toMatch(/^REVISION_CONFLICT/);
    sha = shaOf(out);
    sha = shaOf(await svc.editPage("work", p, sha, { op: "replace", old_text: "is done", new_text: "is closed" }));
    sha = shaOf(await svc.editPage("work", p, sha, { op: "append", text: "Appended line." }));
    sha = shaOf(await svc.editPage("work", p, sha, { op: "replace_section", section: "Related", content: "- [[Pricing]]" }));
    sha = shaOf(await svc.editPage("work", p, sha, { op: "insert_after_section", section: "## Content", content: "## Extra\nMore." }));
    sha = shaOf(await svc.editPage("work", p, sha, { op: "set_metadata", fields: { Summary: "New summary.", tags: ["a", "b"], status: "active" } }));
    const t = file("work", p);
    expect(t).toMatch(/^---\nstatus: active\n---\n\n# Notes/);
    expect(t).toContain("**Summary**: New summary.");
    expect(t).toContain("**Tags**: #a #b");
    expect(t).toContain("Pricing review is closed.");
    expect(t).toMatch(/## Related\n- \[\[Pricing\]\]\n\n## Sources/);
    expect(t).toMatch(/is closed\.\n\n## Extra\nMore\.\n\n## Related/);
    expect(t.trimEnd().endsWith("Appended line.")).toBe(true);
    expect(t).not.toContain("Last Updated**: 2026-01-01");
    expect(await err(svc.editPage("work", p, sha, { op: "replace", old_string: "missing", new_string: "x" }))).toMatch(/^NOT_FOUND/);
    expect(await err(svc.editPage("work", p, sha, { op: "replace_section", section: "Nope", content: "x" }))).toMatch(/^NOT_FOUND.*## Content/);
    expect(await err(svc.editPage("work", "skills/work-guide/SKILL.md", sha, { op: "append", text: "x" }))).toMatch(/^SKILLS_READ_ONLY/);
  });

  it("append_log writes the entry format, and concurrent appends all land", async () => {
    expect(await svc.appendLog("work", "note", "Test entry", ["one fact"], ["Pricing"])).toMatch(/^Logged/);
    expect(file("work", "log.md")).toMatch(/## \[\d{4}-\d\d-\d\d\] note \| Test entry\n- one fact\n- pages touched: \[\[Pricing\]\]\n$/);
    await Promise.all([svc.appendLog("work", "note", "A", ["a"]), svc.appendLog("work", "note", "B", ["b"])]);
    const t = file("work", "log.md");
    expect(t).toContain("note | A");
    expect(t).toContain("note | B");
    expect(await err(svc.appendLog("work", "Bad Type", "x", ["y"]))).toMatch(/^BAD_INPUT/);
  });

  it("append_log with project and status updates the hub's Status and logs the hub", async () => {
    const r = await svc.appendLog("work", "note", "Alpha shipped", ["v1 live"], [], "Alpha", "v1 is live; billing is open.");
    expect(r).toMatch(/Status of Alpha updated/);
    const hub = file("work", "wiki/projects/Alpha/Alpha.md");
    expect(hub).toMatch(/## Status\n\d{4}-\d\d-\d\d: v1 is live; billing is open\.\n/);
    await svc.appendLog("work", "note", "Alpha again", ["x"], [], "Alpha", "v2 is live.");
    const hub2 = file("work", "wiki/projects/Alpha/Alpha.md");
    expect(hub2.match(/## Status/g)?.length).toBe(1);
    expect(hub2).toContain("v2 is live.");
    expect(hub2).not.toContain("billing is open");
    expect(hub2).not.toMatch(/\d{4}-\d\d-\d\d: \d{4}-\d\d-\d\d/);
    expect(file("work", "log.md")).toContain("- pages touched: [[Alpha]]");
    expect(await err(svc.appendLog("work", "note", "x", ["y"], [], undefined, "s"))).toMatch(/^BAD_INPUT/);
    expect(await err(svc.appendLog("work", "note", "x", ["y"], [], "Nope", "s"))).toMatch(/^NOT_FOUND/);
  });

  it("project ends with the write-back footer and a repo miss says how to create the hub", async () => {
    expect(await svc.project("work", "alpha")).toMatch(/Before you finish: .*append_log with project "Alpha"/);
    expect(await err(svc.project("work", undefined, undefined, "git@github.com:someone/nothing.git"))).toMatch(/create its hub now/);
  });

  it("index_entry inserts in order and replaces", async () => {
    await svc.indexEntry("work", "Beta", "beta project", "wiki/projects/", ["project"]);
    expect(file("work", "index.md")).toMatch(/- \[\[Alpha\]\] — a \(#x\)\n- \[\[Beta\]\] — beta project \(#project\)\n- \[\[Zeta\]\]/);
    expect(await svc.indexEntry("work", "Beta", "beta v2", "wiki/projects/")).toMatch(/^Replaced/);
    const t = file("work", "index.md");
    expect(t.match(/\[\[Beta\]\]/g)!.length).toBe(1);
    await svc.indexEntry("work", "T", "t", "wiki/topics/");
    expect(file("work", "index.md")).toMatch(/### wiki\/topics\/\n- \[\[T\]\] — t/);
    expect(await err(svc.indexEntry("work", "X", "x", "nope/"))).toMatch(/^NOT_FOUND/);
  });
});

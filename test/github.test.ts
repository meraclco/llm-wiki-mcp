import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/core/config.js";
import { KbService } from "../src/core/service.js";
import { Skills } from "../src/core/skills.js";
import type { Storage } from "../src/core/storage.js";
import { D1Index } from "../src/index/d1.js";
import { GitHubStorage } from "../src/storage/github.js";
import { fakeGitHub, mutate, text, type FakeGitHub } from "./fakegithub.js";
import { d1, LIFE_FILES, WORK_FILES } from "./helpers.js";

let gh: FakeGitHub;
let work: GitHubStorage;
let svc: KbService;
let index: D1Index;

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected an error");
};

beforeEach(async () => {
  gh = await fakeGitHub({ "owner/work-kb": WORK_FILES, "owner/life-kb": LIFE_FILES });
  const config = parseConfig({
    kbs: [
      { id: "work", repo: "owner/work-kb", reads: [] },
      { id: "life", repo: "owner/life-kb", reads: ["work"] },
    ],
  });
  const storages = new Map<string, Storage>();
  work = new GitHubStorage({ repo: "owner/work-kb", branch: "main", token: "t", fetch: gh.fetch });
  storages.set("work", work);
  storages.set("life", new GitHubStorage({ repo: "owner/life-kb", branch: "main", token: "t", fetch: gh.fetch }));
  index = new D1Index(d1());
  for (const [kb, files] of [["work", WORK_FILES], ["life", LIFE_FILES]] as const) {
    for (const [p, t] of Object.entries(files)) if (p.endsWith(".md") && !p.startsWith("skills/")) await index.upsert(kb, p, t);
  }
  svc = new KbService({ config, storages, index, skills: new Skills(storages), client: "bot/ci", tzOffsetMinutes: 0 });
});

describe("GitHubStorage", () => {
  it("reads text with the blob sha", async () => {
    const r = await work.read("wiki/topics/Pricing.md");
    expect(r?.text).toContain("Starter plan");
    expect(r?.sha).toBe(gh.repos.get("owner/work-kb")!.files.get("wiki/topics/Pricing.md")!.sha);
    expect(await work.read("wiki/topics/Missing.md")).toBeNull();
    expect(await work.read("wiki/topics")).toBeNull();
  });

  it("lists files with the trees API", async () => {
    const l = await work.list("skills");
    expect(l.map((f) => f.path)).toContain("skills/work-guide/references/rules.md");
    expect(l.every((f) => f.path.startsWith("skills/"))).toBe(true);
  });

  it("writes with the sha and refuses stale writes", async () => {
    const r = (await work.read("wiki/topics/Pricing.md"))!;
    const w = await work.write("wiki/topics/Pricing.md", "new\n", { expectedSha: r.sha, message: "m" });
    expect(w.sha).not.toBe(r.sha);
    expect(await err(work.write("wiki/topics/Pricing.md", "again\n", { expectedSha: r.sha, message: "m" }))).toMatch(/^REVISION_CONFLICT/);
    expect(await err(work.write("wiki/topics/Pricing.md", "again\n", { expectedSha: null, message: "m" }))).toMatch(/^REVISION_CONFLICT/);
  });

  it("maps GitHub rate limits to RATE_LIMITED", async () => {
    gh.failNext = { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000000" } };
    expect(await err(work.read("index.md"))).toMatch(/^RATE_LIMITED/);
  });

  it("streams the tarball, pax headers included", async () => {
    const long = "wiki/topics/" + "A very long page title that pushes the tar name field past one hundred bytes.md";
    await mutate(gh.repos.get("owner/work-kb")!, long, "long\n");
    const paths: string[] = [];
    for await (const f of work.tarball()) paths.push(f.path);
    expect(paths).toContain("wiki/topics/Pricing.md");
    expect(paths).toContain(long);
    expect(paths).not.toContain("pax_global_header");
  });
});

describe("tools over GitHubStorage", () => {
  it("write_page commits with the trailer and updates the index", async () => {
    const out = await svc.writePage("work", "wiki/topics/Gh.md", "# Gh\n\n**Summary**: g.\n**Tags**: #t\n");
    expect(out).toMatch(/^Created work:wiki\/topics\/Gh\.md/);
    const repo = gh.repos.get("owner/work-kb")!;
    expect(repo.commits.at(-1)!.message).toMatch(/Client: bot\/ci$/);
    expect(text(repo, "wiki/topics/Gh.md")).toMatch(/\*\*Created\*\*: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00/);
    expect(await svc.search("work", "gh")).toContain("work:wiki/topics/Gh.md");
  });

  it("edit_page returns REVISION_CONFLICT when GitHub answers 409", async () => {
    const p = "wiki/topics/Pricing.md";
    const sha = (await svc.read("work", p)).match(/sha=([0-9a-f]{40})/)![1];
    // Another writer changes the page between our read and our PUT.
    gh.beforePut = (repo) => mutate(repo, p, "changed elsewhere\n");
    expect(await err(svc.editPage("work", p, sha, { op: "append", text: "x" }))).toMatch(/^REVISION_CONFLICT: wiki\/topics\/Pricing\.md changed since you read it\. Try instead: read/);
    expect(text(gh.repos.get("owner/work-kb")!, p)).toBe("changed elsewhere\n");
  });

  it("append_log retries a 409 and lands the entry", async () => {
    gh.beforePut = (repo) => mutate(repo, "log.md", text(repo, "log.md") + "\n## [2026-01-02] note | Other writer\n- x\n");
    expect(await svc.appendLog("work", "note", "Mine", ["y"])).toMatch(/^Logged/);
    const log = text(gh.repos.get("owner/work-kb")!, "log.md");
    expect(log).toContain("note | Other writer");
    expect(log).toContain("note | Mine");
  });

  it("one-way access holds with GitHub storage", async () => {
    expect(await err(svc.read("work", "life:Health"))).toMatch(/^KB_NOT_READABLE/);
    expect(await svc.read("life", "work:Pricing")).toContain("Starter plan");
    expect(await svc.search("work", "secret")).not.toMatch(/^life:/m);
  });

  it("skills write refused, binary refused", async () => {
    expect(await err(svc.writePage("work", "skills/work-guide/SKILL.md", "x"))).toMatch(/^SKILLS_READ_ONLY/);
    expect(await err(svc.writePage("work", "documents/a.pdf", "x"))).toMatch(/^BINARY_REFUSED/);
    expect(gh.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});

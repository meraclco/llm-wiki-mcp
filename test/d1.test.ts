import { describe, expect, it } from "vitest";
import { D1Index } from "../src/index/d1.js";
import { d1, page } from "./helpers.js";

describe("D1Index (FTS5)", () => {
  const make = async () => {
    const idx = new D1Index(d1());
    await idx.upsert("work", "wiki/topics/Pricing.md", page("Pricing", "Starter plan."));
    await idx.upsert("work", "wiki/topics/Pricing History.md", page("Pricing History", "Old."));
    await idx.upsert("work", "wiki/topics/Notes.md", page("Notes", "See [[Pricing]] here. Café menu."));
    await idx.upsert("life", "wiki/topics/Health.md", page("Health", "pricing of gyms"));
    return idx;
  };

  it("ranks exact title, title hit, body hit", async () => {
    const idx = await make();
    const hits = await idx.search(["work"], "pricing", { max: 10 });
    expect(hits.map((h) => h.path)).toEqual(["wiki/topics/Pricing.md", "wiki/topics/Pricing History.md", "wiki/topics/Notes.md"]);
    expect(hits[0].summary).toBe("About Pricing.");
  });

  it("limits to the given KBs and folder", async () => {
    const idx = await make();
    expect((await idx.search(["work"], "gyms", { max: 10 })).length).toBe(0);
    expect((await idx.search(["work", "life"], "gyms", { max: 10 }))[0].kb).toBe("life");
    expect((await idx.search(["work"], "pricing", { dir: "wiki/projects", max: 10 })).length).toBe(0);
  });

  it("falls back to OR and matches without diacritics and by prefix", async () => {
    const idx = await make();
    expect((await idx.search(["work"], "starter zebra", { max: 10 }))[0].path).toBe("wiki/topics/Pricing.md");
    expect((await idx.search(["work"], "cafe", { max: 10 }))[0].path).toBe("wiki/topics/Notes.md");
    expect((await idx.search(["work"], "pric", { max: 10 })).length).toBe(3);
  });

  it("updates rows, lists, finds candidates and prunes", async () => {
    const idx = await make();
    await idx.upsert("work", "wiki/topics/Notes.md", page("Notes", "Nothing now."));
    expect((await idx.search(["work"], "menu", { max: 10 })).length).toBe(0);
    expect((await idx.list("work", "wiki/topics/")).map((r) => r.path)).toHaveLength(3);
    expect((await idx.candidates(["work"], "pricing", 10)).length).toBe(2);
    expect(await idx.prune("work", new Set(["wiki/topics/Pricing.md"]))).toBe(2);
    expect((await idx.list("work", "")).length).toBe(1);
    await idx.remove("work", "wiki/topics/Pricing.md");
    expect((await idx.search(["work"], "pricing", { max: 10 })).length).toBe(0);
  });

  it("stems English words and skips stop words", async () => {
    const idx = await make();
    await idx.upsert("work", "log.md", "# Log\n\n## [2026-12-04] note | Done\n- LinkedIn post 1 published.\n");
    expect((await idx.search(["work"], "posted on LinkedIn", { max: 10 }))[0].path).toBe("log.md");
    expect((await idx.search(["work"], "publishing", { max: 10 }))[0].path).toBe("log.md");
  });

  it("ranks a page with the phrase, and a recent page, above older body hits", async () => {
    const idx = new D1Index(d1());
    const old = (t: string, body: string) => page(t, body).replace(/2026-01-01/g, "2025-01-01");
    for (let i = 0; i < 12; i++) await idx.upsert("work", `wiki/topics/Old ${i}.md`, old(`Old ${i}`, "LinkedIn engagers of a post. LinkedIn, post, LinkedIn."));
    await idx.upsert("work", "wiki/projects/Hub.md", page("Hub", "4. Done: LinkedIn post 1 (TAS-35)."));
    expect((await idx.search(["work"], "LinkedIn post", { max: 10 }))[0].path).toBe("wiki/projects/Hub.md");
    // Among pages that all hold the phrase, a page changed this week moves up.
    for (let i = 0; i < 3; i++) await idx.upsert("work", `wiki/topics/Phrase ${i}.md`, old(`Phrase ${i}`, "LinkedIn post. LinkedIn post. LinkedIn post."));
    await idx.upsert("work", "wiki/projects/Hub.md", page("Hub", "4. Done: LinkedIn post 1.").replace(/2026-01-01/g, new Date().toISOString().slice(0, 10)));
    expect((await idx.search(["work"], "LinkedIn post", { max: 10 }))[0].path).toBe("wiki/projects/Hub.md");
  });

  it("tops up an AND result with OR hits", async () => {
    const idx = await make();
    const hits = await idx.search(["work"], "starter menu", { max: 10 });
    expect(hits.map((h) => h.path).sort()).toEqual(["wiki/topics/Notes.md", "wiki/topics/Pricing.md"]);
  });

  it("stores the page date and lists candidates under a folder, newest first", async () => {
    const idx = await make();
    await idx.upsert("work", "wiki/topics/New.md", page("New", "pricing now").replace(/2026-01-01/g, "2026-12-01"));
    const c = await idx.candidates(["work"], "pricing", 10, "wiki/topics");
    expect(c[0].path).toBe("wiki/topics/New.md");
    expect(c[0].date).toBe("2026-12-01");
    expect((await idx.candidates(["work"], "pricing", 10, "wiki/projects")).length).toBe(0);
  });
});

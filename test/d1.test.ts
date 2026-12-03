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
});

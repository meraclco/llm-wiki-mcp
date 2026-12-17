import { describe, expect, it, vi } from "vitest";
import { D1Index } from "../src/index/d1.js";
import { openDb, SqliteD1, SqliteKv } from "../src/node/sqlite.js";
import { page } from "./helpers.js";

const fresh = () => openDb(":memory:", "migrations");

describe("SqliteKv", () => {
  it("reads json, honours TTL, deletes", async () => {
    const kv = new SqliteKv(fresh());
    await kv.put("grant:a", JSON.stringify({ x: 1 }), { expirationTtl: 60 });
    expect(await kv.get("grant:a", { type: "json" })).toEqual({ x: 1 });
    vi.useFakeTimers({ now: Date.now() + 61_000 });
    expect(await kv.get("grant:a")).toBeNull();
    vi.useRealTimers();
    await kv.put("k", "v");
    await kv.delete("k");
    expect(await kv.get("k")).toBeNull();
  });

  it("lists by prefix in pages", async () => {
    const kv = new SqliteKv(fresh());
    for (const k of ["a:1", "a:2", "a:3", "b:1"]) await kv.put(k, "v", { metadata: { k } });
    const p1 = await kv.list({ prefix: "a:", limit: 2 });
    expect(p1.keys.map((k) => k.name)).toEqual(["a:1", "a:2"]);
    expect(p1.list_complete).toBe(false);
    const p2 = await kv.list({ prefix: "a:", limit: 2, cursor: p1.cursor });
    expect(p2.keys.map((k) => k.name)).toEqual(["a:3"]);
    expect(p2.list_complete).toBe(true);
    expect(p2.keys[0].metadata).toEqual({ k: "a:3" });
  });
});

describe("SqliteD1 with D1Index", () => {
  it("applies migrations and searches with porter stemming", async () => {
    const idx = new D1Index(new SqliteD1(fresh()));
    await idx.upsert("work", "wiki/topics/Pricing.md", page("Pricing", "We priced the starter plans."));
    const hits = await idx.search(["work"], "plan", { max: 5 });
    expect(hits.map((h) => h.path)).toEqual(["wiki/topics/Pricing.md"]);
  });
});

import { setStatus } from "../src/core/service.js";
describe("setStatus", () => {
  it("puts the new paragraph on top and keeps the most recent older ones", () => {
    expect(setStatus("# T\n\n## Status\np1 a\np1 b\n\np2\n\n## Next\nn\n", "new")).toBe("# T\n\n## Status\nnew\n\np1 a\np1 b\n\np2\n\n## Next\nn\n");
    expect(setStatus("## Status\na\n\nb\n\nc\n", "new", 2)).toBe("## Status\nnew\n\na\n\nb\n");
  });
  it("replaces a paragraph of the same date", () => {
    expect(setStatus("## Status\n2026-12-17: a\n\n2026-12-16: b\n", "2026-12-17: c")).toBe("## Status\n2026-12-17: c\n\n2026-12-16: b\n");
  });
  it("adds the section before the first ## heading", () => {
    expect(setStatus("# T\n\nintro\n\n## Next\nn\n", "new")).toBe("# T\n\nintro\n\n## Status\nnew\n\n## Next\nn\n");
  });
});

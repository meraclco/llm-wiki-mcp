import { describe, expect, it } from "vitest";
import type { PageRow } from "../src/core/pageindex.js";
import { matchRepo, normalizeRemote, repoName } from "../src/core/repomatch.js";

const hub = (name: string, meta: Record<string, unknown>): PageRow => ({ kb: "work", path: `wiki/projects/${name}/${name}.md`, title: name, summary: "", tags: [], meta });
const hubs = [
  hub("Shop", { repo: "~/Projects/shop", remote: "git@github.com:owner/shop.git" }),
  hub("Site", { repo: "~/Projects/site-web, ~/Projects/site-api" }),
  hub("Docs", {}),
];

describe("repo matching", () => {
  it("normalizes ssh and https remotes to one form", () => {
    expect(normalizeRemote("git@github.com:Owner/Shop.git")).toBe("github.com/owner/shop");
    expect(normalizeRemote("https://github.com/owner/shop")).toBe("github.com/owner/shop");
    expect(normalizeRemote("https://token@github.com/owner/shop.git/")).toBe("github.com/owner/shop");
    expect(normalizeRemote("/Users/me/Projects/shop")).toBeNull();
  });

  it("takes the last segment as the repo name", () => {
    expect(repoName("~/Projects/site-api/")).toBe("site-api");
    expect(repoName("git@github.com:owner/Shop.git")).toBe("shop");
  });

  it("matches a remote URL exactly, in any form", () => {
    expect(matchRepo("https://github.com/owner/shop.git", hubs).map((h) => h.title)).toEqual(["Shop"]);
  });

  it("falls back to the folder name of a repo path or remote", () => {
    expect(matchRepo("/home/other/code/site-api", hubs).map((h) => h.title)).toEqual(["Site"]);
    expect(matchRepo("git@github.com:someone/site-web.git", hubs).map((h) => h.title)).toEqual(["Site"]);
  });

  it("returns nothing for an unknown repo", () => {
    expect(matchRepo("git@github.com:owner/unknown.git", hubs)).toEqual([]);
  });
});

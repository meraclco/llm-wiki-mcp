import { describe, expect, it } from "vitest";
import { Access, parseConfig } from "../src/core/config.js";
import { stampWikiPage } from "../src/core/header.js";
import { assertLinksAllowed, extractLinks } from "../src/core/links.js";
import { assertWritable, normalizePath, splitPrefix } from "../src/core/paths.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message.split(":")[0];
  }
  return "OK";
};

describe("normalizePath", () => {
  it("cleans and accepts KB-relative paths", () => {
    expect(normalizePath("./wiki//topics/A.md")).toBe("wiki/topics/A.md");
    expect(normalizePath(".", { allowRoot: true })).toBe("");
  });
  it.each([
    ["/etc/passwd", "PATH_OUTSIDE_KB"],
    ["~/x.md", "PATH_OUTSIDE_KB"],
    ["C:\\x.md", "PATH_OUTSIDE_KB"],
    ["wiki/../../x.md", "PATH_OUTSIDE_KB"],
    ["wiki/.git/x", "PATH_REFUSED"],
    [".env", "PATH_REFUSED"],
    ["", "PATH_REFUSED"],
  ])("refuses %s", (p, c) => {
    expect(code(() => normalizePath(p))).toBe(c);
  });
});

describe("assertWritable", () => {
  it.each([
    ["wiki/topics/A.md", false, "OK"],
    ["documents/b/README.md", false, "OK"],
    ["index.md", true, "OK"],
    ["log.md", true, "OK"],
    ["sources/notes/new.md", false, "OK"],
    ["sources/notes/old.md", true, "PATH_REFUSED"],
    ["skills/x/SKILL.md", true, "SKILLS_READ_ONLY"],
    ["skills/x/run.py", false, "SKILLS_READ_ONLY"],
    ["wiki/a.png", false, "BINARY_REFUSED"],
    ["documents/a.pdf", false, "BINARY_REFUSED"],
    ["README.md", true, "PATH_REFUSED"],
    ["other/x.md", false, "PATH_REFUSED"],
  ])("%s (exists=%s) → %s", (p, exists, c) => {
    expect(code(() => assertWritable(p, exists))).toBe(c);
  });
});

describe("KB access and links", () => {
  const access = new Access(
    parseConfig({
      kbs: [
        { id: "work", reads: [] },
        { id: "life", reads: ["work"] },
      ],
    }),
  );
  it("is one way", () => {
    expect(access.readable("life")).toEqual(["life", "work"]);
    expect(access.readable("work")).toEqual(["work"]);
    expect(code(() => access.assertReadable("work", "life"))).toBe("KB_NOT_READABLE");
    expect(code(() => access.assertReadable("life", "work"))).toBe("OK");
  });
  it("checks prefixed links on write", () => {
    expect(code(() => assertLinksAllowed("work", "[[life:Health]]", access))).toBe("KB_NOT_READABLE");
    expect(code(() => assertLinksAllowed("life", "[[work:Pricing|p]]", access))).toBe("OK");
    expect(code(() => assertLinksAllowed("work", "[[Note: thing]] [[sources/x]]", access))).toBe("OK");
  });
  it("parses links", () => {
    const l = extractLinks("[[work:A#h|alias]] [[B]]", (id) => id === "work");
    expect(l).toEqual([
      { raw: "[[work:A#h|alias]]", kb: "work", target: "A" },
      { raw: "[[B]]", kb: undefined, target: "B" },
    ]);
    expect(splitPrefix("nope:X", () => false)).toEqual({ rest: "nope:X" });
  });
  it("rejects a bad config", () => {
    expect(() => parseConfig({ kbs: [{ id: "a", reads: ["b"] }] })).toThrow(/unknown KB b/);
    expect(() => parseConfig({ kbs: [{ id: "A" }] })).toThrow(/must match/);
  });

  it("keeps a trimmed about line and refuses a long or non-string one", () => {
    expect(parseConfig({ kbs: [{ id: "a", about: "  Notes.  " }] }).kbs[0].about).toBe("Notes.");
    expect(parseConfig({ kbs: [{ id: "a", about: " " }] }).kbs[0]).not.toHaveProperty("about");
    expect(() => parseConfig({ kbs: [{ id: "a", about: "x".repeat(301) }] })).toThrow(/about must be/);
    expect(() => parseConfig({ kbs: [{ id: "a", about: 1 }] })).toThrow(/about must be/);
  });
});

describe("stampWikiPage", () => {
  it("adds Created and Last Updated to a new page, refuses a missing Created on an old one", () => {
    const s = stampWikiPage("---\na: 1\n---\n\n# T\n\n**Summary**: s.\n**Tags**: #x\n", true, "2026-12-03T10:00:00+00:00");
    expect(s).toContain("**Tags**: #x\n**Created**: 2026-12-03T10:00:00+00:00\n**Last Updated**: 2026-12-03T10:00:00+00:00");
    expect(code(() => stampWikiPage("# T\n**Summary**: s.\n**Tags**: #x\n", false))).toBe("HEADER_MISSING");
  });
});

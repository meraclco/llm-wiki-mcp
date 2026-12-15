import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildLocal } from "../src/local/build.js";
import { makeFixture } from "./helpers.js";

let fx: ReturnType<typeof makeFixture>;
let client: Client;

const Any = z.object({}).passthrough();
const SkillEntry = z.object({
  uri: z.string(),
  frontmatter: z.record(z.string(), z.unknown()),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});

beforeAll(async () => {
  fx = makeFixture();
  const { server } = buildLocal(fx.config, "local");
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});
afterAll(async () => {
  await client.close();
  fx.cleanup();
});

describe("MCP surface", () => {
  it("declares the skills extension and resources", () => {
    const caps = client.getServerCapabilities() as Record<string, unknown> & { extensions?: Record<string, unknown> };
    expect(caps.resources).toBeDefined();
    expect(caps.extensions?.["io.modelcontextprotocol/skills"]).toEqual({ directoryRead: true });
    expect(client.getInstructions()).toContain("Before your first write, call `guide` with the KB id.");
    expect(client.getInstructions()).not.toContain("<kb>-guide");
  });

  it("tells clients what each KB holds and to prefer it over chat memory", async () => {
    const ins = client.getInstructions() ?? "";
    expect(ins).toContain("- work\n- life: Personal life: family, health, money.");
    expect(ins).toContain("source of truth about the user");
    expect(ins).toContain("Prefer the KBs over chat memory");
    const { tools } = await client.listTools();
    for (const name of ["search", "read"]) {
      const d = tools.find((t) => t.name === name)?.description ?? "";
      expect(d).toContain("- life: Personal life: family, health, money.");
    }
    expect(tools.find((t) => t.name === "search")?.description).toContain("prefer it over chat memory");
  });

  it("lists every tool with annotations", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["append_log", "backlinks", "edit_page", "grep", "guide", "index_entry", "map", "project", "read", "search", "vault_find", "write_page"].sort(),
    );
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean), openWorldHint: expect.any(Boolean) });
    }
  });

  it("returns KB_REQUIRED as a tool error", async () => {
    const r = (await client.callTool({ name: "map", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^KB_REQUIRED: .*call guide/);
  });

  it("skills/list returns SEP-2640 entries with digests and sizes", async () => {
    const r = await client.request({ method: "skills/list", params: {} } as never, z.object({ skills: z.array(SkillEntry) }).passthrough());
    const uris = r.skills.map((s) => s.uri).sort();
    expect(uris).toEqual(["skill://life/life-guide/SKILL.md", "skill://work/work-guide/SKILL.md"]);
    const w = r.skills.find((s) => s.uri.startsWith("skill://work/"))!;
    expect(w.frontmatter).toEqual({ name: "work-guide", description: "How to work in the work KB.", license: "MIT" });
    const file = fs.readFileSync(path.join(fx.root, "work/skills/work-guide/SKILL.md"));
    expect(w.resources).toContainEqual({ uri: "skill://work/work-guide/SKILL.md", digest: "sha256:" + createHash("sha256").update(file).digest("hex"), size: file.length });
    expect(w.resources.map((x) => x.uri)).toContain("skill://work/work-guide/references/rules.md");
  });

  it("skills/get answers by URI and errors with -32602 for unknown skills", async () => {
    const r = await client.request({ method: "skills/get", params: { uri: "skill://life/life-guide/SKILL.md" } } as never, z.object({ skill: SkillEntry }).passthrough());
    expect(r.skill.frontmatter.name).toBe("life-guide");
    await expect(client.request({ method: "skills/get", params: { uri: "skill://work/bad-name/SKILL.md" } } as never, Any)).rejects.toMatchObject({ code: -32602 });
    await expect(client.request({ method: "skills/get", params: { uri: "skill://work/missing/SKILL.md" } } as never, Any)).rejects.toMatchObject({ code: -32602 });
  });

  it("resources/read and resources/list serve skill files", async () => {
    const r = await client.readResource({ uri: "skill://work/work-guide/references/rules.md" });
    expect(r.contents[0]).toMatchObject({ uri: "skill://work/work-guide/references/rules.md", mimeType: "text/markdown", text: "# Rules\n\nRule one.\n" });
    const l = await client.listResources();
    expect(l.resources.find((x) => x.uri === "skill://work/work-guide/SKILL.md")).toMatchObject({ name: "work-guide", mimeType: "text/markdown", description: "How to work in the work KB." });
    await expect(client.readResource({ uri: "skill://work/work-guide/nope.md" })).rejects.toMatchObject({ code: -32602 });
  });

  it("resources/directory/read lists direct children", async () => {
    const r = await client.request({ method: "resources/directory/read", params: { uri: "skill://work/work-guide" } } as never, z.object({ resources: z.array(Any) }).passthrough());
    expect(r.resources).toEqual([
      { uri: "skill://work/work-guide/references", name: "references", mimeType: "inode/directory" },
      { uri: "skill://work/work-guide/SKILL.md", name: "SKILL.md", mimeType: "text/markdown", size: expect.any(Number) },
    ]);
    await expect(client.request({ method: "resources/directory/read", params: { uri: "skill://work/work-guide/SKILL.md" } } as never, Any)).rejects.toMatchObject({ code: -32602 });
  });

  it("tools work end to end through MCP", async () => {
    const r = (await client.callTool({ name: "read", arguments: { kb: "life", path: "work:Pricing" } })) as { content: { text: string }[] };
    expect(r.content[0].text).toContain("Starter plan");
    const w = (await client.callTool({ name: "read", arguments: { kb: "work", path: "life:Health" } })) as { isError?: boolean; content: { text: string }[] };
    expect(w.isError).toBe(true);
    expect(w.content[0].text).toMatch(/^KB_NOT_READABLE/);
  });
});

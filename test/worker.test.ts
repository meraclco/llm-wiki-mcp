import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker/index.js";
import type { Env } from "../src/worker/env.js";
import { hmacHex } from "../src/worker/reindex.js";
import { botKey } from "../src/worker/tokens.js";
import { fakeGitHub, mutate, type FakeGitHub } from "./fakegithub.js";
import { d1, LIFE_FILES, WORK_FILES } from "./helpers.js";

const BASE = "https://kb.example.com";
const TOKEN = "kbt_testtoken0123456789";
let env: Env;
let gh: FakeGitHub;
let db: ReturnType<typeof d1>;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

const rpc = (method: string, params: unknown, token = TOKEN, id = 1) =>
  worker.fetch(
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
    env,
    ctx,
  );

beforeEach(async () => {
  gh = await fakeGitHub({ "owner/work-kb": WORK_FILES, "owner/life-kb": LIFE_FILES });
  vi.stubGlobal("fetch", gh.fetch);
  db = d1();
  const kv = new Map<string, string>();
  kv.set(await botKey(TOKEN), JSON.stringify({ name: "ci", scopes: "*", created: "2026-12-03" }));
  env = {
    DB: db,
    OAUTH_KV: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
    KB_CONFIG: { kbs: [{ id: "work", repo: "owner/work-kb", reads: [] }, { id: "life", repo: "owner/life-kb", reads: ["work"] }] },
    GITHUB_TOKEN: "ghs_test",
    REINDEX_SECRET: "s3cret",
  };
});
afterEach(() => vi.unstubAllGlobals());

describe("Worker", () => {
  it("serves /health without auth", async () => {
    const r = await worker.fetch(new Request(`${BASE}/health`), env, ctx);
    expect(await r.json()).toEqual({ ok: true, version: "0.1.0", kbs: ["work", "life"] });
  });

  it("answers 401 without a token, and for an unknown token, when OAuth secrets are absent", async () => {
    const none = await worker.fetch(new Request(`${BASE}/mcp`, { method: "POST", body: "{}" }), env, ctx);
    expect(none.status).toBe(401);
    expect(none.headers.get("WWW-Authenticate")).toContain(`${BASE}/.well-known/oauth-protected-resource`);
    expect((await rpc("tools/list", {}, "kbt_unknown")).status).toBe(401);
    const meta = await worker.fetch(new Request(`${BASE}/.well-known/oauth-protected-resource`), env, ctx);
    expect(await meta.json()).toMatchObject({ resource: `${BASE}/mcp` });
  });

  it("serves protected-resource metadata at the root path when OAuth is configured", async () => {
    const oauthEnv = { ...env, GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret", COOKIE_ENCRYPTION_KEY: "k".repeat(32) };
    const meta = await worker.fetch(new Request(`${BASE}/.well-known/oauth-protected-resource`), oauthEnv, ctx);
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
  });

  it("serves MCP to a bot token, statelessly", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.status).toBe(200);
    const ij = (await init.json()) as { result: { capabilities: { extensions: Record<string, unknown> } } };
    expect(ij.result.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({ directoryRead: true });

    const list = (await (await rpc("tools/list", {})).json()) as { result: { tools: unknown[] } };
    expect(list.result.tools).toHaveLength(11);

    const w = (await (await rpc("tools/call", { name: "write_page", arguments: { kb: "work", path: "wiki/topics/Bot.md", content: "# Bot\n\n**Summary**: b.\n**Tags**: #t\n" } })).json()) as {
      result: { content: { text: string }[] };
    };
    expect(w.result.content[0].text).toMatch(/^Created work:wiki\/topics\/Bot\.md/);
    expect(gh.repos.get("owner/work-kb")!.commits.at(-1)!.message).toMatch(/Client: bot\/ci$/);

    const s = (await (await rpc("tools/call", { name: "search", arguments: { kb: "work", query: "bot" } })).json()) as { result: { content: { text: string }[] } };
    expect(s.result.content[0].text).toContain("work:wiki/topics/Bot.md");

    const sk = (await (await rpc("skills/list", {})).json()) as { result: { skills: { uri: string }[] } };
    expect(sk.result.skills.map((x) => x.uri).sort()).toEqual(["skill://life/life-guide/SKILL.md", "skill://work/work-guide/SKILL.md"]);
  });

  it("returns VAULT_LOCAL_ONLY for vault_find", async () => {
    const r = (await (await rpc("tools/call", { name: "vault_find", arguments: { query: "lease" } })).json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toMatch(/^VAULT_LOCAL_ONLY/);
  });

  it("reindexes with a valid HMAC only", async () => {
    const post = async (body: unknown, sig?: string) => {
      const raw = JSON.stringify(body);
      return worker.fetch(new Request(`${BASE}/reindex`, { method: "POST", body: raw, headers: { "X-Signature": sig ?? "sha256=" + (await hmacHex("s3cret", raw)) } }), env, ctx);
    };
    expect((await post({ kb: "work", all: true }, "sha256=bad")).status).toBe(401);
    const all = await post({ kb: "work", all: true });
    expect(await all.json()).toMatchObject({ ok: true, mode: "all", upserted: 11 });
    const count = () => (db.db.prepare("SELECT count(*) AS n FROM pages WHERE kb = 'work'").get() as { n: number }).n;
    expect(count()).toBe(11);
    // a deleted file and a changed file, by path
    gh.repos.get("owner/work-kb")!.files.delete("wiki/topics/Notes.md");
    await mutate(gh.repos.get("owner/work-kb")!, "wiki/topics/Pricing.md", "# Pricing\n\n**Summary**: Changed.\n**Tags**:\n");
    expect(await (await post({ kb: "work", paths: ["wiki/topics/Notes.md", "wiki/topics/Pricing.md", "skills/work-guide/SKILL.md"] })).json()).toMatchObject({ upserted: 1, removed: 1 });
    expect(count()).toBe(10);
    expect((await post({ kb: "nope", all: true })).status).toBe(400);
  });
});

#!/usr/bin/env node
// End-to-end check against a deployed Worker with a bot token.
//   LLM_WIKI_URL=https://mcp.example.com LLM_WIKI_TOKEN=kbt_... node scripts/e2e.mjs
// Optional: E2E_KB (default "work"), E2E_OTHER_KB (default "life"), the KB that E2E_KB must not read.
// It writes and edits documents/e2e/E2E Test.md in E2E_KB and appends one log line.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";

const url = process.env.LLM_WIKI_URL;
const token = process.env.LLM_WIKI_TOKEN;
const kb = process.env.E2E_KB ?? "work";
const other = process.env.E2E_OTHER_KB ?? "life";
if (!url || !token) {
  console.error("Set LLM_WIKI_URL and LLM_WIKI_TOKEN.");
  process.exit(2);
}

const health = await (await fetch(new URL("/health", url))).json();
assert.equal(health.ok, true);
console.log("health", health);

const client = new Client({ name: "llm-wiki-e2e", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { err: !!r.isError, text: r.content[0].text };
};
const step = (s) => console.log("ok:", s);

let r = await call("guide", { kb });
assert.ok(!r.err, r.text);
step("guide");

r = await call("search", { kb, query: "index" });
assert.ok(!r.err, r.text);
step("search");

r = await call("read", { kb, path: "index.md" });
assert.ok(!r.err, r.text);
step("read");

const path = "documents/e2e/E2E Test.md";
const stamp = new Date().toISOString();
r = await call("read", { kb, path });
if (r.err) r = await call("write_page", { kb, path, content: `# E2E Test\n\nWritten ${stamp}.\n`, message: "e2e: create test page" });
else r = await call("write_page", { kb, path, content: `# E2E Test\n\nWritten ${stamp}.\n`, sha: r.text.match(/sha=([0-9a-f]{40})/)[1], overwrite: true, message: "e2e: replace test page" });
assert.ok(!r.err, r.text);
step("write_page");

const sha = r.text.match(/sha=([0-9a-f]{40})/)[1];
r = await call("edit_page", { kb, path, sha, op: "append", text: "Edited.", message: "e2e: edit test page" });
assert.ok(!r.err, r.text);
r = await call("edit_page", { kb, path, sha, op: "append", text: "Stale." });
assert.match(r.text, /^REVISION_CONFLICT/);
step("edit_page and REVISION_CONFLICT");

r = await call("append_log", { kb, type: "note", title: "e2e check", bullets: [`ran at ${stamp}`] });
assert.ok(!r.err, r.text);
step("append_log");

r = await call("read", { kb, path: `${other}:index.md` });
assert.match(r.text, /^(KB_NOT_READABLE|KB_UNKNOWN)/);
r = await call("search", { kb, query: "the" });
assert.ok(!new RegExp(`^${other}:`, "m").test(r.text), "search leaked the other KB");
step(`${kb} cannot read ${other}`);

const skills = await client.request({ method: "skills/list", params: {} }, z.object({ skills: z.array(z.any()) }).passthrough());
console.log("skills:", skills.skills.map((s) => s.uri).join(", ") || "(none)");

await client.close();
console.log("e2e passed");

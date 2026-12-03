#!/usr/bin/env node
// Ask the Worker to re-index a KB.
//   REINDEX_SECRET=... node scripts/reindex.mjs https://mcp.example.com work --all
//   REINDEX_SECRET=... node scripts/reindex.mjs https://mcp.example.com work wiki/topics/A.md wiki/topics/B.md
import { createHmac } from "node:crypto";

const [url, kb, ...rest] = process.argv.slice(2);
const secret = process.env.REINDEX_SECRET;
if (!url || !kb || !secret) {
  console.error("Usage: REINDEX_SECRET=... node scripts/reindex.mjs <server-url> <kb> --all | <path>...");
  process.exit(2);
}
const body = JSON.stringify(rest.includes("--all") || !rest.length ? { kb, all: true } : { kb, paths: rest });
const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const res = await fetch(new URL("/reindex", url), { method: "POST", headers: { "Content-Type": "application/json", "X-Signature": sig }, body });
console.log(res.status, await res.text());
process.exit(res.ok ? 0 : 1);

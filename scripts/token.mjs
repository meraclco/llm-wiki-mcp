#!/usr/bin/env node
// Bot tokens for the Worker. KV stores only the SHA-256 of a token.
//   node scripts/token.mjs create <name>   print a new token once
//   node scripts/token.mjs revoke <name>   delete the token of that name
//   node scripts/token.mjs list            list token names
// Add --local to use the local wrangler dev state instead of Cloudflare.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const where = args.includes("--local") ? "--local" : "--remote";
const [cmd, name] = args.filter((a) => !a.startsWith("--"));
const BINDING = "OAUTH_KV";

// WRANGLER_CONFIG=<file> selects a deploy config other than wrangler.jsonc.
const cfg = process.env.WRANGLER_CONFIG ? ["-c", process.env.WRANGLER_CONFIG] : [];
const wrangler = (...a) => execFileSync("npx", ["wrangler@4", ...a, ...cfg], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

function list() {
  const out = wrangler("kv", "key", "list", "--binding", BINDING, "--prefix", "bot:", where);
  return JSON.parse(out.slice(out.indexOf("["))).map((k) => ({ key: k.name, name: k.metadata?.name ?? "?", created: k.metadata?.created ?? "?" }));
}

if (cmd === "create") {
  if (!name || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error("Usage: token.mjs create <name>  (lowercase letters, digits, dashes)");
  if (list().some((t) => t.name === name)) throw new Error(`A token named ${name} exists. Revoke it first.`);
  const token = "kbt_" + randomBytes(32).toString("base64url");
  const key = "bot:" + createHash("sha256").update(token).digest("hex");
  const created = new Date().toISOString();
  wrangler("kv", "key", "put", "--binding", BINDING, key, JSON.stringify({ name, scopes: "*", created }), "--metadata", JSON.stringify({ name, created }), where);
  console.log(`Token for ${name} (shown once, store it now):\n${token}`);
} else if (cmd === "revoke") {
  const hits = list().filter((t) => t.name === name);
  if (!hits.length) throw new Error(`No token named ${name}.`);
  for (const h of hits) wrangler("kv", "key", "delete", "--binding", BINDING, h.key, where);
  console.log(`Revoked ${hits.length} token(s) named ${name}.`);
} else if (cmd === "list") {
  for (const t of list()) console.log(`${t.name}\t${t.created}`);
} else {
  console.log("Usage: node scripts/token.mjs create <name> | revoke <name> | list [--local]");
  process.exit(2);
}

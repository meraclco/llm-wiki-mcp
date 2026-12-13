#!/usr/bin/env node
// Bot tokens on the self-hosted server. The SQLite kv table stores only the SHA-256 of a token.
// Run on the server:  sudo -u aioskb node /opt/aios-kb/token.mjs create <name> | revoke <name> | list
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.env.DB_PATH ?? "/opt/aios-kb/data/kb.db");
const [cmd, name] = process.argv.slice(2);
const list = () =>
  db.prepare("SELECT key, value, metadata FROM kv WHERE key LIKE 'bot:%'").all().map((r) => {
    const v = JSON.parse(r.value);
    return { key: r.key, name: v.name ?? JSON.parse(r.metadata ?? "{}").name ?? "?", created: v.created ?? "?" };
  });

if (cmd === "create") {
  if (!name || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error("Usage: token.mjs create <name>  (lowercase letters, digits, dashes)");
  if (list().some((t) => t.name === name)) throw new Error(`A token named ${name} exists. Revoke it first.`);
  const token = "kbt_" + randomBytes(32).toString("base64url");
  const created = new Date().toISOString();
  db.prepare("INSERT INTO kv (key, value, metadata) VALUES (?, ?, ?)").run(
    "bot:" + createHash("sha256").update(token).digest("hex"),
    JSON.stringify({ name, scopes: "*", created }),
    JSON.stringify({ name, created }),
  );
  console.log(`Token for ${name} (shown once, store it now):\n${token}`);
} else if (cmd === "revoke") {
  const hits = list().filter((t) => t.name === name);
  if (!hits.length) throw new Error(`No token named ${name}.`);
  for (const h of hits) db.prepare("DELETE FROM kv WHERE key = ?").run(h.key);
  console.log(`Revoked ${hits.length} token(s) named ${name}.`);
} else if (cmd === "list") {
  for (const t of list()) console.log(`${t.name}\t${t.created}`);
} else {
  console.log("Usage: token.mjs create <name> | revoke <name> | list");
  process.exit(2);
}

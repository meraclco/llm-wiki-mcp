// Node entry: runs the Worker's fetch handler behind a plain HTTP server.
// D1 and KV live in one SQLite file. Caddy in front gives HTTPS and passes Host and X-Forwarded-Proto.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import worker from "../worker/index.js";
import type { Env } from "../worker/env.js";
import { openDb, SqliteD1, SqliteKv } from "./sqlite.js";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set.`);
  return v;
};

const db = openDb(process.env.DB_PATH ?? "./data/kb.db", process.env.MIGRATIONS_DIR ?? "./migrations");
const kv = new SqliteKv(db);
setInterval(() => kv.sweep(), 60 * 60 * 1000).unref();

const env: Env = {
  DB: new SqliteD1(db),
  OAUTH_KV: kv,
  KB_CONFIG: process.env.KB_CONFIG_FILE ? readFileSync(process.env.KB_CONFIG_FILE, "utf8") : need("KB_CONFIG"),
  GITHUB_TOKEN: need("GITHUB_TOKEN"),
  ALLOWED_GITHUB_LOGINS: process.env.ALLOWED_GITHUB_LOGINS,
  TZ_OFFSET_MINUTES: process.env.TZ_OFFSET_MINUTES,
  REINDEX_SECRET: process.env.REINDEX_SECRET,
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
  COOKIE_ENCRYPTION_KEY: process.env.COOKIE_ENCRYPTION_KEY,
};

const pending = new Set<Promise<unknown>>();
const ctx = {
  waitUntil(p: Promise<unknown>) {
    const q = p.catch((e) => console.error("waitUntil:", e)).finally(() => pending.delete(q));
    pending.add(q);
  },
  passThroughOnException() {},
  props: {},
};

function toRequest(req: IncomingMessage): Request {
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0] ?? "http";
  const url = new URL(req.url ?? "/", `${proto}://${req.headers.host ?? "localhost"}`);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) headers.append(k, x);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, { method: req.method, headers, body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined, duplex: "half" } as RequestInit);
}

async function send(res: ServerResponse, r: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => {
    if (k === "set-cookie") return;
    headers[k] = v;
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(r.status, headers);
  if (!r.body) return void res.end();
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
  res.end();
}

const server = createServer(async (req, res) => {
  try {
    await send(res, await worker.fetch(toRequest(req), env, ctx as never));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Internal error." }));
  }
});

const port = Number(process.env.PORT ?? 8787);
server.listen(port, process.env.HOST ?? "127.0.0.1", () => console.log(`llm-wiki-mcp on ${process.env.HOST ?? "127.0.0.1"}:${port}`));

// Stop fast: idle keep-alive connections would hold server.close() open until systemd kills the process (90 s).
const stop = () => {
  setTimeout(() => process.exit(0), 10_000).unref();
  server.close(() => Promise.allSettled([...pending]).then(() => (db.close(), process.exit(0))));
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 2_000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

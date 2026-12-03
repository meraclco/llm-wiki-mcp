// POST /reindex: {kb, paths: [...]} or {kb, all: true}, signed with HMAC-SHA256 over the raw body.
import { isMarkdown, normalizePath } from "../core/paths.js";
import { D1Index } from "../index/d1.js";
import type { Env } from "./env.js";
import { built } from "./mcp.js";

/** Most paths one request re-reads one by one. More paths switch to a full reindex from the tarball. */
export const MAX_PATHS = 40;

const enc = new TextEncoder();

export async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const indexable = (p: string) => isMarkdown(p) && !p.startsWith("skills/") && !p.split("/").some((s) => s.startsWith("."));

export async function handleReindex(request: Request, env: Env, fetchImpl?: typeof fetch): Promise<Response> {
  if (request.method !== "POST") return json(405, { error: "Use POST." });
  if (!env.REINDEX_SECRET) return json(503, { error: "REINDEX_SECRET is not set." });
  const body = await request.text();
  const given = (request.headers.get("X-Signature") ?? "").replace(/^sha256=/, "").toLowerCase();
  if (!given || !equal(given, await hmacHex(env.REINDEX_SECRET, body))) return json(401, { error: "Bad or missing X-Signature." });

  let req: { kb?: string; paths?: string[]; all?: boolean };
  try {
    req = JSON.parse(body);
  } catch {
    return json(400, { error: "Body must be JSON." });
  }
  const b = built(env, fetchImpl);
  const storage = req.kb ? b.storages.get(req.kb) : undefined;
  if (!req.kb || !storage) return json(400, { error: `Unknown kb. Use one of: ${b.config.kbs.map((k) => k.id).join(", ")}.` });
  const index = new D1Index(env.DB);

  if (!req.all && Array.isArray(req.paths) && req.paths.length <= MAX_PATHS) {
    let upserted = 0;
    let removed = 0;
    for (const p of req.paths) {
      let path: string;
      try {
        path = normalizePath(p);
      } catch {
        continue;
      }
      if (!indexable(path)) continue;
      const r = await storage.read(path);
      if (r) {
        await index.upsert(req.kb, path, r.text);
        upserted++;
      } else {
        await index.remove(req.kb, path);
        removed++;
      }
    }
    return json(200, { ok: true, kb: req.kb, mode: "paths", upserted, removed });
  }
  if (!req.all && !Array.isArray(req.paths)) return json(400, { error: "Pass paths: [...] or all: true." });

  const pages: { path: string; text: string }[] = [];
  const dec = new TextDecoder();
  for await (const f of storage.tarball()) if (indexable(f.path)) pages.push({ path: f.path, text: dec.decode(f.bytes) });
  await index.upsertMany(req.kb, pages);
  const removed = await index.prune(req.kb, new Set(pages.map((p) => p.path)));
  return json(200, { ok: true, kb: req.kb, mode: "all", upserted: pages.length, removed });
}

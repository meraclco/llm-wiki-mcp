// Bot bearer tokens. The KV stores only the SHA-256 of a token: key `bot:<hex>`.
import { sha256Hex } from "../core/storage.js";
import type { KvLike } from "./env.js";

export const BOT_PREFIX = "kbt_";

export interface BotRecord {
  name: string;
  scopes: "*";
  created: string;
}

export const botKey = async (token: string) => `bot:${await sha256Hex(token)}`;

export function bearer(request: Request): string | null {
  const h = request.headers.get("Authorization") ?? "";
  const m = h.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

export async function lookupBot(kv: KvLike, token: string): Promise<BotRecord | null> {
  if (!token.startsWith(BOT_PREFIX)) return null;
  const raw = await kv.get(await botKey(token));
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as BotRecord;
    return r && typeof r.name === "string" ? r : null;
  } catch {
    return null;
  }
}

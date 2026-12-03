import type { D1Like } from "../index/d1.js";

export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { metadata?: unknown }): Promise<void>;
}

export interface Env {
  DB: D1Like;
  /** One KV namespace: OAuth state (workers-oauth-provider) and bot token hashes (`bot:<sha256>`). */
  OAUTH_KV: KvLike;
  /** JSON config: { kbs: [...], vaults: [...] }. A string or an object. */
  KB_CONFIG: string | object;
  /** Comma-separated GitHub logins that may sign in with OAuth. */
  ALLOWED_GITHUB_LOGINS?: string;
  /** Minutes east of UTC for header and log dates. Default 0. */
  TZ_OFFSET_MINUTES?: string;
  // Secrets
  GITHUB_TOKEN: string;
  REINDEX_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  COOKIE_ENCRYPTION_KEY?: string;
  /** Injected by OAuthProvider for its default handler. */
  OAUTH_PROVIDER?: unknown;
}

export const oauthConfigured = (env: Env) => Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.COOKIE_ENCRYPTION_KEY);

// Cloudflare Worker entry.
// Routes: GET /health, POST /reindex, /mcp (bot token or OAuth), OAuth endpoints, well-known metadata.
import { parseConfig } from "../core/config.js";
import { VERSION } from "../core/mcp.js";
import { oauthConfigured, type Env } from "./env.js";
import { handleMcp } from "./mcp.js";
import { handleReindex } from "./reindex.js";
import { bearer, BOT_PREFIX, lookupBot } from "./tokens.js";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const challenge = (origin: string) => ({ "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` });

type Provider = { fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> };
let provider: { origin: string; p: Provider } | null = null;

/** Build OAuthProvider lazily, only when the GitHub OAuth secrets exist. */
async function oauthProvider(origin: string): Promise<Provider> {
  if (provider?.origin === origin) return provider.p;
  const { OAuthProvider } = await import("@cloudflare/workers-oauth-provider");
  const { githubAuthHandler } = await import("./github-auth.js");
  const p = new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: { login?: string } }) {
        return handleMcp(request, env, `oauth/${ctx.props?.login ?? "user"}`);
      },
    } as never,
    defaultHandler: githubAuthHandler as never,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
  }) as unknown as Provider;
  provider = { origin, p };
  return p;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;

    if (url.pathname === "/health") {
      let kbs: string[] = [];
      try {
        kbs = parseConfig(env.KB_CONFIG).kbs.map((k) => k.id);
      } catch {
        return json(500, { ok: false, version: VERSION, error: "KB_CONFIG is not valid." });
      }
      return json(200, { ok: true, version: VERSION, kbs });
    }

    if (url.pathname === "/reindex") return handleReindex(request, env);

    const token = bearer(request);
    if (url.pathname === "/mcp" && token?.startsWith(BOT_PREFIX)) {
      const bot = await lookupBot(env.OAUTH_KV, token);
      if (!bot) return json(401, { error: "invalid_token", error_description: "Unknown or revoked token." }, challenge(origin));
      return handleMcp(request, env, `bot/${bot.name}`);
    }

    // Some clients (ChatGPT) read the metadata at the root path and treat a 404 there as a dead server.
    if (oauthConfigured(env) && url.pathname === "/.well-known/oauth-protected-resource") {
      return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"] });
    }
    if (oauthConfigured(env)) return (await oauthProvider(origin)).fetch(request, env, ctx);

    // Bearer tokens only: OAuth secrets are absent.
    if (url.pathname === "/mcp") return json(401, { error: "invalid_token", error_description: "This server accepts bot tokens only. Send Authorization: Bearer kbt_…" }, challenge(origin));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json(200, { resource: `${origin}/mcp`, bearer_methods_supported: ["header"], authorization_servers: [] });
    }
    return json(404, { error: "Not found." });
  },
};

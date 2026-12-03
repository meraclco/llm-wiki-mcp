// The /authorize page and the GitHub sign-in callback, for OAuthProvider's default handler.
// Flow: consent page → GitHub → /callback → check ALLOWED_GITHUB_LOGINS → token for the MCP client.
import { AuthorizationError, authorizationErrorRedirect, CimdFetchError, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env.js";

const escape = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function s256(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

export function allowedLogins(env: Env): Set<string> {
  return new Set((env.ALLOWED_GITHUB_LOGINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

function page(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain ? `Published by <strong>${escape(details.clientDomain)}</strong>.` : "This app registered itself. Its name is not verified.";
  return `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize ${name}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{font-size:1rem;padding:.5rem 1rem;margin-right:.5rem}</style>
<h1>Allow ${name} to use your knowledge bases?</h1>
<p>${origin} Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? "<p><strong>This sends access to an app on your computer.</strong> Continue only if you started the sign-in from it.</p>" : ""}
<p>You sign in with GitHub next. Only allowed GitHub accounts get access.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button>
</form>`;
}

const text = (status: number, msg: string) => new Response(escape(msg), { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export const githubAuthHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const oauth = env.OAUTH_PROVIDER as OAuthHelpers;
    const remember = { secret: env.COOKIE_ENCRYPTION_KEY!, subject: undefined };
    try {
      if (url.pathname === "/authorize" && req.method === "GET") {
        const request = await oauth.parseAuthRequest(req);
        if (await oauth.isConsentRemembered(req, request, remember)) return toGitHub(env, url, oauth, request, new Headers());
        const details = await oauth.describeConsent(request);
        const consent = await oauth.beginConsent(request);
        consent.headers.set("Content-Type", "text/html; charset=utf-8");
        return new Response(page(details, consent.handle), { headers: consent.headers });
      }
      if (url.pathname === "/authorize" && req.method === "POST") {
        const form = await req.formData();
        const handle = String(form.get("handle"));
        if (form.get("decision") !== "approve") {
          const denied = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(req, handle, { remember });
        return toGitHub(env, url, oauth, approved.request, approved.headers);
      }
      if (url.pathname === "/callback") {
        const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(req);
        const code = url.searchParams.get("code");
        if (url.searchParams.get("error") || !code) {
          headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
          return new Response(null, { status: 302, headers });
        }
        const login = await githubLogin(env, url, code, data.verifier);
        if (!login || !allowedLogins(env).has(login.toLowerCase())) {
          headers.set("Location", authorizationErrorRedirect(original, "access_denied", "This GitHub account is not allowed."));
          return new Response(null, { status: 302, headers });
        }
        const { redirectTo } = await oauth.completeAuthorization({
          request: original,
          userId: encodeURIComponent(login),
          metadata: { login },
          scope: original.scope,
          props: { login },
        });
        headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers });
      }
      return text(404, "Not found.");
    } catch (e) {
      if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
      if (e instanceof AuthorizationError) return text(400, e.description ?? "The sign-in request is not valid. Start again from your app.");
      if (e instanceof CimdFetchError) return text(400, "This app could not be verified.");
      throw e;
    }
  },
};

async function toGitHub(env: Env, url: URL, oauth: OAuthHelpers, request: Parameters<OAuthHelpers["beginUpstream"]>[0], headers: Headers): Promise<Response> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const up = await oauth.beginUpstream(request, { data: { verifier }, headers });
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
  gh.searchParams.set("redirect_uri", `${url.origin}/callback`);
  gh.searchParams.set("scope", "read:user");
  gh.searchParams.set("state", up.state);
  gh.searchParams.set("code_challenge", await s256(verifier));
  gh.searchParams.set("code_challenge_method", "S256");
  up.headers.set("Location", gh.toString());
  return new Response(null, { status: 302, headers: up.headers });
}

async function githubLogin(env: Env, url: URL, code: string, verifier: string): Promise<string | null> {
  const tok = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "llm-wiki-mcp" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: `${url.origin}/callback`, code_verifier: verifier }),
  });
  const tj = (await tok.json()) as { access_token?: string };
  if (!tj.access_token) return null;
  const user = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${tj.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "llm-wiki-mcp" },
  });
  if (!user.ok) return null;
  return ((await user.json()) as { login?: string }).login ?? null;
}

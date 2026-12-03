// Stateless MCP over streamable HTTP: one server and one transport per request. No Durable Objects.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { parseConfig, type Config } from "../core/config.js";
import { createMcpServer } from "../core/mcp.js";
import { KbService } from "../core/service.js";
import { Skills } from "../core/skills.js";
import type { Storage } from "../core/storage.js";
import { D1Index } from "../index/d1.js";
import { GitHubStorage } from "../storage/github.js";
import type { Env } from "./env.js";

interface Built {
  key: string;
  config: Config;
  storages: Map<string, GitHubStorage>;
  skills: Skills;
}

let cache: Built | null = null;

/** Config, storages and the skills digest cache live as long as the isolate. */
export function built(env: Env, fetchImpl?: typeof fetch): Built {
  const raw = typeof env.KB_CONFIG === "string" ? env.KB_CONFIG : JSON.stringify(env.KB_CONFIG);
  const key = raw + "\0" + env.GITHUB_TOKEN;
  if (cache && cache.key === key && !fetchImpl) return cache;
  const config = parseConfig(raw);
  const storages = new Map<string, GitHubStorage>();
  for (const k of config.kbs) {
    if (!k.repo) throw new Error(`KB ${k.id} needs "repo" in KB_CONFIG.`);
    storages.set(k.id, new GitHubStorage({ repo: k.repo, branch: k.branch ?? "main", token: env.GITHUB_TOKEN, fetch: fetchImpl }));
  }
  const b: Built = { key, config, storages, skills: new Skills(storages as Map<string, Storage>) };
  if (!fetchImpl) cache = b;
  return b;
}

export async function handleMcp(request: Request, env: Env, client: string, fetchImpl?: typeof fetch): Promise<Response> {
  const b = built(env, fetchImpl);
  const service = new KbService({
    config: b.config,
    storages: b.storages as Map<string, Storage>,
    index: new D1Index(env.DB),
    skills: b.skills,
    client,
    tzOffsetMinutes: Number(env.TZ_OFFSET_MINUTES ?? 0) || 0,
  });
  await logMethods(request, client);
  const server = createMcpServer(service, b.skills);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

/** Logs each JSON-RPC method (and tool name) per request, so `wrangler tail` shows what a client asks for. No arguments are logged. */
async function logMethods(request: Request, client: string): Promise<void> {
  if (request.method !== "POST") return;
  try {
    const body = (await request.clone().json()) as unknown;
    const msgs = (Array.isArray(body) ? body : [body]) as { method?: string; params?: { name?: string; clientInfo?: { name?: string; version?: string } } }[];
    const calls = msgs.map((m) => (m.method === "tools/call" ? `tools/call:${m.params?.name}` : m.method === "initialize" ? `initialize:${m.params?.clientInfo?.name}/${m.params?.clientInfo?.version}` : (m.method ?? "response")));
    console.log(JSON.stringify({ mcp: calls, client }));
  } catch {
    // A body that is not JSON goes to the transport, which answers the error.
  }
}

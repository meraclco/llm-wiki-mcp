#!/usr/bin/env node
// Local stdio server: node dist/stdio.js --config <file>
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildLocal, loadConfig } from "./local/build.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const file = arg("--config") ?? process.env.LLM_WIKI_CONFIG;
if (!file) {
  console.error("Usage: llm-wiki-mcp --config <file>  (or set LLM_WIKI_CONFIG)");
  process.exit(2);
}

const { server } = buildLocal(loadConfig(file), process.env.LLM_WIKI_CLIENT ?? "local");
await server.connect(new StdioServerTransport());

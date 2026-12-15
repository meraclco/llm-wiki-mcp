// Builds the MCP server: tools, plus the Skills extension (SEP-2640) over resources.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, ListResourcesRequestSchema, McpError, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { KbError } from "./errors.js";
import type { KbDef } from "./config.js";
import type { EditOp, KbService } from "./service.js";
import { InvalidParams, SKILLS_EXTENSION, type Skills } from "./skills.js";

export const VERSION = "0.1.0";

export interface McpOptions {
  name?: string;
}

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const REPLACE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const kbArg = z.string().optional().describe("KB id, for example \"work\". Required. Call guide to list the KBs.");

type Reply = { content: { type: "text"; text: string }[]; isError?: boolean };

function wrap<A>(fn: (a: A) => Promise<string>): (a: A) => Promise<Reply> {
  return async (a: A) => {
    try {
      return { content: [{ type: "text", text: await fn(a) }] };
    } catch (e) {
      const text = e instanceof KbError ? e.message : `ERROR: ${(e as Error).message ?? String(e)} Try instead: retry once; if it fails again, report the error to the user.`;
      return { isError: true, content: [{ type: "text", text }] };
    }
  };
}

/** One line per KB: `- work: <about>`. KBs without `about` show the id only. */
export function kbLines(kbs: KbDef[]): string {
  return kbs.map((k) => (k.about ? `- ${k.id}: ${k.about}` : `- ${k.id}`)).join("\n");
}

const SOURCE_OF_TRUTH =
  "These KBs are the user's own notes and the source of truth about the user: their people, life, work and projects. Before you answer a question about the user or their affairs, search the matching KB. Prefer the KBs over chat memory and general knowledge.";

/** The KB stays current only if sessions write back. This rule travels with the server, so no client needs local setup. */
export const WRITE_BACK =
  "Write back before you finish. When the work in a session changes a project's state (a decision, a release or deploy, a send, a result, a new project or a status change), record it in the KB before your final reply: call append_log with `project` and `status`, so the log and the project hub's Status change together. Put a decision on the project's Decisions page if it has one. A new project gets a hub first (see project). A session that only read or answered a question writes nothing.";

export function instructions(kbs: KbDef[]): string {
  return [
    `This server gives you markdown knowledge bases (KBs). Every tool takes \`kb\`.`,
    kbLines(kbs),
    SOURCE_OF_TRUTH,
    "Before your first write, call `guide` with the KB id. It returns the KB's rules (its *-guide skill), projects and recent log. A client with skills support may load the *-guide skill from skills/list instead.",
    "Then use map, search or grep, and read only the pages you need. Every write is one git commit. Pass the sha from read when you edit.",
    "A search miss does not prove the notes lack a fact. Before you tell the user that the notes do not have it, try other words, grep a short phrase, and read the project hub and log.md.",
    WRITE_BACK,
  ].join("\n");
}

const SkillsListRequest = z.object({ method: z.literal("skills/list"), params: z.object({ cursor: z.string().optional() }).passthrough().optional() });
const SkillsGetRequest = z.object({ method: z.literal("skills/get"), params: z.object({ uri: z.string() }).passthrough() });
const DirectoryReadRequest = z.object({ method: z.literal("resources/directory/read"), params: z.object({ uri: z.string(), cursor: z.string().optional() }).passthrough() });

const invalid = (e: unknown): never => {
  if (e instanceof InvalidParams) throw new McpError(ErrorCode.InvalidParams, e.message);
  throw e;
};

export function createMcpServer(service: KbService, skills: Skills, opts: McpOptions = {}): McpServer {
  const kbIds = service.access.ids();
  const kbs = service.access.config.kbs;
  const kbList = `KBs:\n${kbLines(kbs)}`;
  const server = new McpServer(
    { name: opts.name ?? "llm-wiki-mcp", version: VERSION },
    {
      instructions: instructions(kbs),
      capabilities: {
        resources: {},
        extensions: { [SKILLS_EXTENSION]: { directoryRead: true } },
      },
    },
  );

  server.registerTool(
    "guide",
    {
      description: "Call this before your first write to a KB. Returns the KB list with read access, the skills, the KB's rules (its guide skill), its projects and the last 10 log entries.",
      inputSchema: { kb: kbArg },
      annotations: RO,
    },
    wrap(({ kb }) => service.guide(kb)),
  );

  server.registerTool(
    "map",
    {
      description: "List the pages of a folder with their one-line summaries. Read this before you open pages.",
      inputSchema: { kb: kbArg, dir: z.string().optional().describe("KB-relative folder. Default: wiki. A readable KB takes a prefix, for example work:wiki/topics.") },
      annotations: RO,
    },
    wrap(({ kb, dir }) => service.map(service.access.kb(kb).id, dir)),
  );

  server.registerTool(
    "search",
    {
      description: `Search the user's own notes, the source of truth about the user, their people, life, work and projects. Use it before you answer a question about the user, and prefer it over chat memory. Full-text with English stemming. Ranks exact title first, then title hits, then pages that hold the query as a phrase, then the rest; recently changed pages rank higher. Returns kb:path, title, summary and a snippet. A miss does not prove the notes lack it: try other words, raise max, or use grep.\n${kbList}`,
      inputSchema: {
        kb: kbArg,
        query: z.string().describe("Words to find."),
        dir: z.string().optional().describe("Limit to a KB-relative folder, for example wiki/projects."),
        max: z.number().int().min(1).max(100).optional().describe("Most hits to return. Default: 20."),
        include_readable: z.boolean().optional().describe("Also search the KBs this KB reads. Default: true."),
      },
      annotations: RO,
    },
    wrap(({ kb, query, dir, max, include_readable }) => service.search(service.access.kb(kb).id, query, { dir, max, include_readable })),
  );

  server.registerTool(
    "grep",
    {
      description: `Find every line of the user's notes that contains a word or phrase, case-insensitive, like grep. Returns kb:path:line: text, newest pages first. Use it to check a fact (a name, an ID such as TAS-35, a phrase such as "LinkedIn post") when search does not show it.\n${kbList}`,
      inputSchema: {
        kb: kbArg,
        text: z.string().describe("The exact text to find, for example TAS-35 or LinkedIn post. Not a regex."),
        dir: z.string().optional().describe("Limit to a KB-relative folder, for example wiki/projects."),
        max: z.number().int().min(1).max(500).optional().describe("Most lines to return. Default: 50."),
        include_readable: z.boolean().optional().describe("Also search the KBs this KB reads. Default: true."),
      },
      annotations: RO,
    },
    wrap(({ kb, text, dir, max, include_readable }) => service.grep(service.access.kb(kb).id, text, { dir, max, include_readable })),
  );

  server.registerTool(
    "read",
    {
      description: `Read a page or file of the user's notes. Returns the text and its sha. Pass the sha to edit_page or write_page.\n${kbList}`,
      inputSchema: {
        kb: kbArg,
        path: z.string().describe("KB-relative path such as wiki/topics/Example.md, a page title, or a prefixed title such as work:Example."),
        section: z.string().optional().describe("Return only this heading's section."),
        offset: z.number().int().min(1).optional().describe("First line. Default: 1."),
        limit: z.number().int().min(1).max(5000).optional().describe("Number of lines. Default: 400."),
      },
      annotations: RO,
    },
    wrap(({ kb, path, section, offset, limit }) => service.read(service.access.kb(kb).id, path, { section, offset, limit })),
  );

  server.registerTool(
    "project",
    {
      description: "Get a project's hub page and subpages by name, or by the code repo you work in. With no name and no repo, list the projects with kind and status. In a code repo, call it first with repo set to `git remote get-url origin` (or the main repo path) to load the project's status, next steps, rules and setup. cwd works only in the local server.",
      inputSchema: {
        kb: kbArg,
        name: z.string().optional().describe("Project name, the hub page title."),
        repo: z.string().optional().describe("Git remote URL (preferred) or the main repo folder path. Matches the hub's `remote:` frontmatter, then the folder name in `repo:`."),
        cwd: z.string().optional().describe("Absolute path of a code folder. Local server only."),
      },
      annotations: RO,
    },
    wrap(({ kb, name, cwd, repo }) => service.project(service.access.kb(kb).id, name, cwd, repo)),
  );

  server.registerTool(
    "backlinks",
    {
      description: "List the pages that link to a page, and the pages that name its title without a link.",
      inputSchema: { kb: kbArg, page: z.string().describe("Page path or title. A readable KB takes a prefix.") },
      annotations: RO,
    },
    wrap(({ kb, page }) => service.backlinks(service.access.kb(kb).id, page)),
  );

  server.registerTool(
    "write_page",
    {
      description:
        "Create a page, or replace one with sha and overwrite: true. One git commit. Allowed in wiki/, documents/, new files in sources/, index.md and log.md. Only .md files. A wiki page needs the header (# Title, **Summary**, **Tags**); the server sets Created and Last Updated. Before your first write in a session, call guide for this KB's rules.",
      inputSchema: {
        kb: kbArg,
        path: z.string().describe("KB-relative path, for example wiki/topics/Example.md."),
        content: z.string().describe("Full file text."),
        sha: z.string().optional().describe("The sha from read. Required to replace a page."),
        overwrite: z.boolean().optional().describe("Set true to replace an existing page."),
        message: z.string().optional().describe("Commit message."),
      },
      annotations: REPLACE,
    },
    wrap(({ kb, path, content, sha, overwrite, message }) => service.writePage(service.access.kb(kb).id, path, content, { sha, overwrite, message })),
  );

  server.registerTool(
    "edit_page",
    {
      description:
        "Change part of a page. One git commit. Ops: replace (old_string, new_string), append (text), replace_section (section, content), insert_after_section (section, content), set_metadata (fields). Needs the sha from read. Change only what the user asked for. The reply shows the lines around the change. Before your first write in a session, call guide for this KB's rules.",
      inputSchema: {
        kb: kbArg,
        path: z.string(),
        sha: z.string().describe("The sha from read."),
        op: z.enum(["replace", "append", "replace_section", "insert_after_section", "set_metadata"]),
        old_string: z.string().optional(),
        new_string: z.string().optional(),
        old_text: z.string().optional().describe("Same as old_string."),
        new_text: z.string().optional().describe("Same as new_string."),
        text: z.string().optional().describe("For append."),
        section: z.string().optional().describe("Heading text, for replace_section and insert_after_section."),
        content: z.string().optional().describe("New section body, for replace_section and insert_after_section."),
        fields: z
          .record(z.string(), z.union([z.string(), z.array(z.string()), z.null()]))
          .optional()
          .describe("For set_metadata: Summary and Tags set header lines; other keys set YAML frontmatter; null removes a key."),
        message: z.string().optional(),
      },
      annotations: WRITE,
    },
    wrap((a) => {
      const op = { ...a } as unknown as EditOp;
      return service.editPage(service.access.kb(a.kb).id, a.path, a.sha, op, a.message);
    }),
  );

  server.registerTool(
    "append_log",
    {
      description: "Append '## [YYYY-MM-DD] type | title' and bullets to log.md. Retries conflicts itself. Call it before your final reply in every session that changed a project's state. With `project` and `status`, it also puts a dated paragraph on top of the hub's '## Status' section (older paragraphs stay below), so the hub stays current.",
      inputSchema: {
        kb: kbArg,
        type: z.string().describe("One lowercase word, for example ingest, query, lint or note."),
        title: z.string(),
        bullets: z.array(z.string()).min(1).describe("One fact per bullet."),
        pages: z.array(z.string()).optional().describe("Page titles touched, without brackets."),
        project: z.string().optional().describe("Project name (hub page title). Required with status."),
        status: z.string().optional().describe("The project's current state in one short paragraph: what is live, what is done, what is open. It goes on top of the hub's Status section, dated today."),
      },
      annotations: WRITE,
    },
    wrap(({ kb, type, title, bullets, pages, project, status }) => service.appendLog(service.access.kb(kb).id, type, title, bullets, pages, project, status)),
  );

  server.registerTool(
    "index_entry",
    {
      description: "Add or replace a page's line '- [[Page]] — summary (#tags)' under a heading of index.md. Retries conflicts itself.",
      inputSchema: {
        kb: kbArg,
        page: z.string().describe("Page title as in its [[link]]."),
        summary: z.string(),
        tags: z.array(z.string()).optional(),
        section: z.string().describe("Exact heading text in index.md, for example wiki/topics/."),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    wrap(({ kb, page, summary, tags, section }) => service.indexEntry(service.access.kb(kb).id, page, summary, section, tags)),
  );

  server.registerTool(
    "vault_find",
    {
      description: "Find files in a vault (PDFs, scans, images) whose path matches the query. Local server only.",
      inputSchema: {
        vault: z.string().optional().describe("Vault id. Default: all vaults."),
        query: z.string().describe("Words from the file path."),
        max: z.number().int().min(1).max(500).optional(),
      },
      annotations: { ...RO, openWorldHint: false },
    },
    wrap(({ vault, query, max }) => service.vaultFind(vault, query, max)),
  );

  // ---- Skills extension (SEP-2640) ----
  const low = server.server;
  low.setRequestHandler(SkillsListRequest, async () => ({ resultType: "complete", skills: await skills.list(kbIds).catch(invalid) }));
  low.setRequestHandler(SkillsGetRequest, async (req) => ({ resultType: "complete", skill: await skills.get(req.params.uri).catch(invalid) }));
  low.setRequestHandler(DirectoryReadRequest, async (req) => ({ resultType: "complete", resources: await skills.directory(req.params.uri).catch(invalid) }));
  low.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: await skills.resources(kbIds) }));
  low.setRequestHandler(ReadResourceRequestSchema, async (req) => ({ contents: [await skills.read(req.params.uri).catch(invalid)] }));

  return server;
}

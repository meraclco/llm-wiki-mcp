#!/usr/bin/env node
// Claude Code SessionStart hook. In a code repo linked to a project hub (frontmatter `repo:`) in one of your KBs,
// it adds the hub's status, next steps, rules, open questions and subpage list to the session context.
//
// Config: the local config file of the stdio server (LLM_WIKI_CONFIG, or ~/.config/llm-wiki-mcp/config.json).
// Each KB needs `path` (a local clone). Optional per config: "hook": { "pull": true, "codeRoots": ["~/Projects"] }.
// Register in ~/.claude/settings.json:
//   "SessionStart": [{ "hooks": [{ "type": "command", "command": "node /path/to/llm-wiki-mcp/hooks/claude-session-start.mjs", "timeout": 10 }] }]
// No dependencies: plain Node 18+.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const home = os.homedir();
const expand = (p) => (p.startsWith("~/") ? path.join(home, p.slice(2)) : p);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const out = (ctx) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ctx } }));
  process.exit(0);
};
const git = (args, timeout = 3000) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout }).trim();

function loadConfig() {
  const file = expand(process.env.LLM_WIKI_CONFIG || "~/.config/llm-wiki-mcp/config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  const kbs = (cfg.kbs || []).filter((k) => k.path).map((k) => ({ ...k, path: real(expand(k.path)) }));
  return { kbs, hook: cfg.hook || {} };
}

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  const fm = {};
  if (m) for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*?)\s*(#.*)?$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
  }
  return fm;
}

/** Project hubs: wiki/projects/<P>.md or wiki/projects/<P>/<P>.md. */
function hubs(kb) {
  const base = path.join(kb.path, "wiki", "projects");
  const res = [];
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return res; }
  for (const e of entries) {
    const file = e.isDirectory() ? path.join(base, e.name, `${e.name}.md`) : e.name.endsWith(".md") ? path.join(base, e.name) : null;
    if (!file || !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    res.push({ kb, file, folder: e.isDirectory(), name: path.basename(file, ".md"), text, ...frontmatter(text) });
  }
  return res;
}

function mainRepoOf(cwd) {
  try {
    const common = git(["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return path.basename(common) === ".git" ? path.dirname(common) : null;
  } catch { return null; }
}

let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch {}
const cwd = input.cwd || process.cwd();

try {
  const { kbs, hook } = loadConfig();
  const here = real(cwd);
  if (kbs.some((k) => here === k.path || here.startsWith(k.path + path.sep))) process.exit(0);

  // Pull the clones so the hub is current: the remote server commits to GitHub.
  if (hook.pull !== false) for (const k of kbs) { try { git(["-C", k.path, "pull", "--ff-only", "-q"], 4000); } catch {} }

  const main = mainRepoOf(cwd);
  const cands = [here, ...(main ? [real(main)] : [])];
  let best = null;
  for (const k of kbs) for (const h of hubs(k)) {
    for (const repo of String(h.repo || "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const r = real(expand(repo));
      for (const c of cands) if ((c === r || c.startsWith(r + path.sep)) && (!best || r.length > best.len)) best = { ...h, len: r.length };
    }
  }

  if (!best) {
    const roots = (hook.codeRoots || ["~/Projects"]).map((r) => real(expand(r)));
    const inCode = roots.some((r) => here.startsWith(r + path.sep)) && (main || fs.existsSync(path.join(here, ".git")));
    if (inCode) out(`No project hub in your KBs links to ${main || here} (frontmatter repo:). Project knowledge goes to the KB through the KB MCP server. If this repo is an ongoing project, offer to run the project-kb skill in onboard mode.`);
    process.exit(0);
  }

  // A git worktree has no .claude/settings.local.json (it is git-ignored). Point its memory at the main repo's folder.
  let memNote = "";
  try {
    const top = git(["-C", cwd, "rev-parse", "--show-toplevel"]);
    const local = path.join(top, ".claude", "settings.local.json");
    if (main && real(main) !== real(top) && fs.existsSync(path.join(main, ".claude", "memory"))) {
      let cur = {};
      try { cur = JSON.parse(fs.readFileSync(local, "utf8")); } catch {}
      if (!cur.autoMemoryDirectory) {
        fs.mkdirSync(path.dirname(local), { recursive: true });
        fs.writeFileSync(local, JSON.stringify({ ...cur, autoMemoryDirectory: path.join(main, ".claude", "memory") }, null, 2) + "\n");
        memNote = `\n\nThis worktree had no memory setting. The hook wrote ${local}, so memory goes to ${path.join(main, ".claude", "memory")} from the next session on.`;
      }
    }
  } catch {}

  const rel = path.relative(best.kb.path, best.file).split(path.sep).join("/");
  const section = (name) => {
    const m = best.text.match(new RegExp(`^##+ ${name}[^\\n]*\\n([\\s\\S]*?)(?=^##+ |(?![\\s\\S]))`, "mi"));
    return m ? m[1].trim().slice(0, 1500) : "";
  };
  const summary = (best.text.match(/^\*\*Summary\*\*:\s*(.+)$/m) || [])[1] || "";
  const parts = [
    `This repo belongs to the project "${best.name}" (${best.kind || "?"}, ${best.status || "?"}) in KB "${best.kb.id}". Hub page: ${rel}.`,
    `Summary: ${summary}`,
  ];
  for (const s of ["Status", "Next steps", "Rules", "Open questions"]) { const b = section(s); if (b) parts.push(`${s}:\n${b}`); }
  if (best.folder) {
    const dir = path.dirname(best.file);
    const subs = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".md") && path.join(dir, f) !== best.file);
    if (subs.length) parts.push(`Subpages (read them with the KB server's read tool, kb: "${best.kb.id}"):\n` + subs.sort().map((f) => `- ${path.dirname(rel)}/${f}`).join("\n"));
  }
  parts.push(`Rules: knowledge about this project (decisions, research, GTM, pricing, plans, lead analysis) lives in KB "${best.kb.id}", not in this repo. Read and write it through the KB MCP server (project, read, search, edit_page, write_page, append_log) with kb: "${best.kb.id}". Follow the project-kb skill.`);
  out(parts.join("\n\n").slice(0, 9000) + memNote);
} catch (e) {
  process.stderr.write(`llm-wiki-mcp session-start hook: ${e.message}\n`);
  process.exit(0);
}

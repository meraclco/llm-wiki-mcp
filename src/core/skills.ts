// Skills over MCP (SEP-2640). Each KB's skills/<name>/ folder is one skill.
// URIs: skill://<kb>/<name>/<file>. The KB id is the organizational prefix,
// so the final skill-path segment is the skill name, as the SEP requires.
import { parse as parseYaml } from "yaml";
import { splitFrontmatter } from "./header.js";
import { sha256Hex, type Storage } from "./storage.js";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

export interface SkillResourceRef {
  uri: string;
  digest: string;
  size: number;
}

export interface SkillEntry {
  uri: string;
  frontmatter: Record<string, unknown>;
  resources: SkillResourceRef[];
}

export interface ResourceInfo {
  uri: string;
  name: string;
  mimeType: string;
  description?: string;
  size?: number;
}

export type ResourceContent = { uri: string; mimeType: string; text: string } | { uri: string; mimeType: string; blob: string };

export class InvalidParams extends Error {
  readonly code = -32602;
}

const MIME: Record<string, string> = {
  md: "text/markdown",
  txt: "text/plain",
  py: "text/x-python",
  sh: "text/x-shellscript",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/plain",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  html: "text/html",
  csv: "text/csv",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

export const mimeOf = (path: string) => MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function parseSkillUri(uri: string): { kb: string; rest: string[] } {
  const m = uri.match(/^skill:\/\/([^/]+)((?:\/[^/]+)*)$/);
  if (!m) throw new InvalidParams(`Not a skill URI: ${uri}`);
  const rest = m[2].split("/").filter(Boolean);
  if (rest.some((p) => p === ".." || p === "." || p.startsWith("."))) throw new InvalidParams(`Bad skill URI: ${uri}`);
  return { kb: m[1], rest };
}

export class Skills {
  private digestCache = new Map<string, string>();

  constructor(private readonly storages: Map<string, Storage>) {}

  private storage(kb: string): Storage {
    const s = this.storages.get(kb);
    if (!s) throw new InvalidParams(`No KB "${kb}" serves skills.`);
    return s;
  }

  private async digest(storage: Storage, path: string, blobSha: string): Promise<string> {
    const hit = this.digestCache.get(blobSha);
    if (hit) return hit;
    const r = await storage.read(path);
    if (!r) throw new InvalidParams(`Missing file: ${path}`);
    const d = "sha256:" + (await sha256Hex(r.bytes));
    this.digestCache.set(r.sha, d);
    return d;
  }

  /** Files of each skill folder in one KB, grouped by skill name. */
  private async folders(kb: string): Promise<Map<string, { path: string; sha: string; size: number }[]>> {
    const files = await this.storage(kb).list("skills");
    const out = new Map<string, { path: string; sha: string; size: number }[]>();
    for (const f of files) {
      const parts = f.path.split("/");
      if (parts.length < 3 || parts.some((p) => p.startsWith("."))) continue;
      const name = parts[1];
      if (!out.has(name)) out.set(name, []);
      out.get(name)!.push(f);
    }
    for (const [name, list] of out) if (!list.some((f) => f.path === `skills/${name}/SKILL.md`)) out.delete(name);
    return out;
  }

  private async entry(kb: string, name: string, files: { path: string; sha: string; size: number }[]): Promise<SkillEntry | null> {
    const storage = this.storage(kb);
    const main = await storage.read(`skills/${name}/SKILL.md`);
    if (!main) return null;
    const fm = parseFrontmatter(main.text);
    // The SEP requires the final URI segment to equal the frontmatter name.
    if (!fm || fm.name !== name || !NAME_RE.test(name) || typeof fm.description !== "string") return null;
    this.digestCache.set(main.sha, "sha256:" + (await sha256Hex(main.bytes)));
    const resources: SkillResourceRef[] = [];
    for (const f of files.sort((a, b) => a.path.localeCompare(b.path))) {
      resources.push({
        uri: `skill://${kb}/${f.path.slice("skills/".length)}`,
        digest: await this.digest(storage, f.path, f.sha),
        size: f.size,
      });
    }
    return { uri: `skill://${kb}/${name}/SKILL.md`, frontmatter: fm, resources };
  }

  async list(kbs: string[]): Promise<SkillEntry[]> {
    const out: SkillEntry[] = [];
    for (const kb of kbs) {
      for (const [name, files] of await this.folders(kb)) {
        const e = await this.entry(kb, name, files);
        if (e) out.push(e);
      }
    }
    return out;
  }

  async get(uri: string): Promise<SkillEntry> {
    const { kb, rest } = parseSkillUri(uri);
    if (rest.length !== 2 || rest[1] !== "SKILL.md") throw new InvalidParams(`Not the URI of a SKILL.md: ${uri}`);
    const files = (await this.folders(kb)).get(rest[0]);
    const e = files ? await this.entry(kb, rest[0], files) : null;
    if (!e) throw new InvalidParams(`No skill at ${uri}`);
    return e;
  }

  /** Short skill list for one KB: name and description. */
  async summaries(kb: string): Promise<{ name: string; description: string; uri: string }[]> {
    return (await this.list([kb])).map((e) => ({ name: String(e.frontmatter.name), description: String(e.frontmatter.description), uri: e.uri }));
  }

  async resources(kbs: string[]): Promise<ResourceInfo[]> {
    const out: ResourceInfo[] = [];
    for (const e of await this.list(kbs)) {
      for (const r of e.resources) {
        const isMain = r.uri === e.uri;
        out.push({
          uri: r.uri,
          name: isMain ? String(e.frontmatter.name) : r.uri.slice(r.uri.lastIndexOf("/") + 1),
          mimeType: mimeOf(r.uri),
          ...(isMain ? { description: String(e.frontmatter.description) } : {}),
          size: r.size,
        });
      }
    }
    return out;
  }

  async read(uri: string): Promise<ResourceContent> {
    const { kb, rest } = parseSkillUri(uri);
    if (rest.length < 2) throw new InvalidParams(`Not a skill file: ${uri}`);
    const r = await this.storage(kb).read(`skills/${rest.join("/")}`);
    if (!r) throw new InvalidParams(`Resource not found: ${uri}`);
    const mimeType = mimeOf(uri);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(r.bytes);
      if (!mimeType.startsWith("image/") && mimeType !== "application/pdf") return { uri, mimeType, text };
    } catch {
      // not UTF-8: send as blob
    }
    return { uri, mimeType, blob: base64(r.bytes) };
  }

  /** resources/directory/read: direct children of skill://<kb> or a folder inside a skill. */
  async directory(uri: string): Promise<ResourceInfo[]> {
    const { kb, rest } = parseSkillUri(uri);
    const files = await this.storage(kb).list("skills");
    const base = ["skills", ...rest].join("/") + "/";
    const children = new Map<string, ResourceInfo>();
    for (const f of files) {
      if (!f.path.startsWith(base)) continue;
      const tail = f.path.slice(base.length).split("/");
      if (tail.some((p) => p.startsWith("."))) continue;
      const childUri = `skill://${kb}/${[...rest, tail[0]].join("/")}`;
      if (tail.length === 1) children.set(childUri, { uri: childUri, name: tail[0], mimeType: mimeOf(tail[0]), size: f.size });
      else if (!children.has(childUri)) children.set(childUri, { uri: childUri, name: tail[0], mimeType: "inode/directory" });
    }
    if (!children.size) throw new InvalidParams(`Not a directory: ${uri}`);
    return [...children.values()].sort((a, b) => a.uri.localeCompare(b.uri));
  }
}

function parseFrontmatter(text: string): Record<string, unknown> | null {
  const { fm } = splitFrontmatter(text);
  if (fm === null) return null;
  try {
    const v = parseYaml(fm);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

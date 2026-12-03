// GitHubStorage: a KB in a GitHub repo, through the contents API.
// Writes send the blob sha, so GitHub refuses a stale write (409/422): REVISION_CONFLICT.
import { conflict, KbError } from "../core/errors.js";
import { normalizePath } from "../core/paths.js";
import type { FileEntry, ReadResult, Storage, WriteOptions, WriteResult } from "../core/storage.js";

export interface GitHubStorageOptions {
  repo: string;
  branch: string;
  token: string;
  fetch?: typeof fetch;
  apiBase?: string;
  userAgent?: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export class GitHubStorage implements Storage {
  private readonly f: typeof fetch;
  private readonly api: string;

  constructor(private readonly o: GitHubStorageOptions) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) throw new Error(`repo must be owner/name: ${o.repo}`);
    this.f = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.api = (o.apiBase ?? "https://api.github.com").replace(/\/$/, "");
  }

  private async call(method: string, url: string, body?: unknown, accept = "application/vnd.github+json"): Promise<Response> {
    const res = await this.f(url.startsWith("http") ? url : `${this.api}${url}`, {
      method,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.o.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": this.o.userAgent ?? "llm-wiki-mcp",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after")))) {
      const reset = res.headers.get("retry-after") ?? res.headers.get("x-ratelimit-reset");
      throw new KbError("RATE_LIMITED", "GitHub rate-limited the server.", `wait${reset ? ` (GitHub says: ${reset})` : " a minute"} and call the tool again.`);
    }
    return res;
  }

  private async fail(res: Response, what: string): Promise<never> {
    const text = await res.text().catch(() => "");
    throw new Error(`GitHub ${res.status} on ${what}: ${text.slice(0, 300)}`);
  }

  async read(rel: string): Promise<ReadResult | null> {
    const path = normalizePath(rel);
    const res = await this.call("GET", `/repos/${this.o.repo}/contents/${encPath(path)}?ref=${encodeURIComponent(this.o.branch)}`);
    if (res.status === 404) return null;
    if (!res.ok) await this.fail(res, `read ${path}`);
    const j = (await res.json()) as { type?: string; sha: string; content?: string; encoding?: string } | unknown[];
    if (Array.isArray(j) || j.type !== "file") return null;
    let bytes: Uint8Array;
    if (j.encoding === "base64" && j.content !== undefined && j.content !== "") bytes = b64decode(j.content);
    else {
      // Files over 1 MB come without content. Fetch the blob.
      const b = await this.call("GET", `/repos/${this.o.repo}/git/blobs/${j.sha}`);
      if (!b.ok) await this.fail(b, `blob ${path}`);
      const bj = (await b.json()) as { content: string; encoding: string };
      bytes = bj.encoding === "base64" ? b64decode(bj.content) : enc.encode(bj.content);
    }
    return { text: dec.decode(bytes), sha: j.sha, bytes };
  }

  async write(rel: string, content: string, opts: WriteOptions): Promise<WriteResult> {
    const path = normalizePath(rel);
    const res = await this.call("PUT", `/repos/${this.o.repo}/contents/${encPath(path)}`, {
      message: opts.message,
      content: b64encode(enc.encode(content)),
      branch: this.o.branch,
      ...(opts.expectedSha ? { sha: opts.expectedSha } : {}),
    });
    // 409: sha does not match. 422: sha missing for an existing file, or a stale sha.
    if (res.status === 409 || res.status === 422) throw conflict(path);
    if (!res.ok) await this.fail(res, `write ${path}`);
    const j = (await res.json()) as { content: { sha: string }; commit: { sha: string } };
    return { sha: j.content.sha, commit: j.commit.sha };
  }

  async list(dir: string): Promise<FileEntry[]> {
    const d = normalizePath(dir, { allowRoot: true });
    const res = await this.call("GET", `/repos/${this.o.repo}/git/trees/${encodeURIComponent(this.o.branch)}?recursive=1`);
    if (res.status === 404) return [];
    if (!res.ok) await this.fail(res, "tree");
    const j = (await res.json()) as { tree: { path: string; type: string; sha: string; size?: number }[]; truncated?: boolean };
    const prefix = d ? d + "/" : "";
    return j.tree
      .filter((t) => t.type === "blob" && t.path.startsWith(prefix) && !t.path.split("/").some((p) => p.startsWith(".")))
      .map((t) => ({ path: t.path, sha: t.sha, size: t.size ?? 0 }));
  }

  /** The whole branch as one tarball: one subrequest for a full reindex. */
  async *tarball(): AsyncGenerator<{ path: string; bytes: Uint8Array }> {
    const res = await this.call("GET", `/repos/${this.o.repo}/tarball/${encodeURIComponent(this.o.branch)}`);
    if (!res.ok || !res.body) await this.fail(res, "tarball");
    const stream = res.body!.pipeThrough(new DecompressionStream("gzip"));
    yield* readTar(stream);
  }
}

/** Minimal tar reader (ustar + pax path headers). Strips the top folder GitHub adds. */
export async function* readTar(stream: ReadableStream<Uint8Array>): AsyncGenerator<{ path: string; bytes: Uint8Array }> {
  const reader = stream.getReader();
  let buf = new Uint8Array(0);
  let done = false;
  const need = async (n: number) => {
    while (buf.length < n && !done) {
      const r = await reader.read();
      if (r.done) done = true;
      else {
        const nb = new Uint8Array(buf.length + r.value.length);
        nb.set(buf);
        nb.set(r.value, buf.length);
        buf = nb;
      }
    }
    return buf.length >= n;
  };
  const take = (n: number) => {
    const out = buf.slice(0, n);
    buf = buf.slice(n);
    return out;
  };
  const str = (b: Uint8Array) => dec.decode(b).replace(/\0.*$/s, "");
  let paxPath: string | null = null;
  while (await need(512)) {
    const h = take(512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(str(h.subarray(124, 136)).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const padded = Math.ceil(size / 512) * 512;
    if (!(await need(padded))) break;
    const data = take(padded).subarray(0, size);
    if (type === "x") {
      const m = dec.decode(data).match(/\d+ path=([^\n]*)\n/);
      paxPath = m ? m[1] : null;
      continue;
    }
    if (type === "g") continue;
    const name = str(h.subarray(0, 100));
    const prefix = str(h.subarray(345, 500));
    const full = paxPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    if (type !== "0" && type !== "\0") continue;
    const rel = full.split("/").slice(1).join("/");
    if (rel) yield { path: rel, bytes: data };
  }
  reader.releaseLock();
}

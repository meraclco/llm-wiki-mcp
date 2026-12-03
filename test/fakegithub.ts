// An in-memory GitHub contents API for tests. Mimics sha compare-and-swap (409/422).
import { gitBlobSha } from "../src/core/storage.js";

const enc = new TextEncoder();

export interface FakeRepo {
  files: Map<string, { bytes: Uint8Array; sha: string }>;
  commits: { message: string; path: string }[];
}

export interface FakeGitHub {
  repos: Map<string, FakeRepo>;
  fetch: typeof fetch;
  calls: { method: string; url: string }[];
  /** Run once before the next PUT, to simulate a concurrent writer. */
  beforePut?: (repo: FakeRepo, path: string) => Promise<void> | void;
  /** Answer the next request with this status. */
  failNext?: { status: number; headers?: Record<string, string> };
}

async function tarGz(files: Map<string, { bytes: Uint8Array }>): Promise<Uint8Array> {
  const blocks: Uint8Array[] = [];
  const header = (name: string, size: number, type = "0") => {
    const h = new Uint8Array(512);
    const put = (off: number, s: string) => h.set(enc.encode(s), off);
    put(0, name);
    put(100, "0000644\0");
    put(108, "0000000\0");
    put(116, "0000000\0");
    put(124, size.toString(8).padStart(11, "0") + "\0");
    put(136, "00000000000\0");
    put(148, "        ");
    put(156, type);
    put(257, "ustar\0");
    put(263, "00");
    const sum = h.reduce((a, b) => a + b, 0);
    put(148, sum.toString(8).padStart(6, "0") + "\0 ");
    return h;
  };
  const pad = (n: number) => new Uint8Array((512 - (n % 512)) % 512);
  // A pax global header, as GitHub sends one with the commit id.
  const g = enc.encode("52 comment=0123456789abcdef0123456789abcdef01234567\n");
  blocks.push(header("pax_global_header", g.length, "g"), g, pad(g.length));
  for (const [p, f] of files) {
    const name = `owner-repo-abc123/${p}`;
    if (name.length > 99) {
      const rec = ` path=${name}\n`;
      let len = rec.length + String(rec.length).length;
      if (String(len).length !== String(rec.length).length) len = rec.length + String(len).length;
      const pax = enc.encode(`${len}${rec}`);
      blocks.push(header("PaxHeader", pax.length, "x"), pax, pad(pax.length));
      blocks.push(header(name.slice(0, 99), f.bytes.length), f.bytes, pad(f.bytes.length));
    } else blocks.push(header(name, f.bytes.length), f.bytes, pad(f.bytes.length));
  }
  blocks.push(new Uint8Array(1024));
  const raw = new Blob(blocks as BlobPart[]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(raw).arrayBuffer());
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export async function fakeGitHub(seed: Record<string, Record<string, string>>): Promise<FakeGitHub> {
  const repos = new Map<string, FakeRepo>();
  for (const [name, files] of Object.entries(seed)) {
    const m = new Map<string, { bytes: Uint8Array; sha: string }>();
    for (const [p, t] of Object.entries(files)) m.set(p, { bytes: enc.encode(t), sha: await gitBlobSha(t) });
    repos.set(name, { files: m, commits: [] });
  }
  const gh: FakeGitHub = { repos, calls: [], fetch: undefined as never };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  gh.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    gh.calls.push({ method, url: url.pathname + url.search });
    if (gh.failNext) {
      const f = gh.failNext;
      gh.failNext = undefined;
      return new Response("{}", { status: f.status, headers: f.headers });
    }
    const m = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/(contents|git\/trees|git\/blobs|tarball)\/?(.*)$/);
    if (!m) return json(404, { message: "Not Found" });
    const repo = repos.get(m[1]);
    if (!repo) return json(404, { message: "Not Found" });
    const rest = decodeURIComponent(m[3]);
    if (m[2] === "tarball") return new Response((await tarGz(repo.files)) as Uint8Array<ArrayBuffer>, { status: 200 });
    if (m[2] === "git/trees") {
      return json(200, { tree: [...repo.files].map(([p, f]) => ({ path: p, type: "blob", sha: f.sha, size: f.bytes.length })), truncated: false });
    }
    if (m[2] === "git/blobs") {
      const f = [...repo.files.values()].find((x) => x.sha === rest);
      return f ? json(200, { content: b64(f.bytes), encoding: "base64" }) : json(404, {});
    }
    // contents
    const cur = repo.files.get(rest);
    if (method === "GET") {
      if (!cur) {
        const isDir = [...repo.files.keys()].some((k) => k.startsWith(rest + "/"));
        return isDir ? json(200, []) : json(404, { message: "Not Found" });
      }
      return json(200, { type: "file", path: rest, sha: cur.sha, encoding: "base64", content: b64(cur.bytes) });
    }
    if (method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { message: string; content: string; sha?: string; branch: string };
      if (gh.beforePut) {
        const fn = gh.beforePut;
        gh.beforePut = undefined;
        await fn(repo, rest);
      }
      const now = repo.files.get(rest);
      if (now && !body.sha) return json(422, { message: "Invalid request.\n\n\"sha\" wasn't supplied." });
      if (now && body.sha !== now.sha) return json(409, { message: `${rest} does not match ${body.sha}` });
      if (!now && body.sha) return json(409, { message: "sha does not match" });
      const bytes = new Uint8Array(Buffer.from(body.content, "base64"));
      const sha = await gitBlobSha(bytes);
      repo.files.set(rest, { bytes, sha });
      repo.commits.push({ message: body.message, path: rest });
      return json(now ? 200 : 201, { content: { sha, path: rest }, commit: { sha: (repo.commits.length.toString(16) + "c".repeat(40)).slice(0, 40) } });
    }
    return json(405, {});
  }) as typeof fetch;
  return gh;
}

export const text = (repo: FakeRepo, p: string) => new TextDecoder().decode(repo.files.get(p)!.bytes);

export async function mutate(repo: FakeRepo, p: string, t: string) {
  repo.files.set(p, { bytes: enc.encode(t), sha: await gitBlobSha(t) });
}

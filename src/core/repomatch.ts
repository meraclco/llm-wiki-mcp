// Match a code repo to a project hub without access to the caller's disk.
// Order: the hub's `remote:` URL (exact, normalized), then the folder name of a `repo:` path.
import type { PageRow } from "./pageindex.js";

/** "git@github.com:Owner/Name.git", "https://github.com/owner/name" → "github.com/owner/name". */
export function normalizeRemote(url: string): string | null {
  const s = url.trim();
  const ssh = s.match(/^[\w.-]+@([\w.-]+):(.+)$/);
  const raw = ssh ? `${ssh[1]}/${ssh[2]}` : s.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "");
  if (!raw.includes("/") || !/^[\w.-]+\.[a-z]{2,}\//i.test(raw)) return null;
  return raw.replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
}

/** Last path segment of a folder path or remote URL, lowercased. */
export function repoName(s: string): string {
  return s.trim().replace(/\.git$/i, "").replace(/[\\/]+$/, "").split(/[\\/:]/).pop()!.toLowerCase();
}

const list = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export function matchRepo(repo: string, hubs: PageRow[]): PageRow[] {
  const remote = normalizeRemote(repo);
  if (remote) {
    const exact = hubs.filter((h) => list(h.meta.remote).some((r) => normalizeRemote(r) === remote));
    if (exact.length) return exact;
  }
  const name = repoName(repo);
  return hubs.filter((h) => [...list(h.meta.repo), ...list(h.meta.remote)].some((r) => repoName(r) === name));
}

import { KbError } from "./errors.js";

const WRITE_DIRS = ["wiki/", "documents/", "sources/"];
const WRITE_FILES = new Set(["index.md", "log.md"]);

/**
 * Normalize a KB-relative path. Refuses absolute paths, `..`, and hidden segments.
 * Symlinks are refused by the storage that can see them (FsStorage).
 */
export function normalizePath(input: string, { allowRoot = false } = {}): string {
  if (typeof input !== "string") throw new KbError("PATH_REFUSED", "The path is not a string.", "pass a KB-relative path such as wiki/topics/Example.md.");
  const s = input.trim();
  if (!s || s === "." || s === "./") {
    if (allowRoot) return "";
    throw new KbError("PATH_REFUSED", "The path is empty.", "pass a KB-relative path such as wiki/topics/Example.md.");
  }
  if (s.startsWith("/") || s.startsWith("~") || /^[A-Za-z]:[\\/]/.test(s) || s.includes("\\")) {
    throw new KbError("PATH_OUTSIDE_KB", `"${input}" is not a KB-relative path.`, "pass a path relative to the KB root, such as wiki/topics/Example.md.");
  }
  if (s.includes("\0")) throw new KbError("PATH_REFUSED", "The path contains a NUL byte.", "pass a plain KB-relative path.");
  const parts = s.split("/").filter((p) => p !== "" && p !== ".");
  for (const p of parts) {
    if (p === "..") throw new KbError("PATH_OUTSIDE_KB", `"${input}" leaves the KB.`, "pass a path inside the KB without '..'.");
    if (p.startsWith(".")) throw new KbError("PATH_REFUSED", `"${input}" has a hidden segment "${p}".`, "pass a path without segments that start with '.'.");
  }
  if (!parts.length) {
    if (allowRoot) return "";
    throw new KbError("PATH_REFUSED", "The path is empty.", "pass a KB-relative path such as wiki/topics/Example.md.");
  }
  return parts.join("/");
}

export const isMarkdown = (path: string) => path.toLowerCase().endsWith(".md");

/** Check that an agent may write `path`. `exists` tells whether the file is already there. */
export function assertWritable(path: string, exists: boolean): void {
  if (path === "skills" || path.startsWith("skills/")) {
    throw new KbError("SKILLS_READ_ONLY", `${path} is in skills/, which agents cannot write.`, "ask the KB owner to change the skill in a local clone.");
  }
  if (!isMarkdown(path)) {
    throw new KbError("BINARY_REFUSED", `${path} is not a .md file. A KB holds markdown only.`, "write a .md file, and keep PDFs, scans and images in a vault.");
  }
  if (WRITE_FILES.has(path)) return;
  if (!WRITE_DIRS.some((d) => path.startsWith(d))) {
    throw new KbError("PATH_REFUSED", `Writes to ${path} are not allowed.`, "write in wiki/, documents/, new files in sources/, index.md or log.md.");
  }
  if (path.startsWith("sources/") && exists) {
    throw new KbError("PATH_REFUSED", `${path} is a filed source, and filed sources are read-only.`, "file a new source with a new name, or write your synthesis in wiki/.");
  }
}

/** Split `work:wiki/x.md` or `work:Page Title` into kb and rest, when the prefix is a known KB id. */
export function splitPrefix(ref: string, isKb: (id: string) => boolean): { kb?: string; rest: string } {
  const m = ref.match(/^([a-z][a-z0-9-]{0,31}):(.+)$/);
  if (m && isKb(m[1])) return { kb: m[1], rest: m[2] };
  return { rest: ref };
}

export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const dirname = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const stem = (path: string) => basename(path).replace(/\.md$/i, "");

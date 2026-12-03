// FsStorage: a KB in a local git clone. Each write is one commit of only the touched file.
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { conflict, KbError } from "../core/errors.js";
import { normalizePath } from "../core/paths.js";
import { gitBlobSha, type FileEntry, type ReadResult, type Storage, type WriteOptions, type WriteResult } from "../core/storage.js";

const run = promisify(execFile);
const SKIP = new Set(["node_modules"]);

export interface FsStorageOptions {
  /** Commit author for writes. Default: the clone's git config. */
  author?: { name: string; email: string };
}

export class FsStorage implements Storage {
  private readonly root: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(root: string, private readonly opts: FsStorageOptions = {}) {
    this.root = path.resolve(root);
  }

  /** Resolve a KB path to an absolute path. Refuses symlinks on the way. */
  private async abs(rel: string, { mustExist = false } = {}): Promise<string> {
    const clean = normalizePath(rel, { allowRoot: true });
    const parts = clean ? clean.split("/") : [];
    let cur = this.root;
    for (const p of parts) {
      cur = path.join(cur, p);
      try {
        const st = await fs.lstat(cur);
        if (st.isSymbolicLink()) throw new KbError("PATH_REFUSED", `${rel} goes through a symlink.`, "use a path without symlinks.");
      } catch (e) {
        if (e instanceof KbError) throw e;
        if (mustExist) throw e;
        break;
      }
    }
    return path.join(this.root, ...parts);
  }

  async read(rel: string): Promise<ReadResult | null> {
    const file = await this.abs(rel);
    let bytes: Buffer;
    try {
      const st = await fs.stat(file);
      if (!st.isFile()) return null;
      bytes = await fs.readFile(file);
    } catch {
      return null;
    }
    const u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { text: bytes.toString("utf8"), sha: await gitBlobSha(u8), bytes: u8 };
  }

  async list(dir: string): Promise<FileEntry[]> {
    const start = await this.abs(dir);
    const out: FileEntry[] = [];
    const walk = async (d: string) => {
      let entries;
      try {
        entries = await fs.readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".") || SKIP.has(e.name) || e.isSymbolicLink()) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) {
          const b = await fs.readFile(p);
          out.push({ path: path.relative(this.root, p).split(path.sep).join("/"), sha: await gitBlobSha(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)), size: b.byteLength });
        }
      }
    };
    await walk(start);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private git(...args: string[]) {
    const pre = this.opts.author ? ["-c", `user.name=${this.opts.author.name}`, "-c", `user.email=${this.opts.author.email}`] : [];
    return run("git", ["-C", this.root, ...pre, ...args], { maxBuffer: 16 * 1024 * 1024 });
  }

  /** In-process queue plus a lock folder in .git, so two server processes do not commit at once. */
  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const lock = path.join(this.root, ".git", "llm-wiki-mcp.lock");
      for (let i = 0; ; i++) {
        try {
          await fs.mkdir(lock);
          break;
        } catch {
          if (i > 100) throw new Error("Another writer holds the KB lock for more than 10 s.");
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      try {
        return await fn();
      } finally {
        await fs.rmdir(lock).catch(() => {});
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  async write(rel: string, content: string, opts: WriteOptions): Promise<WriteResult> {
    const clean = normalizePath(rel);
    return this.locked(async () => {
      const file = await this.abs(clean);
      const cur = await this.read(clean);
      if ((cur?.sha ?? null) !== opts.expectedSha) throw conflict(clean);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await this.abs(clean); // re-check: the new folders must not be symlinks
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
      await fs.writeFile(tmp, content);
      await fs.rename(tmp, file);
      await this.git("add", "--", clean);
      const staged = (await this.git("diff", "--cached", "--name-only", "--", clean)).stdout.trim();
      if (staged) await this.git("commit", "-q", "-m", opts.message, "--only", "--", clean);
      const commit = (await this.git("rev-parse", "HEAD")).stdout.trim();
      return { sha: await gitBlobSha(content), commit };
    });
  }
}

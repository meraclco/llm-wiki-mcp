// Features that need the owner's machine: cwd → project, and vault file search.
import { execFile } from "node:child_process";
import { promises as fs, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { VaultDef } from "../core/config.js";
import { KbError } from "../core/errors.js";
import type { PageRow } from "../core/pageindex.js";
import type { LocalFeatures } from "../core/service.js";

const run = promisify(execFile);

export const expandHome = (p: string) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** A git worktree maps back to its main repo through the common git dir. */
async function mainRepoOf(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const common = stdout.trim();
    return path.basename(common) === ".git" ? path.dirname(common) : null;
  } catch {
    return null;
  }
}

export function localFeatures(vaults: VaultDef[]): LocalFeatures {
  return {
    async projectForCwd(cwd: string, projects: PageRow[]) {
      const cands = [real(cwd)];
      const main = await mainRepoOf(cwd);
      if (main) cands.push(real(main));
      let best: { p: PageRow; len: number } | null = null;
      for (const p of projects) {
        const repo = p.meta.repo;
        if (typeof repo !== "string" || !repo) continue;
        for (const r0 of repo.split(",").map((s) => s.trim()).filter(Boolean)) {
          const r = real(expandHome(r0));
          for (const c of cands) if ((c === r || c.startsWith(r + path.sep)) && (!best || r.length > best.len)) best = { p, len: r.length };
        }
      }
      return best?.p ?? null;
    },

    async vaultFind(vault: string | undefined, query: string, max: number) {
      const chosen = vault ? vaults.filter((v) => v.id === vault) : vaults;
      if (!chosen.length) {
        throw new KbError("NOT_FOUND", vault ? `There is no vault "${vault}".` : "No vaults are configured.", `use one of: ${vaults.map((v) => v.id).join(", ") || "(add vaults to the config)"}.`);
      }
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits: string[] = [];
      for (const v of chosen) {
        const root = path.resolve(expandHome(v.path));
        const walk = async (d: string): Promise<void> => {
          let entries;
          try {
            entries = await fs.readdir(d, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (hits.length >= max) return;
            if (e.name.startsWith(".")) continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) await walk(p);
            else if (e.isFile()) {
              const rel = path.relative(root, p).split(path.sep).join("/");
              if (words.every((w) => rel.toLowerCase().includes(w))) hits.push(`${v.id}:${rel}  (${p})`);
            }
          }
        };
        await walk(root);
      }
      return hits.length ? hits.join("\n") + (hits.length >= max ? `\n… stopped at ${max}. Narrow the query.` : "") : `No vault files match "${query}".`;
    },
  };
}

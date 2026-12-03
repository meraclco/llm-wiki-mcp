import { KbError } from "./errors.js";

export interface KbDef {
  /** Short id that tools take as `kb` and links use as a prefix: `[[work:Page]]`. */
  id: string;
  /** GitHub repo, `owner/name`. Used by the Worker. */
  repo?: string;
  branch?: string;
  /** KB ids that a session in this KB may also read and search. Access is one way. */
  reads: string[];
  /** Local clone. Used by the stdio server. */
  path?: string;
  /** What the KB holds, in one line. Clients see it in the server instructions and tool descriptions, so they know when to search it. */
  about?: string;
}

export interface VaultDef {
  id: string;
  kind: "local";
  path: string;
}

export interface Config {
  kbs: KbDef[];
  vaults: VaultDef[];
}

const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ABOUT_MAX = 300;

export function parseConfig(input: unknown): Config {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Config).kbs)) {
    throw new Error("Config must be an object with a `kbs` array.");
  }
  const r = raw as { kbs: Partial<KbDef>[]; vaults?: Partial<VaultDef>[] };
  const kbs: KbDef[] = r.kbs.map((k) => {
    if (!k.id || !ID_RE.test(k.id)) throw new Error(`KB id must match ${ID_RE}: ${String(k.id)}`);
    if (k.about !== undefined && (typeof k.about !== "string" || k.about.length > ABOUT_MAX)) {
      throw new Error(`KB ${k.id}: about must be a string of at most ${ABOUT_MAX} characters.`);
    }
    const about = k.about?.trim() || undefined;
    return { id: k.id, repo: k.repo, branch: k.branch || "main", reads: k.reads ?? [], path: k.path, ...(about ? { about } : {}) };
  });
  const ids = new Set(kbs.map((k) => k.id));
  if (ids.size !== kbs.length) throw new Error("KB ids must be unique.");
  for (const k of kbs) {
    for (const other of k.reads) {
      if (!ids.has(other)) throw new Error(`KB ${k.id} reads unknown KB ${other}.`);
      if (other === k.id) throw new Error(`KB ${k.id} lists itself in reads.`);
    }
  }
  const vaults: VaultDef[] = (r.vaults ?? []).map((v) => {
    if (!v.id || !ID_RE.test(v.id)) throw new Error(`Vault id must match ${ID_RE}: ${String(v.id)}`);
    if (v.kind !== "local" || !v.path) throw new Error(`Vault ${v.id} needs kind "local" and a path.`);
    return { id: v.id, kind: "local", path: v.path };
  });
  return { kbs, vaults };
}

/** Access rules between KBs. A session in KB `a` may read KB `b` when a === b or b is in a.reads. */
export class Access {
  constructor(readonly config: Config) {}

  ids(): string[] {
    return this.config.kbs.map((k) => k.id);
  }

  has(id: string): boolean {
    return this.config.kbs.some((k) => k.id === id);
  }

  kb(id: string | undefined): KbDef {
    if (!id) {
      throw new KbError("KB_REQUIRED", "This tool needs `kb`.", `call guide to list the KBs, then pass kb, for example kb: "${this.ids()[0] ?? "work"}".`);
    }
    const k = this.config.kbs.find((x) => x.id === id);
    if (!k) throw new KbError("KB_UNKNOWN", `There is no KB "${id}".`, `use one of: ${this.ids().join(", ")}.`);
    return k;
  }

  /** The KBs a session in `id` may read, itself first. */
  readable(id: string): string[] {
    return [id, ...this.kb(id).reads];
  }

  assertReadable(session: string, target: string): void {
    if (!this.has(target)) throw new KbError("KB_UNKNOWN", `There is no KB "${target}".`, `use one of: ${this.ids().join(", ")}.`);
    if (!this.readable(session).includes(target)) {
      throw new KbError("KB_NOT_READABLE", `A session in "${session}" cannot read "${target}".`, `use a KB that "${session}" reads: ${this.readable(session).join(", ")}.`);
    }
  }
}

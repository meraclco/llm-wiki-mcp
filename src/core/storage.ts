// Tool code talks to a KB only through this interface.

export interface FileEntry {
  path: string;
  /** Git blob sha. */
  sha: string;
  size: number;
}

export interface ReadResult {
  text: string;
  /** Git blob sha of the content. The compare-and-swap token for writes. */
  sha: string;
  /** Raw bytes, for digests over non-text files. */
  bytes: Uint8Array;
}

export interface WriteOptions {
  /** null: the file must not exist. A string: the file must have this sha. */
  expectedSha: string | null;
  message: string;
}

export interface WriteResult {
  sha: string;
  commit: string;
}

export interface Storage {
  /** Returns null when the file does not exist. */
  read(path: string): Promise<ReadResult | null>;
  /** Writes one file as one commit. Throws REVISION_CONFLICT when expectedSha does not match. */
  write(path: string, content: string, opts: WriteOptions): Promise<WriteResult>;
  /** All files under `dir` (recursive). `dir` "" means the whole KB. */
  list(dir: string): Promise<FileEntry[]>;
}

const enc = new TextEncoder();

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Git blob sha: sha1("blob <len>\0" + bytes). */
export async function gitBlobSha(content: string | Uint8Array): Promise<string> {
  const body = typeof content === "string" ? enc.encode(content) : content;
  const head = enc.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head, 0);
  all.set(body, head.length);
  return hex(await crypto.subtle.digest("SHA-1", all));
}

export async function sha256Hex(content: string | Uint8Array): Promise<string> {
  const body = typeof content === "string" ? enc.encode(content) : content;
  return hex(await crypto.subtle.digest("SHA-256", body as Uint8Array<ArrayBuffer>));
}

/** Commit message with the writer trailer. */
export function commitMessage(message: string, client: string): string {
  return `${message.trim()}\n\nClient: ${client}`;
}

// Every tool error starts with a code and ends with what to do next.

export type ErrorCode =
  | "NOT_FOUND"
  | "REVISION_CONFLICT"
  | "OVERWRITE_REFUSED"
  | "KB_REQUIRED"
  | "KB_UNKNOWN"
  | "KB_NOT_READABLE"
  | "PATH_OUTSIDE_KB"
  | "PATH_REFUSED"
  | "HEADER_MISSING"
  | "SKILLS_READ_ONLY"
  | "BINARY_REFUSED"
  | "RATE_LIMITED"
  | "VAULT_LOCAL_ONLY"
  | "BAD_INPUT"
  | "NOT_ALLOWED";

export class KbError extends Error {
  readonly code: ErrorCode;
  readonly next: string;

  constructor(code: ErrorCode, problem: string, next: string) {
    super(`${code}: ${problem} Try instead: ${next}`);
    this.code = code;
    this.next = next;
    this.name = "KbError";
  }
}

export const isKbError = (e: unknown): e is KbError => e instanceof KbError;

export const conflict = (path: string) =>
  new KbError("REVISION_CONFLICT", `${path} changed since you read it.`, "read the page, merge your change, and write again with the new sha.");

export const notFound = (what: string, next = "call map or search to find the right path.") =>
  new KbError("NOT_FOUND", `${what} does not exist.`, next);

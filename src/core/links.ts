import { KbError } from "./errors.js";
import type { Access } from "./config.js";
import { splitPrefix, stem } from "./paths.js";

export interface WikiLink {
  raw: string;
  /** The KB the link points to: the prefix, or undefined for the page's own KB. */
  kb?: string;
  /** Target without prefix, alias or heading. */
  target: string;
}

const LINK_RE = /\[\[([^\]\n]+?)\]\]/g;

export function extractLinks(text: string, isKb: (id: string) => boolean): WikiLink[] {
  const out: WikiLink[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const inner = m[1].split("|")[0].split("#")[0].trim();
    if (!inner) continue;
    const { kb, rest } = splitPrefix(inner, isKb);
    out.push({ raw: m[0], kb, target: rest.trim() });
  }
  return out;
}

/** Refuse a write that adds a prefixed link to a KB the page's KB may not read. */
export function assertLinksAllowed(kb: string, text: string, access: Access): void {
  const readable = access.readable(kb);
  for (const l of extractLinks(text, (id) => access.has(id))) {
    if (l.kb && !readable.includes(l.kb)) {
      throw new KbError("KB_NOT_READABLE", `The link ${l.raw} points to KB "${l.kb}", which "${kb}" cannot read.`, `remove the link, or link only to: ${readable.join(", ")}.`);
    }
  }
}

/** Does `link`, found in a page of `fromKb`, point to the page `path` in `toKb`? */
export function linkHits(link: WikiLink, fromKb: string, toKb: string, path: string, title: string): boolean {
  const linkKb = link.kb ?? fromKb;
  if (linkKb !== toKb) return false;
  const t = link.target.replace(/\.md$/i, "").toLowerCase();
  const p = path.replace(/\.md$/i, "").toLowerCase();
  const names = new Set([stem(path).toLowerCase(), title.toLowerCase(), p]);
  if (names.has(t)) return true;
  return p.endsWith("/" + t);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does the text name `title` outside of any [[link]]? */
export function mentions(text: string, title: string): boolean {
  if (title.length < 3) return false;
  const stripped = text.replace(LINK_RE, " ");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(title)}($|[^\\p{L}\\p{N}])`, "iu").test(stripped);
}

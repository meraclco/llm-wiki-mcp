import { parse as parseYaml } from "yaml";
import { KbError } from "./errors.js";

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export interface PageMeta {
  title: string;
  summary: string;
  tags: string[];
  frontmatter: Record<string, unknown>;
}

export function splitFrontmatter(text: string): { fm: string | null; body: string } {
  const m = text.match(FM_RE);
  if (!m) return { fm: null, body: text };
  return { fm: m[1], body: text.slice(m[0].length) };
}

export function frontmatter(text: string): Record<string, unknown> {
  const { fm } = splitFrontmatter(text);
  if (fm === null) return {};
  try {
    const v = parseYaml(fm);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function titleOf(text: string): string {
  const { body } = splitFrontmatter(text);
  const m = body.match(/^#\s+(.+?)\s*$/m);
  return m ? m[1] : "";
}

export function summaryOf(text: string): string {
  const m = text.match(/^\*\*Summary\*\*:\s*(.+)$/m);
  return m ? m[1].trim() : "";
}

export function tagsOf(text: string): string[] {
  const m = text.match(/^\*\*Tags\*\*:\s*(.+)$/m);
  return m ? (m[1].match(/#[\w-]+/g) ?? []) : [];
}

export function pageMeta(text: string): PageMeta {
  return { title: titleOf(text), summary: summaryOf(text), tags: tagsOf(text), frontmatter: frontmatter(text) };
}

/** ISO 8601 with offset, for example 2026-12-03T10:00:00+00:00. */
export function nowIso(d = new Date(), offsetMinutes = -d.getTimezoneOffset()): string {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const pad = (n: number) => String(n).padStart(2, "0");
  const local = new Date(d.getTime() + offsetMinutes * 60000).toISOString().slice(0, 19);
  return `${local}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const HEADER_NEXT = "start the page with '# Title', then '**Summary**:', '**Tags**:', '**Created**:' and '**Last Updated**:' lines, then '---'.";

/**
 * Check the header of a wiki page and stamp it. The server sets Last Updated,
 * and Created on a new page that has none.
 */
export function stampWikiPage(content: string, isNew: boolean, now = nowIso()): string {
  const { body } = splitFrontmatter(content);
  if (!/^#\s+\S/.test(body.replace(/^\s+/, ""))) throw new KbError("HEADER_MISSING", "A wiki page must start with '# Title' (after optional YAML frontmatter).", HEADER_NEXT);
  if (!/^\*\*Summary\*\*:\s*\S/m.test(content)) throw new KbError("HEADER_MISSING", "The page has no '**Summary**:' line.", HEADER_NEXT);
  if (!/^\*\*Tags\*\*:/m.test(content)) throw new KbError("HEADER_MISSING", "The page has no '**Tags**:' line.", HEADER_NEXT);
  let c = content;
  if (!/^\*\*Created\*\*:/m.test(c)) {
    if (!isNew) throw new KbError("HEADER_MISSING", "The page lost its '**Created**:' line.", "keep the existing '**Created**:' line.");
    c = c.replace(/^(\*\*Tags\*\*:.*)$/m, `$1\n**Created**: ${now}`);
  }
  if (/^\*\*Last Updated\*\*:/m.test(c)) c = c.replace(/^\*\*Last Updated\*\*:.*$/m, `**Last Updated**: ${now}`);
  else c = c.replace(/^(\*\*Created\*\*:.*)$/m, `$1\n**Last Updated**: ${now}`);
  return c;
}

export const isWikiPage = (path: string) => path.startsWith("wiki/") && path.toLowerCase().endsWith(".md");

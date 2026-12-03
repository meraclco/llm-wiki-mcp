import { KbError } from "./errors.js";

export interface SectionSpan {
  /** Line index of the heading. */
  start: number;
  /** Line index after the last line of the section. */
  end: number;
  level: number;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

export function headingsOf(lines: string[]): { line: number; level: number; text: string }[] {
  const out: { line: number; level: number; text: string }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    const m = l.match(HEADING_RE);
    if (m) out.push({ line: i, level: m[1].length, text: m[2] });
  });
  return out;
}

/** Find a section by heading text, with or without the leading hashes. */
export function findSection(lines: string[], heading: string): SectionSpan {
  const want = heading.replace(/^#+\s*/, "").trim().toLowerCase();
  const hs = headingsOf(lines);
  const i = hs.findIndex((h) => h.text.trim().toLowerCase() === want);
  if (i < 0) {
    const list = hs.map((h) => `${"#".repeat(h.level)} ${h.text}`).join("; ");
    throw new KbError("NOT_FOUND", `The heading "${heading}" does not exist.`, `use one of these headings: ${list || "(none)"}.`);
  }
  const h = hs[i];
  const next = hs.slice(i + 1).find((x) => x.level <= h.level);
  return { start: h.line, end: next ? next.line : lines.length, level: h.level };
}

/** Lines around a change, numbered from 1, for tool replies. */
export function context(lines: string[], from: number, to: number, pad = 5): string {
  const a = Math.max(0, from - pad);
  const b = Math.min(lines.length, to + pad);
  return lines
    .slice(a, b)
    .map((l, i) => `${String(a + i + 1).padStart(5)}  ${l}`)
    .join("\n");
}

/** Text helpers shared by parsers and evidence checks. */

const ABBREVIATIONS = /(?<!\b(?:U\.S|U\.K|e\.g|i\.e|Ph\.D|Dr|Mr|Ms|Mrs|Prof|vs|etc|No|Inc|Ltd|Co|Jr|Sr|St|approx|Dept|Univ|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|a\.m|p\.m|M\.S|B\.S|M\.A|B\.A)\.)/;

/** Split visible text into sentences/lines without breaking "U.S. Citizen", "Ph.D.", etc. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    const l = line.trim();
    if (!l) continue;
    const parts = l.split(new RegExp(`${ABBREVIATIONS.source}(?<=[.!?])\\s+(?=[A-Z0-9"“(])`));
    for (const p of parts) {
      const s = p.trim();
      if (s) out.push(s);
    }
  }
  return out;
}

/** Normalize for evidence comparison: case, whitespace, quotes, dashes, invisible chars. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[​-‍﻿­]/g, "")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const stripPunct = (s: string) => s.replace(/[^\p{L}\p{N}$€£%]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * True when the excerpt actually appears in the source text (or structured data).
 * Model-generated evidence strings are never trusted without this check.
 */
export function excerptAppearsIn(excerpt: string | null | undefined, source: string): boolean {
  if (!excerpt) return false;
  const e = normalizeForMatch(excerpt);
  if (e.length < 3) return false;
  const s = normalizeForMatch(source);
  if (s.includes(e)) return true;
  // Allow differences only in punctuation/markup (e.g. bullets, line breaks).
  return stripPunct(s).includes(stripPunct(e));
}

export function truncate(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : cut.length)}…`;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  single: 1, a: 1, an: 1,
};

export function parseCount(word: string | undefined): number | null {
  if (!word) return null;
  const w = word.toLowerCase();
  if (/^\d{1,2}$/.test(w)) return Number(w);
  return NUMBER_WORDS[w] ?? null;
}

export function slugify(s: string, max = 60): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "") || "job";
}

export function uniq<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

/** Strip HTML tags/entities from structured-data descriptions into readable text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|ul|ol|section)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

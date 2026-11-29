import { isFlagItem, lexAttrItems, parseAttrs, type Attrs } from './attrs';
import type { Heading } from './render';

/** Heading ids and sections: a heading up to the next heading of the same or a higher level. */

/** `## Title {#custom-id .class agent=skip}` — trailing attribute list on a heading. */
export const HEADING_ATTRS = /\s+\{([^{}]*)\}\s*$/; // NOSONAR(typescript:S5852): matched against one heading line

/** A heading's trailing attribute list: the HEADING_ATTRS match (`index` is where its spaces start) and what it says. */
export interface HeadingAttrList {
  match: RegExpExecArray;
  attrs: Attrs;
}

/**
 * The attribute list ending a heading's text: a trailing `{…}` that parses and has items, each `#id`, `.class` or
 * `key=value` (an empty `{}` or bare word `{ok}` is heading text). Undefined when the heading has none.
 */
export function headingAttrList(text: string): HeadingAttrList | undefined {
  const match = HEADING_ATTRS.exec(text);
  const attrs = match ? parseAttrs(match[1]) : null;
  if (!match || !attrs || !recognisableItems(match[1])) return undefined;
  return { match, attrs };
}

/** A list that has items, none of them a bare word. */
function recognisableItems(src: string): boolean {
  const items = lexAttrItems(src);
  return !!items?.length && !items.some(({ match }) => isFlagItem(match));
}

/** A heading's text without its trailing attribute list. */
export function withoutHeadingAttrs(text: string): string {
  const list = headingAttrList(text);
  return list ? text.slice(0, list.match.index) : text;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replaceAll(/<[^>]+>/g, '') // NOSONAR(typescript:S5852): one heading's text; another pattern would change slugs
    .replaceAll(/[^\p{L}\p{N}\s-]/gu, '')
    .replaceAll(/\s+/g, '-')
    .replaceAll(/-+/g, '-');
}

export interface Section { heading: Heading; start: number; end: number }

/** Every section, with zero-based inclusive line ranges; subsections are inside their parent's range. */
export function sectionsOf(headings: Heading[], lineCount: number): Section[] {
  return headings.map((h, i) => {
    const next = headings.slice(i + 1).find((n) => n.level <= h.level);
    return { heading: h, start: h.line, end: (next ? next.line : lineCount) - 1 };
  });
}

const normalizeQuery = (query: string) => query.trim().toLowerCase().replace(/^#+\s*/, '');

const sameId = (h: Heading, q: string) => h.slug === slugify(q) || h.slug === q;

/** Does a heading match a `--section` query: its id, or its text (case-insensitive, a part is enough)? */
export function matchesHeading(h: Heading, query: string): boolean {
  const q = normalizeQuery(query);
  return sameId(h, q) || h.text.toLowerCase().includes(q);
}

/** Does a heading match a query exactly, as spec v2's `:::include{section}` matches: its id, or its whole text in any case? */
export function matchesExactly(h: Heading, query: string): boolean {
  const q = normalizeQuery(query);
  return sameId(h, q) || h.text.trim().toLowerCase() === q;
}

/** The one section an `:::include{section}` names: the first whose id it is, else exact whole text match. */
export function findSection(sections: Section[], query: string): Section | undefined {
  const q = normalizeQuery(query);
  const hits = sections.filter((s) => matchesExactly(s.heading, q));
  return hits.find((s) => sameId(s.heading, q)) ?? hits[0];
}

import { Attrs, emptyAttrs, findAttrsEnd, parseAttrs } from './attrs';
import { CONTAINERS } from './spec';
import type { SpecVersion } from './specVersion';
import { closesFenceLine, codeFenceOpen } from './util';

/** A parsed container opening line: `:::name{attrs} Title text`. */
export interface ContainerInfo {
  name: string;
  attrs: Attrs;
  title: string;
  /** Set when `{...}` is present but malformed. */
  attrsError?: string;
}

/**
 * Whether the vocabulary defines a container name (spec §3.1). Any other name is an unknown container: it renders as
 * a box that keeps its title, and the validator warns (spec §3).
 */
export const isKnownContainer = (name: string): boolean => Object.hasOwn(CONTAINERS, name);

/** An unknown container's title, which it keeps when it degrades (spec §3); empty for known containers. */
export const unknownContainerTitle = (name: string, title: string): string => (isKnownContainer(name) ? '' : title);

export const CONTAINER_OPEN = /^( {0,3})(:{3,})[ \t]*([a-zA-Z][\w-]*)((?:[^\w-\r\n][^\r\n]*)?)$/;
export const CONTAINER_CLOSE = /^( {0,3})(:{3,})[ \t\r]*$/;

/**
 * Which open container a closing fence with `colons` colons closes (spec §3): its index in `open`, the colon counts of
 * the open containers, outermost first; -1 when none is open. The containers after that index close with it.
 * - Spec v1: the innermost; colon counts are cosmetic.
 * - Spec v2 (proposal 3): the innermost opened with exactly as many colons, so the ones opened inside it close with it
 *   (they have no closing fence of their own); when none has as many, the innermost, as in v1 (`container/colons`).
 */
export function closedBy(open: readonly number[], colons: number, spec: SpecVersion): number {
  const same = spec === 2 ? open.lastIndexOf(colons) : -1;
  return same >= 0 ? same : open.length - 1;
}

/**
 * For the line scanners that keep a stack of open containers: take off the ones a closing fence with `colons` colons
 * closes (see closedBy), innermost first. The last one is the container the fence closes; any before it close with
 * it, without a closing fence of their own (spec v2 only). Empty when nothing is open.
 */
export function closeContainers<T>(stack: T[], colons: number, spec: SpecVersion, colonsOf: (open: T) => number): T[] {
  const at = closedBy(stack.map(colonsOf), colons, spec);
  return at < 0 ? [] : stack.splice(at).reverse();
}

/** The colon count of a closing fence line (see CONTAINER_CLOSE), or 0 for any other line. */
export const closerColons = (line: string): number => CONTAINER_CLOSE.exec(line)?.[2].length ?? 0;

/** The colon count of a container's opening line (see CONTAINER_OPEN), or 0 for any other line. */
export const openerColons = (line: string): number => CONTAINER_OPEN.exec(line)?.[2].length ?? 0;

/**
 * How a line opens `$$` display math (spec §4.4), given its text after its indentation (and after the `>` and list
 * markers of the blocks it is in): `line` for `$$…$$` on one line, `block` for math that a later line closes (see
 * closesDisplayMath), null when it opens none.
 * - Spec v1: any line starting with `$$`.
 * - Spec v2 (proposal 2): a line that is only `$$`, or `$$…$$` on one line.
 */
export function displayMathOpener(text: string): 'line' | 'block' | null {
  if (!text.startsWith('$$')) return null;
  const rest = text.slice(2);
  if (rest.trimEnd().endsWith('$$') && rest.trim().length > 2) return 'line';
  return !rest.trim() ? 'block' : null;
}

export function columnIndent(line: string): number {
  let cols = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === ' ') cols++;
    else if (ch === '\t') cols += 4 - (cols % 4);
    else break;
  }
  return cols;
}

/** Whether a line closes multi-line `$$` display math (`$$` with optional spaces, within `maxIndent` columns). */
export function closesDisplayMath(text: string, maxIndent = Infinity): boolean {
  return /^[ \t]*\$\$[ \t\r]*$/.test(text) && columnIndent(text) <= maxIndent;
}

export function displayMath(lines: readonly string[], isCode?: (line: number) => boolean): (line: number) => boolean {
  const mathLines = new Set<number>();
  let fence: { char: string; len: number } | null = null;
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i]!;
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      i++;
      continue;
    }
    const canOpen = isCode ? !isCode(i) && /^[ \t]*\$\$/.test(raw) : /^ {0,3}\$\$/.test(raw);
    if (canOpen) {
      const opener = displayMathOpener(raw.trimStart());
      if (opener === 'line') {
        mathLines.add(i);
        i++;
        continue;
      }
      if (opener === 'block') {
        const maxIndent = columnIndent(raw) + 3;
        let close = -1;
        for (let l = i + 1; l < lines.length; l++) {
          if ((!isCode || !isCode(l)) && closesDisplayMath(lines[l]!, maxIndent)) { close = l; break; }
        }
        if (close >= 0) {
          for (let l = i; l <= close; l++) mathLines.add(l);
          i = close + 1;
          continue;
        }
      }
    }
    const open = codeFenceOpen(raw);
    if (open) fence = { char: open.char, len: open.len };
    i++;
  }
  return (line) => mathLines.has(line);
}

/** A container's opening line after its colons. */
export function parseContainerInfo(info: string): ContainerInfo | null {
  const m = /^\s*([a-zA-Z][\w-]*)(.*)$/.exec(info);
  if (!m) return null;
  const name = m[1].toLowerCase();
  let rest = m[2];
  let attrs = emptyAttrs();
  let attrsError: string | undefined;
  if (rest.startsWith('{')) {
    const end = findAttrsEnd(rest, 0);
    if (end === -1) {
      attrsError = 'Attribute list is missing its closing "}".';
    } else {
      const parsed = parseAttrs(rest.slice(1, end));
      if (parsed) attrs = parsed; else attrsError = 'Malformed attribute list.';
      rest = rest.slice(end + 1);
    }
  }
  const title = (attrs.values.title ?? rest.trim()) || '';
  return { name, attrs, title, attrsError };
}

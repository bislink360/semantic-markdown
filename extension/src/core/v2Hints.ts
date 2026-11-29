import { findAttrsEnd, lexAttrItems } from './attrs';
import { isKnownContainer, type ContainerInfo } from './containers';
import { LATEST_SPEC, readSpec } from './specVersion';
import type { Fix, Severity } from './validate';

/**
 * Attribute and version checks: duplicate attributes, conflicting container titles, removed `priority` on `:::agent`,
 * and front matter `smd:` version checks.
 */

type Push = (line: number, column: number, endColumn: number, severity: Severity, code: string, message: string, fix?: Fix) => void;

const ERROR: Severity = 'error';

/** The message of `priority` on `:::agent` (an `attrs/unknown` warning since 2.0). */
export const AGENT_PRIORITY_REMOVED = 'Unknown attribute "priority" on ":::agent". It was removed in Semantic Markdown 2.0, since no tool read it. Remove it.';

interface AttrItem {
  slot: string;
  label: string;
  flag: boolean;
  start: number;
  end: number;
}

function attrItems(src: string): AttrItem[] | null {
  return lexAttrItems(src)?.map(({ match, pos }) => itemOf(match, pos)) ?? null;
}

function itemOf(m: RegExpExecArray, start: number): AttrItem {
  const end = start + m[0].length;
  if (m[1] === '#') return { slot: '#', label: '#id', flag: false, start, end };
  if (m[1] === '.') return { slot: `.${m[2]}`, label: `.${m[2]}`, flag: false, start, end };
  const flag = m[4] === undefined && m[5] === undefined && m[6] === undefined;
  return { slot: m[3], label: m[3], flag, start, end };
}

const without = (src: string, kept: AttrItem[]) => kept.map((it) => src.slice(it.start, it.end).trim()).join(' ');
const quoted = (labels: string[]) => labels.map((l) => `"${l}"`).join(', ');

/**
 * A key, an id or a class given more than once in the attribute list between `open` (`{`) and `close` (`}`) on a line.
 */
export function checkDuplicateAttrs(line: number, raw: string, open: number, close: number, push: Push, text = raw): void {
  const src = text.slice(open + 1, close);
  const items = attrItems(src);
  if (!items) return;
  const last = new Map<string, AttrItem>();
  for (const it of items) last.set(it.slot, it);
  const repeated = items.filter((it) => last.get(it.slot) !== it);
  if (!repeated.length) return;
  const labels = [...new Set(repeated.map((it) => it.label))];
  const kept = [...last.values()];
  const written = raw.slice(open, close + 1) === text.slice(open, close + 1);
  push(line, open, close + 1, ERROR, 'attrs/duplicate',
    `${quoted(labels)} ${labels.length > 1 ? 'are' : 'is'} given more than once in this attribute list. The last one is used, but an attribute may be given only once. Remove the earlier ones.`,
    written ? { line, column: open + 1, endColumn: close, replacement: without(src, kept), title: 'Remove the earlier duplicates' } : undefined);
}

/** Inline attribute lists on a line: `[text]{…}`, `:name[…]{…}` and `:name{…}` (case-insensitive directive names). */
const SPAN_ATTRS = /\]\{[^{}\n]*\}/g;
const DIRECTIVE_ATTRS = /(?:^|[\s([{>*_~"'-]):[A-Za-z][A-Za-z0-9-]*(\{[^{}\n]*\})/g;

/** Duplicates in the inline attribute lists of a line; `text` has its inline code blanked out. */
export function checkInlineAttrLists(raw: string, text: string, line: number, push: Push): void {
  for (const m of text.matchAll(SPAN_ATTRS)) checkDuplicateAttrs(line, raw, m.index + 1, m.index + m[0].length - 1, push, text);
  for (const m of text.matchAll(DIRECTIVE_ATTRS)) {
    const close = m.index + m[0].length - 1;
    checkDuplicateAttrs(line, raw, close + 1 - m[1].length, close, push, text);
  }
}

/** The container a closing fence closes: its name, colon count and opening line. */
export interface OpenContainer { name: string; len: number; line: number }

/** The attribute list of a container's opening line, which starts at `nameEnd`. */
export function checkContainerHints(info: ContainerInfo, line: number, raw: string, nameEnd: number, push: Push): void {
  const close = raw[nameEnd] === '{' ? findAttrsEnd(raw, nameEnd) : -1;
  if (close < 0 || info.attrsError) return;
  checkDuplicateAttrs(line, raw, nameEnd, close, push, raw);
  if (!isKnownContainer(info.name)) return;
  if (info.attrs.values.title !== undefined) titleConflict(line, raw, close, info.attrs.values.title, push);
}

function titleConflict(line: number, raw: string, close: number, title: string, push: Push): void {
  const rest = raw.slice(close + 1);
  if (!rest.replaceAll(/<!--.*?-->/g, '').trim()) return;
  const text = rest.trim();
  const column = close + 1 + rest.indexOf(text);
  push(line, column, column + text.length, ERROR, 'container/title-conflict',
    `This title text is not shown: title="${title}" in the attributes wins. A container is titled either by title="…" or by text after its attributes, not both. Remove the text, or move it into title="…".`,
    rest.includes('<!--') ? undefined : { line, column: close + 1, endColumn: raw.length, replacement: '', title: 'Remove the title text that is not shown' });
}

export function removedAgentPriority(line: number, raw: string, open: number, push: Push): boolean {
  const close = raw[open] === '{' ? findAttrsEnd(raw, open) : -1;
  const src = close < 0 ? '' : raw.slice(open + 1, close);
  const items = attrItems(src);
  const at = items?.find((it) => it.slot === 'priority');
  if (close < 0 || !items || !at) return false;
  const column = open + 1 + at.start + (src.slice(at.start).length - src.slice(at.start).trimStart().length);
  const kept = items.filter((it) => it.slot !== 'priority');
  const fix: Fix = kept.length
    ? { line, column: open + 1, endColumn: close, replacement: without(src, kept), title: 'Remove "priority"' }
    : { line, column: open, endColumn: close + 1, replacement: '', title: 'Remove "priority"' };
  push(line, column, column + 'priority'.length, 'warning', 'attrs/unknown',
    AGENT_PRIORITY_REMOVED, fix);
  return true;
}

/** Check duplicate attributes in a heading's attribute list. */
export function checkHeadingHints(line: number, raw: string, _start: number, open: number, close: number, push: Push): void {
  checkDuplicateAttrs(line, raw, open, close, push, raw);
}

// Front matter: frontmatter/version

const DIGITS = /^\d+$/;
const VERSION_CODE = 'frontmatter/version';

function writtenValue(raw: string): { column: number; text: string } | undefined {
  const m = /^smd\s*:[ \t]*/.exec(raw);
  if (!m) return undefined;
  const rest = raw.slice(m[0].length);
  const comment = rest.search(/\s#/);
  const text = (comment < 0 ? rest : rest.slice(0, comment)).trimEnd();
  return text ? { column: m[0].length, text } : undefined;
}

function versionKind(value: unknown, written: string | undefined): string | undefined {
  if (typeof value === 'boolean') return 'a boolean';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'number') return numberKind(value, written);
  if (typeof value === 'string') return DIGITS.test(value) ? numberKind(Number(value), undefined) : 'a string that is not a whole number';
  return 'not a number';
}

function numberKind(n: number, written: string | undefined): string | undefined {
  if (Number.isNaN(n) || n < 1) return 'not a positive number';
  return Number.isInteger(n) && (written === undefined || DIGITS.test(written)) ? undefined : 'a decimal';
}

/**
 * Validate front matter `smd:` version (Spec v1 was removed; every document reads with spec v2 rules):
 * - `smd: 2` (or `"2"`): passes cleanly.
 * - `smd: 1`: warning with a quick fix to `smd: 2` (and pointer to `npx semantic-markdown@6 migrate --to 2`).
 * - `smd: 3+`: warning that this version is newer than this tool knows.
 * - Invalid value (`true`, `[2]`, `1.5`, `"v2"`, `0`): warning with a quick fix to `smd: 2`.
 */
export function checkSmdVersion(value: unknown, line: number, lines: string[], push: Push): void {
  const end = lines[line]?.length ?? 3;
  const reading = readSpec(value);
  if (reading.status === 'missing') return;
  const written = writtenValue(line > 0 ? lines[line] : '');
  if (reading.status === 'newer') {
    push(line, 0, end, 'warning', VERSION_CODE,
      `Semantic Markdown version ${reading.declared} is newer than this tool knows, so it reads the document with the version ${LATEST_SPEC} rules. Update Semantic Markdown, or write "smd: ${LATEST_SPEC}".`);
    return;
  }
  if (reading.status === 'legacy') {
    push(line, 0, end, 'warning', VERSION_CODE,
      `Spec v1 ("smd: ${reading.declared}") is no longer supported; this tool reads every document with the version ${LATEST_SPEC} rules. Update to "smd: ${LATEST_SPEC}" (or run "npx semantic-markdown@6 migrate --to 2" on older v1 documents).`,
      written && { line, column: written.column, endColumn: written.column + written.text.length, replacement: String(LATEST_SPEC), title: `Change to "smd: ${LATEST_SPEC}"` });
    return;
  }
  const kind = versionKind(value, written?.text);
  if (!kind) return;
  push(line, 0, end, 'warning', VERSION_CODE,
    `"smd: ${written?.text ?? String(value)}" is ${kind}, but the spec version is a whole number: this tool reads the document with the version ${LATEST_SPEC} rules. Write "smd: ${LATEST_SPEC}".`,
    written && { line, column: written.column, endColumn: written.column + written.text.length, replacement: String(LATEST_SPEC), title: `Change to "smd: ${LATEST_SPEC}"` });
}

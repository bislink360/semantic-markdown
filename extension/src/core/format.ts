import { escapeQuoted, findAttrsEnd, itemValue, lexAttrItems, parseAttrs, type Attrs } from './attrs';
import { codeSpans, maskCodeSpans } from './codeSpans';
import { closeContainers, closesDisplayMath, columnIndent, CONTAINER_CLOSE, CONTAINER_OPEN } from './containers';
import { parseFrontMatter } from './frontmatter';
import { HEADING_ATTRS, headingAttrList } from './sections';
import { CONTAINERS, INLINE_DIRECTIVES, STYLE_KEYS } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { closesFenceLine, codeFenceOpen, own } from './util';

/**
 * Canonical formatting for .smd documents. It only changes layout, never meaning:
 *
 * - container fences: `:::name` without a space; colons by nesting, so the innermost
 *   container uses `:::` and each enclosing one adds a colon (`::::tabs` around `:::tab`);
 *   closing fences match their opener
 * - attribute lists `{…}`: `#id`, `.classes`, then keys in the spec's order; values quoted
 *   only when they need it, duplicate keys collapsed to the value that wins
 * - pipe tables: aligned columns and delimiter rows
 * - blank lines: one around containers, code fences, math, headings and tables where they
 *   touch paragraph text; runs of blank lines collapsed; one final newline
 *
 * Code, math, raw HTML, front matter and indented lines are left untouched. If containers
 * are unbalanced, fence colons are left as written.
 */
export function formatSmd(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const fm = parseFrontMatter(text);
  const bodyStart = fm.present && !(fm.error && fm.bodyStartLine === 0) ? fm.bodyStartLine : 0;
  if (/\r?\n$/.test(text) && lines.length > bodyStart && lines[lines.length - 1] === '') lines.pop();

  const out: Line[] = lines.slice(0, bodyStart).map((t, i) => ({ text: t, kind: i === bodyStart - 1 ? 'fmEnd' : 'raw', indent: 0 }));
  // Values are written with the escapes of the document's spec version, and a spec v2 heading's `{word}` is its text.
  out.push(...formatBody(lines.slice(bodyStart), specVersion(fm.data)));
  return spaceBlocks(out).map((l) => l.text).join(eol) + (out.some((l) => l.kind !== 'blank') ? eol : '');
}

type Kind =
  | 'blank' | 'text' | 'raw' | 'heading' | 'fmEnd'
  | 'open' | 'close'
  | 'codeOpen' | 'code' | 'codeClose'
  | 'mathOpen' | 'math' | 'mathClose'
  | 'tableStart' | 'table' | 'tableEnd';

interface Line { text: string; kind: Kind; indent: number }

interface ContainerNode { open: number; close: number; colons: number; children: ContainerNode[] }

/** State shared by the block readers while the body is formatted. */
interface Body {
  lines: string[];
  /** The spec version the document is read with: display math, closing fences, heading braces and attribute escapes differ. */
  spec: SpecVersion;
  out: Line[];
  // Container tree, used to pick colon counts once every fence is known.
  roots: ContainerNode[];
  stack: ContainerNode[];
  balanced: boolean;
  opens: Map<number, { indent: string; name: string; rest: string }>;
  closes: Map<number, string>;
}

/**
 * Reads the block starting at line `i`. Returns the index of the last line it consumed, or
 * null when the line doesn't start that kind of block.
 */
type BlockReader = (b: Body, i: number) => number | null;

const indentOf = (s: string) => /^[ \t]*/.exec(s)![0].replace(/\t/g, '    ').length;
const push = (b: Body, text: string, kind: Kind) => b.out.push({ text, kind, indent: indentOf(text) });
const prevKind = (b: Body) => b.out[b.out.length - 1]?.kind;

function formatBody(lines: string[], spec: SpecVersion): Line[] {
  const b: Body = { lines, spec, out: [], roots: [], stack: [], balanced: true, opens: new Map(), closes: new Map() };
  for (let i = 0; i < lines.length; i++) {
    for (const read of BLOCK_READERS) {
      const last = read(b, i);
      if (last !== null) { i = last; break; }
    }
  }
  if (b.stack.length) b.balanced = false;
  applyFenceColons(b);
  return b.out;
}

/** Fenced code (the same rules as the validator): contents are never touched. */
const readCode: BlockReader = (b, i) => {
  const fenceOpen = codeFenceOpen(b.lines[i]);
  if (!fenceOpen) return null;
  push(b, b.lines[i].trimEnd(), 'codeOpen');
  let j = i + 1;
  for (; j < b.lines.length && !closesFenceLine(b.lines[j], fenceOpen.char, fenceOpen.len); j++) push(b, b.lines[j], 'code');
  if (j < b.lines.length) push(b, b.lines[j].trimEnd(), 'codeClose');
  return j;
};

/**
 * Display math `$$ … $$`, on one line or several. In spec v2 a line that starts with `$$` and has more text on it (not
 * `$$…$$`) is text, only a line that is just `$$` closes the math, and unclosed `$$` stays text as rendering reads it.
 */
const readMath: BlockReader = (b, i) => {
  const raw = b.lines[i];
  const openIndent = columnIndent(raw);
  if (openIndent >= 4) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('$$')) return null;
  const rest = trimmed.slice(2);
  if (rest.endsWith('$$') && rest.trim().length > 2) { push(b, raw, 'text'); return i; }
  if (b.spec === 2 && rest) return null;
  const maxCloseIndent = openIndent + 3;
  let closeAt = -1;
  for (let k = i + 1; k < b.lines.length; k++) {
    if (closesDisplayMath(b.lines[k], maxCloseIndent)) { closeAt = k; break; }
  }
  if (closeAt < 0) return null;
  push(b, raw, 'mathOpen');
  for (let j = i + 1; j < closeAt; j++) push(b, b.lines[j], 'math');
  push(b, b.lines[closeAt], 'mathClose');
  return closeAt;
};

const HTML_BLOCK_TAGS = /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)$/i;
const HTML_TYPE7_TAG = /^ {0,3}(?:<([A-Za-z][A-Za-z0-9-]*)(?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|<\/([A-Za-z][A-Za-z0-9-]*)\s*>)[ \t]*$/;

/** Raw HTML blocks (CommonMark §4.6 Types 1–7): kept verbatim until they end. Autolinks and inline HTML stay text. */
const readHtml: BlockReader = (b, i) => {
  const line = b.lines[i];
  if (!/^ {0,3}</.test(line)) return null;
  const type1 = /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i.exec(line);
  const type2 = !type1 && /^ {0,3}<!--/.test(line);
  const type3 = !type1 && !type2 && /^ {0,3}<\?/.test(line);
  const type4 = !type1 && !type2 && !type3 && /^ {0,3}<![A-Z]/.test(line);
  const type5 = !type1 && !type2 && !type3 && !type4 && /^ {0,3}<!\[CDATA\[/.test(line);
  const type6Match = !type1 && !type2 && !type3 && !type4 && !type5 ? /^ {0,3}<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/.exec(line) : null;
  const type6 = Boolean(type6Match && HTML_BLOCK_TAGS.test(type6Match[1]));
  const type7Match = !type1 && !type2 && !type3 && !type4 && !type5 && !type6 && prevKind(b) !== 'text' ? HTML_TYPE7_TAG.exec(line) : null;
  const type7Tag = (type7Match?.[1] ?? type7Match?.[2])?.toLowerCase();
  const type7 = Boolean(type7Tag && !['pre', 'script', 'style', 'textarea'].includes(type7Tag));
  if (!type1 && !type2 && !type3 && !type4 && !type5 && !type6 && !type7) return null;

  let ends: (s: string) => boolean;
  const inclusiveClose = Boolean(type1 || type2 || type3 || type4 || type5);
  if (type1) {
    const closeTag = new RegExp(`</${type1[1]}>`, 'i');
    ends = (s) => closeTag.test(s);
  } else if (type2) ends = (s) => s.includes('-->');
  else if (type3) ends = (s) => s.includes('?>');
  else if (type4) ends = (s) => s.includes('>');
  else if (type5) ends = (s) => s.includes(']]>');
  else ends = (s) => s.trim() === '';

  let j = i;
  for (; j < b.lines.length && !ends(b.lines[j]); j++) push(b, b.lines[j], 'raw');
  if (!inclusiveClose) return j - 1;
  if (j < b.lines.length) push(b, b.lines[j], 'raw');
  return j;
};

/** Container fences; the colon counts are fixed afterwards by applyFenceColons. */
const readContainerFence: BlockReader = (b, i) => {
  const raw = b.lines[i];
  const close = CONTAINER_CLOSE.exec(raw);
  if (close) {
    // Spec v2: containers closed with the one the fence closes have no fence of their own; their colons are kept.
    const closed = closeContainers(b.stack, close[2].length, b.spec, (n) => n.colons);
    const node = closed.at(-1);
    if (node && closed.length === 1) node.close = b.out.length; else b.balanced = false;
    b.closes.set(b.out.length, close[1]);
    push(b, `${close[1]}${close[2]}`, 'close');
    return i;
  }
  const open = CONTAINER_OPEN.exec(raw);
  if (!open) return null;
  const node: ContainerNode = { open: b.out.length, close: -1, colons: open[2].length, children: [] };
  (b.stack[b.stack.length - 1]?.children ?? b.roots).push(node);
  b.stack.push(node);
  b.opens.set(b.out.length, { indent: open[1], name: open[3], rest: open[4] });
  push(b, raw, 'open');
  return i;
};

/** Pipe tables, only where one can start, so a new blank line can't turn text into a table. */
const readTableBlock: BlockReader = (b, i) => {
  const table = prevKind(b) === 'text' ? null : readTable(b.lines, i);
  if (!table) return null;
  const rows = formatTable(table.rows, b.spec);
  rows.forEach((r, k) => {
    let kind: Kind = 'table';
    if (k === 0) kind = 'tableStart';
    else if (k === rows.length - 1) kind = 'tableEnd';
    push(b, r, kind);
  });
  return i + table.rows.length - 1;
};

/** Blank lines, indented lines, headings and paragraph text; always consumes one line. */
const readLine: BlockReader = (b, i) => {
  const raw = b.lines[i];
  if (raw.trim() === '') push(b, '', 'blank');
  // Indented lines may be code blocks: leave them exactly as written.
  else if (indentOf(raw) >= 4) push(b, raw, 'text');
  else if (/^\s{0,3}#{1,6}(\s|$)/.test(raw)) push(b, formatHeading(raw.trimEnd(), b.spec), 'heading');
  else push(b, formatInline(raw, b.spec), 'text');
  return i;
};

const BLOCK_READERS: BlockReader[] = [readCode, readMath, readHtml, readContainerFence, readTableBlock, readLine];

/**
 * Within each top-level container, every nesting level shares one colon count: the deepest
 * level uses three and each level above it one more. Unbalanced documents keep their colons.
 */
function applyFenceColons(b: Body): void {
  const colons = new Map<number, number>();
  const height = (n: ContainerNode): number => (n.children.length ? 1 + Math.max(...n.children.map(height)) : 0);
  const assign = (n: ContainerNode, count: number) => {
    colons.set(n.open, count);
    colons.set(n.close, count);
    n.children.forEach((c) => assign(c, count - 1));
  };
  if (b.balanced) b.roots.forEach((r) => assign(r, 3 + height(r)));

  for (const [idx, o] of b.opens) {
    const count = colons.get(idx) ?? /^\s*(:+)/.exec(b.out[idx].text)![1].length;
    b.out[idx].text = `${o.indent}${':'.repeat(count)}${o.name}${formatContainerRest(o.name, o.rest, b.spec)}`;
  }
  for (const [idx, indent] of b.closes) {
    const count = colons.get(idx);
    if (count) b.out[idx].text = `${indent}${':'.repeat(count)}`;
  }
}

/** Everything after the container name: `{attrs} Title`. */
function formatContainerRest(name: string, rest: string, spec: SpecVersion): string {
  let attrs = '';
  if (rest.startsWith('{')) {
    const end = findAttrsEnd(rest, 0);
    if (end === -1) return rest.trimEnd();
    const formatted = formatAttrs(rest.slice(1, end), own(CONTAINERS, name.toLowerCase())?.attrs ?? [], spec);
    if (formatted === null) return rest.trimEnd();
    attrs = `{${formatted}}`;
    rest = rest.slice(end + 1);
  }
  const title = formatInline(rest.trim(), spec);
  return `${attrs}${title ? ` ${title}` : ''}`;
}

/** A heading with its inline attribute lists and its own trailing list formatted (in spec v2 only one that is a list). */
function formatHeading(raw: string, spec: SpecVersion): string {
  const m = spec >= 2 ? headingAttrList(raw)?.match : HEADING_ATTRS.exec(raw);
  const head = formatInline(m ? raw.slice(0, m.index) : raw, spec);
  if (!m) return head;
  const attrs = formatAttrs(m[1], [], spec);
  return attrs === null ? `${head}${m[0]}` : `${head} {${attrs}}`;
}

const STYLE_ORDER = Object.keys(STYLE_KEYS);

/**
 * Canonical form of the inside of `{…}`: `#id .class key=value flag`. Keys follow `order`,
 * then the style keys, then the order they were written in. Returns null when the list is
 * malformed, or when a value can't be written back so that it reads the same, so the caller
 * keeps it as written.
 */
export function formatAttrs(src: string, order: readonly string[], spec: SpecVersion = 2): string | null {
  const items = lexAttrItems(src);
  if (!items) return null;
  let id: string | undefined;
  const classes: string[] = [];
  const entries = new Map<string, string | undefined>();
  for (const { match: m } of items) {
    if (m[1] === '#') id = m[2];
    else if (m[1] === '.') { if (!classes.includes(m[2])) classes.push(m[2]); }
    else entries.set(m[3], itemValue(m).value);
  }
  const keys = [...entries.keys()];
  const rank = (k: string) => attrRank(k, order, keys);
  keys.sort((a, b) => rank(a) - rank(b));
  const formatted = [
    ...(id ? [`#${id}`] : []),
    ...classes.map((c) => `.${c}`),
    ...keys.map((k) => {
      const v = entries.get(k);
      return v === undefined ? k : `${k}=${quote(k, v, order, spec)}`;
    }),
  ].join(' ');
  return sameValues(parseAttrs(src), parseAttrs(formatted)) ? formatted : null;
}

/** Whether two attribute lists hold the same values: formatting never changes what a list says. */
function sameValues(a: Attrs | null, b: Attrs | null): boolean {
  if (!a || !b) return false;
  const keys = Object.keys(a.values);
  return keys.length === Object.keys(b.values).length && keys.every((k) => Object.hasOwn(b.values, k) && a.values[k] === b.values[k]);
}

/**
 * Where formatAttrs puts a key: the keys of `order` (the block's own), then the style keys, then the others in
 * the order they were written (`written`, each key once).
 */
export function attrRank(key: string, order: readonly string[], written: readonly string[]): number {
  const spec = order.indexOf(key);
  if (spec >= 0) return spec;
  const style = STYLE_ORDER.indexOf(key);
  return style >= 0 ? order.length + style : order.length + STYLE_ORDER.length + written.indexOf(key);
}

/** Keys whose values are prose or paths (`:::include`), always quoted so they can grow into several words. */
const TEXT_KEYS = ['title', 'label', 'file', 'section'];
/** Prose and URL keys of `:::quote`, quoted where the block accepts them (elsewhere they are unknown and left as written). */
const OWN_TEXT_KEYS = ['author', 'source', 'cite'];
/** `:::quote` is the block whose `author` is prose; on a review block it is an @name and stays bare. */
const QUOTE_ORDER = CONTAINERS.quote.attrs ?? [];

/**
 * Keywords, numbers, dates, sizes and @owners stay bare (`status=accepted width=50%`); the rest is quoted: in double
 * quotes, in single quotes when the value has a `"`, and in double quotes with `\"` when it has both kinds. In spec v2,
 * where `\\` is an escape, a backslash that would go with the character after it is written `\\` (escapeQuoted): one
 * before the closing quote or at the end (`"C:\docs\\"`), or one of several in a row.
 */
export function quote(key: string, value: string, order: readonly string[], spec: SpecVersion = 2): string {
  const text = TEXT_KEYS.includes(key) || (OWN_TEXT_KEYS.includes(key) && order === QUOTE_ORDER);
  if (!text && /^[\w@][\w.%@-]*$/.test(value)) return value;
  if (spec >= 2) {
    const q = value.includes('"') && !value.includes("'") ? "'" : '"';
    return `${q}${escapeQuoted(value, q)}${q}`;
  }
  if (!value.includes('"')) return `"${value}"`;
  return value.includes("'") ? `"${value.replaceAll('"', String.raw`\"`)}"` : `'${value}'`;
}

/** A directive's name before an attribute list: lower case in spec v1, any case in spec v2 (RFC proposal 11). */
const DIRECTIVE_BEFORE_V1 = /(?:^|[\s([{>*_~"'-]):([a-z][a-z0-9-]*)(?:\[(?:[^\]\\\n]|\\.)*\])?$/;
const DIRECTIVE_BEFORE_V2 = /(?:^|[\s([{>*_~"'-]):([A-Za-z][A-Za-z0-9-]*)(?:\[(?:[^\]\\\n]|\\.)*\])?$/;

function isOddEscaped(text: string, index: number): boolean {
  let n = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

/** Mask Pandoc `$inline math$` spans (non-space inside, non-digit after closer) so `$5 … $10` currency is not masked. */
function maskInlineMath(text: string): string {
  const chars = [...text];
  let out = text;
  void chars;
  let i = 0;
  while (i < out.length) {
    const open = out.indexOf('$', i);
    if (open === -1) break;
    if (out[open + 1] === '$' || isOddEscaped(out, open)) {
      i = open + (out[open + 1] === '$' ? 2 : 1);
      continue;
    }
    if (/\s/.test(out[open + 1] ?? ' ')) {
      i = open + 1;
      continue;
    }
    let close = open + 1;
    let found = -1;
    while ((close = out.indexOf('$', close)) !== -1) {
      if (!isOddEscaped(out, close) && !/\s/.test(out[close - 1] ?? ' ') && !/\d/.test(out[close + 1] ?? '')) {
        found = close;
        break;
      }
      close++;
    }
    if (found === -1) {
      i = open + 1;
      continue;
    }
    out = out.slice(0, open) + '\0'.repeat(found + 1 - open) + out.slice(found + 1);
    i = found + 1;
  }
  return out;
}

function maskCodeToNul(line: string): string {
  const spaces = maskCodeSpans(line);
  if (spaces === line) return line;
  let out = '';
  for (let i = 0; i < line.length; i++) out += spaces[i] === line[i] ? line[i] : '\0';
  return out;
}

/** Normalize `[text]{…}` and `:name[…]{…}` attribute lists on one line, outside code and math. */
function formatInline(line: string, spec: SpecVersion = 2): string {
  if (!line.includes('{')) return line;
  const masked = maskInlineMath(maskCodeToNul(line));
  const edits: Array<[number, number, string]> = [];
  for (let p = masked.indexOf('{'); p !== -1; p = masked.indexOf('{', p + 1)) {
    if (isOddEscaped(line, p)) continue;
    const before = masked.slice(0, p);
    const directive = (spec >= 2 ? DIRECTIVE_BEFORE_V2 : DIRECTIVE_BEFORE_V1).exec(before);
    if (!directive && (!before.endsWith(']') || isOddEscaped(line, p - 1))) continue;
    const end = findAttrsEnd(masked, p);
    if (end === -1) continue;
    const order = directive ? own(INLINE_DIRECTIVES, directive[1].toLowerCase())?.attrs ?? [] : [];
    const formatted = formatAttrs(line.slice(p + 1, end), order, spec);
    if (formatted !== null) edits.push([p, end + 1, `{${formatted}}`]);
    p = end;
  }
  let result = line;
  for (const [start, end, text] of edits.reverse()) result = result.slice(0, start) + text + result.slice(end);
  return result;
}

const DELIMITER_ROW = /^\s{0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A GFM pipe table starting at `start`: header, delimiter row and body rows up to a blank line. */
function readTable(lines: string[], start: number): { rows: string[] } | null {
  const header = lines[start];
  const delimiter = lines[start + 1];
  if (!header || delimiter === undefined || !/^\s{0,3}[^\s>]/.test(header) || !header.includes('|')) return null;
  if (!delimiter.includes('|') || !DELIMITER_ROW.test(delimiter)) return null;
  if (splitRow(header).length !== splitRow(delimiter).length) return null;
  const rows = [header, delimiter];
  for (let i = start + 2; i < lines.length; i++) {
    const l = lines[i];
    // Stop at anything that ends the table; plain text lines without a pipe are left alone.
    if (!l.includes('|') || /^\s{0,3}(>|#{1,6}(\s|$)|:{3,}|`{3,}|~{3,})/.test(l) || /^\s{4}/.test(l)) break;
    rows.push(l);
  }
  return { rows };
}

function splitRow(row: string): string[] {
  let s = row.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '|' && (i === 0 || s[i - 1] !== '\\')) { cells.push(cell.trim()); cell = ''; continue; }
    cell += s[i];
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * A pipe table's lines (header, delimiter row, body rows) aligned as `smd fmt` writes them. Exported for the Block
 * Editor's "Align table" (tableEdit.ts); not part of the npm API.
 */
export function formatTable(rows: string[], spec: SpecVersion = 2): string[] {
  // Pipes inside inline code are ambiguous between renderers: leave such tables alone.
  if (rows.some((r) => codeSpans(r).some(([a, b]) => r.slice(a, b).includes('|')))) return rows.map((r) => r.trimEnd());
  const indent = /^\s*/.exec(rows[0])![0];
  const cells = rows.map((r, i) => (i === 1 ? splitRow(r) : splitRow(r).map((c) => formatInline(c, spec))));
  const aligns = cells[1].map((c) => (c.startsWith(':') ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : 'none'));
  const columns = aligns.length;
  const widths = aligns.map((_, c) => Math.max(3, ...cells.filter((_, i) => i !== 1).map((r) => textWidth(r[c] ?? ''))));

  return cells.map((row, i) => {
    const out = aligns.map((align, c) => {
      const w = widths[c];
      if (i === 1) {
        if (align === 'center') return `:${'-'.repeat(w - 2)}:`;
        if (align === 'left') return `:${'-'.repeat(w - 1)}`;
        if (align === 'right') return `${'-'.repeat(w - 1)}:`;
        return '-'.repeat(w);
      }
      const text = row[c] ?? '';
      const pad = w - textWidth(text);
      if (align === 'right') return ' '.repeat(pad) + text;
      if (align === 'center') return ' '.repeat(Math.floor(pad / 2)) + text + ' '.repeat(Math.ceil(pad / 2));
      return text + ' '.repeat(pad);
    });
    // Cells past the header's count are ignored by renderers but kept, so no text is lost.
    return `${indent}| ${[...out, ...row.slice(columns)].join(' | ')} |`;
  });
}

/** Display width in a monospace editor: wide East Asian characters and emoji take two columns. */
function textWidth(s: string): number {
  let w = 0;
  let prev = '';
  let afterZwj = false;
  for (const ch of s) {
    if (ch === '\u200d') { afterZwj = true; prev = ch; continue; }
    if (afterZwj) { afterZwj = false; prev = ch; continue; }
    // U+FE0F turns a text-style pictograph such as ⚠ into a two-column emoji.
    if (ch === '\ufe0f' && /\p{Extended_Pictographic}/u.test(prev) && !/\p{Emoji_Presentation}/u.test(prev)) w += 1;
    else if (/[\u0300-\u036f\u200b-\u200f\ufe00-\ufe0f]|\p{Emoji_Modifier}/u.test(ch)) { /* zero width */ }
    else w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3ffff}]|\p{Emoji_Presentation}/u.test(ch) ? 2 : 1;
    prev = ch;
  }
  return w;
}

const BLOCK_START: Kind[] = ['open', 'codeOpen', 'mathOpen', 'heading', 'tableStart'];
const BLOCK_END: Kind[] = ['close', 'codeClose', 'mathClose', 'heading', 'tableEnd', 'fmEnd'];

/**
 * Collapse runs of blank lines and separate top-level blocks from paragraph text. Blocks
 * directly inside a container fence stay tight (`:::tab` followed by a code fence), and
 * neighboring fences are never split (`:::` then `:::column`).
 */
function spaceBlocks(lines: Line[]): Line[] {
  const out: Line[] = [];
  const blank: Line = { text: '', kind: 'blank', indent: 0 };
  const nextContent = (from: number) => lines.slice(from).find((l) => l.kind !== 'blank');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = out[out.length - 1];
    if (line.kind === 'blank') {
      const next = nextContent(i + 1);
      // Blank lines before an indented line may belong to an indented code block.
      const keep = next?.kind === 'text' && next.indent >= 4;
      if (prev && (keep || prev.kind !== 'blank') && next) out.push(blank);
      continue;
    }
    if (prev && prev.kind !== 'blank' && needsBlankBetween(prev, line)) out.push(blank);
    out.push(line);
  }
  return out;
}

function needsBlankBetween(prev: Line, line: Line): boolean {
  if (prev.kind === 'raw' || line.kind === 'raw') return false;
  if (prev.kind === 'fmEnd') return true;
  // First child of a container, and sibling containers, stay tight.
  if (prev.kind === 'open' || line.kind === 'close' || (prev.kind === 'close' && line.kind === 'open')) return false;
  if (BLOCK_START.includes(line.kind) && line.indent === 0) {
    return !(prev.kind === 'text' && prev.indent > 0); // the text may be a list item's continuation
  }
  if (BLOCK_END.includes(prev.kind) && prev.indent === 0) {
    if (prev.kind === 'tableEnd' && line.kind === 'text') return false; // would be a lazy table row
    return line.indent === 0;
  }
  return false;
}

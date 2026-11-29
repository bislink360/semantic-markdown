/**
 * Front matter variables: `{{version}}` in the text of a document stands for the value of its front
 * matter key `version`, and `{{owner.name}}` for a key of a nested mapping. Only keys the front matter
 * defines are replaced; any other `{{…}}` stays as written, so templates and Handlebars or Jinja
 * examples in prose render as before. `\{{version}}` keeps the braces. Code, math, raw HTML, link
 * destinations and attribute lists are never substituted.
 *
 * The markdown-it rule (markdownItRules.ts) substitutes while rendering; the functions here do the same
 * on plain lines for the agent view, `smd to-md`, the validator and the editors.
 *
 * Which text a value shows (SPEC §4.7) depends on the spec version: spec v1 shows the value YAML reads
 * (`version: 2.10` is the number 2.1, shown `2.1`); spec v2 keeps the spelling of the YAML source (`2.10`). Every
 * reader gets the values to show from {@link shownValues} (or documentVariables), the one place that decides.
 */
import { closesDisplayMath, displayMathOpener } from './containers';
import { parseFrontMatter, sourceSpelledData } from './frontmatter';
import { specVersion, type SpecVersion } from './specVersion';

/** A document's front matter, as parsed. */
export type Variables = Readonly<Record<string, unknown>>;

/**
 * The front matter values a document shows, through `{{name}}` and in its page header: `data` (the front matter as
 * parsed) in spec v1; in spec v2, the same values with every plain number and boolean spelled as in the YAML source
 * (`version: 2.10` shows `2.10`, `ok: True` shows `True`). Quoted, block and date values show the same in both.
 * `source` is the document's text; front matter a host removed and passed as data has no source, so it shows as parsed.
 */
export function shownValues(data: Variables, source: string | undefined, spec: SpecVersion): Variables {
  if (spec !== 2 || !source?.startsWith('---')) return data;
  return sourceSpelledData(source) ?? data;
}

/** A variable name: a front matter key, or a dotted path into nested mappings and lists (`owner.name`, `links.0`). */
const NAME = String.raw`[A-Za-z_][\w-]*(?:\.[\w-]+)*`;
const VARIABLE_AT = new RegExp(String.raw`^\{\{[ \t]*(${NAME})[ \t]*\}\}`);

/** A `{{name}}` on a line. Columns are zero-based; `endColumn` is exclusive. */
export interface VariableRef {
  name: string;
  column: number;
  endColumn: number;
}

/** What a name stands for: text, nothing (not a front matter key), or a value that is not text (a mapping, an empty key). */
export type VariableValue = { kind: 'text'; text: string } | { kind: 'undefined' } | { kind: 'not-text' };

const hasOwn = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const isScalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v);

/**
 * The text a front matter value is shown as: strings (on one line), numbers and booleans as written by
 * YAML, lists of those joined with ", ". Mappings and empty values have none.
 */
export function variableText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.replaceAll(/\s*\n\s*/g, ' ');
  if (isScalar(value)) return String(value);
  if (Array.isArray(value) && value.every(isScalar)) return value.map((v) => variableText(v)).join(', ');
  return undefined;
}

/** The value at a name: the key itself when the front matter has it (dots included), else the dotted path. */
function valueAt(variables: Variables, name: string): { found: boolean; value?: unknown } {
  if (hasOwn(variables, name)) return { found: true, value: variables[name] };
  let current: unknown = variables;
  for (const part of name.split('.')) {
    if (current === null || typeof current !== 'object' || !hasOwn(current, part)) return { found: false };
    current = (current as Record<string, unknown>)[part];
  }
  return { found: true, value: current };
}

export function lookupVariable(variables: Variables | undefined, name: string): VariableValue {
  const at = variables ? valueAt(variables, name) : { found: false };
  if (!at.found) return { kind: 'undefined' };
  const text = variableText(at.value);
  return text === undefined ? { kind: 'not-text' } : { kind: 'text', text };
}

/** Is the character at `at` escaped by an odd run of backslashes? */
function escaped(text: string, at: number): boolean {
  let n = 0;
  while (at - n > 0 && text[at - n - 1] === '\\') n++;
  return n % 2 === 1;
}

/**
 * The `{{name}}` that starts at `at` (and ends by `end`), if one does: not escaped (`\{{`) and not part
 * of a triple-brace `{{{name}}}`.
 */
export function variableAt(text: string, at: number, end = text.length): VariableRef | undefined {
  if (text[at - 1] === '{' || escaped(text, at)) return undefined;
  const m = VARIABLE_AT.exec(text.slice(at, end));
  if (!m) return undefined;
  const endColumn = at + m[0].length;
  return text[endColumn] === '}' ? undefined : { name: m[1], column: at, endColumn };
}

/**
 * Spans of a line where `{{…}}` is not text: link destinations `](…)`, attribute lists after `]` or a
 * directive name, HTML tags, comments and autolinks (inline `$math$` is scanned linearly below).
 */
const LITERAL = new RegExp([
  String.raw`\]\([^)\n]*\)`,
  String.raw`[\]\w]\{(?:[^{}\n]|\{\{[^{}\n]*\}\})*\}`, // NOSONAR(typescript:S5852): one line of text
  String.raw`<!--.*?-->`,
  String.raw`<\/?[A-Za-z][^<>\n]*>`,
].join('|'), 'g');

/** Linear O(n) scan of single-line `$inline math$` spans (same boundary rules as the regex, no quadratic backtracking). */
function inlineMathSpans(text: string): Array<[number, number]> {
  if (!text.includes('$')) return [];
  const spans: Array<[number, number]> = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('$', i);
    if (open < 0 || open + 2 >= text.length) break;
    const afterOpen = text[open + 1];
    if (afterOpen === '$' || /\s/.test(afterOpen)) { i = open + 1; continue; }
    let close = text.indexOf('$', open + 1);
    while (close >= 0) {
      if (text.slice(open + 1, close).includes('\n')) { close = -1; break; }
      const beforeClose = text[close - 1];
      const afterClose = text[close + 1] ?? '';
      if (beforeClose !== '\\' && !/\s/.test(beforeClose) && !/\d/.test(afterClose)) {
        spans.push([open, close + 1]);
        i = close + 1;
        break;
      }
      // Next valid opener cannot sit inside the rejected `$…$` pair, so advance linearly to the closing `$`.
      i = close;
      close = -1;
      break;
    }
    if (close < 0 && i <= open) break;
  }
  return spans;
}

/** Every `{{name}}` in a line's text (code spans already removed or blanked), outside literal spans. */
export function variablesIn(text: string): VariableRef[] {
  if (!text.includes('{{')) return [];
  const literal: Array<[number, number]> = [
    ...[...text.matchAll(LITERAL)].map((m): [number, number] => [m.index, m.index + m[0].length]),
    ...inlineMathSpans(text),
  ];
  const found: VariableRef[] = [];
  for (let at = text.indexOf('{{'); at >= 0; at = text.indexOf('{{', at + 1)) {
    if (literal.some(([start, end]) => at >= start && at < end)) continue;
    const ref = variableAt(text, at);
    if (!ref) continue;
    found.push(ref);
    at = ref.endColumn - 1;
  }
  return found;
}

/** Replace the defined variables in text that has no code spans; everything else stays as written. */
export function substituteVariables(text: string, variables: Variables | undefined): string {
  if (!variables) return text;
  let out = '';
  let last = 0;
  for (const ref of variablesIn(text)) {
    const value = lookupVariable(variables, ref.name);
    if (value.kind !== 'text') continue;
    out += text.slice(last, ref.column) + value.text;
    last = ref.endColumn;
  }
  return out + text.slice(last);
}

const CODE_SPAN = /(`+[^`]*`+)/;

/** A line with its inline code blanked out, so columns stay put and code is never read as syntax. */
const blankCode = (line: string) => line.replaceAll(/(`+)[\s\S]*?\1/g, (m) => ' '.repeat(m.length));

/** A line whose text is never substituted: a reference definition (`[label]: url`) or `$$ display math`. */
const LITERAL_LINE = /^\s{0,3}(?:\[[^\]]+\]:|\$\$)/;
/** A reference definition, for spec v2, where a line starting with `$$` is math only as displayMathOpener says. */
const DEFINITION_LINE = /^\s{0,3}\[[^\]]+\]:/;

/**
 * A line whose text is never substituted. Spec v1: a reference definition or a line starting with `$$`. Spec v2: a
 * reference definition or display math that opens on the line (a line starting with `$$` and more text is text).
 */
function literalLine(line: string, spec: SpecVersion): boolean {
  if (spec === 1) return LITERAL_LINE.test(line);
  return DEFINITION_LINE.test(line) || (/^\s{0,3}\$\$/.test(line) && displayMathOpener(line.trim(), spec) !== null);
}

/**
 * substituteVariables on a line, leaving its code spans, reference definitions and display math untouched; `spec` is
 * the version the document is read with.
 */
export function substituteLine(line: string, variables: Variables | undefined, spec: SpecVersion = 1): string {
  if (!variables || !line.includes('{{') || literalLine(line, spec)) return line;
  return line.split(CODE_SPAN).map((part, i) => (i % 2 === 1 ? part : substituteVariables(part, variables))).join('');
}

/** A `{{name}}` in a document. `line` is zero-based. */
export interface VariableUse extends VariableRef {
  line: number;
}

/** What a line of the body is inside of. */
type Block = { kind: 'fence'; mark: string } | { kind: 'math' } | { kind: 'comment' } | null;

/** The block that continues after `line` once inside `block`, or null when the line closes it. */
function stillInside(block: NonNullable<Block>, line: string, spec: SpecVersion): Block {
  if (block.kind === 'fence') {
    const mark = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    return mark?.[0] === block.mark[0] && mark.length >= block.mark.length ? null : block;
  }
  if (block.kind === 'math') return closesDisplayMath(line, spec) ? null : block;
  return line.includes('-->') ? null : block;
}

/** Whether a line opens `$$` math that runs on to later lines (spec v1 as these scans always read it). */
function opensMath(math: string, spec: SpecVersion): boolean {
  if (spec === 1) return math.startsWith('$$') && !(math.length > 3 && math.endsWith('$$'));
  return displayMathOpener(math, spec) === 'block';
}

/** The block a line outside any block opens: a code fence, `$$` math or an HTML comment that runs on. */
function opens(line: string, spec: SpecVersion): Block {
  const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  if (fence) return { kind: 'fence', mark: fence[1] };
  if (opensMath(line.trim(), spec)) return { kind: 'math' };
  const comment = line.lastIndexOf('<!--');
  return comment >= 0 && !line.includes('-->', comment) ? { kind: 'comment' } : null;
}

/**
 * Every `{{name}}` in the body of a document, from line `from` (the first body line) on: outside code
 * fences, `$$` math, HTML comments and reference definitions, and outside inline code. `isCode` tells which lines
 * are code as rendering reads them (see ParseResult.code): a `$$` line there is code and opens no math. `spec` is the
 * version the document is read with (display math delimiters).
 */
export function findVariables(lines: string[], from = 0, isCode: (line: number) => boolean = () => false, spec: SpecVersion = 1): VariableUse[] {
  const uses: VariableUse[] = [];
  let block: Block = null;
  for (let i = from; i < lines.length; i++) {
    const line = lines[i];
    if (block) { block = stillInside(block, line, spec); continue; }
    block = opens(line, spec);
    if (block?.kind === 'math' && isCode(i)) { block = null; continue; }
    if (block?.kind === 'fence' || block?.kind === 'math' || literalLine(line, spec)) continue;
    // A comment that runs on to later lines hides the rest of this one.
    const visible = block ? line.slice(0, line.lastIndexOf('<!--')) : line;
    for (const ref of variablesIn(blankCode(visible))) uses.push({ ...ref, line: i });
  }
  return uses;
}

/** A name a document can use, with the text it stands for. */
export interface VariableName {
  name: string;
  text: string;
}

/** Every name with a text value, nested keys as dotted paths (`owner.name`), in front matter order. */
export function variableNames(variables: Variables, prefix = '', depth = 0): VariableName[] {
  const names: VariableName[] = [];
  for (const [key, value] of Object.entries(variables)) {
    const text = variableText(value);
    if (text !== undefined) names.push({ name: prefix + key, text });
    else if (value && typeof value === 'object' && !Array.isArray(value) && depth < 3) {
      names.push(...variableNames(value as Variables, `${prefix}${key}.`, depth + 1));
    }
  }
  return names;
}

/** The column where the name being typed after `{{` starts, e.g. in `Version {{ver`; undefined elsewhere. */
function nameStart(prefix: string): number | undefined {
  const m = /\{\{[ \t]*([\w.-]*)$/.exec(prefix);
  if (!m || prefix[m.index - 1] === '{' || escaped(prefix, m.index)) return undefined;
  return prefix.length - m[1].length;
}

/**
 * Is `line` inside a code fence, `$$` math or an HTML comment that starts on an earlier body line? `isCode` tells
 * which lines are code as rendering reads them (see findVariables): a `$$` line there opens no math.
 */
function insideBlock(lines: string[], from: number, line: number, isCode: (line: number) => boolean, spec: SpecVersion): boolean {
  let block: Block = null;
  for (let i = from; i < line; i++) {
    block = block ? stillInside(block, lines[i], spec) : opens(lines[i], spec);
    if (block?.kind === 'math' && isCode(i)) block = null;
  }
  return block !== null;
}

/** Completing a variable name: where the typed name starts, whether `}}` must be added, and the names. */
export interface VariableCompletion {
  from: number;
  /** No `}}` follows the cursor, so the completion should close the braces. */
  close: boolean;
  names: VariableName[];
}

/**
 * Front matter names to offer after `{{` at a zero-based line and column of a document's body text. `isCode` tells which
 * lines are code as rendering reads them (see ParseResult.code); it is asked only about `$$` lines, so it can parse lazily.
 */
export function variableCompletion(
  text: string, line: number, column: number, isCode: (line: number) => boolean = () => false,
): VariableCompletion | undefined {
  const lines = text.split(/\r?\n/);
  const lineText = lines[line] ?? '';
  const from = nameStart(lineText.slice(0, column));
  if (from === undefined) return undefined;
  const fm = parseFrontMatter(text);
  if (line < fm.bodyStartLine || insideBlock(lines, fm.bodyStartLine, line, isCode, specVersion(fm.data))) return undefined;
  const close = !/^[\w.-]*[ \t]*\}\}/.test(lineText.slice(column));
  return { from, close, names: variableNames(shownValues(fm.data, text, specVersion(fm.data))) };
}

/**
 * Markdown describing the `{{name}}` at a zero-based line and column of a document, and its span on that line. `isCode`
 * is as for variableCompletion.
 */
export function variableHover(
  text: string, line: number, column: number, isCode: (line: number) => boolean = () => false,
): { markdown: string; start: number; end: number } | undefined {
  const fm = parseFrontMatter(text);
  const lines = text.split(/\r?\n/);
  if (line < fm.bodyStartLine || !lines[line]?.includes('{{')) return undefined;
  const ref = findVariables(lines.slice(0, line + 1), fm.bodyStartLine, isCode, specVersion(fm.data)).find((r) => r.line === line && column >= r.column && column <= r.endColumn);
  if (!ref) return undefined;
  const shown = shownValues(fm.data, text, specVersion(fm.data));
  return { markdown: `**{{${ref.name}}}** — ${valueDescription(lookupVariable(shown, ref.name))}`, start: ref.column, end: ref.endColumn };
}

function valueDescription(value: VariableValue): string {
  if (value.kind === 'text') return `front matter value: ${codeSpan(value.text)}`;
  if (value.kind === 'undefined') return 'not defined in the front matter, so it is shown as written.';
  return 'the front matter value is not text (a mapping or an empty value), so it is shown as written.';
}

/** A Markdown code span that shows `s` exactly. */
function codeSpan(s: string): string {
  if (!s) return '(empty)';
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/**
 * The values `{{name}}` shows in a document given as lines ({@link shownValues}, by the document's own spec version),
 * reading only the front matter lines.
 */
export function documentVariables(lines: readonly string[]): Variables {
  if (lines[0]?.trimEnd() !== '---') return {};
  const end = lines.findIndex((l, i) => i > 0 && ['---', '...'].includes(l.trimEnd()));
  if (end < 0) return {};
  const source = lines.slice(0, end + 1).join('\n');
  const data = parseFrontMatter(source).data;
  return shownValues(data, source, specVersion(data));
}

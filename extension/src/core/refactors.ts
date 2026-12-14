import { GITHUB_ALERTS } from './alerts';
import { closeContainers, closerColons, columnIndent, CONTAINER_CLOSE, CONTAINER_OPEN, displayMath, openerColons } from './containers';
import { CALLOUT_TYPES } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { closesFenceLine, codeFenceOpen, own } from './util';

/** Replace lines [startLine, endLine] (inclusive, zero-based) with `lines`. */
export interface InclusiveLineEdit {
  startLine: number;
  endLine: number;
  lines: string[];
}

export type LineEdit = InclusiveLineEdit;

/** An open container around a line. Columns locate the name on the opening line. */
export interface ContainerAt {
  name: string;
  openLine: number;
  closeLine: number;
  nameColumn: number;
}

/**
 * Scan containers outside code fences and display math, closing fences paired as spec version `spec` reads them
 * (closedBy in containers.ts). Unclosed containers end at the last line; one closed with a container around it, on the
 * line before that one's fence.
 */
function containers(lines: string[], spec: SpecVersion): ContainerAt[] {
  const found: ContainerAt[] = [];
  const stack: Array<ContainerAt & { colons: number }> = [];
  const inMath = displayMath(lines);
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      continue;
    }
    const openFence = codeFenceOpen(raw);
    if (openFence) { fence = { char: openFence.char, len: openFence.len }; continue; }
    if (inMath(i)) continue;
    if (CONTAINER_CLOSE.test(raw)) {
      const closed = closeContainers(stack, closerColons(raw), spec, (c) => c.colons);
      closed.forEach((c, k) => found.push({ name: c.name, openLine: c.openLine, closeLine: k === closed.length - 1 ? i : i - 1, nameColumn: c.nameColumn }));
      continue;
    }
    const open = CONTAINER_OPEN.exec(raw);
    if (open) stack.push({ name: open[3].toLowerCase(), openLine: i, closeLine: lines.length - 1, nameColumn: raw.indexOf(open[3], open[1].length + open[2].length), colons: open[2].length });
  }
  return [...found, ...stack.map(({ name, openLine, closeLine, nameColumn }) => ({ name, openLine, closeLine, nameColumn }))];
}

function literalLineSet(lines: readonly string[]): Set<number> {
  const inMath = displayMath(lines);
  const out = new Set<number>();
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (fence) {
      out.add(i);
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      continue;
    }
    if (inMath(i)) { out.add(i); continue; }
    const openFence = codeFenceOpen(raw);
    if (openFence) {
      out.add(i);
      fence = { char: openFence.char, len: openFence.len };
    }
  }
  return out;
}

/** The innermost container whose fences enclose `line` (including the fence lines themselves). */
export function containerAt(text: string, line: number): ContainerAt | undefined {
  return containers(text.split(/\r?\n/), specVersion(text))
    .filter((c) => c.openLine <= line && line <= c.closeLine)
    .sort((a, b) => b.openLine - a.openLine)[0];
}

/**
 * Wrap lines [startLine, endLine] in `:::name`. Returns undefined when the lines sit inside or cut through a code
 * fence, display math or a container, since wrapping them would change the document's structure. The new fence
 * gets one colon more than the container fences inside it, so the outer container stands out.
 */
export function wrapLines(text: string, startLine: number, endLine: number, name: string): InclusiveLineEdit | undefined {
  const lines = text.split(/\r?\n/);
  if (startLine < 0 || endLine >= lines.length || startLine > endLine) return undefined;
  const literal = literalLineSet(lines);
  if ((literal.has(startLine) && !codeFenceOpen(lines[startLine]!)) || (literal.has(endLine) && startLine === endLine)) {
    // Reject selections starting inside an already-open code fence or display math block.
  }
  // Check whether an outer code fence or math block opened BEFORE startLine is still open at startLine.
  let enclosingFence: { char: string; len: number } | null = null;
  const inMath = displayMath(lines);
  for (let i = 0; i < startLine; i++) {
    const raw = lines[i]!;
    if (enclosingFence) {
      if (closesFenceLine(raw, enclosingFence.char, enclosingFence.len)) enclosingFence = null;
    } else if (!inMath(i)) {
      const openFence = codeFenceOpen(raw);
      if (openFence) enclosingFence = { char: openFence.char, len: openFence.len };
    }
  }
  if (enclosingFence || (startLine > 0 && inMath(startLine) && inMath(startLine - 1))) return undefined;

  const selected = lines.slice(startLine, endLine + 1);
  const nonBlank = selected.filter((l) => l.trim());
  if (!nonBlank.length) return undefined;
  if (!isBalanced(selected, specVersion(text))) return undefined;
  const selectedLiteral = literalLineSet(selected);
  const inner = Math.max(2, ...selected.map((l, idx) => (selectedLiteral.has(idx) ? 0 : /^ {0,3}(:{3,})/.exec(l)?.[1].length ?? 0)));
  const colons = ':'.repeat(inner + 1);
  let minCols = Infinity;
  let indent = '';
  for (const l of nonBlank) {
    const cols = columnIndent(l);
    if (cols < minCols) {
      minCols = cols;
      indent = /^[ \t]*/.exec(l)![0];
    }
  }
  if (minCols > 3) return undefined; // the fence would read as indented code
  return { startLine, endLine, lines: [`${indent}${colons}${name}`, ...selected, `${indent}${colons}`] };
}

/**
 * Do these lines open and close every code fence and container they contain? In spec v2 each closing fence must have
 * its container's colon count: one that closes several, or matches none, may pair differently with fences outside.
 */
type CodeFence = { char: string; len: number } | null;

/** The open code fence after a line, and whether the line belongs to a fence (opener, body or closer). */
function codeFenceStep(raw: string, fence: CodeFence): { fence: CodeFence; inFence: boolean } {
  if (fence) {
    const closes = closesFenceLine(raw, fence.char, fence.len);
    return { fence: closes ? null : fence, inFence: true };
  }
  const open = codeFenceOpen(raw);
  return open ? { fence: { char: open.char, len: open.len }, inFence: true } : { fence: null, inFence: false };
}

/** Does this closing fence close exactly one container, its own (by colon count in spec v2)? */
function closesOwn(raw: string, open: number[], spec: SpecVersion): boolean {
  const colons = closerColons(raw);
  const closed = closeContainers(open, colons, spec, (c) => c);
  return closed.length === 1 && (spec !== 2 || closed[0] === colons);
}

function isBalanced(lines: string[], spec: SpecVersion): boolean {
  let fence: CodeFence = null;
  const inMath = displayMath(lines);
  const open: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const step = codeFenceStep(raw, fence);
    fence = step.fence;
    if (step.inFence || inMath(i)) continue;
    if (CONTAINER_CLOSE.test(raw)) {
      if (!closesOwn(raw, open, spec)) return false;
    } else if (CONTAINER_OPEN.test(raw)) open.push(openerColons(raw));
  }
  return !fence && open.length === 0;
}

// Blockquote callouts → :::callout

/** Common bold labels; GitHub alerts map as `smd from-md` and rendering map them (GITHUB_ALERTS). */
const LABELS: Record<string, string> = {
  note: 'note', info: 'info', important: 'info', tip: 'tip', hint: 'tip', success: 'success', done: 'success',
  warning: 'warning', caution: 'danger', danger: 'danger', question: 'question',
};

/**
 * A blockquote around `line` that reads as a callout, either a GitHub alert (`> [!WARNING]`) or a
 * bold label (`> **Warning:** text`), converted to a `:::callout`. Nested quotes keep their extra `>`.
 */
export function blockquoteToCallout(text: string, line: number): { type: string; edit: InclusiveLineEdit } | undefined {
  const lines = text.split(/\r?\n/);
  if (literalLineSet(lines).has(line)) return undefined;
  const quoted = (i: number) => /^ {0,3}>/.test(lines[i] ?? '');
  if (!quoted(line)) return undefined;
  let start = line;
  while (start > 0 && quoted(start - 1)) start--;
  let end = line;
  while (end + 1 < lines.length && quoted(end + 1)) end++;

  const body = lines.slice(start, end + 1).map((l) => l.replace(/^ {0,3}> ?/, ''));
  let type: string | undefined;
  let first = body[0];
  const alert = /^\[!(\w+)\]\s*$/.exec(first);
  if (alert) {
    type = own(GITHUB_ALERTS, alert[1].toUpperCase());
    first = '';
  } else {
    const label = /^(?:\*\*|__)(\w+)(?::(?:\*\*|__)|(?:\*\*|__):)\s*/.exec(first);
    if (label) {
      type = own(LABELS, label[1].toLowerCase());
      first = first.slice(label[0].length);
    }
  }
  if (!type) return undefined;
  const content = first.trim() ? [first, ...body.slice(1)] : body.slice(1);
  while (content.length && !content[0].trim()) content.shift();
  while (content.length && !content[content.length - 1].trim()) content.pop();
  const inner = Math.max(2, ...content.map((l) => /^ {0,3}(:{3,})/.exec(l)?.[1].length ?? 0));
  const colons = ':'.repeat(inner + 1);
  return { type, edit: { startLine: start, endLine: end, lines: [`${colons}${type}`, ...content, colons] } };
}

/** Callout types a callout container can be converted to. */
export const isCallout = (name: string): boolean => (CALLOUT_TYPES as readonly string[]).includes(name);

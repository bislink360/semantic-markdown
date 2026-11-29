import {
  closeContainers, closerColons, CONTAINER_CLOSE, CONTAINER_OPEN, displayMath, parseContainerInfo, type ContainerInfo,
} from './containers';
import { closesFenceLine } from './util';

/**
 * Pure, single-pass line scanner for Semantic Markdown blocks: fenced code (0–3 space indent per CommonMark),
 * `$$` display math (Spec v2: standalone `$$` lines or single-line `$$…$$`), and colon-paired `:::` containers.
 * Replaces ad-hoc fence/math/container state machines across core modules (`CE1`, `t-38`).
 */

/** Standard CommonMark code fence opener (0–3 leading spaces, 3+ backticks or tildes). */
export const CODE_FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;

export interface FenceFrame {
  char: string;
  len: number;
  line: number;
  info: string;
}

export interface ScannedFence {
  /** Zero-based opening line (inclusive). */
  start: number;
  /** Zero-based end line (exclusive, matching `parseSmd().code`). */
  end: number;
  char: string;
  len: number;
  info: string;
  closed: boolean;
}

export interface ScannedContainer {
  /** Zero-based opening line (inclusive). */
  start: number;
  /** Zero-based end line (exclusive). */
  end: number;
  colons: number;
  name: string;
  info: ContainerInfo;
  closed: boolean;
}

export interface BlockScanResult {
  codeFences: ScannedFence[];
  /** Exclusive [start, end) ranges of `$$` display math outside fenced code, matching `parseSmd().math`. */
  mathBlocks: Array<[number, number]>;
  containers: ScannedContainer[];
}

export type LineScanKind =
  | 'fence-open'
  | 'fence-body'
  | 'fence-close'
  | 'math'
  | 'container-open'
  | 'container-close'
  | 'content';

export interface LineScanEvent {
  line: number;
  text: string;
  kind: LineScanKind;
  inCode: boolean;
  inMath: boolean;
  fence?: FenceFrame;
  /** Container opened on this line (`kind === 'container-open'`). */
  opened?: { colons: number; name: string; info: ContainerInfo };
  /** Containers closed on this line (`kind === 'container-close'`). */
  closed?: Array<{ colons: number; name: string; info: ContainerInfo; line: number }>;
}

/**
 * Stateful line scanner tracking CommonMark fenced code (0–3 spaces) and, optionally,
 * display math and Spec v2 colon-paired container nesting.
 */
export class SmdLineScanner {
  private fence: FenceFrame | null = null;
  private readonly stack: Array<{ colons: number; name: string; info: ContainerInfo; line: number }> = [];

  constructor(private readonly isMath: (line: number) => boolean = () => false) {}

  /** Current open code fence, if inside one. */
  get currentFence(): FenceFrame | null {
    return this.fence;
  }

  /** Current container nesting depth. */
  get containerDepth(): number {
    return this.stack.length;
  }

  /** Topmost open container, if any. */
  get currentContainer(): { colons: number; name: string; info: ContainerInfo; line: number } | undefined {
    return this.stack.at(-1);
  }

  /** Advance the scanner by one line. */
  step(text: string, line: number): LineScanEvent {
    if (this.fence) {
      if (closesFenceLine(text, this.fence.char, this.fence.len)) {
        const closed = this.fence;
        this.fence = null;
        return { line, text, kind: 'fence-close', inCode: true, inMath: false, fence: closed };
      }
      return { line, text, kind: 'fence-body', inCode: true, inMath: false, fence: this.fence };
    }

    const fenceMatch = CODE_FENCE_OPEN.exec(text);
    if (fenceMatch) {
      const char = fenceMatch[1][0];
      const info = text.slice(fenceMatch[0].length);
      // CommonMark: backtick fence info strings cannot contain backticks.
      if (char !== '`' || !info.includes('`')) {
        this.fence = { char, len: fenceMatch[1].length, line, info: info.trim() };
        return { line, text, kind: 'fence-open', inCode: true, inMath: false, fence: this.fence };
      }
    }

    if (this.isMath(line)) {
      return { line, text, kind: 'math', inCode: false, inMath: true };
    }

    const open = CONTAINER_OPEN.exec(text);
    if (open) {
      const info = parseContainerInfo(open[3] + open[4]) ?? { name: '', attrs: { values: {}, classes: [] }, title: '' };
      const frame = { colons: open[2].length, name: info.name, info, line };
      this.stack.push(frame);
      return { line, text, kind: 'container-open', inCode: false, inMath: false, opened: { colons: frame.colons, name: frame.name, info } };
    }

    if (CONTAINER_CLOSE.test(text) && this.stack.length > 0) {
      const closed = closeContainers(this.stack, closerColons(text), 2, (f) => f.colons);
      return { line, text, kind: 'container-close', inCode: false, inMath: false, closed };
    }

    return { line, text, kind: 'content', inCode: false, inMath: false };
  }

  /** Drain any containers left unclosed at EOF (innermost first). */
  drainUnclosed(): Array<{ colons: number; name: string; info: ContainerInfo; line: number }> {
    const out: Array<{ colons: number; name: string; info: ContainerInfo; line: number }> = [];
    while (this.stack.length) out.push(this.stack.pop()!);
    return out;
  }
}

/**
 * Check whether `line` closes an open code fence `fence` (e.g. "```" or "~~~"),
 * using the canonical CommonMark 0–3 space rule (`closesFenceLine`).
 */
export function closesFence(line: string, fence: string): boolean {
  return closesFenceLine(line, fence[0], fence.length);
}

/**
 * Scan all top-level fenced code blocks, display math blocks, and colon-paired containers
 * in `lines` starting from `startLine`.
 */
export function scanBlocks(lines: readonly string[], startLine = 0): BlockScanResult {
  const mathPredicate = displayMath(lines as string[]);
  const scanner = new SmdLineScanner(mathPredicate);
  const codeFences: ScannedFence[] = [];
  const mathBlocks: Array<[number, number]> = [];
  const containers: ScannedContainer[] = [];

  let mathStart = -1;
  const finishMath = (endLine: number) => {
    if (mathStart >= 0) {
      mathBlocks.push([mathStart, endLine]);
      mathStart = -1;
    }
  };

  for (let i = startLine; i < lines.length; i++) {
    const ev = scanner.step(lines[i], i);
    if (ev.inMath) {
      if (mathStart < 0) mathStart = i;
      continue;
    }
    finishMath(i);
    if (ev.kind === 'fence-close' && ev.fence) {
      codeFences.push({ start: ev.fence.line, end: i + 1, char: ev.fence.char, len: ev.fence.len, info: ev.fence.info, closed: true });
    } else if (ev.kind === 'container-close' && ev.closed) {
      for (let idx = 0; idx < ev.closed.length; idx++) {
        const c = ev.closed[idx];
        // The outermost closed container takes the closing fence line; nested unclosed ones stop before it.
        const isLast = idx === ev.closed.length - 1;
        containers.push({ start: c.line, end: isLast ? i + 1 : i, colons: c.colons, name: c.name, info: c.info, closed: isLast });
      }
    }
  }
  finishMath(lines.length);
  if (scanner.currentFence) {
    const f = scanner.currentFence;
    codeFences.push({ start: f.line, end: lines.length, char: f.char, len: f.len, info: f.info, closed: false });
  }
  for (const c of scanner.drainUnclosed()) {
    containers.push({ start: c.line, end: lines.length, colons: c.colons, name: c.name, info: c.info, closed: false });
  }
  containers.sort((a, b) => a.start - b.start);
  return { codeFences, mathBlocks, containers };
}

/**
 * Iterate over lines in `[startLine, endLine]` that are outside fenced code blocks
 * (also skipping fence opening and closing lines).
 */
export function forEachNonCodeLine(
  lines: readonly string[],
  startLine: number,
  fn: (line: string, index: number) => void,
  endLine = lines.length - 1,
): void {
  const scanner = new SmdLineScanner();
  const limit = Math.min(endLine, lines.length - 1);
  for (let i = startLine; i <= limit; i++) {
    const ev = scanner.step(lines[i], i);
    if (!ev.inCode) fn(lines[i], i);
  }
}

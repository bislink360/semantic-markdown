// Operational-transform line-range log for the Block Editor: tracks text changes by document version
// so an older block range can be mapped accurately to the document's current lines.
import type { LineRange } from './core/sourceEdit';

/** A change to the document as VS Code reports it: a range of the text before, replaced by `text`. */
export interface TextChange {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  text: string;
}

/** How many changes the log keeps; ranges older than what it holds can't be brought up to date. */
export const MAX_LOG = 1000;

export const lineBreaks = (text: string) => text.split('\n').length - 1;

/**
 * Where the start of line `line` is after a change. `after` decides an insertion right at that point: a block's
 * first line moves down past lines inserted before it (true), its end stays before lines added after it (false).
 */
export function mapBoundary(line: number, c: TextChange, after: boolean): number {
  if (startsAfter(c, line)) return line;
  const breaks = lineBreaks(c.text);
  if (isInsertionAt(c, line)) return after ? line + breaks : line;
  if (endsBefore(c, line)) return line + breaks - (c.endLine - c.startLine);
  // Inside the replaced text: the block was changed there, which the text check will see.
  return after ? c.startLine : c.startLine + breaks + 1;
}

function startsAfter(c: TextChange, line: number): boolean {
  return c.startLine > line || (c.startLine === line && c.startCharacter > 0);
}

/** Text inserted (nothing replaced) right at the start of `line`. */
function isInsertionAt(c: TextChange, line: number): boolean {
  return c.startLine === line && c.endLine === line && c.startCharacter === 0 && c.endCharacter === 0;
}

/** The change ends at or before the start of `line`. */
function endsBefore(c: TextChange, line: number): boolean {
  return c.endLine < line || (c.endLine === line && c.endCharacter === 0);
}

/** Every text change since a version, so a line range from that version can be found in the document now. */
export class EditLog {
  private entries: { version: number; changes: TextChange[] }[] = [];
  /** The log holds every change made after this version. */
  private since: number;

  constructor(version: number) {
    this.since = version;
  }

  /** Remember the changes that produced document version `version`. */
  record(version: number, changes: readonly TextChange[]): void {
    this.entries.push({ version, changes: changes.slice() });
    if (this.entries.length > MAX_LOG) {
      const dropped = this.entries.splice(0, this.entries.length - MAX_LOG / 2);
      this.since = dropped.at(-1)!.version;
    }
  }

  /** A line range of version `from` in version `to`'s lines; undefined when the log no longer reaches back to `from`. */
  mapRange(range: LineRange, from: number, to: number): LineRange | undefined {
    if (from < this.since || from > to) return undefined;
    let { start, end } = range;
    for (const entry of this.entries) {
      if (entry.version <= from || entry.version > to) continue;
      for (const c of entry.changes) {
        start = mapBoundary(start, c, true);
        end = mapBoundary(end, c, false);
      }
    }
    return { start, end: Math.max(start, end) };
  }
}

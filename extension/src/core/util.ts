/** `s` with every regular expression metacharacter escaped, to match it as written. */
export const escapeRegExp = (s: string): string => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Strip optional trailing whitespace and ATX closing `#` sequence (requiring preceding whitespace per CommonMark §4.2). */
export function stripTrailingHashes(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  const hashEnd = end;
  while (end > 0 && text[end - 1] === '#') end--;
  if (end === hashEnd) return text.slice(0, end);
  if (end === 0) return '';
  if (text[end - 1] !== ' ' && text[end - 1] !== '\t') return text.slice(0, hashEnd);
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  return text.slice(0, end);
}

/** Closest known word within a small edit distance, for "did you mean" hints. */
export function suggest(word: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDist = Math.max(2, Math.floor(word.length / 3)) + 1;
  for (const c of candidates) {
    const d = levenshtein(word.toLowerCase(), c.toLowerCase());
    if (d < bestDist) { best = c; bestDist = d; }
  }
  return best;
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(tmp + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

const PRIORITY_RANK: Record<string, number> = { p0: 0, critical: 0, p1: 1, high: 1, p2: 2, medium: 2, p3: 3, low: 3, p4: 4 };

/** Sort rank of a task priority: P0/critical first, no priority last. */
export function priorityRank(priority?: string): number {
  return own(PRIORITY_RANK, (priority ?? '').toLowerCase()) ?? 5;
}

/**
 * A table's own entry for a key, or undefined. Keys come from documents and settings, so a name such as `constructor`
 * or `__proto__` must not find what every object inherits.
 */
export function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * Match a CommonMark fenced code opener (0–3 leading spaces, 3+ backticks or tildes; backtick fence info strings
 * cannot contain backticks per CommonMark §4.5). Leading tabs expand to 4 columns and do not open a fence.
 */
export function codeFenceOpen(line: string): { indent: string; marker: string; char: string; len: number; info: string } | null {
  let i = 0;
  const n = line.length;
  while (i < n && i < 4 && line[i] === ' ') i++;
  if (i >= 4 || i >= n) return null;
  const char = line[i]!;
  if (char !== '`' && char !== '~') return null;
  const start = i;
  while (i < n && line[i] === char) i++;
  const len = i - start;
  if (len < 3) return null;
  const info = line.slice(i).replace(/\r$/, '');
  if (char === '`' && info.includes('`')) return null;
  return { indent: line.slice(0, start), marker: line.slice(start, i), char, len, info };
}

/** Whether `line` closes a fenced code block opened with `minLen` copies of `char` (0–3 leading spaces, no trailing text). */
export function closesFenceLine(line: string, char: string, minLen: number): boolean {
  let i = 0;
  const len = line.length;
  while (i < len && i < 4 && line[i] === ' ') i++;
  if (i >= 4) return false;
  let count = 0;
  while (i < len && line[i] === char) { count++; i++; }
  if (count < minLen) return false;
  while (i < len && (line[i] === ' ' || line[i] === '\t' || line[i] === '\r')) i++;
  return i === len;
}

/**
 * Split a `:kbd[…]` chord into individual key labels, preserving literal `+` keys
 * (`+` → `['+']`, `Ctrl++` → `['Ctrl', '+']`, `Ctrl+Shift+P` → `['Ctrl', 'Shift', 'P']`).
 */
export function splitKbdKeys(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed === '+') return ['+'];
  const parts = trimmed.split('+').map((p) => p.trim());
  const keys: string[] = [];
  let idx = 0;
  while (idx < parts.length) {
    if (parts[idx]) {
      keys.push(parts[idx]!);
      idx++;
    } else if (idx + 1 < parts.length && parts[idx + 1] === '') {
      keys.push('+');
      idx += 2;
    } else {
      idx++;
    }
  }
  return keys.length ? keys : [trimmed];
}

/**
 * Split a `:file[…]` reference into its file path and optional 1-based line or line range
 * (`src/app.ts:42`, `src/app.ts:10-20`, `src/app.ts:42:10`, `src/app.ts#L42`, `src/app.ts#L10-L20`).
 */
export function splitFileRef(raw: string): { path: string; line: string } {
  const trimmed = raw.trim();
  const anchor = /^(.*?)#L(\d+)(?:-L?(\d+))?$/i.exec(trimmed);
  if (anchor?.[1]) return { path: anchor[1], line: anchor[3] ? `${anchor[2]}-${anchor[3]}` : anchor[2]! };
  const colon = /^(.*?):(\d+)(?:-(\d+)|:\d+)?$/.exec(trimmed);
  if (colon?.[1]) return { path: colon[1], line: colon[3] ? `${colon[2]}-${colon[3]}` : colon[2]! };
  return { path: trimmed, line: '' };
}

/** Whether `raw` contains at least two comma- or whitespace-separated finite numbers (`:sparkline`, `series=`). */
export function isSparklineSeries(raw: string): boolean {
  const parts = raw.trim().split(/[,\s]+/).filter(Boolean);
  return parts.length >= 2 && parts.every((p) => /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(p) && Number.isFinite(Number(p)));
}

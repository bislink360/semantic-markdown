/** `s` with every regular expression metacharacter escaped, to match it as written. */
export const escapeRegExp = (s: string): string => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Strip optional trailing whitespace and ATX closing `#` sequence in linear O(n) time (no ReDoS backtracking). */
export function stripTrailingHashes(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  while (end > 0 && text[end - 1] === '#') end--;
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
  const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const marker = m[2]!;
  const char = marker[0]!;
  const info = m[3]!;
  if (char === '`' && info.includes('`')) return null;
  return { indent: m[1]!, marker, char, len: marker.length, info };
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
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) keys.push(parts[i]!);
    else if (i + 1 < parts.length && parts[i + 1] === '') { keys.push('+'); i++; }
  }
  return keys.length ? keys : [trimmed];
}

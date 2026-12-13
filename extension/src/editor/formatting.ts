import { formatSmd } from '../core';

export interface MinimalFormatEdit {
  readonly startLine: number;
  readonly endLine: number;
  readonly endChar: number;
  readonly newText: string;
}

/**
 * Host-agnostic minimal-diff document formatting edit (shared by VS Code and LSP).
 * Replaces only the changed lines so the user's cursor and folds outside the edit stay put.
 * Returns `undefined` when the document is already formatted.
 */
export function formatDocumentEdit(text: string): MinimalFormatEdit | undefined {
  const formatted = formatSmd(text);
  if (formatted === text) return undefined;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const before = text.split(/\r?\n/);
  const after = formatted.split(/\r?\n/);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  if (start === before.length && before.length === after.length) {
    return {
      startLine: 0,
      endLine: before.length - 1,
      endChar: before[before.length - 1].length,
      newText: formatted,
    };
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) end++;
  const changed = after.slice(start, after.length - end).join(eol);
  if (end > 0) {
    return {
      startLine: start,
      endLine: before.length - end,
      endChar: 0,
      newText: changed + (after.length - end > start ? eol : ''),
    };
  }
  const from = Math.min(start, before.length - 1);
  return {
    startLine: from,
    endLine: before.length - 1,
    endChar: before[before.length - 1].length,
    newText: after.slice(from).join(eol),
  };
}

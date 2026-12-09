/**
 * Single source of truth for default calendar dates across `core/` and Node hosts (`r-08`).
 * Always uses UTC YYYY-MM-DD so CLI, MCP, LSP, VS Code and browser callers never drift across timezones.
 */

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Resolve an explicit YYYY-MM-DD date (directly or from an options object), else today's UTC date. */
export function todayOf(input?: string | null | { today?: string | null }): string {
  if (typeof input === 'string') return input;
  return input?.today ?? todayUtc();
}

/** overdue | soon (≤ 7 days) | later | invalid */
export function dueState(date: string, today = todayOf()): 'overdue' | 'soon' | 'later' | 'invalid' {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return 'invalid';
  const days = (Date.parse(date) - Date.parse(today)) / 86_400_000;
  if (days < 0) return 'overdue';
  return days <= 7 ? 'soon' : 'later';
}

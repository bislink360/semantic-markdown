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

import { languageTag } from '../core/i18n';
import type { Args } from '../cliOptions';

/**
 * Explicit three-state option parse result replacing tri-state `T | undefined | null`.
 * Callers handle `absent`, `ok`, and `invalid` exhaustively without conflating missing vs invalid values.
 */
export type OptionResult<T> =
  | { readonly kind: 'absent' }
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'invalid'; readonly message: string };

export const MAX_TOKENS_USAGE = '--max-tokens needs a whole number of tokens, e.g. --max-tokens 2000.';
export const INCLUDED_USAGE = '--included-instructions takes carry or off.';
export const LANG_USAGE = '--lang needs a language tag such as de or pt-BR.';
export const STALE_AFTER_USAGE = '--stale-after needs a number of days (0 turns the check off).';
export const PROVENANCE_USAGE = '--provenance needs a file to write the manifest to, e.g. --provenance view.json.';

/** Parse `--provenance <file>`. */
export function parseProvenanceTarget(args: Args): OptionResult<string> {
  const raw = args.values.get('--provenance')?.[0];
  if (raw === undefined) return { kind: 'absent' };
  return raw.trim() && !raw.startsWith('-') ? { kind: 'ok', value: raw } : { kind: 'invalid', message: PROVENANCE_USAGE };
}

/** Parse `--max-tokens` as a positive integer. */
export function parseMaxTokens(args: Args): OptionResult<number> {
  const raw = args.values.get('--max-tokens')?.[0];
  if (raw === undefined) return { kind: 'absent' };
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? { kind: 'ok', value: n } : { kind: 'invalid', message: MAX_TOKENS_USAGE };
}

/** Parse `--included-instructions carry|off`. */
export function parseIncludedInstructions(args: Args): OptionResult<'carry' | 'off'> {
  const raw = args.values.get('--included-instructions')?.[0];
  if (raw === undefined) return { kind: 'absent' };
  const normalized = raw.trim().toLowerCase();
  return normalized === 'carry' || normalized === 'off'
    ? { kind: 'ok', value: normalized }
    : { kind: 'invalid', message: INCLUDED_USAGE };
}

/** Parse `--lang <tag>`. */
export function parseLang(raw: string | undefined): OptionResult<string> {
  if (raw === undefined) return { kind: 'absent' };
  const tag = languageTag(raw);
  return tag !== undefined ? { kind: 'ok', value: tag } : { kind: 'invalid', message: LANG_USAGE };
}

/** Parse `--stale-after <days>` (non-negative number). */
export function parseStaleAfter(raw: string | undefined): OptionResult<number> {
  if (raw === undefined) return { kind: 'absent' };
  const n = Number(raw);
  return n >= 0 ? { kind: 'ok', value: n } : { kind: 'invalid', message: STALE_AFTER_USAGE };
}

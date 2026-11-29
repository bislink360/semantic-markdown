import { own } from './util';

/**
 * Semantic Markdown spec version metadata (Spec v1 was removed; every document reads with spec v2 rules).
 * Front matter `smd: 2` is accepted, missing `smd` reads as v2 silently, `smd: 1` reads as v2 with a
 * `frontmatter/version` warning (fixable to `smd: 2`), and numbers above {@link LATEST_SPEC} warn as newer.
 */

/** The spec version this tool implements. */
export type SpecVersion = 2;

/** The newest spec version this tool knows. */
export const LATEST_SPEC = 2 satisfies SpecVersion;

/** Every spec version this tool has rules for. */
export const SPEC_VERSIONS: readonly SpecVersion[] = [2];

/**
 * How a document's `smd` value reads:
 * - `missing`: no `smd` key (reads as v2, no diagnostic)
 * - `valid`: `smd: 2`
 * - `legacy`: `smd: 1` (reads as v2, warns with fix to `smd: 2`)
 * - `newer`: a whole number above {@link LATEST_SPEC} (reads as v2, warns)
 * - `invalid`: anything else (reads as v2, warns with fix to `smd: 2`)
 */
export type SpecStatus = 'missing' | 'valid' | 'legacy' | 'newer' | 'invalid';

export interface SpecReading {
  /** The rules the document is read with (always 2). */
  version: SpecVersion;
  status: SpecStatus;
  /** The whole number the document declares, for `valid`, `legacy` and `newer`. */
  declared?: number;
}

/** What a render env says about typography: renderSmd and the plugin set it from front matter `typography: true`. */
export interface SpecEnv {
  smdSpec?: SpecVersion;
  /** The document's front matter says `typography: true`, enabling typographic replacements. */
  smdTypography?: boolean;
}

const DIGITS = /^\d+$/;
const KEY = 'smd';

/** Whether `value` is a spec version this tool has rules for. */
export function isSpecVersion(value: unknown): value is SpecVersion {
  return value === 2;
}

/** How an `smd` front matter value reads (`undefined`: no key). Always reads with v2 rules. */
export function readSpec(value: unknown): SpecReading {
  if (value === undefined) return { version: LATEST_SPEC, status: 'missing' };
  const declared = wholeNumber(value);
  if (declared === undefined) return { version: LATEST_SPEC, status: 'invalid' };
  if (declared > LATEST_SPEC) return { version: LATEST_SPEC, status: 'newer', declared };
  if (declared < LATEST_SPEC) return { version: LATEST_SPEC, status: 'legacy', declared };
  return { version: LATEST_SPEC, status: 'valid', declared };
}

/** A positive whole number, or a string of digits that is one; undefined for anything else. */
function wholeNumber(value: unknown): number | undefined {
  const n = typeof value === 'string' && DIGITS.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined;
}

/** The `smd` value of parsed front matter, if it has the key. */
const smdValue = (data: Readonly<Record<string, unknown>> | undefined): unknown => (data ? own(data, KEY) : undefined);

/** Every document reads with spec v2 rules. */
export function specVersion(_source?: string | Readonly<Record<string, unknown>>): SpecVersion {
  return LATEST_SPEC;
}

/**
 * Whether front matter declares a spec version (`smd: 1`, `smd: 2`, or a newer whole number).
 * Used by VS Code's built-in Markdown preview gate.
 */
export function declaresSpec(data: Readonly<Record<string, unknown>> | undefined): boolean {
  const { status } = readSpec(smdValue(data));
  return status === 'valid' || status === 'legacy' || status === 'newer';
}

/** What an inline render inside a render passes along so it preserves typography (`{ smdSpec: 2, smdTypography }`). */
export function specEnv(env: unknown): SpecEnv {
  const spec: SpecEnv = { smdSpec: LATEST_SPEC };
  if ((env as SpecEnv | null | undefined)?.smdTypography === true) spec.smdTypography = true;
  return spec;
}

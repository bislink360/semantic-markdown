import type { FrontMatter } from './frontmatter';
import type { RuleCode } from './ruleCodes';

/**
 * Shared validation types, context, and canonical diagnostic reporter.
 * Kept in CORE_L1 so rule modules never type-import upward into validate.ts (L2).
 */

export type Severity = 'error' | 'warning' | 'info' | 'hint';

export type RuleSetting = 'off' | Severity;
export type RuleSettings = Record<string, RuleSetting>;

export interface Fix {
  line: number;
  column: number;
  endColumn: number;
  replacement: string;
  title: string;
}

export interface Diagnostic {
  /** Zero-based line. */
  line: number;
  /** Zero-based start column. */
  column: number;
  /** Zero-based end column (exclusive). */
  endColumn: number;
  severity: Severity;
  /** Stable rule id, e.g. "container/unknown". Useful for agents and CI filters. */
  code: string;
  message: string;
  /** A machine-applicable fix: replace [column, endColumn) on `line` with `replacement`. */
  fix?: Fix;
  /** `view-fidelity`: the agent view would differ from the source (R7). Such a diagnostic is an error. */
  class?: 'view-fidelity';
}

export interface ValidateOptions {
  /** Return true when a path (relative to the document) exists. Omit to skip link checks. */
  fileExists?: (relativePath: string) => boolean;
  /** Read a file relative to the document, for checking `file="…" lines="…"` embeds and `:::include` blocks. */
  readFile?: (relativePath: string) => string | undefined;
  /** "Today" as YYYY-MM-DD for overdue and stale checks. Defaults to the current date. */
  today?: string;
  /**
   * Report `frontmatter/stale` when `updated` is more than this many days before today and the
   * status is not archived or deprecated. Default 180; 0 turns the check off.
   */
  staleAfterDays?: number;
  /**
   * Rule settings, e.g. from `smd.config.json`: `{ "link/missing-file": "off", "frontmatter/*": "hint" }`.
   * Inline `<!-- smd-disable… -->` comments are always honored.
   */
  rules?: RuleSettings;
}

export type Push = (
  line: number,
  column: number,
  endColumn: number,
  severity: Severity,
  code: RuleCode | (string & {}),
  message: string,
  fix?: Fix,
) => void;

export interface ValidationContext {
  readonly text: string;
  readonly lines: string[];
  readonly frontMatter: FrontMatter;
  readonly bodyStart: number;
  readonly options: ValidateOptions;
  readonly today: string;
  readonly diagnostics: Diagnostic[];
  readonly push: Push;
  readonly isCode: (line: number) => boolean;
  readonly isMath: (line: number) => boolean;
}

export type DiagnosticRule = (ctx: ValidationContext) => void;

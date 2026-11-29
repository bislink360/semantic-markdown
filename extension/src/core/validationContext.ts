import type { FrontMatter } from './frontmatter';
import type { RuleCode } from './rules';
import type { Diagnostic, Fix, Severity, ValidateOptions } from './validate';

/**
 * Shared validation context and canonical diagnostic reporter (`CE3`, `t-39`).
 * Unifies the `Push` signature across `validate.ts`, `semanticCheck.ts`,
 * `v2Hints.ts`, `tableCheck.ts`, and `includeCheck.ts`.
 */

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

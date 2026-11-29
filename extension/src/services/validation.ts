import { checkMermaid, hasMermaidFence, validateSmd, type Diagnostic, type MermaidParse, type RuleSettings } from '../core';

/** Host-neutral options for validating a single .smd document, optionally with Mermaid syntax checking. */
export interface DocumentValidationOptions {
  rules?: RuleSettings;
  today?: string;
  staleAfterDays?: number;
  readFile?: (relativePath: string) => string | undefined;
  fileExists?: (relativePath: string) => boolean;
  /** Direct Mermaid parser or lazy loader (invoked only when the document contains a mermaid fence). */
  parse?: MermaidParse;
  loadMermaid?: () => MermaidParse | undefined;
}

/**
 * Two-phase validation for interactive hosts (VS Code, LSP): computes synchronous diagnostics immediately,
 * calls `onSync`, and then checks Mermaid diagrams asynchronously only when a mermaid fence is present.
 * Returns the full sorted diagnostics array (or only sync diagnostics when no Mermaid errors were added).
 */
export async function validateDocumentProgressive(
  text: string,
  options: DocumentValidationOptions,
  onSync?: (syncDiagnostics: Diagnostic[]) => void,
  onMermaidError?: (error: unknown) => void,
): Promise<{ sync: Diagnostic[]; mermaid: Diagnostic[]; all: Diagnostic[] }> {
  const { rules, today, staleAfterDays, readFile, fileExists } = options;
  const sync = validateSmd(text, { fileExists, readFile, today, staleAfterDays, rules });
  onSync?.(sync);
  let mermaid: Diagnostic[] = [];
  if (hasMermaidFence(text)) {
    const parse = options.parse ?? options.loadMermaid?.();
    if (parse) {
      try {
        mermaid = await checkMermaid(text, parse, rules);
      } catch (err) {
        if (onMermaidError) onMermaidError(err);
        else throw err;
      }
    }
  }
  const all = mermaid.length
    ? [...sync, ...mermaid].sort((a, b) => a.line - b.line || a.column - b.column)
    : sync;
  return { sync, mermaid, all };
}

/**
 * Validate a single `.smd` document and, when it contains a `mermaid` fence and a parser is available, append
 * Mermaid syntax diagnostics. Returns diagnostics sorted in source order `(line, column)`.
 */
export async function validateDocument(text: string, options: DocumentValidationOptions): Promise<Diagnostic[]> {
  return (await validateDocumentProgressive(text, options)).all;
}

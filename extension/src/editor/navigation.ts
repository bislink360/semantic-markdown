import { encodeAnchor, headingAt, linksToAnchor, renameHeading } from '../core/anchors';
import { anchorNames } from '../core/headingAliases';
import {
  idReferences, idUseAt, namingUses, renameIdEdits, useTarget,
  type IdDocument, type IdTargetRef, type IdUse,
} from '../core/idRefs';
import { parseSmd, withParses } from '../core/parse';
import { documentSymbols, type SmdSymbol } from '../core/symbols';

/**
 * Host-agnostic editor navigation, references, rename and outline shared by VS Code (`language.ts`) and
 * the Language Server (`lsp.ts`). Uses UTF-16 line/column indices; adapters map keys to URIs and convert
 * encodings as needed.
 */

export interface EditorRange {
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

export interface EditorLocation extends EditorRange {
  readonly key: string;
}

export interface EditorTextEdit extends EditorRange {
  readonly key: string;
  readonly newText: string;
}

export interface EditorWorkspace {
  readonly docs: readonly IdDocument[];
  /** Resolve `relativePath` (or `''` for self) from document `fromKey` to its workspace key. */
  readonly resolve: (fromKey: string, relativePath: string) => string | undefined;
}

export type EditorTarget =
  | { readonly kind: 'id'; readonly self: string; readonly use: IdUse; readonly target: IdTargetRef }
  | { readonly kind: 'heading'; readonly self: string; readonly line: number; readonly start: number; readonly end: number; readonly text: string; readonly target: IdTargetRef };

/** Cheap cursor-only check before scanning a workspace: true when the cursor sits on an id use or a heading. */
export function hasNavigationTarget(text: string, line: number, column: number): boolean {
  return Boolean(idUseAt(text, line, column) || headingAt(text, line));
}

/** Resolve the block id or heading under `(line, column)` in document `selfKey`. */
export function resolveTarget(
  ws: EditorWorkspace,
  selfKey: string,
  text: string,
  line: number,
  column: number,
): EditorTarget | undefined {
  const use = idUseAt(text, line, column);
  if (use) {
    const target = useTarget(selfKey, use, ws.resolve);
    return target ? { kind: 'id', self: selfKey, use, target } : undefined;
  }
  const heading = headingAt(text, line);
  if (!heading) return undefined;
  return {
    kind: 'heading',
    self: selfKey,
    line,
    start: heading.start,
    end: heading.end,
    text: heading.text,
    target: { key: selfKey, id: heading.slug },
  };
}

/** Find every reference in `ws` to the block id or heading under `(line, column)`. */
export function findReferences(
  ws: EditorWorkspace,
  selfKey: string,
  text: string,
  line: number,
  column: number,
  includeDeclaration = true,
): EditorLocation[] {
  return withParses(() => {
    const found = resolveTarget(ws, selfKey, text, line, column);
    if (!found) return [];
    const targetDoc = ws.docs.find((d) => d.key === found.target.key);
    const locations: EditorLocation[] = [];
    if (found.kind === 'heading' && includeDeclaration) {
      locations.push({ key: selfKey, line, start: found.start, end: found.end });
    }
    const names = targetDoc ? anchorNames(targetDoc.text, found.target.id) : [found.target.id];
    for (const id of names) {
      for (const { key, use } of idReferences(ws.docs, { key: found.target.key, id }, ws.resolve, includeDeclaration && found.kind === 'id')) {
        locations.push({ key, line: use.line, start: use.column, end: use.endColumn });
      }
    }
    if (found.kind === 'id' && includeDeclaration && targetDoc) {
      const heading = parseSmd(targetDoc.text).headings.find((h) => names.includes(h.slug));
      if (heading && !locations.some((l) => l.key === targetDoc.key && l.line === heading.line)) {
        const hr = headingAt(targetDoc.text, heading.line);
        if (hr) locations.push({ key: targetDoc.key, line: heading.line, start: hr.start, end: hr.end });
      }
    }
    return locations;
  });
}

export type PrepareRenameResult =
  | { readonly kind: 'ok'; readonly range: EditorRange; readonly placeholder: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'error'; readonly error: string };

/** Validate whether `(line, column)` can be renamed, returning its highlight range and initial text. */
export function prepareRenameTarget(
  ws: EditorWorkspace,
  selfKey: string,
  text: string,
  line: number,
  column: number,
): PrepareRenameResult {
  const found = resolveTarget(ws, selfKey, text, line, column);
  if (!found) return { kind: 'none' };
  if (found.kind === 'heading') {
    return { kind: 'ok', range: { line, start: found.start, end: found.end }, placeholder: found.text };
  }
  const check = renameIdEdits(ws.docs, found.target, found.use.id, ws.resolve, { key: selfKey, line, column });
  if ('error' in check) return { kind: 'error', error: check.error };
  return { kind: 'ok', range: { line: found.use.line, start: found.use.column, end: found.use.endColumn }, placeholder: found.use.id };
}

export const RENAME_USAGE = 'Rename a heading, or a block id ({#R1}, verifies=R1, :ref[R1]), to update every reference to it.';

export type ComputeRenameResult =
  | { readonly kind: 'ok'; readonly edits: EditorTextEdit[] }
  | { readonly kind: 'error'; readonly error: string };

/** Compute every text edit across `ws` to rename the block id or heading at `(line, column)`. */
export function computeRenameEdits(
  ws: EditorWorkspace,
  selfKey: string,
  text: string,
  line: number,
  column: number,
  newName: string,
): ComputeRenameResult {
  const found = resolveTarget(ws, selfKey, text, line, column);
  if (!found) return { kind: 'error', error: RENAME_USAGE };
  if (found.kind === 'id') {
    const result = renameIdEdits(ws.docs, found.target, newName.trim(), ws.resolve, { key: selfKey, line, column });
    if ('error' in result) return { kind: 'error', error: result.error };
    return {
      kind: 'ok',
      edits: result.edits.map((e) => ({ key: e.key, line: e.line, start: e.column, end: e.endColumn, newText: e.newText })),
    };
  }
  const renamed = renameHeading(text, line, newName);
  if (!renamed) return { kind: 'ok', edits: [] };
  const sourceLine = text.split(/\r?\n/)[line] ?? '';
  const suffixLen = sourceLine.length - found.end;
  const edits: EditorTextEdit[] = [{
    key: selfKey,
    line,
    start: found.start,
    end: found.end,
    newText: renamed.lineText.slice(found.start, renamed.lineText.length - suffixLen),
  }];
  if (!renamed.changes.length) return { kind: 'ok', edits };
  for (const doc of ws.docs) {
    const pointsHere = (rel: string) => ws.resolve(doc.key, rel) === selfKey;
    for (const { from, to } of renamed.changes) {
      for (const l of linksToAnchor(doc.text, from, pointsHere)) {
        if (doc.key === selfKey && l.line === line && l.column >= found.start && l.column < found.end) continue;
        edits.push({ key: doc.key, line: l.line, start: l.column, end: l.endColumn, newText: encodeAnchor(l.raw, to) });
      }
      for (const u of namingUses(doc.text, from, pointsHere)) {
        if (doc.key === selfKey && u.line === line && u.column >= found.start && u.column < found.end) continue;
        edits.push({ key: doc.key, line: u.line, start: u.column, end: u.endColumn, newText: to });
      }
    }
  }
  return { kind: 'ok', edits };
}

/** Unified document outline symbols (headings, decisions, risks, requirements, API endpoints, etc.). */
export function documentOutline(text: string): SmdSymbol[] {
  return documentSymbols(text);
}

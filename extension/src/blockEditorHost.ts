// Shared VS Code host adapter for `BlockEditorSession`, used by both the standalone Block Editor custom editor
// (`blockEditor.ts`) and the embedded `Edit` tab inside the Preview panel (`preview.ts`).
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  BlockEditorSession,
  type BlockEditorStatus,
  type DiagnosticSeverity,
  type DocumentPort,
  type HostMessage,
  type LineDiagnostic,
  type QuickFix,
  type SessionMessage,
} from './blockEditorSession';
import { renderBlocks, segmentSmd } from './core/blocks';
import { scanInline } from './core/inlineEdit';
import type { RenderOptions } from './core/render';
import type { LineRange } from './core/sourceEdit';
import { readTable } from './core/tableEdit';
import { blockTemplates, type Snippet } from './core/templates';
import { imageBaseName, imageMarkdown } from './editing';
import { freeName, targetFolder } from './editorFeatures';
import { reviewAuthor } from './webviewActions';
import snippets from '../snippets/smd.json';

const FLUSH_TIMEOUT = 1000;
const DIAGNOSTICS_WAIT = 1000;

const SEVERITIES: ReadonlyMap<vscode.DiagnosticSeverity, DiagnosticSeverity> = new Map([
  [vscode.DiagnosticSeverity.Error, 'error'],
  [vscode.DiagnosticSeverity.Warning, 'warning'],
]);

/** A code action the editor offers: a quick fix with an edit, no command, not disabled. */
function isEditFix(action: vscode.CodeAction | vscode.Command): action is vscode.CodeAction & { edit: vscode.WorkspaceEdit } {
  if (typeof action.command === 'string') return false;
  const fix = action as vscode.CodeAction;
  return !!fix.edit && !fix.command && !fix.disabled && !!fix.kind && vscode.CodeActionKind.QuickFix.contains(fix.kind);
}

/** A code action as the session sees it: where it writes in this document, whether elsewhere, and how to apply it. */
function quickFix(action: vscode.CodeAction & { edit: vscode.WorkspaceEdit }, uri: vscode.Uri): QuickFix {
  const entries = action.edit.entries();
  const here = entries.filter(([u]) => u.toString() === uri.toString());
  const resources = new Set(entries.map(([u]) => u.toString()));
  const position = (p: vscode.Position) => ({ line: p.line, character: p.character });
  return {
    title: action.title,
    edits: here.flatMap(([, edits]) => edits.map((e) => ({ start: position(e.range.start), end: position(e.range.end) }))),
    elsewhere: here.length !== entries.length || action.edit.size > resources.size,
    diagnostics: (action.diagnostics ?? []).map((d) => d.range.start.line),
    apply: () => vscode.workspace.applyEdit(action.edit),
  };
}

/** The TextDocument as blockEditorSession.ts sees it. */
function documentPort(document: vscode.TextDocument): DocumentPort {
  return {
    getText: () => document.getText(),
    get version() {
      return document.version;
    },
    get eol() {
      return document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    },
    applyEdits: (edits) => {
      const edit = new vscode.WorkspaceEdit();
      for (const e of edits) {
        edit.replace(document.uri, new vscode.Range(document.positionAt(e.from), document.positionAt(e.to)), e.insert);
      }
      return vscode.workspace.applyEdit(edit);
    },
  };
}

export interface BlockEditorHostOptions {
  renderOptions: () => RenderOptions;
  themePref: (frontMatter: Record<string, unknown>) => string;
  post: (message: HostMessage) => void;
  onDiagnosticsChanged?: () => void;
  isVisible: () => boolean;
}

/** Bridges a `BlockEditorSession` to a live VS Code `TextDocument`, diagnostics, code actions, and image saves. */
export class BlockEditorHost implements vscode.Disposable {
  readonly session: BlockEditorSession;
  private readonly disposables: vscode.Disposable[] = [];
  private diagnosed: number;
  private readonly diagnosedWaiters: (() => void)[] = [];

  constructor(
    private readonly document: vscode.TextDocument,
    private readonly opts: BlockEditorHostOptions,
  ) {
    this.diagnosed = document.version;
    this.session = new BlockEditorSession(documentPort(document), {
      quickFixes: (range) => this.quickFixes(range),
      saveImage: (bytes, extension, name) => this.saveImage(bytes, extension, name),
      render: (text) => renderBlocks(text, { ...opts.renderOptions(), inlineIndex: true }),
      scan: (lines, spec) => scanInline(lines, { allowHtml: opts.renderOptions().allowHtml, spec }),
      table: (lines) => readTable(lines, { allowHtml: opts.renderOptions().allowHtml }),
      segment: (text) => segmentSmd(text, opts.renderOptions()),
      templates: blockTemplates(snippets as Record<string, Snippet>),
      post: (message) => opts.post(message),
      diagnostics: () => this.diagnostics(),
      themePref: opts.themePref,
      title: path.basename(document.fileName, path.extname(document.fileName)),
      reviewer: () => reviewAuthor(),
    });

    const uri = document.uri.toString();
    this.disposables.push(
      vscode.languages.onDidChangeDiagnostics((e) => {
        if (!e.uris.some((u) => u.toString() === uri)) return;
        this.diagnosed = document.version;
        this.diagnosedWaiters.splice(0).forEach((resolve) => resolve());
        opts.onDiagnosticsChanged?.();
      }),
      vscode.workspace.onWillSaveTextDocument((e) => {
        if (e.document === document && opts.isVisible()) e.waitUntil(this.session.flush(FLUSH_TIMEOUT));
      }),
    );
  }

  recordChange(version: number, changes: readonly vscode.TextDocumentContentChangeEvent[]): void {
    this.session.recordChange(
      version,
      changes.map((c) => ({
        startLine: c.range.start.line,
        startCharacter: c.range.start.character,
        endLine: c.range.end.line,
        endCharacter: c.range.end.character,
        text: c.text,
      })),
    );
  }

  handle(message: SessionMessage): Promise<void> {
    return this.session.handle(message);
  }

  update(): void {
    this.session.update();
  }

  flush(): Promise<void> {
    return this.opts.isVisible() ? this.session.flush(FLUSH_TIMEOUT) : Promise.resolve();
  }

  status(): BlockEditorStatus {
    return this.session.status();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  private diagnostics(): LineDiagnostic[] {
    return vscode.languages.getDiagnostics(this.document.uri).map((d) => ({
      line: d.range.start.line,
      message: d.message,
      severity: SEVERITIES.get(d.severity) ?? 'info',
    }));
  }

  private async quickFixes(range: LineRange): Promise<QuickFix[]> {
    await this.diagnosticsCurrent();
    const doc = this.document;
    const last = Math.min(Math.max(range.start, range.end - 1), doc.lineCount - 1);
    const lines = new vscode.Range(range.start, 0, last, doc.lineAt(last).text.length);
    const actions = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[] | undefined>(
      'vscode.executeCodeActionProvider',
      doc.uri,
      lines,
      vscode.CodeActionKind.QuickFix.value,
    );
    return (actions ?? []).filter(isEditFix).map((action) => quickFix(action, doc.uri));
  }

  private async saveImage(
    bytes: Uint8Array,
    extension: string,
    name: string | undefined,
  ): Promise<{ markdown: string; path: string } | { refused: string }> {
    const doc = this.document;
    if (doc.uri.scheme !== 'file') return { refused: 'Save the document first: images are saved in a folder next to it.' };
    try {
      const folder = targetFolder(doc);
      const file = await freeName(folder, imageBaseName(doc.uri.fsPath, name, new Date()), extension, new Set());
      const target = path.join(folder, file);
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(folder));
      await vscode.workspace.fs.writeFile(vscode.Uri.file(target), bytes);
      return { markdown: imageMarkdown(doc.uri.fsPath, target), path: vscode.workspace.asRelativePath(target) };
    } catch (error) {
      return { refused: `The image could not be saved: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  private diagnosticsCurrent(): Promise<void> {
    if (this.diagnosed === this.document.version) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, DIAGNOSTICS_WAIT);
      this.diagnosedWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

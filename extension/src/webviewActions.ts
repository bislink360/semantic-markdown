// What a Semantic Markdown webview (the preview, the Block Editor) asks the extension to do for it.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadRuleConfig } from './config';
import {
  actionNeedsActor,
  applyInteractiveAction,
  newValidationErrors,
  updateContainerBlock,
  type ContainerBlockUpdate,
  type InteractiveAction,
  type InteractiveKind,
} from './core/interactiveEdit';
import { normalizeActor } from './core/review';
import { minimalEdit } from './core/sourceEdit';
import { taskCheckbox } from './editing';
import { existsFor, readerFor } from './files';
import { followLink, type LinkContext } from './linkPolicy';

/** Configured reviewer handle (`@name`) from `smd.review.author`, if valid. */
export function configuredReviewAuthor(): string | undefined {
  const config = vscode.workspace.getConfiguration('smd.review');
  return normalizeActor(config.get<string>('author', ''));
}

/**
 * The name review transitions record (`by=`): the `smd.review.author` setting, else asked once with an input box and
 * kept in that setting. Undefined when the user cancels or gives none.
 */
export async function reviewAuthor(): Promise<string | undefined> {
  const existing = configuredReviewAuthor();
  if (existing) return existing;
  const config = vscode.workspace.getConfiguration('smd.review');
  const typed = await vscode.window.showInputBox({
    title: 'Your name for review records',
    prompt: 'Answers, comments and review actions record who did them (by=…). Saved in smd.review.author.',
    placeHolder: '@name',
    validateInput: (value) => (normalizeActor(value) ? undefined : 'One word, like @maya.'),
  });
  const name = normalizeActor(typed);
  if (name) await config.update('author', name, vscode.ConfigurationTarget.Global);
  return name;
}

export interface DocumentInteractiveOptions {
  version: number;
  line: number;
  kind: InteractiveKind;
  action: InteractiveAction;
  text?: string;
  /** Optional explicit reviewer handle (used by tests); otherwise read from `smd.review.author` or prompted. */
  by?: string;
  today?: string;
}

/**
 * Execute an interactive semantic transition on `document` as one undoable `WorkspaceEdit`, guarded by document
 * version matching and syntax/semantic error validation.
 */
export async function applyDocumentInteractiveAction(
  document: vscode.TextDocument,
  request: DocumentInteractiveOptions,
): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> {
  if (document.version !== request.version) {
    return { ok: false, error: 'The document changed since the preview rendered; try again.' };
  }
  const needsActor = actionNeedsActor(request.kind, request.action, request.text);
  const by =
    normalizeActor(request.by) ??
    (needsActor ? await reviewAuthor() : configuredReviewAuthor());
  if (needsActor && !by) {
    return {
      ok: false,
      error: 'Set your name for review (Semantic Markdown › Review: Author) to record this action.',
    };
  }
  if (document.version !== request.version) {
    return { ok: false, error: 'The document changed while entering your review name; try again.' };
  }

  const before = document.getText();
  const result = applyInteractiveAction(before, {
    line: request.line,
    kind: request.kind,
    action: request.action,
    by,
    text: request.text,
    today: request.today,
  });
  if (!result.ok) return { ok: false, error: result.error };

  const rules = document.uri.scheme === 'file' ? loadRuleConfig(document.uri.fsPath).rules : undefined;
  const allowOpenReview =
    request.action === 'comment' ||
    ((request.action === 'accept' || request.action === 'reject') && Boolean(request.text?.trim())) ||
    (request.action === 'reopen' && (request.kind === 'comment' || request.kind === 'suggestion'));
  const addedErrors = newValidationErrors(
    before,
    result.text,
    {
      rules,
      readFile: readerFor(document),
      fileExists: existsFor(document),
      today: request.today,
    },
    allowOpenReview,
  );
  if (addedErrors.length > 0) {
    const first = addedErrors[0]!;
    return {
      ok: false,
      error: `Refused because it would introduce a validation error on line ${first.line + 1}: ${first.message} (${first.code}).`,
    };
  }

  const diff = minimalEdit(before, result.text);
  if (diff) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(diff.from), document.positionAt(diff.to)),
      diff.insert,
    );
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) return { ok: false, error: 'The edit could not be applied to the document.' };
  }
  return { ok: true, message: result.message, version: document.version };
}

export interface DocumentBlockEditOptions extends ContainerBlockUpdate {
  version: number;
  today?: string;
}

/**
 * Surgically update a semantic container block's attributes, title, and/or body from the Preview quick-editor as one
 * undoable `WorkspaceEdit`, guarded by document version matching and syntax/semantic error validation.
 */
export async function applyDocumentBlockEdit(
  document: vscode.TextDocument,
  request: DocumentBlockEditOptions,
): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> {
  if (document.version !== request.version) {
    return { ok: false, error: 'The document changed since the preview rendered; try again.' };
  }
  const before = document.getText();
  const result = updateContainerBlock(before, {
    line: request.line,
    kind: request.kind,
    title: request.title,
    attrs: request.attrs,
    body: request.body,
  });
  if (!result.ok) return { ok: false, error: result.error };

  const rules = document.uri.scheme === 'file' ? loadRuleConfig(document.uri.fsPath).rules : undefined;
  const addedErrors = newValidationErrors(before, result.text, {
    rules,
    readFile: readerFor(document),
    fileExists: existsFor(document),
    today: request.today,
  });
  if (addedErrors.length > 0) {
    const first = addedErrors[0]!;
    return {
      ok: false,
      error: `Refused because it would introduce a validation error on line ${first.line + 1}: ${first.message} (${first.code}).`,
    };
  }

  const diff = minimalEdit(before, result.text);
  if (diff) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(diff.from), document.positionAt(diff.to)),
      diff.insert,
    );
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) return { ok: false, error: 'The edit could not be applied to the document.' };
  }
  return { ok: true, message: result.message, version: document.version };
}

/** Tick or untick the task checkbox on `line` of the document; nothing when that line has none. */
export async function toggleTask(document: vscode.TextDocument, line: number): Promise<void> {
  if (line < 0 || line >= document.lineCount) return;
  const box = taskCheckbox(document.lineAt(line).text);
  if (!box) return;
  const edit = new vscode.WorkspaceEdit();
  const pos = new vscode.Position(line, box.column);
  edit.replace(document.uri, new vscode.Range(pos, pos.translate(0, 1)), box.done ? ' ' : 'x');
  await vscode.workspace.applyEdit(edit);
}

/** Show the document in a text editor with the cursor on `line`. */
export async function revealLine(document: vscode.TextDocument, line: number): Promise<void> {
  const visible = vscode.window.visibleTextEditors.find((e) => e.document === document);
  const editor = await vscode.window.showTextDocument(document, visible?.viewColumn ?? vscode.ViewColumn.One);
  const pos = new vscode.Position(line, 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/**
 * Follow a link clicked in the page under the one link policy (linkPolicy.ts): web and mail links outside VS Code,
 * files inside the workspace in an editor, anything else refused with a message that shows the link.
 */
export async function openLink(document: vscode.TextDocument, href: unknown): Promise<void> {
  await followLink(href, linkContext(document), {
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
    openFile: (file) => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), vscode.ViewColumn.One),
    refuse: (message) => vscode.window.showInformationMessage(message),
    missing: (message) => vscode.window.showWarningMessage(message),
  });
}

/** Relative links resolve against the document; files may be in a workspace folder, or beside a document in none. */
export function linkContext(document: vscode.TextDocument): LinkContext {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  if (document.uri.scheme !== 'file') return { roots: folders };
  const documentDir = path.dirname(document.uri.fsPath);
  return { documentDir, roots: vscode.workspace.getWorkspaceFolder(document.uri) ? folders : [documentDir] };
}

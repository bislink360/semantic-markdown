import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CONFIG_FILES, loadRuleConfig, type LoadedConfig } from './config';
import { existsFor, readerFor } from './files';
import { DiagnosticSchedule } from './diagnosticSchedule';
import { loadMermaidParser } from './mermaidLoader';
import { validateDocumentProgressive } from './services/validation';
import {
  CALLOUT_TYPES, CONTAINERS, INLINE_DIRECTIVES, NAMED_COLORS, SIZE_VALUES,
  STYLE_KEYS, WEIGHT_VALUES, FONT_VALUES, ALIGN_VALUES, TEXT_STYLE_VALUES, MERMAID_TYPES, VARIABLE_SYNTAX,
  formatSmd, FRONTMATTER_SCHEMA, frontMatterValues, parseFrontMatter, parseSmd, specVersion, type Diagnostic, type SpecVersion,
} from './core';
import { closeContainers } from './core/containers';
import {
  anchorTargets, findLinks, isDocumentPath, linkAt, pathCompletionContext, splitTarget, type LinkCompletionContext,
} from './core/links';
import { encodeAnchor, headingAt, linksToAnchor, renameHeading } from './core/anchors';
import { anchorNames, anchorOrAliasLine, headingAlias } from './core/headingAliases';
import {
  idDefinitionLines, idHover, idReferences, idUseAt, idUses, namingUses, renameIdEdits, useTarget, type IdDocument, type IdUse,
} from './core/idRefs';
import { blockquoteToCallout, containerAt, isCallout, wrapLines, type LineEdit } from './core/refactors';
import { footnoteAt, footnoteLabelPrefix, footnoteLabels, footnoteText } from './core/footnotes';
import { frontMatterProperty } from './core/frontmatterSchema';
import { termHover } from './core/glossary';
import { documentPreview, documentSymbols, embedPreview, fuzzyMatch, sectionExcerpt, type SmdSymbol } from './core/symbols';
import { codeLines, lazyLineSet } from './core/parse';
import { idChoices } from './core/semanticTags';
import { own } from './core/util';
import { variableCompletion, variableHover, type VariableCompletion } from './core/variables';

const SELECTOR: vscode.DocumentSelector = { language: 'smd' };

const SEVERITY: Record<Diagnostic['severity'], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

/** Keeps the core diagnostic (with its fix) next to the VS Code one. */
const fixes = new WeakMap<vscode.Diagnostic, NonNullable<Diagnostic['fix']>>();

function toVscodeDiagnostic(d: Diagnostic): vscode.Diagnostic {
  const diag = new vscode.Diagnostic(new vscode.Range(d.line, d.column, d.line, d.endColumn), d.message, SEVERITY[d.severity]);
  diag.source = 'smd';
  diag.code = d.code;
  if (d.fix) fixes.set(diag, d.fix);
  return diag;
}

export class SmdDiagnostics implements vscode.Disposable {
  readonly collection = vscode.languages.createDiagnosticCollection('smd');
  /** Problems in smd.config.json / .smdrc files, shown on those files. */
  private readonly configProblems = vscode.languages.createDiagnosticCollection('smd-config');
  /** Re-validation after edits; closing a document cancels it (diagnosticSchedule.ts). */
  private readonly pending = new DiagnosticSchedule<vscode.TextDocument>((d) => void this.update(d));
  private readonly disposables: vscode.Disposable[] = [];
  private configs = new Map<string, LoadedConfig>();

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(`**/{${CONFIG_FILES.join(',')}}`);
    const reload = () => {
      this.configs = new Map();
      this.configProblems.clear();
      vscode.workspace.textDocuments.forEach((d) => void this.update(d));
    };
    this.disposables.push(
      watcher, watcher.onDidCreate(reload), watcher.onDidChange(reload), watcher.onDidDelete(reload),
      vscode.workspace.onDidOpenTextDocument((d) => void this.update(d)),
      vscode.workspace.onDidChangeTextDocument((e) => this.schedule(e.document)),
      vscode.workspace.onDidCloseTextDocument((d) => {
        this.pending.close(d);
        this.collection.delete(d.uri);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('smd.validation')) vscode.workspace.textDocuments.forEach((d) => void this.update(d));
      }),
    );
    vscode.workspace.textDocuments.forEach((d) => void this.update(d));
  }

  schedule(document: vscode.TextDocument): void {
    this.pending.schedule(document);
  }

  /**
   * Validate a document. Problems appear at once; Mermaid syntax errors are added when parsing
   * finishes, unless the document changed in the meantime. Resolves to the number of errors.
   */
  async update(document: vscode.TextDocument): Promise<number> {
    // A closed document keeps no diagnostics, even when a run was already on its way.
    if (document.languageId !== 'smd' || document.isClosed) return 0;
    const config = vscode.workspace.getConfiguration('smd.validation', document.uri);
    if (!config.get<boolean>('enabled', true)) {
      this.collection.delete(document.uri);
      return 0;
    }
    const fileExists = config.get<boolean>('checkLinks', true) ? existsFor(document) : undefined;
    const text = document.getText();
    const version = document.version;
    const rules = document.uri.scheme === 'file' ? this.rulesFor(document.uri.fsPath) : undefined;
    let items: vscode.Diagnostic[] = [];
    const result = await validateDocumentProgressive(
      text,
      {
        fileExists,
        readFile: readerFor(document),
        rules,
        staleAfterDays: config.get<number>('staleAfterDays', 180),
        loadMermaid: config.get<boolean>('mermaid', true) ? loadMermaidParser : undefined,
      },
      (sync) => {
        items = sync.map(toVscodeDiagnostic);
        this.collection.set(document.uri, items);
      },
    );
    if (result.mermaid.length) {
      if (document.isClosed || document.version !== version) return 0;
      items = result.all.map(toVscodeDiagnostic);
      this.collection.set(document.uri, items);
    }
    return items.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length;
  }

  /** Rule settings from the nearest config file; its problems are shown on the config file. */
  private rulesFor(file: string) {
    const config = loadRuleConfig(file, this.configs);
    if (config.file && config.problems.length) {
      this.configProblems.set(vscode.Uri.file(config.file), config.problems.map((p) => {
        const diag = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), p, vscode.DiagnosticSeverity.Warning);
        diag.source = 'smd';
        return diag;
      }));
    }
    return config.rules;
  }

  dispose(): void {
    this.pending.dispose();
    this.collection.dispose();
    this.configProblems.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}

class QuickFixProvider implements vscode.CodeActionProvider {
  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diag of context.diagnostics) {
      if (diag.code === 'alert/caution') {
        actions.push(...cautionFixes(document, diag));
        continue;
      }
      const fix = fixes.get(diag);
      if (!fix) continue;
      const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, new vscode.Range(fix.line, fix.column, fix.line, fix.endColumn), fix.replacement);
      action.diagnostics = [diag];
      action.isPreferred = true;
      actions.push(action);
    }
    return actions;
  }
}

/**
 * The two fixes of `alert/caution`: the whole `> [!CAUTION]` blockquote as a `:::danger` container (preferred: it is
 * what the alert already means) or as a `:::warning` when the text is only a caveat (6.0.0).
 */
function cautionFixes(document: vscode.TextDocument, diag: vscode.Diagnostic): vscode.CodeAction[] {
  const quote = blockquoteToCallout(document.getText(), diag.range.start.line);
  if (!quote) return [];
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const range = new vscode.Range(quote.edit.startLine, 0, quote.edit.endLine, document.lineAt(quote.edit.endLine).text.length);
  return (['danger', 'warning'] as const).map((type) => {
    const action = new vscode.CodeAction(`Convert the [!CAUTION] alert to :::${type}`, vscode.CodeActionKind.QuickFix);
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(document.uri, range, [`:::${type}`, ...quote.edit.lines.slice(1)].join(eol));
    action.diagnostics = [diag];
    action.isPreferred = type === 'danger';
    return action;
  });
}

// Refactorings: wrap in a block, change a callout's type, blockquote → callout

const WRAP_TARGETS: Array<[string, string]> = [
  ['note', 'note'], ['tip', 'tip'], ['warning', 'warning'], ['danger', 'danger'],
  ['card', 'card'], ['details', 'collapsible details'], ['agent', 'agent instructions'], ['human', 'humans only'],
];

class RefactorProvider implements vscode.CodeActionProvider {
  static readonly kind = vscode.CodeActionKind.RefactorRewrite.append('smd');

  provideCodeActions(document: vscode.TextDocument, range: vscode.Range): vscode.CodeAction[] {
    const text = document.getText();
    const actions: vscode.CodeAction[] = [];
    const action = (title: string, apply: (edit: vscode.WorkspaceEdit) => void, preferred = false) => {
      const a = new vscode.CodeAction(title, RefactorProvider.kind);
      a.edit = new vscode.WorkspaceEdit();
      apply(a.edit);
      a.isPreferred = preferred;
      actions.push(a);
    };
    const replaceLines = (edit: vscode.WorkspaceEdit, e: LineEdit) => edit.replace(document.uri,
      new vscode.Range(e.startLine, 0, e.endLine, document.lineAt(e.endLine).text.length),
      e.lines.join(document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'));

    const quote = blockquoteToCallout(text, range.start.line);
    if (quote) action(`Convert blockquote to :::${quote.type}`, (edit) => replaceLines(edit, quote.edit), true);

    if (!range.isEmpty) {
      // A selection ending at the start of a line doesn't include that line.
      const end = range.end.character === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
      for (const [name, label] of WRAP_TARGETS) {
        const wrap = wrapLines(text, range.start.line, end, name);
        if (wrap) action(`Wrap in :::${name} (${label})`, (edit) => replaceLines(edit, wrap));
      }
    }

    // Offered on the opening line only, so the lightbulb stays quiet inside the callout's content.
    const container = containerAt(text, range.start.line);
    if (container && container.openLine === range.start.line && isCallout(container.name)) {
      const name = new vscode.Range(container.openLine, container.nameColumn, container.openLine, container.nameColumn + container.name.length);
      for (const type of CALLOUT_TYPES) {
        if (type !== container.name) action(`Convert :::${container.name} to :::${type}`, (edit) => edit.replace(document.uri, name, type));
      }
    }
    return actions;
  }
}

const ATTR_VALUES: Record<string, readonly string[]> = {
  color: [...NAMED_COLORS],
  bg: [...NAMED_COLORS],
  border: [...NAMED_COLORS],
  accent: [...NAMED_COLORS],
  size: Object.keys(SIZE_VALUES),
  weight: Object.keys(WEIGHT_VALUES),
  font: Object.keys(FONT_VALUES),
  align: ALIGN_VALUES,
  style: Object.keys(TEXT_STYLE_VALUES),
  collapsible: ['open'],
};

/**
 * Paths and `#anchors` for links, `related:` entries and `file="…"` embeds. Paths are relative to the
 * document; after `#` the headings and ids of the current or linked document are offered.
 */
function linkCompletions(document: vscode.TextDocument, position: vscode.Position, ctx: LinkCompletionContext): vscode.CompletionItem[] {
  const hash = ctx.kind === 'embed' ? -1 : ctx.target.indexOf('#');
  const dir = document.uri.scheme === 'file' ? path.dirname(document.uri.fsPath) : undefined;

  if (hash >= 0) {
    const rel = ctx.target.slice(0, hash);
    let text: string | undefined;
    if (!rel) text = document.getText();
    else if (dir && isDocumentPath(rel)) text = readDocument(path.resolve(dir, decodePath(rel)));
    if (text === undefined) return [];
    const range = new vscode.Range(position.line, ctx.column + hash + 1, position.line, position.character);
    return anchorItems(text, range, '');
  }

  const items: vscode.CompletionItem[] = [];
  const slash = ctx.target.lastIndexOf('/');
  const range = new vscode.Range(position.line, ctx.column + slash + 1, position.line, position.character);
  if (dir) {
    const folder = path.resolve(dir, decodePath(ctx.target.slice(0, slash + 1)));
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { /* no such folder */ }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (path.join(folder, entry.name) === document.uri.fsPath) continue;
      const isDir = entry.isDirectory();
      const isDoc = !isDir && isDocumentPath(entry.name);
      if (ctx.kind === 'related' && !isDir && !isDoc) continue;
      const name = ctx.kind === 'link' ? entry.name.replace(/ /g, '%20') : entry.name;
      const item = new vscode.CompletionItem(isDir ? `${entry.name}/` : entry.name, isDir ? vscode.CompletionItemKind.Folder : vscode.CompletionItemKind.File);
      item.range = range;
      item.insertText = isDir ? `${name}/` : name;
      item.sortText = `${isDoc ? 0 : isDir ? 1 : 2}${entry.name.toLowerCase()}`;
      if (isDir) item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest files' };
      items.push(item);
    }
  }
  // An empty link target can also point into this document.
  if (ctx.kind === 'link' && ctx.target === '') items.push(...anchorItems(document.getText(), range, '#'));
  return items;
}

function anchorItems(text: string, range: vscode.Range, prefix: string): vscode.CompletionItem[] {
  return anchorTargets(text).map((t, i) => {
    const item = new vscode.CompletionItem(`${prefix}${t.id}`, vscode.CompletionItemKind.Reference);
    item.range = range;
    item.detail = t.text !== undefined ? `${'#'.repeat(t.level ?? 1)} ${t.text}` : t.line !== undefined ? `id on line ${t.line + 1}` : 'id';
    item.sortText = `3${String(i).padStart(5, '0')}`;
    // Typing a heading's GitHub id (`#foo_bar`) finds it too, and inserts its own id (`#foobar`).
    const alias = t.text === undefined || t.line === undefined ? undefined : headingAlias(text, t.line);
    if (alias) item.filterText = `${prefix}${t.id} ${prefix}${alias}`;
    return item;
  });
}

/** The open (possibly unsaved) version of a file, or its contents on disk. */
function readDocument(file: string): string | undefined {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && d.uri.fsPath === file);
  if (open) return open.getText();
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}

function decodePath(p: string): string {
  try { return decodeURIComponent(p); } catch { return p; }
}

/** The document's footnote labels after `[^`. */
class FootnoteCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
    const typed = footnoteLabelPrefix(document.lineAt(position.line).text.slice(0, position.character));
    const labels = typed === undefined ? [] : footnoteLabels(document.getText());
    if (typed === undefined || !labels.length) return undefined;
    const range = new vscode.Range(position.line, position.character - typed.length, position.line, position.character);
    return labels.map((label) => {
      const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Reference);
      item.range = range;
      return item;
    });
  }
}

/** What completing an inline directive inserts after the `:`. */
const DIRECTIVE_SNIPPETS = new Map([
  ['progress', 'progress{value=${1:50}}'],
  ['kbd', 'kbd[${1:Ctrl+S}]'],
  ['mention', 'mention[${1:@team}]'],
  ['ref', 'ref[${1:fig-id}]'],
]);

function directiveSnippet(name: string): string {
  return DIRECTIVE_SNIPPETS.get(name) ?? `${name}[\${1:text}]{color=\${2|${NAMED_COLORS.join(',')}|}}`;
}

/** Each open document's code-line test, for the version it was made for. */
const codeTests = new WeakMap<vscode.TextDocument, { version: number; isCode: (line: number) => boolean }>();

/**
 * Which lines of a document (`text` is its text) are code as rendering reads them, for `{{` completion and hover: made
 * once per document version, and it parses only when first asked, which happens only for a `$$` line before the cursor.
 */
function codeLineTest(document: vscode.TextDocument, text: string): (line: number) => boolean {
  const cached = codeTests.get(document);
  if (cached?.version === document.version) return cached.isCode;
  const isCode = lazyLineSet(() => codeLines(text));
  codeTests.set(document, { version: document.version, isCode });
  return isCode;
}

/** Front matter names after `{{`, each with its value. */
function variableItems(found: VariableCompletion, position: vscode.Position): vscode.CompletionItem[] {
  const range = new vscode.Range(position.line, found.from, position.line, position.character);
  return found.names.map(({ name, text }, i) => {
    const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Variable);
    item.range = range;
    item.detail = text;
    item.documentation = VARIABLE_SYNTAX.description;
    item.insertText = found.close ? `${name}}}` : name;
    item.sortText = String(i).padStart(4, '0');
    return item;
  });
}

class CompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
    const prefix = document.lineAt(position.line).text.slice(0, position.character);
    const link = pathCompletionContext(document.getText(), position.line, position.character);
    if (link) return linkCompletions(document, position, link);
    const text = document.getText();
    const variable = variableCompletion(text, position.line, position.character, codeLineTest(document, text));
    if (variable) return variableItems(variable, position);
    const fm = parseFrontMatter(document.getText());

    // Front matter keys and values, from FRONTMATTER_SCHEMA
    if (fm.present && position.line > 0 && position.line < fm.bodyStartLine - 1) {
      const value = /^([\w-]+):\s*(\S*)$/.exec(prefix);
      if (value) {
        const prop = frontMatterProperty(value[1]);
        if (prop?.format === 'date') {
          const item = new vscode.CompletionItem(new Date().toISOString().slice(0, 10), vscode.CompletionItemKind.Value);
          item.detail = 'Today';
          return [item];
        }
        return frontMatterValues(value[1]).map((o) => new vscode.CompletionItem(o,
          value[1] === 'accent' ? vscode.CompletionItemKind.Color : vscode.CompletionItemKind.EnumMember));
      }
      if (/^\w*$/.test(prefix)) {
        const present = new Set(Object.keys(fm.data));
        return Object.entries(FRONTMATTER_SCHEMA.properties).filter(([key]) => !present.has(key)).map(([key, prop], i) => {
          const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
          item.insertText = `${key}: `;
          item.documentation = prop.description;
          item.sortText = String(i).padStart(2, '0');
          // Offer the allowed values right away.
          if (frontMatterValues(key).length || prop.format === 'date') item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest values' };
          return item;
        });
      }
      return undefined;
    }

    // Inside an attribute list: {key=value …
    const brace = prefix.lastIndexOf('{');
    if (brace > prefix.lastIndexOf('}')) {
      const inside = prefix.slice(brace + 1);
      const valueMatch = /([\w-]+)=["']?([^\s"'=]*)$/.exec(inside);
      if (valueMatch) {
        const owner = /^\s*:{3,}\s*([\w-]+)\{/.exec(prefix)?.[1];
        const directiveName = /:([a-z][\w-]*)(?:\[[^\]]*\])?\{[^}]*$/.exec(prefix)?.[1];
        // An id attribute offers the document's ids (`verifies=` its requirements).
        const ids = owner ? idChoices(document.getText(), owner, valueMatch[1]) : [];
        if (ids.length) return ids.map((id) => new vscode.CompletionItem(id, vscode.CompletionItemKind.Reference));
        // Own names and keys only: `:::constructor{constructor=` offers nothing.
        const specValues = (owner && own(own(CONTAINERS, owner)?.values ?? {}, valueMatch[1]))
          ?? (directiveName && own(own(INLINE_DIRECTIVES, directiveName)?.values ?? {}, valueMatch[1]));
        return (specValues || own(ATTR_VALUES, valueMatch[1]) || []).map((v) => {
          const item = new vscode.CompletionItem(v, vscode.CompletionItemKind.EnumMember);
          if (NAMED_COLORS.includes(v as never)) item.kind = vscode.CompletionItemKind.Color;
          return item;
        });
      }
      const container = /^\s*:{3,}\s*([\w-]+)\{/.exec(prefix);
      const directive = /:([a-z][\w-]*)(?:\[[^\]]*\])?\{[^}]*$/.exec(prefix);
      let keys: readonly string[] = Object.keys(STYLE_KEYS);
      const containerSpec = container ? own(CONTAINERS, container[1]) : undefined;
      const directiveSpec = directive ? own(INLINE_DIRECTIVES, directive[1]) : undefined;
      if (containerSpec) keys = [...(containerSpec.attrs ?? []), ...keys];
      else if (directiveSpec) keys = directiveSpec.attrs;
      return keys.map((k) => {
        const item = new vscode.CompletionItem(k, vscode.CompletionItemKind.Property);
        item.insertText = new vscode.SnippetString(`${k}=$0`);
        item.documentation = STYLE_KEYS[k];
        item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest values' };
        return item;
      });
    }

    // Container names after :::
    const open = /^\s*(:{3,})\s*([\w-]*)$/.exec(prefix);
    if (open) {
      return Object.entries(CONTAINERS).map(([name, spec], i) => {
        const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Module);
        item.documentation = new vscode.MarkdownString(spec.description);
        item.sortText = String(i).padStart(2, '0');
        const colons = open[1];
        if (name === 'tabs') item.insertText = new vscode.SnippetString(`tabs\n${colons}tab \${1:First}\n$0\n${colons}\n${colons}tab \${2:Second}\n\n${colons}\n`);
        else if (name === 'columns') item.insertText = new vscode.SnippetString(`columns\n${colons}column\n$0\n${colons}\n${colons}column\n\n${colons}\n`);
        else item.insertText = new vscode.SnippetString(`${name}${spec.title ? ' ${1}' : ''}\n$0\n${colons}`);
        return item;
      });
    }

    if (/^\s*(`{3,}|~{3,})\w*$/.test(prefix)) {
      return ['mermaid', 'math', 'ts', 'js', 'json', 'yaml', 'bash', 'python', 'go', 'sql', 'diff'].map((l) =>
        new vscode.CompletionItem(l, l === 'mermaid' || l === 'math' ? vscode.CompletionItemKind.Keyword : vscode.CompletionItemKind.Value));
    }

    const inline = /(?:^|[\s(>*_-]):([a-z]*)$/.exec(prefix);
    if (inline) {
      const range = new vscode.Range(position.translate(0, -inline[1].length), position);
      return Object.entries(INLINE_DIRECTIVES).map(([name, spec]) => {
        const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Function);
        item.range = range;
        item.detail = spec.example;
        item.documentation = spec.description;
        item.insertText = new vscode.SnippetString(directiveSnippet(name));
        return item;
      });
    }

    // Mermaid diagram types on the first line of a mermaid fence
    if (position.line > 0 && /^\s*```\s*mermaid/.test(document.lineAt(position.line - 1).text) && /^\s*\w*$/.test(prefix)) {
      return MERMAID_TYPES.map((t) => new vscode.CompletionItem(t, vscode.CompletionItemKind.Keyword));
    }
    return undefined;
  }
}

class HoverProvider implements vscode.HoverProvider {
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const line = document.lineAt(position.line).text;
    const text = document.getText();
    if (line.includes('{{')) {
      const variable = variableHover(text, position.line, position.character, codeLineTest(document, text));
      if (variable) {
        return new vscode.Hover(new vscode.MarkdownString(variable.markdown), new vscode.Range(position.line, variable.start, position.line, variable.end));
      }
    }
    const container = /^(\s*:{3,}\s*)([\w-]+)/.exec(line);
    if (container) {
      const start = container[1].length;
      const end = start + container[2].length;
      const spec = own(CONTAINERS, container[2]);
      if (spec && position.character >= start && position.character <= end) {
        const attrs = spec.attrs?.length ? `\n\nAttributes: \`${spec.attrs.join('`, `')}\` + style attributes` : '';
        const defaults = spec.defaults ? `\n\nDefaults: ${Object.entries(spec.defaults).map(([k, v]) => `\`${k}=${v}\``).join(', ')}` : '';
        return new vscode.Hover(new vscode.MarkdownString(`**:::${container[2]}** — ${spec.description}${attrs}${defaults}`),
          new vscode.Range(position.line, start, position.line, end));
      }
    }
    const range = document.getWordRangeAtPosition(position, /:[a-z][\w-]*/);
    if (range) {
      const name = document.getText(range).slice(1);
      const spec = own(INLINE_DIRECTIVES, name);
      if (spec) return new vscode.Hover(new vscode.MarkdownString(`**:${name}** — ${spec.description}\n\n\`${spec.example}\``), range);
    }
    const mayHaveLink = line.includes('[') || line.includes('href=') || line.includes('src=') || position.line < 40;
    const mayHaveId = line.includes(':') || line.includes('=') || line.includes('#');
    const mayHaveEmbed = /^\s{0,3}(?:`{3,}|~{3,})/.test(line) && line.includes('file=');
    return (line.includes('[^') ? footnoteHover(text, position) : undefined)
      ?? glossaryHover(text, position)
      ?? (mayHaveLink ? linkHover(document, text, position) : undefined)
      ?? (mayHaveId ? blockIdHover(document, text, position) : undefined)
      ?? (mayHaveEmbed ? embedHover(document, line) : undefined);
  }
}

/**
 * An id in an id attribute (`verifies=R1`), `:ref[R1]` or `:depends[R1]`, here or in another document (`other.smd#R1`):
 * the text of a document it names, or undefined when it can't be read. Links have their own preview (linkHover).
 */
function idUseText(document: vscode.TextDocument, use: IdUse): { text: string; uri: vscode.Uri } | undefined {
  if (!use.path) return { text: document.getText(), uri: document.uri };
  if (document.uri.scheme !== 'file') return undefined;
  const file = path.resolve(path.dirname(document.uri.fsPath), use.path);
  const text = readDocument(file);
  return text === undefined ? undefined : { text, uri: vscode.Uri.file(file) };
}

/** The block an id in an id attribute, `:ref` or `:depends` names: its kind, attributes, title and first lines (semantic tags R18). */
function blockIdHover(document: vscode.TextDocument, text: string, position: vscode.Position): vscode.Hover | undefined {
  const use = idUseAt(text, position.line, position.character);
  if (!use || use.kind === 'definition' || use.kind === 'link') return undefined;
  const target = idUseText(document, use);
  const markdown = target && idHover(target.text, use.id, use.path ? path.basename(use.path) : undefined);
  return markdown ? new vscode.Hover(new vscode.MarkdownString(markdown), new vscode.Range(position.line, use.start, position.line, use.endColumn)) : undefined;
}

/** A footnote reference `[^1]` previews its definition. */
function footnoteHover(text: string, position: vscode.Position): vscode.Hover | undefined {
  const hit = footnoteAt(text, position.line, position.character);
  if (!hit) return undefined;
  const markdown = new vscode.MarkdownString(`**[^${hit.definition.raw}]**\n\n${footnoteText(text, hit.definition)}`);
  return new vscode.Hover(markdown, new vscode.Range(position.line, hit.start, position.line, hit.end));
}

/** A defined glossary term: its definition. */
function glossaryHover(text: string, position: vscode.Position): vscode.Hover | undefined {
  const hover = termHover(text, position.line, position.character);
  if (!hover) return undefined;
  return new vscode.Hover(new vscode.MarkdownString(hover.markdown), new vscode.Range(position.line, hover.start, position.line, hover.end));
}

/** Preview what a link points at: the start of a section, or a linked document's title and outline. */
function linkHover(document: vscode.TextDocument, text: string, position: vscode.Position): vscode.Hover | undefined {
  const hit = linkAt(text, position.line, position.character) ?? linkTextAt(text, position);
  const parts = hit && splitTarget(hit.link.target);
  if (!hit || !parts) return undefined;
  const range = new vscode.Range(position.line, hit.start, position.line, hit.end);
  let target = text;
  let where = '';
  if (parts.path) {
    if (document.uri.scheme !== 'file' || !isDocumentPath(parts.path)) return undefined;
    const file = path.resolve(path.dirname(document.uri.fsPath), parts.path);
    const other = readDocument(file);
    if (other === undefined) return undefined;
    target = other;
    where = path.basename(file);
  }
  const md = new vscode.MarkdownString();
  if (!parts.anchor) {
    const doc = documentPreview(target);
    md.appendMarkdown(`**${escapeMarkdown(doc.title ?? where)}**${doc.status ? ` · ${escapeMarkdown(doc.status)}` : ''}\n\n`);
    if (doc.summary) md.appendMarkdown(`${doc.summary}\n\n`);
    if (doc.sections.length) md.appendMarkdown(`Sections: ${doc.sections.map(escapeMarkdown).join(' · ')}`);
    return new vscode.Hover(md, range);
  }
  const section = sectionExcerpt(target, parts.anchor);
  if (!section) return undefined;
  if (section.title !== undefined) md.appendMarkdown(`**${escapeMarkdown(section.title)}**${where ? ` — ${escapeMarkdown(where)}` : ''}\n\n---\n\n`);
  md.appendMarkdown(section.lines.join('\n'));
  if (section.truncated) md.appendMarkdown('\n\n…');
  return new vscode.Hover(md, range);
}

/** An inline link whose `[text]` is under the cursor, so hovering the visible text previews it too. */
function linkTextAt(text: string, position: vscode.Position): ReturnType<typeof linkAt> {
  const line = text.split(/\r?\n/)[position.line] ?? '';
  for (const link of findLinks(text).links) {
    if (link.kind !== 'inline' || link.line !== position.line) continue;
    // The target follows `](`; walk back to the `[` that opens the text, allowing nested brackets.
    let depth = 0;
    let open = -1;
    for (let i = link.column - 3; i >= 0; i--) {
      if (line[i] === ']') depth++;
      else if (line[i] === '[') { if (depth === 0) { open = i; break; } depth--; }
    }
    if (open >= 0 && position.character >= open && position.character < link.column - 1) {
      return { link, start: open, end: link.column + link.target.length + 1, reference: false };
    }
  }
  return undefined;
}

/** Preview the code a ```lang file="…" lines="…"``` fence embeds. */
function embedHover(document: vscode.TextDocument, line: string): vscode.Hover | undefined {
  const embed = embedPreview(line, readerFor(document));
  if (!embed) return undefined;
  const md = new vscode.MarkdownString(`**${escapeMarkdown(embed.file)}**${embed.lines ? ` · lines ${embed.lines[0]}–${embed.lines[1]}` : ''}\n\n`);
  if (embed.problem) {
    md.appendMarkdown(escapeMarkdown(embed.problem));
  } else {
    md.appendCodeblock(embed.code ?? '', embed.lang);
    if (embed.truncated) md.appendMarkdown('…');
  }
  return new vscode.Hover(md);
}

const escapeMarkdown = (s: string) => s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');

// Workspace symbols (Ctrl+T): headings, decisions, risks and API endpoints in every .smd file

const SYMBOL_KINDS: Record<SmdSymbol['kind'], vscode.SymbolKind> = {
  heading: vscode.SymbolKind.String,
  decision: vscode.SymbolKind.Event,
  risk: vscode.SymbolKind.Constant,
  api: vscode.SymbolKind.Method,
  requirement: vscode.SymbolKind.Interface,
  constraint: vscode.SymbolKind.Key,
  acceptance: vscode.SymbolKind.Boolean,
  assumption: vscode.SymbolKind.Variable,
  evidence: vscode.SymbolKind.Object,
  'non-goals': vscode.SymbolKind.Null,
  limitation: vscode.SymbolKind.EnumMember,
  deprecated: vscode.SymbolKind.TypeParameter,
};

class WorkspaceSymbolProvider implements vscode.WorkspaceSymbolProvider {
  /** Symbols per file, keyed by the open document's version or the file's modification time. */
  private readonly index = new Map<string, { stamp: string; symbols: SmdSymbol[] }>();

  async provideWorkspaceSymbols(query: string, token: vscode.CancellationToken): Promise<vscode.SymbolInformation[]> {
    const files = await vscode.workspace.findFiles('**/*.smd', '**/node_modules/**');
    const found: vscode.SymbolInformation[] = [];
    for (const uri of files) {
      if (token.isCancellationRequested) break;
      const file = vscode.workspace.asRelativePath(uri);
      for (const s of await this.symbolsOf(uri)) {
        if (query && !fuzzyMatch(query, s.name)) continue;
        const container = [s.kind === 'heading' ? '' : s.kind, s.detail, file].filter(Boolean).join(' · ');
        found.push(new vscode.SymbolInformation(s.name, SYMBOL_KINDS[s.kind], container, new vscode.Location(uri, new vscode.Position(s.line, 0))));
      }
    }
    return found;
  }

  private async symbolsOf(uri: vscode.Uri): Promise<SmdSymbol[]> {
    const key = uri.toString();
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    let stamp: string;
    try {
      stamp = open ? `v${open.version}` : `t${(await vscode.workspace.fs.stat(uri)).mtime}`;
    } catch {
      return [];
    }
    const cached = this.index.get(key);
    if (cached?.stamp === stamp) return cached.symbols;
    const text = open ? open.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    const symbols = documentSymbols(text);
    this.index.set(key, { stamp, symbols });
    return symbols;
  }
}

// Color swatches for color=… / bg=… / accent: …

/** The light theme's named colors in smd.css (contrast.test.ts checks they match). */
const LIGHT_HEX: Record<string, string> = {
  red: '#d52424', orange: '#c4420c', amber: '#b45309', yellow: '#a16207', green: '#15803d', teal: '#0f7c73',
  cyan: '#0d7895', blue: '#2563eb', indigo: '#4f46e5', purple: '#9333ea', pink: '#cf216d', gray: '#686f7d',
};

function hexToColor(hex: string): vscode.Color | undefined {
  let h = hex.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return undefined;
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  return new vscode.Color(n(0), n(2), n(4), h.length === 8 ? n(6) : 1);
}

class ColorProvider implements vscode.DocumentColorProvider {
  provideDocumentColors(document: vscode.TextDocument): vscode.ColorInformation[] {
    const out: vscode.ColorInformation[] = [];
    const re = /\b(?:color|bg|border|accent)\s*[=:]\s*["']?(#[0-9a-fA-F]{3,8}|[a-z]+)\b/g;
    for (let i = 0; i < document.lineCount; i++) {
      const text = document.lineAt(i).text;
      for (const m of text.matchAll(re)) {
        const value = m[1];
        const named = own(LIGHT_HEX, value);
        const color = value.startsWith('#') ? hexToColor(value) : named && hexToColor(named);
        if (!color) continue;
        const start = m.index! + m[0].lastIndexOf(value);
        out.push(new vscode.ColorInformation(new vscode.Range(i, start, i, start + value.length), color));
      }
    }
    return out;
  }

  provideColorPresentations(color: vscode.Color): vscode.ColorPresentation[] {
    const hex = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0');
    const value = `#${hex(color.red)}${hex(color.green)}${hex(color.blue)}${color.alpha < 1 ? hex(color.alpha) : ''}`;
    // Hex needs quotes inside attribute lists only when followed by other characters; quoting is always safe.
    return [new vscode.ColorPresentation(`"${value}"`), new vscode.ColorPresentation(value)];
  }
}

class SymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const headings = parseSmd(document.getText()).headings;
    const roots: vscode.DocumentSymbol[] = [];
    const stack: Array<{ level: number; symbol: vscode.DocumentSymbol }> = [];
    headings.forEach((h, i) => {
      const next = headings.slice(i + 1).find((n) => n.level <= h.level);
      const endLine = Math.max(h.line, (next ? next.line : document.lineCount) - 1);
      const range = new vscode.Range(h.line, 0, endLine, document.lineAt(endLine).text.length);
      const symbol = new vscode.DocumentSymbol(h.text || '(untitled)', `H${h.level}`, vscode.SymbolKind.String, range, document.lineAt(h.line).range);
      while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
      if (stack.length) stack[stack.length - 1].symbol.children.push(symbol); else roots.push(symbol);
      stack.push({ level: h.level, symbol });
    });
    return roots;
  }
}

/** A container line for folding: an opener goes on the stack; a closer folds the containers it closes. */
function foldContainerLine(
  text: string, i: number, stack: Array<{ line: number; colons: number }>, spec: SpecVersion, ranges: vscode.FoldingRange[],
): void {
  const open = /^\s{0,3}(:{3,})\s*[a-zA-Z]/.exec(text);
  if (open) { stack.push({ line: i, colons: open[1].length }); return; }
  const close = /^\s{0,3}(:{3,})\s*$/.exec(text);
  if (!close) return;
  // The fence's own container folds up to it; one closed with it, up to the line before.
  const closed = closeContainers(stack, close[1].length, spec, (o) => o.colons);
  closed.forEach((o, k) => ranges.push(new vscode.FoldingRange(o.line, k === closed.length - 1 ? i : i - 1)));
}

class FoldingProvider implements vscode.FoldingRangeProvider {
  provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
    const ranges: vscode.FoldingRange[] = [];
    const fm = parseFrontMatter(document.getText());
    const spec = specVersion(fm.data);
    // Open containers: their line and colon count. Spec v2 pairs closing fences by colon count (closedBy).
    const stack: Array<{ line: number; colons: number }> = [];
    let fence = -1;
    for (let i = 0; i < document.lineCount; i++) {
      const text = document.lineAt(i).text;
      if (/^\s{0,3}(`{3,}|~{3,})/.test(text)) {
        if (fence === -1) fence = i; else { ranges.push(new vscode.FoldingRange(fence, i)); fence = -1; }
        continue;
      }
      if (fence === -1) foldContainerLine(text, i, stack, spec, ranges);
    }
    if (fm.present && fm.bodyStartLine > 1) ranges.push(new vscode.FoldingRange(0, fm.bodyStartLine - 1, vscode.FoldingRangeKind.Region));
    return ranges;
  }
}

// Go to definition: links to headings, anchors in other documents, files and reference definitions

class DefinitionProvider implements vscode.DefinitionProvider {
  provideDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.LocationLink[] | undefined {
    const text = document.getText();
    const hit = linkAt(text, position.line, position.character);
    if (!hit) return blockIdDefinition(document, position);
    const origin = new vscode.Range(position.line, hit.start, position.line, hit.end);
    const at = (uri: vscode.Uri, line: number): vscode.LocationLink[] => {
      const range = new vscode.Range(line, 0, line, 0);
      return [{ originSelectionRange: origin, targetUri: uri, targetRange: range, targetSelectionRange: range }];
    };

    // A reference `[text][label]` jumps to its `[label]: …` definition.
    if (hit.reference) return at(document.uri, hit.link.line);

    const parts = splitTarget(hit.link.target);
    if (!parts) return undefined;
    if (!parts.path) {
      const line = parts.anchor ? anchorOrAliasLine(text, parts.anchor) : undefined;
      return line === undefined ? undefined : at(document.uri, line);
    }
    if (document.uri.scheme !== 'file') return undefined;
    const target = vscode.Uri.file(path.resolve(path.dirname(document.uri.fsPath), parts.path));
    if (!fs.existsSync(target.fsPath)) return undefined;
    if (!parts.anchor || !isDocumentPath(parts.path)) return at(target, 0);
    // Prefer the open (possibly unsaved) version of the target document.
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString());
    let other: string | undefined = open?.getText();
    if (other === undefined) {
      try { other = fs.readFileSync(target.fsPath, 'utf8'); } catch { return undefined; }
    }
    return at(target, anchorOrAliasLine(other, parts.anchor) ?? 0);
  }
}

/** An id in an id attribute, `:ref` or `:depends` jumps to the block that gives it, here or in another document (R18, R19). */
function blockIdDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.LocationLink[] | undefined {
  const use = idUseAt(document.getText(), position.line, position.character);
  if (!use || use.kind === 'definition') return undefined;
  const target = idUseText(document, use);
  const lines = target ? idDefinitionLines(target.text, use.id) : [];
  if (!target || !lines.length) return undefined;
  const origin = new vscode.Range(position.line, use.start, position.line, use.endColumn);
  return lines.map((line) => {
    const range = new vscode.Range(line, 0, line, 0);
    return { originSelectionRange: origin, targetUri: target.uri, targetRange: range, targetSelectionRange: range };
  });
}

// Find references and rename for heading anchors and block ids, across the workspace

interface WorkspaceDoc { uri: vscode.Uri; text: string }

/** Every .smd / .md document in the workspace (open ones with their unsaved text), plus `current`. */
async function workspaceDocuments(current: vscode.TextDocument): Promise<WorkspaceDoc[]> {
  const uris = await vscode.workspace.findFiles('**/*.{smd,md,markdown}', '**/node_modules/**');
  const docs = new Map<string, WorkspaceDoc>();
  for (const uri of [current.uri, ...uris]) {
    const key = uri.toString();
    if (docs.has(key)) continue;
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    if (open) { docs.set(key, { uri, text: open.getText() }); continue; }
    try { docs.set(key, { uri, text: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') }); } catch { /* unreadable */ }
  }
  return [...docs.values()];
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

/** Does a link path written in `from` point at `target`? An empty path is the document itself. */
function pointsAt(from: vscode.Uri, linkPath: string, target: vscode.Uri): boolean {
  if (!linkPath) return from.toString() === target.toString();
  if (from.scheme !== 'file' || target.scheme !== 'file') return false;
  return samePath(path.resolve(path.dirname(from.fsPath), linkPath), target.fsPath);
}

/** The anchor at a position: a heading, or the `#anchor` of a link to an existing document. */
function anchorAt(document: vscode.TextDocument, position: vscode.Position): { uri: vscode.Uri; id: string } | undefined {
  const text = document.getText();
  const heading = headingAt(text, position.line);
  if (heading) return { uri: document.uri, id: heading.slug };
  const hit = linkAt(text, position.line, position.character);
  const parts = hit && !hit.reference ? splitTarget(hit.link.target) : undefined;
  if (!parts?.anchor) return undefined;
  if (!parts.path) return { uri: document.uri, id: parts.anchor };
  if (document.uri.scheme !== 'file' || !isDocumentPath(parts.path)) return undefined;
  const target = path.resolve(path.dirname(document.uri.fsPath), parts.path);
  return fs.existsSync(target) ? { uri: vscode.Uri.file(target), id: parts.anchor } : undefined;
}

/** The documents of the workspace as the core's id functions take them, with the paths written in them resolved. */
interface IdWorkspace { docs: IdDocument[]; resolve: (from: string, rel: string) => string | undefined; uriOf: (key: string) => vscode.Uri }

/** The workspace's documents for block ids, plus the documents the current one names outside it (`other.smd#R1`). */
async function idWorkspace(document: vscode.TextDocument): Promise<IdWorkspace> {
  const found = await workspaceDocuments(document);
  if (document.uri.scheme === 'file') {
    for (const rel of new Set(idUses(document.getText()).filter((u) => u.path).map((u) => u.path))) {
      const file = path.resolve(path.dirname(document.uri.fsPath), rel);
      if (found.some((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, file))) continue;
      const text = readDocument(file);
      if (text !== undefined) found.push({ uri: vscode.Uri.file(file), text });
    }
  }
  const byKey = new Map(found.map((d) => [d.uri.toString(), d.uri]));
  const fold = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const byPath = new Map(found.filter((d) => d.uri.scheme === 'file').map((d) => [fold(d.uri.fsPath), d.uri.toString()]));
  return {
    docs: found.map((d) => ({ key: d.uri.toString(), text: d.text })),
    resolve: (from, rel) => {
      if (!rel) return from;
      const uri = byKey.get(from);
      if (uri?.scheme !== 'file') return undefined;
      const file = path.resolve(path.dirname(uri.fsPath), rel);
      return byPath.get(fold(file)) ?? vscode.Uri.file(file).toString();
    },
    uriOf: (key) => byKey.get(key) ?? vscode.Uri.parse(key),
  };
}

/** A block id under the cursor, in its `{#id}`, an id attribute, `:ref`, `:depends` or a link, and what it names. */
function blockIdAt(document: vscode.TextDocument, position: vscode.Position, ws: IdWorkspace) {
  const use = idUseAt(document.getText(), position.line, position.character);
  const target = use && useTarget(document.uri.toString(), use, ws.resolve);
  return use && target ? { use, target } : undefined;
}

class ReferenceProvider implements vscode.ReferenceProvider {
  async provideReferences(document: vscode.TextDocument, position: vscode.Position, context: vscode.ReferenceContext): Promise<vscode.Location[]> {
    const use = idUseAt(document.getText(), position.line, position.character);
    if (use && use.kind !== 'link') return blockIdReferences(document, position, context);
    const anchor = anchorAt(document, position);
    if (!anchor) return [];
    const docs = await workspaceDocuments(document);
    const locations: vscode.Location[] = [];
    const target = docs.find((d) => d.uri.toString() === anchor.uri.toString());
    if (context.includeDeclaration) {
      const line = target ? anchorOrAliasLine(target.text, anchor.id) : undefined;
      if (target && line !== undefined) {
        const h = headingAt(target.text, line);
        locations.push(new vscode.Location(anchor.uri, new vscode.Range(line, h?.start ?? 0, line, h?.end ?? 0)));
      }
    }
    // Links to a heading by its GitHub id (`#foo_bar` for `#foobar`) are references too.
    const names = target ? anchorNames(target.text, anchor.id) : [anchor.id];
    for (const doc of docs) {
      for (const l of names.flatMap((name) => linksToAnchor(doc.text, name, (p) => pointsAt(doc.uri, p, anchor.uri)))) {
        locations.push(new vscode.Location(doc.uri, new vscode.Range(l.line, l.column, l.line, l.endColumn)));
      }
      // Id attributes, `:ref` and `:depends` that name it.
      for (const u of names.flatMap((name) => namingUses(doc.text, name, (p) => pointsAt(doc.uri, p, anchor.uri)))) {
        locations.push(new vscode.Location(doc.uri, new vscode.Range(u.line, u.column, u.line, u.endColumn)));
      }
    }
    return locations;
  }
}

/** Every place in the workspace that names the block id under the cursor, and with the declaration its `{#id}`. */
async function blockIdReferences(document: vscode.TextDocument, position: vscode.Position, context: vscode.ReferenceContext): Promise<vscode.Location[]> {
  const ws = await idWorkspace(document);
  const found = blockIdAt(document, position, ws);
  if (!found) return [];
  const target = ws.docs.find((d) => d.key === found.target.key);
  const names = target ? anchorNames(target.text, found.target.id) : [found.target.id];
  return names.flatMap((id) => idReferences(ws.docs, { key: found.target.key, id }, ws.resolve, context.includeDeclaration))
    .map(({ key, use }) => new vscode.Location(ws.uriOf(key), new vscode.Range(use.line, use.column, use.line, use.endColumn)));
}

class RenameProvider implements vscode.RenameProvider {
  private lastScan: { key: string; at: number; ws: Awaited<ReturnType<typeof idWorkspace>> } | undefined;

  private async workspaceFor(document: vscode.TextDocument) {
    const key = `${document.uri.toString()}@${document.version}`;
    if (this.lastScan && this.lastScan.key === key && Date.now() - this.lastScan.at < 5_000) {
      return this.lastScan.ws;
    }
    const ws = await idWorkspace(document);
    this.lastScan = { key, at: Date.now(), ws };
    return ws;
  }

  async prepareRename(document: vscode.TextDocument, position: vscode.Position): Promise<{ range: vscode.Range; placeholder: string }> {
    const text = document.getText();
    const use = idUseAt(text, position.line, position.character);
    if (use) {
      // Refused up front, with the reason: a heading's id from its text, an id two blocks give, an unknown id.
      const ws = await this.workspaceFor(document);
      const checked = renameBlockIdWith(ws, document, position, use.id);
      if ('error' in checked) throw new Error(checked.error);
      return { range: new vscode.Range(use.line, use.column, use.line, use.endColumn), placeholder: use.id };
    }
    const heading = headingAt(text, position.line);
    if (!heading) throw new Error('Rename a heading or a block id ({#R1}, verifies=R1, :ref[R1]) to update every reference to it.');
    return { range: new vscode.Range(heading.line, heading.start, heading.line, heading.end), placeholder: heading.text };
  }

  async provideRenameEdits(document: vscode.TextDocument, position: vscode.Position, newName: string): Promise<vscode.WorkspaceEdit | undefined> {
    const text = document.getText();
    if (idUseAt(text, position.line, position.character)) {
      const ws = await this.workspaceFor(document);
      this.lastScan = undefined;
      const renamed = renameBlockIdWith(ws, document, position, newName.trim());
      if ('error' in renamed) throw new Error(renamed.error);
      return renamed.edit;
    }
    const heading = headingAt(text, position.line);
    const renamed = heading && renameHeading(text, position.line, newName);
    if (!heading || !renamed) return undefined;
    const edit = new vscode.WorkspaceEdit();
    const headingRange = new vscode.Range(heading.line, heading.start, heading.line, heading.end);
    edit.replace(document.uri, headingRange, renamed.lineText.slice(heading.start, renamed.lineText.length - (text.split(/\r?\n/)[heading.line].length - heading.end)));
    if (!renamed.changes.length) return edit;
    for (const doc of await workspaceDocuments(document)) {
      for (const { from, to } of renamed.changes) {
        for (const l of linksToAnchor(doc.text, from, (p) => pointsAt(doc.uri, p, document.uri))) {
          // A link inside the renamed heading text is replaced along with it.
          if (doc.uri.toString() === document.uri.toString() && headingRange.contains(new vscode.Position(l.line, l.column))) continue;
          edit.replace(doc.uri, new vscode.Range(l.line, l.column, l.line, l.endColumn), encodeAnchor(l.raw, to));
        }
        // Id attributes, `:ref` and `:depends` that name the heading's old id.
        for (const u of namingUses(doc.text, from, (p) => pointsAt(doc.uri, p, document.uri))) {
          if (doc.uri.toString() === document.uri.toString() && headingRange.contains(new vscode.Position(u.line, u.column))) continue;
          edit.replace(doc.uri, new vscode.Range(u.line, u.column, u.line, u.endColumn), to);
        }
      }
    }
    return edit;
  }
}

/** The workspace edit that renames the block id under the cursor and every reference to it (R18), or why it can't. */
function renameBlockIdWith(
  ws: Awaited<ReturnType<typeof idWorkspace>>, document: vscode.TextDocument, position: vscode.Position, newId: string,
): { edit: vscode.WorkspaceEdit } | { error: string } {
  const found = blockIdAt(document, position, ws);
  if (!found) return { error: 'This id names a document that can\'t be read.' };
  const result = renameIdEdits(ws.docs, found.target, newId, ws.resolve, { key: document.uri.toString(), line: position.line, column: position.character });
  if ('error' in result) return result;
  const edit = new vscode.WorkspaceEdit();
  for (const e of result.edits) edit.replace(ws.uriOf(e.key), new vscode.Range(e.line, e.column, e.line, e.endColumn), e.newText);
  return { edit };
}

// Formatting (Format Document, format on save): the same rules as `smd fmt`

class FormattingProvider implements vscode.DocumentFormattingEditProvider {
  provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
    const text = document.getText();
    const formatted = formatSmd(text);
    if (formatted === text) return [];
    // Replace only the changed lines, so the cursor and folds elsewhere stay put.
    const before = text.split(/\r?\n/);
    const after = formatted.split(/\r?\n/);
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const changed = after.slice(start, after.length - end).join(eol);
    // Up to the first unchanged line, or through the end of the document when the change reaches it.
    if (end > 0) return [vscode.TextEdit.replace(new vscode.Range(start, 0, before.length - end, 0), changed + (after.length - end > start ? eol : ''))];
    const from = Math.min(start, document.lineCount - 1);
    return [vscode.TextEdit.replace(new vscode.Range(new vscode.Position(from, 0), document.lineAt(document.lineCount - 1).range.end), after.slice(from).join(eol))];
  }
}

export function registerLanguageFeatures(context: vscode.ExtensionContext): SmdDiagnostics {
  const diagnostics = new SmdDiagnostics();
  context.subscriptions.push(
    diagnostics,
    vscode.languages.registerCodeActionsProvider(SELECTOR, new QuickFixProvider(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new RefactorProvider(), { providedCodeActionKinds: [RefactorProvider.kind] }),
    vscode.languages.registerCompletionItemProvider(SELECTOR, new CompletionProvider(), ':', '{', '=', ' ', '`', '(', '/', '#', '"'),
    vscode.languages.registerCompletionItemProvider(SELECTOR, new FootnoteCompletionProvider(), '^'),
    vscode.languages.registerHoverProvider(SELECTOR, new HoverProvider()),
    vscode.languages.registerColorProvider(SELECTOR, new ColorProvider()),
    vscode.languages.registerDocumentSymbolProvider(SELECTOR, new SymbolProvider()),
    vscode.languages.registerWorkspaceSymbolProvider(new WorkspaceSymbolProvider()),
    vscode.languages.registerFoldingRangeProvider(SELECTOR, new FoldingProvider()),
    vscode.languages.registerDefinitionProvider(SELECTOR, new DefinitionProvider()),
    vscode.languages.registerReferenceProvider(SELECTOR, new ReferenceProvider()),
    vscode.languages.registerRenameProvider(SELECTOR, new RenameProvider()),
    vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, new FormattingProvider()),
  );
  return diagnostics;
}

import * as path from 'node:path';
import * as vscode from 'vscode';
import { renderSmd, type RenderOptions } from './core';
import { renderSemanticGraphView } from './core/graphVisualizer';
import { blockActiveContent } from './core/activeContent';
import { escapeHtml } from './core/attrs';
import { hasIncludes } from './core/include';
import { readerFor } from './files';
import { tryLoadVisualWeights } from './services/adaptiveGraphStore';
import { PreviewSync, readPosition } from './previewSync';
import { openLink, revealLine, toggleTask } from './webviewActions';
import { webviewShell } from './webviewShell';

/** Live preview and companion graph webviews, keyed per .smd document. */
export class PreviewManager implements vscode.Disposable {
  private readonly previews = new Map<string, Preview>();
  private readonly graphs = new Map<string, Preview>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {
    const allPanels = (uri: string): Preview[] => [this.previews.get(uri), this.graphs.get(uri)].filter((p): p is Preview => Boolean(p));
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        for (const p of allPanels(e.document.uri.toString())) p.scheduleUpdate(e.contentChanges);
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        const preview = this.previews.get(e.textEditor.document.uri.toString());
        const top = e.visibleRanges[0]?.start.line;
        if (preview && top !== undefined) preview.scrollToLine(top);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('smd.preview')) {
          this.previews.forEach((p) => p.update());
          this.graphs.forEach((p) => p.update());
        }
      }),
      // Embedded source files (```ts file="…") or included documents (:::include) may have changed.
      vscode.workspace.onDidSaveTextDocument((d) => {
        const saved = d.uri.toString();
        this.previews.forEach((p, key) => { if (key !== saved && p.hasExternalRefs()) p.scheduleUpdate(); });
        this.graphs.forEach((p, key) => { if (key !== saved) p.scheduleUpdate(); });
      }),
    );
  }

  show(document: vscode.TextDocument, toSide: boolean, initialTab: 'preview' | 'graph' = 'preview'): void {
    const key = document.uri.toString();
    const existing = this.previews.get(key);
    const column = toSide ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    if (existing) {
      existing.panel.reveal(column, true);
      existing.selectTab(initialTab);
      return;
    }
    const preview = new Preview(this.context, document, column, 'preview', initialTab, () => this.previews.delete(key));
    this.previews.set(key, preview);
  }

  /** Opens a dedicated companion Semantic Graph tab so Preview and Graph can also sit side-by-side. */
  showGraph(document: vscode.TextDocument, toSide: boolean): void {
    const key = document.uri.toString();
    const existing = this.graphs.get(key);
    const column = toSide ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    if (existing) {
      existing.panel.reveal(column, true);
      return;
    }
    const graphPanel = new Preview(this.context, document, column, 'graph', 'graph', () => this.graphs.delete(key));
    this.graphs.set(key, graphPanel);
  }

  /** What the webview last reported rendering (diagram/math/error counts). Used by tests. */
  status(uri: string): RenderStatus | undefined {
    return this.previews.get(uri)?.lastStatus;
  }

  dispose(): void {
    this.previews.forEach((p) => p.panel.dispose());
    this.graphs.forEach((p) => p.panel.dispose());
    this.disposables.forEach((d) => d.dispose());
  }
}

/** A saved document's path, for views that name the document itself (`supersedes=this.smd#D1`); nothing for an untitled one. */
export const docFile = (document: vscode.TextDocument): { file?: string } => (document.uri.scheme === 'file' ? { file: document.uri.fsPath } : {});

export function renderOptions(document?: vscode.TextDocument): RenderOptions {
  const config = vscode.workspace.getConfiguration('smd.preview');
  return {
    readFile: document ? readerFor(document) : undefined,
    ...(document ? docFile(document) : {}),
    allowHtml: config.get<boolean>('allowHtml', true),
    agentBlocks: config.get<'collapsed' | 'expanded' | 'hidden'>('showAgentBlocks', 'collapsed'),
  };
}

/** The page's theme: the smd.preview.theme setting, else the document's `theme:`, else the editor's. Also the Block Editor's. */
export function themePreference(frontMatter: Record<string, unknown>): string {
  const setting = vscode.workspace.getConfiguration('smd.preview').get<string>('theme', 'auto');
  if (setting !== 'auto') return setting;
  const theme = String(frontMatter.theme).toLowerCase();
  return theme === 'light' || theme === 'dark' ? theme : 'auto';
}

export interface RenderStatus {
  diagrams: number;
  errors: number;
  math: number;
  tabs: number;
  theme: string;
  /** Diagrams reused from the SVG cache in this render. */
  reused: number;
  /** Source line anchored at the top of the viewport. */
  top: number;
  /** Number of renders reported so far by this panel. */
  renders: number;
  /** How the page found its place when it loaded: "state", "host", "none", or "waiting" while it has no layout yet. */
  restore?: string;
}

class Preview {
  readonly panel: vscode.WebviewPanel;
  lastStatus: RenderStatus | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastScrollLine = -1;
  private deferredScrollLine: number | undefined;
  /** Line edits and the page's last reported place, so the page keeps its scroll anchor on the same content. */
  private readonly sync: PreviewSync;
  /** Document version the current `webview.html` was rendered from. */
  private htmlVersion: number;
  /** True when edits arrived while hidden and the panel must re-render when shown again. */
  private dirty = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly document: vscode.TextDocument,
    column: vscode.ViewColumn,
    private readonly panelKind: 'preview' | 'graph',
    private readonly initialTab: 'preview' | 'graph',
    onDispose: () => void,
  ) {
    const docDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const roots = [vscode.Uri.joinPath(context.extensionUri, 'media'), docDir, ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri)];
    const baseName = path.basename(document.fileName);
    this.panel = vscode.window.createWebviewPanel(
      panelKind === 'graph' ? 'smd.graph' : 'smd.preview',
      panelKind === 'graph' ? `Graph ${baseName}` : `Preview ${baseName}`,
      { viewColumn: column, preserveFocus: true },
      { enableScripts: true, localResourceRoots: roots, enableFindWidget: true },
    );
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'smd-icon.svg');
    this.htmlVersion = document.version;
    this.sync = new PreviewSync(document.version);
    this.panel.webview.html = this.shell();
    this.panel.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
    // Hidden webviews are torn down (no retainContextWhenHidden, to save memory) and reload from
    // webview.html when shown again; the page keeps its scroll and UI state with setState(). Snapshot the
    // page once on hide so a reload without state keeps its host position, and defer edits while hidden.
    this.panel.onDidChangeViewState(() => {
      if (!this.panel.visible) {
        this.deferredScrollLine = undefined;
        this.htmlVersion = this.document.version;
        this.panel.webview.html = this.shell();
      } else if (this.dirty) {
        this.dirty = false;
        this.deferredScrollLine = undefined;
        this.htmlVersion = this.document.version;
        this.panel.webview.html = this.shell();
      }
    });
    this.panel.onDidDispose(() => {
      clearTimeout(this.timer);
      onDispose();
    });
  }

  /** True when the document references external files via `:::include` or `file=` fenced embeds. */
  hasExternalRefs(): boolean {
    const text = this.document.getText();
    return hasIncludes(text) || /^\s{0,3}(?:`{3,}|~{3,})[^\n]*\bfile\s*=/m.test(text);
  }

  scheduleUpdate(changes: readonly vscode.TextDocumentContentChangeEvent[] = []): void {
    this.sync.record(this.document.version, changes.map((c) => ({ startLine: c.range.start.line, endLine: c.range.end.line, text: c.text })));
    clearTimeout(this.timer);
    if (!this.panel.visible) {
      this.dirty = true;
      this.deferredScrollLine = undefined;
      return;
    }
    this.timer = setTimeout(() => this.update(), 200);
  }

  selectTab(tab: 'preview' | 'graph'): void {
    if (this.panelKind === 'preview') {
      this.panel.webview.postMessage({ type: 'selectViewTab', tab });
    }
  }

  private renderGraph(text: string) {
    const readFile = readerFor(this.document);
    const file = path.basename(this.document.fileName);
    const edgeWeights = this.document.uri.scheme === 'file'
      ? tryLoadVisualWeights(this.document.uri.fsPath, text)
      : undefined;
    return renderSemanticGraphView(text, {
      file,
      edgeWeights: edgeWeights && edgeWeights.size > 0 ? edgeWeights : undefined,
      readDocument: readFile
        ? (targetPath) => {
            const content = readFile(targetPath);
            return content !== undefined ? { text: content } : { status: 'missing' };
          }
        : undefined,
    });
  }

  update(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.panel.visible) {
      // Defer rendering until the panel becomes visible again instead of rebuilding on every hidden pause.
      this.dirty = true;
      this.deferredScrollLine = undefined;
      return;
    }
    this.dirty = false;
    const text = this.document.getText();
    const graph = this.renderGraph(text);
    const { version, since, edits } = this.sync.snapshot(this.document.version);
    if (this.panelKind === 'graph') {
      this.panel.webview.postMessage({
        type: 'update',
        html: graph.html,
        themePref: themePreference({ theme: graph.theme }),
        version,
        since,
        edits,
      });
      return;
    }
    const result = renderSmd(text, renderOptions(this.document));
    // The message is lost if the webview is being torn down or is still loading. The edits stay in `sync`
    // until the page says it has them, and a page that loads from an older `webview.html` asks again ("ready").
    this.panel.webview.postMessage({
      type: 'update',
      html: blockActiveContent(result.html),
      graphHtml: graph.html,
      graphSummary: `${graph.stats.nodes}·${graph.stats.edges}`,
      themePref: themePreference(result.frontMatter),
      version,
      since,
      edits,
    });
    if (this.deferredScrollLine !== undefined) {
      const line = this.deferredScrollLine;
      this.deferredScrollLine = undefined;
      this.lastScrollLine = -1;
      this.scrollToLine(line);
    }
  }

  scrollToLine(line: number): void {
    if (line === this.lastScrollLine) return;
    if (this.timer) {
      // The line is in the edited document's numbering; the page still shows the previous render.
      this.deferredScrollLine = line;
      return;
    }
    this.lastScrollLine = line;
    this.panel.webview.postMessage({ type: 'scrollToLine', line });
  }

  private shell(): string {
    const webview = this.panel.webview;
    const media = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', ...p)).toString();
    const base = webview.asWebviewUri(vscode.Uri.file(path.dirname(this.document.uri.fsPath))).toString().replace(/\/$/, '');
    const text = this.document.getText();
    const graph = this.renderGraph(text);
    if (this.panelKind === 'preview') {
      const result = renderSmd(text, renderOptions(this.document));
      const isGraphStart = this.initialTab === 'graph';
      const viewBar =
        `<div class="smd-preview-viewbar smd-u-no-print" role="tablist" aria-label="Preview views">` +
          `<button type="button" role="tab" id="smd-view-tab-preview" class="smd-preview-viewtab" data-view-tab="preview" aria-controls="smd-root" aria-selected="${String(!isGraphStart)}" tabindex="${isGraphStart ? '-1' : '0'}">Preview</button>` +
          `<button type="button" role="tab" id="smd-view-tab-graph" class="smd-preview-viewtab" data-view-tab="graph" aria-controls="smd-graph-root" aria-selected="${String(isGraphStart)}" tabindex="${isGraphStart ? '0' : '-1'}">Graph <span id="smd-view-graph-count" class="smd-preview-viewcount">${graph.stats.nodes}·${graph.stats.edges}</span></button>` +
        `</div>`;
      const body =
        `${viewBar}` +
        `<main id="smd-root" class="smd-view-pane" role="tabpanel" aria-labelledby="smd-view-tab-preview"${isGraphStart ? ' hidden' : ''} data-smd-sync="${escapeHtml(JSON.stringify(this.sync.snapshot(this.document.version)))}">${blockActiveContent(result.html)}</main>` +
        `<section id="smd-graph-root" class="smd-view-pane" role="tabpanel" aria-labelledby="smd-view-tab-graph"${isGraphStart ? '' : ' hidden'}>${graph.html}</section>`;
      return webviewShell({
        cspSource: webview.cspSource,
        lang: result.lang ?? 'en',
        htmlAttributes: { 'data-smd-theme-pref': themePreference(result.frontMatter) },
        baseHref: `${base}/`,
        styles: [media('vendor', 'katex', 'katex.min.css'), media('smd.css')],
        bodyClass: 'smd-body',
        bodyAttributes: isGraphStart ? { 'data-smd-initial-tab': 'graph' } : undefined,
        body,
        scripts: [media('vendor', 'mermaid.min.js'), media('runtime.js')],
      });
    }
    return webviewShell({
      cspSource: webview.cspSource,
      lang: graph.lang,
      htmlAttributes: { 'data-smd-theme-pref': themePreference({ theme: graph.theme }) },
      baseHref: `${base}/`,
      styles: [media('smd.css')],
      bodyClass: 'smd-body',
      body: `<main id="smd-root" data-smd-sync="${escapeHtml(JSON.stringify(this.sync.snapshot(this.document.version)))}">${graph.html}</main>`,
      scripts: [media('runtime.js')],
    });
  }

  /** The page saved where it is (after a render, a scroll, or once it could restore its place). */
  private onPosition(msg: object): void {
    const position = readPosition(msg);
    if (!position) return;
    this.sync.confirm(position);
    if (this.lastStatus) this.lastStatus = { ...this.lastStatus, top: position.anchor?.line ?? 0 };
  }

  private async onMessage(msg: { type: string; line?: number; href?: unknown } & Partial<RenderStatus>): Promise<void> {
    // The page shows document content, so its messages are checked before anything acts on them.
    if (typeof msg !== 'object' || msg === null || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'ready':
        // The webview reloaded (e.g. moved to another group) from a page older than the document.
        if (this.dirty || this.htmlVersion !== this.document.version) this.update();
        break;
      case 'rendered':
        this.lastStatus = {
          diagrams: msg.diagrams ?? 0, errors: msg.errors ?? 0, math: msg.math ?? 0, tabs: msg.tabs ?? 0, theme: msg.theme ?? '',
          reused: msg.reused ?? 0, top: msg.top ?? 0, renders: (this.lastStatus?.renders ?? 0) + 1,
          restore: msg.restore,
        };
        break;
      case 'position':
        this.onPosition(msg);
        break;
      case 'toggleTask':
        if (typeof msg.line === 'number') await toggleTask(this.document, msg.line);
        break;
      case 'revealLine':
        if (typeof msg.line === 'number') await revealLine(this.document, msg.line);
        break;
      case 'openLink':
        if (typeof msg.href === 'string') await openLink(this.document, msg.href);
        break;
    }
  }
}

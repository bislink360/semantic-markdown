import * as path from 'node:path';
import * as vscode from 'vscode';
import { BlockEditorHost } from './blockEditorHost';
import { readEditorMessage } from './blockEditorSession';
import { renderSmd, type RenderOptions } from './core';
import { renderSemanticGraphView } from './core/graphVisualizer';
import { blockActiveContent } from './core/activeContent';
import { escapeHtml } from './core/attrs';
import { hasIncludes } from './core/include';
import {
  editableBlocks,
  interactiveBlocks,
  type ContainerBlockUpdate,
  type InteractiveAction,
  type InteractiveKind,
} from './core/interactiveEdit';
import { readerFor } from './files';
import { readPreviewEditBlockMessage, readPreviewInteractiveMessage } from './previewActionProtocol';
import { tryLoadVisualWeights } from './services/adaptiveGraphStore';
import { PreviewSync, readPosition } from './previewSync';
import { applyDocumentBlockEdit, applyDocumentInteractiveAction, openLink, revealLine, toggleTask } from './webviewActions';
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

  show(document: vscode.TextDocument, toSide: boolean, initialTab: 'preview' | 'edit' | 'graph' = 'preview'): void {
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

  /** Run an interactive preview action directly on an open preview's document (used by integration tests). */
  runAction(
    uri: string,
    request: { line: number; kind: InteractiveKind; action: InteractiveAction; text?: string; by?: string; today?: string },
  ): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> | undefined {
    return this.previews.get(uri)?.runAction(request);
  }

  /** Run a quick-edit block update directly on an open preview's document (used by integration tests). */
  runBlockEdit(
    uri: string,
    request: ContainerBlockUpdate & { today?: string },
  ): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> | undefined {
    return this.previews.get(uri)?.runBlockEdit(request);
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
  /** Number of interactive semantic blocks hydrated on the preview page. */
  interactive?: number;
  /** Number of quick-editable semantic cards hydrated on the preview page. */
  editable?: number;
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
  /** Lazily instantiated BlockEditorHost backing the embedded `Edit` tab inside the Preview panel. */
  private editorHost: BlockEditorHost | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly document: vscode.TextDocument,
    column: vscode.ViewColumn,
    private readonly panelKind: 'preview' | 'graph',
    private readonly initialTab: 'preview' | 'edit' | 'graph',
    onDispose: () => void,
  ) {
    const docDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const roots = [
      vscode.Uri.joinPath(context.extensionUri, 'media'),
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview'),
      docDir,
      ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri),
    ];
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
      this.editorHost?.dispose();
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
    if (this.editorHost && changes.length > 0) this.editorHost.recordChange(this.document.version, changes);
    clearTimeout(this.timer);
    if (!this.panel.visible) {
      this.dirty = true;
      this.deferredScrollLine = undefined;
      return;
    }
    this.timer = setTimeout(() => this.update(), 200);
  }

  selectTab(tab: 'preview' | 'edit' | 'graph'): void {
    if (this.panelKind === 'preview') {
      this.panel.webview.postMessage({ type: 'selectViewTab', tab });
    }
  }

  private ensureEditorHost(): BlockEditorHost {
    if (!this.editorHost) {
      this.editorHost = new BlockEditorHost(this.document, {
        renderOptions: () => renderOptions(this.document),
        themePref: themePreference,
        post: (message) => void this.panel.webview.postMessage(message),
        onDiagnosticsChanged: () => this.scheduleUpdate(),
        isVisible: () => this.panel.visible,
      });
    }
    return this.editorHost;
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
    const interactive = interactiveBlocks(text, docFile(this.document));
    const editable = editableBlocks(text);
    // The message is lost if the webview is being torn down or is still loading. The edits stay in `sync`
    // until the page says it has them, and a page that loads from an older `webview.html` asks again ("ready").
    this.panel.webview.postMessage({
      type: 'update',
      html: blockActiveContent(result.html),
      graphHtml: graph.html,
      graphSummary: `${graph.stats.nodes}·${graph.stats.edges}`,
      themePref: themePreference(result.frontMatter),
      interactive,
      editable,
      version,
      since,
      edits,
    });
    if (this.editorHost) this.editorHost.update();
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
      const interactive = interactiveBlocks(text, docFile(this.document));
      const editable = editableBlocks(text);
      const startTab = this.initialTab;
      const paCss = media('preview-actions.css');
      const edCss = media('block-editor.css');
      const paScript = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'preview-actions.js')).toString();
      const edScript = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'block-editor.js')).toString();
      const viewBar =
        `<div class="smd-preview-viewbar smd-u-no-print" role="tablist" aria-label="Preview views" data-smd-bound="1">` +
          `<button type="button" role="tab" id="smd-view-tab-preview" class="smd-preview-viewtab" data-view-tab="preview" aria-controls="smd-root" aria-selected="${String(startTab === 'preview')}" tabindex="${startTab === 'preview' ? '0' : '-1'}">Preview</button>` +
          `<button type="button" role="tab" id="smd-view-tab-edit" class="smd-preview-viewtab" data-view-tab="edit" aria-controls="smd-edit-root" aria-selected="${String(startTab === 'edit')}" tabindex="${startTab === 'edit' ? '0' : '-1'}">Edit</button>` +
          `<button type="button" role="tab" id="smd-view-tab-graph" class="smd-preview-viewtab" data-view-tab="graph" aria-controls="smd-graph-root" aria-selected="${String(startTab === 'graph')}" tabindex="${startTab === 'graph' ? '0' : '-1'}">Graph <span id="smd-view-graph-count" class="smd-preview-viewcount">${graph.stats.nodes}·${graph.stats.edges}</span></button>` +
        `</div>`;
      const body =
        `${viewBar}` +
        `<main id="smd-root" class="smd-view-pane" role="tabpanel" aria-labelledby="smd-view-tab-preview"${startTab === 'preview' ? '' : ' hidden'} data-smd-sync="${escapeHtml(JSON.stringify(this.sync.snapshot(this.document.version)))}" data-smd-interactive="${escapeHtml(JSON.stringify(interactive))}" data-smd-editable="${escapeHtml(JSON.stringify(editable))}">${blockActiveContent(result.html)}</main>` +
        `<section id="smd-edit-root" class="smd-view-pane smd-ed-body" role="tabpanel" aria-labelledby="smd-view-tab-edit"${startTab === 'edit' ? '' : ' hidden'}><div id="smd-ed-toolbar"></div><div id="smd-ed-root" class="smd-ed-root"></div></section>` +
        `<section id="smd-graph-root" class="smd-view-pane" role="tabpanel" aria-labelledby="smd-view-tab-graph"${startTab === 'graph' ? '' : ' hidden'}>${graph.html}</section>`;
      return webviewShell({
        cspSource: webview.cspSource,
        lang: result.lang ?? 'en',
        htmlAttributes: { 'data-smd-theme-pref': themePreference(result.frontMatter) },
        baseHref: `${base}/`,
        styles: [media('vendor', 'katex', 'katex.min.css'), media('smd.css'), paCss, edCss],
        bodyClass: 'smd-body',
        bodyAttributes: {
          'data-smd-pa-css': paCss,
          'data-smd-ed-css': edCss,
          ...(startTab !== 'preview' ? { 'data-smd-initial-tab': startTab } : {}),
        },
        body,
        scripts: [media('vendor', 'mermaid.min.js'), media('runtime.js'), paScript, edScript],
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

  runAction(
    request: { line: number; kind: InteractiveKind; action: InteractiveAction; text?: string; by?: string; today?: string },
  ): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> {
    return applyDocumentInteractiveAction(this.document, { version: this.document.version, ...request });
  }

  runBlockEdit(
    request: ContainerBlockUpdate & { today?: string },
  ): Promise<{ ok: true; message: string; version: number } | { ok: false; error: string }> {
    return applyDocumentBlockEdit(this.document, { version: this.document.version, ...request });
  }

  private lastInteractiveCount: number | undefined;
  private lastEditableCount: number | undefined;

  private async onMessage(msg: { type: string; line?: number; href?: unknown; count?: unknown; editable?: unknown } & Partial<RenderStatus>): Promise<void> {
    // The page shows document content, so its messages are checked before anything acts on them.
    if (typeof msg !== 'object' || msg === null || typeof msg.type !== 'string') return;
    const interactiveMsg = readPreviewInteractiveMessage(msg);
    if (interactiveMsg) {
      const reply = await applyDocumentInteractiveAction(this.document, interactiveMsg);
      void this.panel.webview.postMessage({
        type: 'interactiveResult',
        requestId: interactiveMsg.requestId,
        ...reply,
      });
      return;
    }
    const editBlockMsg = readPreviewEditBlockMessage(msg);
    if (editBlockMsg) {
      const reply = await applyDocumentBlockEdit(this.document, editBlockMsg);
      void this.panel.webview.postMessage({
        type: 'interactiveResult',
        requestId: editBlockMsg.requestId,
        ...reply,
      });
      return;
    }
    if (msg.type === 'editReady' && this.panelKind === 'preview') {
      this.ensureEditorHost().update();
      return;
    }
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
          ...(this.lastInteractiveCount !== undefined ? { interactive: this.lastInteractiveCount } : {}),
          ...(this.lastEditableCount !== undefined ? { editable: this.lastEditableCount } : {}),
        };
        break;
      case 'interactiveHydrated':
        if (typeof msg.count === 'number' && Number.isInteger(msg.count) && msg.count >= 0) {
          this.lastInteractiveCount = msg.count;
          if (this.lastStatus) this.lastStatus = { ...this.lastStatus, interactive: msg.count };
        }
        if (typeof msg.editable === 'number' && Number.isInteger(msg.editable) && msg.editable >= 0) {
          this.lastEditableCount = msg.editable;
          if (this.lastStatus) this.lastStatus = { ...this.lastStatus, editable: msg.editable };
        }
        break;
      case 'position':
        this.onPosition(msg);
        break;
      case 'toggleTask':
        if (typeof msg.line === 'number') await toggleTask(this.document, msg.line);
        break;
      case 'revealLine':
        if (typeof msg.line === 'number') await revealLine(this.document, Math.min(msg.line, Math.max(0, this.document.lineCount - 1)));
        break;
      case 'openLink':
        if (typeof msg.href === 'string') await openLink(this.document, msg.href);
        break;
      default:
        if (this.panelKind === 'preview') {
          const editorMsg = readEditorMessage(msg);
          if (editorMsg && editorMsg.type !== 'ready' && editorMsg.type !== 'toggleTask' && editorMsg.type !== 'openLink' && editorMsg.type !== 'revealLine') {
            await this.ensureEditorHost().handle(editorMsg);
          }
        }
        break;
    }
  }
}

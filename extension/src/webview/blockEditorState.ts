// Typed state-machine unions, pending-edit tracking and DOM builders for the Block Editor webview.
import type { GridCell, GridRequest } from './blockEditorModel';

/** Mutually exclusive editing mode active on the Block Editor page. */
export type ActiveEditorMode<TEditing, TGrid> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'source'; readonly session: TEditing }
  | { readonly kind: 'grid'; readonly grid: TGrid };

/** Mutually exclusive popover open on the Block Editor page. */
export type PopoverState =
  | { readonly kind: 'none' }
  | { readonly kind: 'form'; readonly target: HTMLElement }
  | { readonly kind: 'problems'; readonly target: HTMLElement; readonly key: string }
  | { readonly kind: 'menu'; readonly trigger: HTMLElement };

/** Tracks in-flight Block Editor edit IDs so ack/conflict/notice replies reconcile deterministically. */
export class PendingEditRegistry {
  private counter = 0;
  readonly announcements = new Map<string, string>();
  readonly cellEdits = new Map<string, { cell: GridCell; previous: string }>();
  readonly gridOps = new Map<string, GridRequest>();
  readonly reviewEdits = new Map<string, string>();

  nextId(): string {
    return `e${++this.counter}`;
  }

  clearGridEdits(): void {
    this.cellEdits.clear();
    this.gridOps.clear();
  }
}

export interface ElementOptions {
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
}

/** Create an HTML element with optional class, textContent, attributes and children (never innerHTML). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElementOptions = {},
  children: (Node | null)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  for (const [name, value] of Object.entries(options.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Attach a closed shadow root loaded with the Block Editor's stylesheet. */
export function chromeRoot(host: HTMLElement): ShadowRoot {
  const root = host.attachShadow({ mode: 'closed' });
  const css = document.body.dataset.smdEdCss;
  if (css) root.append(h('link', { attrs: { rel: 'stylesheet', href: css } }));
  return root;
}

/** Create a type="button" button wired to a click handler. */
export function button(text: string, onClick: () => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = h('button', { text, attrs: { type: 'button', ...attrs } });
  b.addEventListener('click', onClick);
  return b;
}

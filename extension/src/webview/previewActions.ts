// Interactive semantic action controls, inline card quick-editing, and 3-tab (`Preview | Edit | Graph`) switching
// inside the VS Code Semantic Markdown Preview webview. Runs after `media/runtime.js` using closed Shadow DOM roots.
import type {
  EditableBlock,
  InteractiveAction,
  InteractiveBlock,
  PreviewEditBlockMessage,
  PreviewInteractiveMessage,
  PreviewInteractiveReply,
} from '../previewActionProtocol';
import { h } from './blockEditorState';
import {
  buttonsForBlock,
  draftIdentity,
  editableSelector,
  KIND_SELECTOR,
  nextViewTabIndex,
  toneClass,
  type ActionButtonSpec,
  type ActionFormSpec,
  type PreviewViewTab,
} from './previewActionsModel';

interface PreviewRuntime {
  mode: string;
  vscode: { postMessage(message: unknown): void } | null;
  announce(text: string): void;
  appState(): unknown;
  saveAppState(value: unknown): void;
}

interface DraftState {
  target: string;
  triggerAction: InteractiveAction;
  text: string;
}

interface InFlightRequest {
  onReply: (reply: PreviewInteractiveReply) => void;
}

const HOST_CLASS = 'smd-pa-host';
const CORNER_CLASS = 'smd-pa-edit-corner';
const EDITABLE_CARD_CLASS = 'smd-pa-editable-card';
const EDITING_CARD_CLASS = 'smd-pa-card-editing';

const runtime = (globalThis as { smdRuntime?: PreviewRuntime }).smdRuntime;
if (typeof document !== 'undefined' && runtime?.mode === 'preview' && runtime.vscode) {
  startPreviewActions(runtime);
}

function startPreviewActions(rt: PreviewRuntime): void {
  const post = (
    msg:
      | PreviewInteractiveMessage
      | PreviewEditBlockMessage
      | { type: 'interactiveHydrated'; count: number; editable: number },
  ) => rt.vscode?.postMessage(msg);

  let currentVersion = readEmbeddedVersion();
  let currentBlocks: InteractiveBlock[] = readEmbeddedBlocks();
  let currentEditable: EditableBlock[] = readEmbeddedEditable();
  let seq = 0;
  const inFlight = new Map<string, InFlightRequest>();

  let activeDraft: DraftState | null = readSavedDraft(rt.appState());
  let activeViewTab: PreviewViewTab = readInitialViewTab(rt.appState());

  function updateAppState(patch: (record: Record<string, unknown>) => void): void {
    const prev = rt.appState();
    const record = prev && typeof prev === 'object' ? { ...(prev as Record<string, unknown>) } : {};
    patch(record);
    rt.saveAppState(Object.keys(record).length ? record : undefined);
  }

  function persistDraft(next: DraftState | null): void {
    activeDraft = next;
    updateAppState((record) => {
      if (next) record.previewDraft = next;
      else delete record.previewDraft;
    });
  }

  // ---- 3-Tab View Bar (`Preview | Edit | Graph`) ---------------------------------------------------------

  function applyViewTab(
    tab: PreviewViewTab,
    options: { focusTab?: boolean; persist?: boolean; jump?: { line: number; openProps?: boolean; editSource?: boolean } } = {},
  ): void {
    const bar = document.querySelector<HTMLElement>('.smd-preview-viewbar');
    const previewRoot = document.getElementById('smd-root');
    const editRoot = document.getElementById('smd-edit-root');
    const graphRoot = document.getElementById('smd-graph-root');
    if (!bar || !previewRoot || !graphRoot) return;

    const prevTab = activeViewTab;
    const resolved: PreviewViewTab = tab === 'edit' && !editRoot ? 'preview' : tab;
    activeViewTab = resolved;

    previewRoot.hidden = resolved !== 'preview';
    if (editRoot) editRoot.hidden = resolved !== 'edit';
    graphRoot.hidden = resolved !== 'graph';

    const btns = Array.from(bar.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    btns.forEach((btn) => {
      const match = btn.getAttribute('data-view-tab') === resolved;
      btn.setAttribute('aria-selected', String(match));
      btn.setAttribute('tabindex', match ? '0' : '-1');
      if (options.focusTab && match) btn.focus();
    });

    if (options.persist !== false) {
      updateAppState((record) => {
        if (resolved === 'preview') delete record.viewTab;
        else record.viewTab = resolved;
      });
    }

    if (prevTab === 'edit' && resolved !== 'edit' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('smd:edit-tab-hide'));
    }
    if (resolved === 'edit' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('smd:edit-tab-show', { detail: options.jump }));
    }
  }

  function bindViewBar(): void {
    const bar = document.querySelector<HTMLElement>('.smd-preview-viewbar');
    if (!bar || bar.dataset.smdTabsBound === '1') return;
    bar.dataset.smdTabsBound = '1';
    const btns = Array.from(bar.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    btns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = normalizeTab(btn.getAttribute('data-view-tab'));
        applyViewTab(next, { focusTab: false, persist: true });
      });
    });
    bar.addEventListener('keydown', (e: KeyboardEvent) => {
      const from = btns.indexOf(e.target as HTMLButtonElement);
      const to = from < 0 ? -1 : nextViewTabIndex(e.key, from, btns.length);
      if (to < 0) return;
      e.preventDefault();
      const next = normalizeTab(btns[to]?.getAttribute('data-view-tab'));
      applyViewTab(next, { focusTab: true, persist: true });
    });
  }

  function jumpToEditTab(line: number, openProps = false): void {
    applyViewTab('edit', { focusTab: false, persist: true, jump: { line, openProps } });
  }

  // ---- Shadow DOM helpers --------------------------------------------------------------------------------

  function createShadow(host: HTMLElement): ShadowRoot {
    const root = host.attachShadow({ mode: 'closed' });
    const css = document.body?.dataset?.smdPaCss;
    if (css) root.append(h('link', { attrs: { rel: 'stylesheet', href: css } }));
    return root;
  }

  function findElement(root: HTMLElement, selector: string, line: number): HTMLElement | null {
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(`${selector}[data-line="${line}"]`));
    return candidates.find((el) => !el.closest('.smd-include')) ?? null;
  }

  function mountFooterHost(card: HTMLElement, host: HTMLElement): void {
    if (card.tagName === 'DETAILS') {
      const body =
        card.querySelector<HTMLElement>(':scope > .smd-callout-body') ??
        card.querySelector<HTMLElement>(':scope > .smd-review-body') ??
        card.querySelector<HTMLElement>(':scope > .smd-details-body') ??
        card.querySelector<HTMLElement>(':scope > .smd-agent-body') ??
        card;
      body.append(host);
      return;
    }
    const backlinks = card.querySelector<HTMLElement>(':scope > .smd-block-backlinks');
    if (backlinks) backlinks.before(host);
    else card.append(host);
  }

  // ---- Hydration -----------------------------------------------------------------------------------------

  function hydrateInteractive(): void {
    const root = document.getElementById('smd-root');
    if (!root) return;
    root.querySelectorAll(`.${HOST_CLASS}, .${CORNER_CLASS}`).forEach((el) => el.remove());

    const editableByLine = new Map<number, EditableBlock>();
    for (const eb of currentEditable) editableByLine.set(eb.line, eb);

    let hydratedActions = 0;
    let hydratedEditable = 0;
    const cardsWithEditButton = new Set<number>();

    for (const block of currentBlocks) {
      const specs = buttonsForBlock(block);
      if (!specs.length) continue;
      const card = findElement(root, KIND_SELECTOR[block.kind], block.line);
      if (!card) continue;
      const editable = editableByLine.get(block.line);
      buildBlockControls(card, block, specs, editable);
      if (editable) {
        cardsWithEditButton.add(block.line);
        hydratedEditable++;
      }
      hydratedActions++;
    }

    // Mount hover `✎ Edit` controls on all other editable semantic cards (`constraint`, `requirement`, `risk`, `incident`, `api`, callouts, etc.).
    for (const editable of currentEditable) {
      if (cardsWithEditButton.has(editable.line)) continue;
      const card = findElement(root, editableSelector(editable.kind), editable.line);
      if (!card) continue;
      buildQuickEditOnly(card, editable);
      hydratedEditable++;
    }

    post({ type: 'interactiveHydrated', count: hydratedActions, editable: hydratedEditable });
  }

  /** Build the inline quick-edit drawer (attributes + title + body) for any editable semantic container. */
  function attachQuickEditDrawer(
    card: HTMLElement,
    editable: EditableBlock,
    drawerHolder: HTMLElement,
    notice: HTMLElement,
    onToggle?: (open: boolean) => void,
  ): { toggle: () => void; isOpen: () => boolean } {
    let open = false;
    let busy = false;

    const showNotice = (text: string | null) => {
      if (!text) {
        notice.hidden = true;
        notice.textContent = '';
        return;
      }
      notice.textContent = text;
      notice.hidden = false;
    };

    const close = () => {
      open = false;
      drawerHolder.hidden = true;
      drawerHolder.replaceChildren();
      card.classList?.remove?.(EDITING_CARD_CLASS);
      showNotice(null);
      onToggle?.(false);
    };

    const openDrawer = () => {
      open = true;
      showNotice(null);
      card.classList?.add?.(EDITING_CARD_CLASS);
      onToggle?.(true);

      const headerTitle = h('span', {
        className: 'pa-label',
        text: `Edit ${editable.kind}${editable.id ? ` #${editable.id}` : ''}`,
      });
      const editTabLink = h('button', {
        className: 'pa-link-btn',
        text: 'Open in Edit tab →',
        attrs: { type: 'button', title: 'Switch to the full Block Editor tab at this block' },
      });
      editTabLink.addEventListener('click', () => {
        close();
        jumpToEditTab(editable.line, true);
      });
      const headerRow = h('div', { className: 'pa-edit-header' }, [headerTitle, editTabLink]);

      const controls = new Map<string, HTMLInputElement | HTMLSelectElement>();
      const attrNodes: HTMLElement[] = [];

      for (const field of editable.fields) {
        const id = `pa-attr-${editable.line}-${field.name}`;
        let control: HTMLInputElement | HTMLSelectElement;
        if (field.kind === 'select' || field.kind === 'color') {
          const select = h('select', { attrs: { id, 'aria-label': field.label } });
          for (const opt of field.options ?? ['']) {
            const optionEl = h('option', { text: opt || '(default)', attrs: { value: opt } });
            if (opt === field.value) optionEl.selected = true;
            select.append(optionEl);
          }
          select.value = field.value;
          control = select;
        } else if (field.kind === 'flag') {
          const cb = h('input', { attrs: { id, type: 'checkbox', 'aria-label': field.label } });
          cb.checked = field.value === 'true';
          control = cb;
        } else {
          const input = h('input', { attrs: { id, type: 'text', value: field.value, 'aria-label': field.label } });
          input.value = field.value;
          control = input;
        }
        controls.set(field.name, control);
        const label = h('label', { className: 'pa-field-label', text: field.label, attrs: { for: id } });
        attrNodes.push(
          h('div', { className: field.kind === 'flag' ? 'pa-field pa-field-flag' : 'pa-field' },
            field.kind === 'flag' ? [control, label] : [label, control]),
        );
      }

      let titleInput: HTMLInputElement | null = null;
      let titleNode: HTMLElement | null = null;
      if (editable.hasTitle) {
        const tid = `pa-title-${editable.line}`;
        titleInput = h('input', {
          attrs: { id: tid, type: 'text', placeholder: 'Block title…', 'aria-label': 'Title' },
        });
        titleInput.value = editable.title;
        titleNode = h('div', { className: 'pa-field pa-field-full' }, [
          h('label', { className: 'pa-field-label', text: 'Title', attrs: { for: tid } }),
          titleInput,
        ]);
      }

      const bid = `pa-body-${editable.line}`;
      const bodyArea = h('textarea', {
        attrs: { id: bid, rows: String(Math.min(10, Math.max(3, editable.body.split('\n').length + 1))), 'aria-label': 'Content' },
      });
      bodyArea.value = editable.body;
      const bodyNode = h('div', { className: 'pa-field pa-field-full' }, [
        h('label', { className: 'pa-field-label', text: 'Content (Markdown)', attrs: { for: bid } }),
        bodyArea,
      ]);

      const setBusy = (state: boolean) => {
        busy = state;
        drawerHolder
          .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('button, input, select, textarea')
          .forEach((el) => {
            el.disabled = state;
          });
      };

      const submit = () => {
        if (busy) return;
        showNotice(null);
        const attrs: Record<string, string | true | null> = {};
        let hasAttrChange = false;
        for (const field of editable.fields) {
          const ctrl = controls.get(field.name);
          if (!ctrl) continue;
          if (field.kind === 'flag') {
            const nextChecked = (ctrl as HTMLInputElement).checked;
            const prevChecked = field.value === 'true';
            if (nextChecked !== prevChecked) {
              attrs[field.name] = nextChecked ? true : null;
              hasAttrChange = true;
            }
          } else {
            const nextVal = ctrl.value.trim();
            if (nextVal !== field.value) {
              attrs[field.name] = nextVal === '' ? null : nextVal;
              hasAttrChange = true;
            }
          }
        }
        const titleChanged = titleInput !== null && titleInput.value !== editable.title;
        const bodyChanged = bodyArea.value !== editable.body;
        if (!hasAttrChange && !titleChanged && !bodyChanged) {
          close();
          return;
        }

        setBusy(true);
        const requestId = `pa-edit-${++seq}`;
        inFlight.set(requestId, {
          onReply: (reply) => {
            setBusy(false);
            if (reply.ok) {
              close();
              rt.announce(`${reply.message} Press Ctrl+Z in the editor to undo.`);
            } else {
              showNotice(reply.error);
              rt.announce(reply.error);
            }
          },
        });
        post({
          type: 'editBlock',
          requestId,
          version: currentVersion,
          line: editable.line,
          kind: editable.kind,
          ...(titleChanged && titleInput ? { title: titleInput.value } : {}),
          ...(hasAttrChange ? { attrs } : {}),
          ...(bodyChanged ? { body: bodyArea.value } : {}),
        });
      };

      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
          return;
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submit();
        }
      };
      (bodyArea as HTMLElement).addEventListener('keydown', onKey);
      if (titleInput) (titleInput as HTMLElement).addEventListener('keydown', onKey);

      const saveBtn = h('button', { className: 'pa-primary', text: 'Save Changes', attrs: { type: 'button' } });
      saveBtn.addEventListener('click', submit);
      const cancelBtn = h('button', { text: 'Cancel', attrs: { type: 'button' } });
      cancelBtn.addEventListener('click', close);

      const actionsRow = h('div', { className: 'pa-form-actions' }, [
        h('div', { className: 'pa-form-buttons' }, [saveBtn, cancelBtn]),
        h('span', { className: 'pa-hint', text: 'Ctrl+Enter to save · Esc to cancel' }),
      ]);

      const grid = attrNodes.length ? h('div', { className: 'pa-grid' }, attrNodes) : null;
      const formBox = h('div', { className: 'pa-form pa-edit-form' }, [headerRow, grid, titleNode, bodyNode, actionsRow]);
      drawerHolder.replaceChildren(formBox);
      drawerHolder.hidden = false;
      (titleInput ?? bodyArea).focus();
    };

    return {
      toggle: () => {
        if (open) close();
        else openDrawer();
      },
      isOpen: () => open,
    };
  }

  /** Mount a floating top-right hover `✎ Edit` pill on a card (when not a collapsed `<details>`). */
  function mountEditCorner(card: HTMLElement, kind: string, onClick: () => void): void {
    card.classList?.add?.(EDITABLE_CARD_CLASS);
    const corner = h('div', { className: `${CORNER_CLASS} smd-u-no-print` });
    corner.addEventListener('click', (e) => e.stopPropagation());
    corner.addEventListener('dblclick', (e) => e.stopPropagation());
    const shadow = createShadow(corner);
    const btn = h('button', {
      className: 'pa-corner-btn',
      text: '✎ Edit',
      attrs: { type: 'button', title: `Edit this ${kind} block (attributes, title, or content)` },
    });
    btn.addEventListener('click', onClick);
    shadow.append(btn);
    if (card.tagName === 'DETAILS') {
      const body =
        card.querySelector<HTMLElement>(':scope > .smd-callout-body') ??
        card.querySelector<HTMLElement>(':scope > .smd-details-body') ??
        card.querySelector<HTMLElement>(':scope > .smd-agent-body') ??
        card;
      body.prepend(corner);
    } else {
      card.append(corner);
    }
  }

  /** Mount hover `✎ Edit` + expandable drawer on cards that don't have triage buttons (`constraint`, `risk`, `incident`, `requirement`, `api`, etc.). */
  function buildQuickEditOnly(card: HTMLElement, editable: EditableBlock): void {
    const host = h('div', { className: `${HOST_CLASS} smd-u-no-print` });
    host.hidden = true;
    host.addEventListener('dblclick', (e) => e.stopPropagation());
    host.addEventListener('click', (e) => e.stopPropagation());

    const shadow = createShadow(host);
    const wrap = h('div', { className: 'pa-wrap', attrs: { role: 'group', 'aria-label': `Edit ${editable.kind}` } });
    const drawerHolder = h('div');
    drawerHolder.hidden = true;
    const notice = h('div', { className: 'pa-notice', attrs: { role: 'alert' } });
    notice.hidden = true;
    wrap.append(drawerHolder, notice);
    shadow.append(wrap);
    mountFooterHost(card, host);

    const drawer = attachQuickEditDrawer(card, editable, drawerHolder, notice, (isOpen) => {
      host.hidden = !isOpen;
    });
    mountEditCorner(card, editable.kind, () => drawer.toggle());
  }

  /** Mount interactive triage action buttons + optional inline quick-edit button on actionable cards. */
  function buildBlockControls(
    card: HTMLElement,
    block: InteractiveBlock,
    specs: readonly ActionButtonSpec[],
    editable?: EditableBlock,
  ): void {
    const host = h('div', { className: `${HOST_CLASS} smd-u-no-print` });
    host.addEventListener('dblclick', (e) => e.stopPropagation());
    host.addEventListener('click', (e) => e.stopPropagation());

    const shadow = createShadow(host);
    const wrap = h('div', { className: 'pa-wrap', attrs: { role: 'group', 'aria-label': `${block.kind} actions` } });
    const bar = h('div', { className: 'pa-bar' });
    const formHolder = h('div');
    formHolder.hidden = true;
    const editDrawerHolder = h('div');
    editDrawerHolder.hidden = true;
    const notice = h('div', { className: 'pa-notice', attrs: { role: 'alert' } });
    notice.hidden = true;

    const targetKey = draftIdentity(block);
    const actionButtons = new Map<InteractiveAction, HTMLButtonElement>();
    let busy = false;

    const setBusy = (state: boolean) => {
      busy = state;
      actionButtons.forEach((btn) => {
        btn.disabled = state;
      });
      formHolder
        .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>('button, input, textarea')
        .forEach((el) => {
          el.disabled = state;
        });
    };

    const showNotice = (text: string | null) => {
      if (!text) {
        notice.hidden = true;
        notice.textContent = '';
        return;
      }
      notice.textContent = text;
      notice.hidden = false;
    };

    const sendAction = (action: InteractiveAction, text?: string, onSuccessCloseForm?: () => void) => {
      if (busy) return;
      showNotice(null);
      setBusy(true);
      const requestId = `pa-${++seq}`;
      inFlight.set(requestId, {
        onReply: (reply) => {
          setBusy(false);
          if (reply.ok) {
            onSuccessCloseForm?.();
            rt.announce(`${reply.message} Press Ctrl+Z in the editor to undo.`);
          } else {
            showNotice(reply.error);
            rt.announce(reply.error);
          }
        },
      });
      post({
        type: 'interactiveAction',
        requestId,
        version: currentVersion,
        line: block.line,
        kind: block.kind,
        action,
        ...(text !== undefined ? { text } : {}),
      });
    };

    const closeForm = (focusTrigger?: InteractiveAction) => {
      formHolder.hidden = true;
      formHolder.replaceChildren();
      if (activeDraft?.target === targetKey) persistDraft(null);
      if (focusTrigger) actionButtons.get(focusTrigger)?.focus();
    };

    const openForm = (triggerAction: InteractiveAction, formSpec: ActionFormSpec, initialText = '', autoFocus = true) => {
      showNotice(null);
      const labelEl = h('div', { className: 'pa-label', text: formSpec.heading });
      const field: HTMLTextAreaElement | HTMLInputElement =
        formSpec.mode === 'multiline'
          ? h('textarea', { attrs: { placeholder: formSpec.placeholder, rows: '3', 'aria-label': formSpec.heading } })
          : h('input', { attrs: { type: 'text', placeholder: formSpec.placeholder, 'aria-label': formSpec.heading } });
      field.value = initialText;
      persistDraft({ target: targetKey, triggerAction, text: initialText });

      field.addEventListener('input', () => {
        persistDraft({ target: targetKey, triggerAction, text: field.value });
      });

      const primarySubmit = formSpec.submits[0]!;
      const submitWith = (submitAction: InteractiveAction) => {
        const val = field.value.trim();
        if (!val) {
          showNotice('Please enter text before submitting.');
          field.focus();
          return;
        }
        sendAction(submitAction, val, () => closeForm());
      };

      (field as HTMLElement).addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeForm(triggerAction);
          return;
        }
        if (formSpec.mode === 'singleline' && e.key === 'Enter') {
          e.preventDefault();
          submitWith(primarySubmit.action);
          return;
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submitWith(primarySubmit.action);
        }
      });

      const submitButtons = formSpec.submits.map((opt) => {
        const cls = toneClass(opt.tone);
        const btn = h('button', {
          ...(cls ? { className: cls } : {}),
          text: opt.label,
          attrs: { type: 'button' },
        });
        btn.addEventListener('click', () => submitWith(opt.action));
        return btn;
      });

      const cancelBtn = h('button', { text: 'Cancel', attrs: { type: 'button' } });
      cancelBtn.addEventListener('click', () => closeForm(triggerAction));

      const hintText = formSpec.mode === 'multiline' ? 'Ctrl+Enter to submit · Esc to cancel' : 'Enter to submit · Esc to cancel';
      const actionsRow = h('div', { className: 'pa-form-actions' }, [
        h('div', { className: 'pa-form-buttons' }, [...submitButtons, cancelBtn]),
        h('span', { className: 'pa-hint', text: hintText }),
      ]);

      const formBox = h('div', { className: 'pa-form' }, [labelEl, field, actionsRow]);
      formHolder.replaceChildren(formBox);
      formHolder.hidden = false;
      if (autoFocus) field.focus();
    };

    for (const spec of specs) {
      const cls = toneClass(spec.tone);
      const btn = h('button', {
        ...(cls ? { className: cls } : {}),
        text: spec.label,
        attrs: { type: 'button', title: spec.title },
      });
      btn.addEventListener('click', () => {
        if (spec.form) {
          const isSameOpen = !formHolder.hidden && activeDraft?.target === targetKey && activeDraft.triggerAction === spec.action;
          if (isSameOpen) closeForm(spec.action);
          else openForm(spec.action, spec.form);
        } else {
          sendAction(spec.action);
        }
      });
      actionButtons.set(spec.action, btn);
      bar.append(btn);
    }

    wrap.append(bar, formHolder, editDrawerHolder, notice);
    shadow.append(wrap);
    mountFooterHost(card, host);

    if (editable) {
      const drawer = attachQuickEditDrawer(card, editable, editDrawerHolder, notice);
      mountEditCorner(card, editable.kind, () => drawer.toggle());
    }

    // Restore an in-progress draft if it belongs to this block and the action still exists.
    if (activeDraft?.target === targetKey) {
      const matchingSpec = specs.find((s) => s.action === activeDraft!.triggerAction && s.form);
      if (matchingSpec?.form) {
        openForm(matchingSpec.action, matchingSpec.form, activeDraft.text, false);
      }
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.origin) return;
    const msg = (event.data ?? {}) as Record<string, unknown>;
    if (msg.type === 'update') {
      if (typeof msg.version === 'number') currentVersion = msg.version;
      if (Array.isArray(msg.interactive)) currentBlocks = msg.interactive as InteractiveBlock[];
      if (Array.isArray(msg.editable)) currentEditable = msg.editable as EditableBlock[];
      // `runtime.js` registers its message listener first and synchronously replaces `#smd-root` before this runs.
      hydrateInteractive();
      applyViewTab(activeViewTab, { focusTab: false, persist: false });
      return;
    }
    if (msg.type === 'selectViewTab' && typeof msg.tab === 'string') {
      applyViewTab(normalizeTab(msg.tab), { focusTab: false, persist: true });
      return;
    }
    if (msg.type === 'interactiveResult' && typeof msg.requestId === 'string') {
      const pending = inFlight.get(msg.requestId);
      if (!pending) return;
      inFlight.delete(msg.requestId);
      pending.onReply(msg as unknown as PreviewInteractiveReply);
    }
  });

  bindViewBar();
  hydrateInteractive();
  applyViewTab(activeViewTab, { focusTab: false, persist: false });
}

function normalizeTab(value: string | null | undefined): PreviewViewTab {
  if (value === 'edit' || value === 'graph') return value;
  return 'preview';
}

function readInitialViewTab(state: unknown): PreviewViewTab {
  if (state && typeof state === 'object') {
    const saved = (state as { viewTab?: unknown }).viewTab;
    if (saved === 'preview' || saved === 'edit' || saved === 'graph') return saved;
  }
  return normalizeTab(document.body?.dataset?.smdInitialTab);
}

function readEmbeddedVersion(): number {
  const root = document.getElementById('smd-root');
  try {
    const parsed = JSON.parse(root?.dataset?.smdSync ?? 'null') as { version?: unknown } | null;
    return typeof parsed?.version === 'number' ? parsed.version : 0;
  } catch {
    return 0;
  }
}

function readEmbeddedBlocks(): InteractiveBlock[] {
  const root = document.getElementById('smd-root');
  try {
    const parsed = JSON.parse(root?.dataset?.smdInteractive ?? '[]');
    return Array.isArray(parsed) ? (parsed as InteractiveBlock[]) : [];
  } catch {
    return [];
  }
}

function readEmbeddedEditable(): EditableBlock[] {
  const root = document.getElementById('smd-root');
  try {
    const parsed = JSON.parse(root?.dataset?.smdEditable ?? '[]');
    return Array.isArray(parsed) ? (parsed as EditableBlock[]) : [];
  } catch {
    return [];
  }
}

function readSavedDraft(state: unknown): DraftState | null {
  if (!state || typeof state !== 'object') return null;
  const draft = (state as { previewDraft?: unknown }).previewDraft;
  if (!draft || typeof draft !== 'object') return null;
  const d = draft as Record<string, unknown>;
  if (typeof d.target === 'string' && typeof d.triggerAction === 'string' && typeof d.text === 'string') {
    return { target: d.target, triggerAction: d.triggerAction as InteractiveAction, text: d.text };
  }
  return null;
}

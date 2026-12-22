import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import vm from 'node:vm';
import {
  actionNeedsActor,
  actionNeedsText,
  applyInteractiveAction,
  editableBlocks,
  interactiveBlocks,
  newValidationErrors,
  updateContainerBlock,
} from '../src/core/interactiveEdit';
import { renderBlocks, segmentSmd } from '../src/core/blocks';
import { blockRevision } from '../src/core/revision';
import type { TextEdit } from '../src/core/sourceEdit';
import { validateSmd } from '../src/core/validate';
import {
  BlockEditorSession,
  readEditorMessage,
  type BlockView,
  type DocumentPort,
  type HostMessage,
  type RenderMessage,
  type SessionMessage,
} from '../src/blockEditorSession';
import {
  MAX_ACTION_TEXT,
  readPreviewEditBlockMessage,
  readPreviewInteractiveMessage,
} from '../src/previewActionProtocol';
import {
  buttonsForBlock,
  draftIdentity,
  editableSelector,
  nextViewTabIndex,
  toneClass,
} from '../src/webview/previewActionsModel';

const TODAY = '2026-12-20';

test('interactiveBlocks discovers questions, decisions, options, assumptions, gates and reviews', () => {
  const base = [
    '---',
    'smd: 2',
    'title: Spec',
    'summary: Interactive preview test.',
    'status: review',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Open items',
    '',
    ':::question Should we cache tokens?',
    'Need latency numbers.',
    ':::',
    '',
    ':::decision{#D1} Use Redis',
    'Fast in-memory cache.',
    ':::',
    '',
    '::::alternatives{decides=D1} Cache choices',
    ':::option{#OPT1 status=chosen} Redis',
    'Managed cluster.',
    ':::',
    ':::option{#OPT2} Memcached',
    'Simpler protocol.',
    ':::',
    '::::',
    '',
    ':::assumption{#A1} Peak load stays below 5k RPS',
    'Based on Q3 traffic.',
    ':::',
    '',
    ':::gate{#G1 kind=security} Security sign-off',
    '- [ ] Threat model reviewed',
    ':::',
    '',
  ].join('\n');
  const d1Rev = (blockRevision(base, 'D1') as { revision: string }).revision;
  const doc = [
    base,
    `:::suggestion{for=D1 author=@agent date=${TODAY} rev=${d1Rev}}`,
    'Fast cluster with replica failover.',
    ':::',
    '',
    `:::comment{for=D1 author=@lee date=${TODAY} rev=${d1Rev}}`,
    'Check memory budget.',
    ':::',
    '',
  ].join('\n');

  const items = interactiveBlocks(doc);
  assert.deepEqual(
    items.map((i) => ({ kind: i.kind, id: i.id, status: i.status, actions: i.actions })),
    [
      { kind: 'question', id: undefined, status: 'open', actions: ['answer', 'withdraw'] },
      { kind: 'decision', id: 'D1', status: 'proposed', actions: ['accept', 'reject', 'comment'] },
      { kind: 'option', id: 'OPT1', status: 'chosen', actions: ['reject', 'reopen'] },
      { kind: 'option', id: 'OPT2', status: 'considered', actions: ['choose', 'reject', 'defer'] },
      { kind: 'assumption', id: 'A1', status: 'unvalidated', actions: ['validate', 'invalidate'] },
      { kind: 'gate', id: 'G1', status: 'open', actions: ['ready', 'block', 'waive'] },
      { kind: 'suggestion', id: undefined, status: 'open', actions: ['accept', 'reject'] },
      { kind: 'comment', id: undefined, status: 'open', actions: ['resolve'] },
    ],
  );
});

test('answering an unnamed question auto-mints an id, inserts kind=answer comment, and validates cleanly', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Questions',
    'summary: Test question lifecycle.',
    'status: review',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Section',
    '',
    ':::question Should we support dark mode?',
    'Users asked for it.',
    ':::',
    '',
  ].join('\r\n');

  const qLine = doc.split(/\r?\n/).findIndex((l) => l.startsWith(':::question'));
  const answered = applyInteractiveAction(doc, {
    line: qLine,
    kind: 'question',
    action: 'answer',
    by: 'maya',
    today: TODAY,
    text: 'Yes, follow VS Code theme variables automatically.',
  });
  assert.equal(answered.ok, true);
  if (!answered.ok) return;

  assert.ok(!/[^\r]\n/.test(answered.text), 'preserves CRLF line endings');
  assert.match(answered.text, /:::question\{#Q1 status=answered by=@maya on=2026-12-20\} Should we support dark mode\?/);
  assert.match(answered.text, /:::comment\{for=Q1 author=@maya date=2026-12-20 rev=[0-9a-f]+ kind=answer\}/);
  assert.deepEqual(validateSmd(answered.text, { today: TODAY }), []);

  // Answer comments (`kind=answer`) are part of the question lifecycle, not standalone open review items.
  const blocksAfterAnswer = interactiveBlocks(answered.text);
  assert.equal(blocksAfterAnswer.length, 1);
  assert.deepEqual(blocksAfterAnswer[0]?.actions, ['incorporate', 'answer', 'reopen']);

  // Incorporate -> Reopen -> Withdraw
  const incorporated = applyInteractiveAction(answered.text, {
    line: qLine,
    kind: 'question',
    action: 'incorporate',
    by: '@maya',
    today: TODAY,
  });
  assert.equal(incorporated.ok, true);
  if (!incorporated.ok) return;
  assert.match(incorporated.text, /status=incorporated/);
  assert.deepEqual(validateSmd(incorporated.text, { today: TODAY }), []);

  const reopened = applyInteractiveAction(incorporated.text, {
    line: qLine,
    kind: 'question',
    action: 'reopen',
    by: '@maya',
    today: TODAY,
  });
  assert.equal(reopened.ok, true);
  if (!reopened.ok) return;
  assert.match(reopened.text, /status=open/);

  const noReason = applyInteractiveAction(reopened.text, {
    line: qLine,
    kind: 'question',
    action: 'withdraw',
    by: '@maya',
    today: TODAY,
    text: '   ',
  });
  assert.equal(noReason.ok, false);

  const withdrawn = applyInteractiveAction(reopened.text, {
    line: qLine,
    kind: 'question',
    action: 'withdraw',
    by: '@maya',
    today: TODAY,
    text: 'Superseded by theme RFC.',
  });
  assert.equal(withdrawn.ok, true);
  if (!withdrawn.ok) return;
  assert.match(withdrawn.text, /status=withdrawn/);
  assert.match(withdrawn.text, /reason="Superseded by theme RFC\."/);
  assert.deepEqual(validateSmd(withdrawn.text, { today: TODAY }), []);
});

test('accepting and rejecting decisions updates status/date/owner and supports rationale comments', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Decisions',
    'summary: Test decision lifecycle.',
    'status: review',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Architecture',
    '',
    ':::decision Use SQLite for local graph cache',
    'Zero external daemon.',
    ':::',
    '',
  ].join('\n');

  const dLine = doc.split('\n').findIndex((l) => l.startsWith(':::decision'));
  const accepted = applyInteractiveAction(doc, {
    line: dLine,
    kind: 'decision',
    action: 'accept',
    by: '@maya',
    today: TODAY,
  });
  assert.equal(accepted.ok, true);
  if (!accepted.ok) return;
  assert.match(accepted.text, /:::decision\{status=accepted date=2026-12-20 owner=@maya\} Use SQLite for local graph cache/);
  assert.deepEqual(newValidationErrors(doc, accepted.text, { today: TODAY }), []);

  // Rejecting with a rationale note auto-mints `#D1`, preserves existing `@maya` owner, and appends a comment.
  const rejectedWithNote = applyInteractiveAction(accepted.text, {
    line: dLine,
    kind: 'decision',
    action: 'reject',
    by: '@lee',
    today: TODAY,
    text: 'Requires native addon fallback on restricted runners.',
  });
  assert.equal(rejectedWithNote.ok, true);
  if (!rejectedWithNote.ok) return;
  assert.match(rejectedWithNote.text, /:::decision\{#D1 status=rejected date=2026-12-20 owner=@maya\}/);
  assert.match(rejectedWithNote.text, /:::comment\{for=D1 author=@lee date=2026-12-20 rev=[0-9a-f]+\}/);
  assert.match(rejectedWithNote.text, /Requires native addon fallback on restricted runners\./);
  assert.deepEqual(newValidationErrors(accepted.text, rejectedWithNote.text, { today: TODAY }, true), []);
});

test('superseded decisions cannot be accepted interactively', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Decisions',
    'summary: Superseded check.',
    'status: review',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Architecture',
    '',
    ':::decision{#D1 status=superseded} Old bus',
    'Legacy.',
    ':::',
    '',
    ':::decision{#D2 status=accepted supersedes=D1} New bus',
    'Replacement.',
    ':::',
    '',
  ].join('\n');

  const items = interactiveBlocks(doc);
  assert.deepEqual(items[0]?.actions, ['comment']);
  const res = applyInteractiveAction(doc, { line: items[0]!.line, kind: 'decision', action: 'accept', today: TODAY });
  assert.equal(res.ok, false);
});

test('choosing an option inside alternatives clears any previously chosen sibling option', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Options',
    'summary: Alternatives exclusivity.',
    'status: review',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Storage',
    '',
    '::::alternatives',
    ':::option{#O1 status=chosen} Option A',
    'First.',
    ':::',
    ':::option{#O2} Option B',
    'Second.',
    ':::',
    '::::',
    '',
  ].join('\n');

  const opt2Line = doc.split('\n').findIndex((l) => l.includes('#O2'));
  const chosen = applyInteractiveAction(doc, { line: opt2Line, kind: 'option', action: 'choose', today: TODAY });
  assert.equal(chosen.ok, true);
  if (!chosen.ok) return;
  assert.match(chosen.text, /:::option\{#O1 status=considered\} Option A/);
  assert.match(chosen.text, /:::option\{#O2 status=chosen\} Option B/);
  assert.deepEqual(validateSmd(chosen.text, { today: TODAY }), []);
});

test('assumption and gate transitions update status cleanly', () => {
  const doc = [
    '## Ops',
    '',
    ':::assumption{#A1} Latency under 20ms',
    'Measured in staging.',
    ':::',
    '',
    ':::gate{#G1 kind=release} Release readiness',
    '- [x] Smoke tests green',
    ':::',
    '',
  ].join('\n');

  const validated = applyInteractiveAction(doc, { line: 2, kind: 'assumption', action: 'validate', today: TODAY });
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  assert.match(validated.text, /:::assumption\{#A1 status=validated\}/);

  const ready = applyInteractiveAction(validated.text, { line: 6, kind: 'gate', action: 'ready', today: TODAY });
  assert.equal(ready.ok, true);
  if (!ready.ok) return;
  assert.match(ready.text, /:::gate\{#G1 kind=release status=ready\}/);
});

test('preview wire protocol and UI model helpers validate and format actions', () => {
  assert.equal(actionNeedsActor('question', 'answer'), true);
  assert.equal(actionNeedsActor('decision', 'accept'), false);
  assert.equal(actionNeedsActor('decision', 'accept', 'LGTM'), true);
  assert.equal(actionNeedsText('question', 'answer'), true);
  assert.equal(actionNeedsText('question', 'withdraw'), true);
  assert.equal(actionNeedsText('decision', 'accept'), false);

  const valid = readPreviewInteractiveMessage({
    type: 'interactiveAction',
    requestId: 'pa-1',
    version: 3,
    line: 10,
    kind: 'question',
    action: 'answer',
    text: 'My answer',
  });
  assert.deepEqual(valid, {
    type: 'interactiveAction',
    requestId: 'pa-1',
    version: 3,
    line: 10,
    kind: 'question',
    action: 'answer',
    text: 'My answer',
  });
  assert.equal(readPreviewInteractiveMessage({ type: 'interactiveAction', requestId: 'bad id!', version: 1, line: 0, kind: 'question', action: 'answer' }), undefined);
  assert.equal(readPreviewInteractiveMessage({ type: 'interactiveAction', requestId: 'pa-2', version: 1, line: -1, kind: 'question', action: 'answer' }), undefined);
  assert.equal(readPreviewInteractiveMessage({ type: 'interactiveAction', requestId: 'pa-3', version: 1, line: 0, kind: 'unknown', action: 'answer' }), undefined);
  assert.equal(
    readPreviewInteractiveMessage({
      type: 'interactiveAction',
      requestId: 'pa-4',
      version: 1,
      line: 0,
      kind: 'question',
      action: 'answer',
      text: 'x'.repeat(MAX_ACTION_TEXT + 1),
    }),
    undefined,
  );

  const decisionButtons = buttonsForBlock({ line: 5, kind: 'decision', id: 'D1', status: 'proposed', actions: ['accept', 'reject', 'comment'] });
  assert.deepEqual(decisionButtons.map((b) => b.action), ['accept', 'reject', 'comment']);
  assert.equal(decisionButtons[2]?.form?.submits.length, 3, 'proposed decision comment form also offers Accept & Comment and Reject & Comment');
  assert.equal(draftIdentity({ kind: 'question', line: 8, id: 'Q2' }), 'question#Q2');
  assert.equal(draftIdentity({ kind: 'question', line: 8 }), 'question@8');
  assert.equal(toneClass('accept'), 'pa-accept');
  assert.equal(toneClass('reject'), 'pa-reject');
  assert.equal(editableSelector('constraint'), '.smd-constraint');
  assert.equal(editableSelector('warning'), '.smd-callout-warning');
  assert.equal(nextViewTabIndex('ArrowRight', 0, 3), 1);
  assert.equal(nextViewTabIndex('ArrowLeft', 0, 3), 2);
  assert.equal(nextViewTabIndex('End', 0, 3), 2);
});

test('editableBlocks and updateContainerBlock edit constraint severity/level, title and body cleanly', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Constraints',
    'summary: Quick edit test.',
    'status: draft',
    'owners: ["@maya"]',
    `updated: ${TODAY}`,
    '---',
    '',
    '## Constraints',
    '',
    ':::constraint{#C-AUDIENCE scope=document level=must} Pre-selection audience isolation',
    'Sections marked `{agent=skip}` MUST be blanked.',
    ':::',
    '',
    ':::incident{#INC1 severity=sev2 status=active} Queue backlog',
    'Workers slowed down.',
    ':::',
    '',
  ].join('\r\n');

  const editable = editableBlocks(doc);
  assert.equal(editable.length, 2);
  const cBlock = editable[0]!;
  assert.equal(cBlock.kind, 'constraint');
  assert.equal(cBlock.id, 'C-AUDIENCE');
  assert.equal(cBlock.title, 'Pre-selection audience isolation');
  assert.equal(cBlock.body, 'Sections marked `{agent=skip}` MUST be blanked.');
  const levelField = cBlock.fields.find((f) => f.name === 'level');
  assert.deepEqual(levelField?.options, ['', 'must', 'should']);
  assert.equal(levelField?.value, 'must');

  const updated = updateContainerBlock(doc, {
    line: cBlock.line,
    kind: 'constraint',
    title: 'Audience isolation (advisory)',
    attrs: { level: 'should', scope: 'section' },
    body: 'Sections marked `{agent=skip}` should be blanked.\nExtra guidance line.',
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.ok(!/[^\r]\n/.test(updated.text), 'preserves CRLF line endings');
  assert.match(
    updated.text,
    /:::constraint\{#C-AUDIENCE scope=section level=should\} Audience isolation \(advisory\)\r\nSections marked `\{agent=skip\}` should be blanked\.\r\nExtra guidance line\.\r\n:::/,
  );
  assert.match(updated.text, /:::incident\{#INC1 severity=sev2 status=active\} Queue backlog/);
  assert.deepEqual(validateSmd(updated.text, { today: TODAY }), []);

  // Rejects unknown attribute on constraint.
  const bad = updateContainerBlock(doc, {
    line: cBlock.line,
    kind: 'constraint',
    attrs: { nonexistent: 'x' },
  });
  assert.equal(bad.ok, false);

  // Wire validator accepts valid editBlock and rejects unknown kinds.
  assert.deepEqual(
    readPreviewEditBlockMessage({
      type: 'editBlock',
      requestId: 'pa-edit-1',
      version: 2,
      line: cBlock.line,
      kind: 'constraint',
      title: 'New title',
      attrs: { level: 'should' },
      body: 'Updated body.',
    }),
    {
      type: 'editBlock',
      requestId: 'pa-edit-1',
      version: 2,
      line: cBlock.line,
      kind: 'constraint',
      title: 'New title',
      attrs: { level: 'should' },
      body: 'Updated body.',
    },
  );
  assert.equal(
    readPreviewEditBlockMessage({
      type: 'editBlock',
      requestId: 'pa-edit-2',
      version: 2,
      line: 0,
      kind: 'not-a-container',
    }),
    undefined,
  );
});

class FakeDoc implements DocumentPort {
  version = 1;
  readonly eol: '\n' | '\r\n' = '\n';
  edits = 0;

  constructor(public text: string) {}

  getText(): string {
    return this.text;
  }

  applyEdits(edits: readonly TextEdit[]): boolean {
    this.edits++;
    for (const e of [...edits].sort((a, b) => b.from - a.from)) {
      this.text = this.text.slice(0, e.from) + e.insert + this.text.slice(e.to);
    }
    this.version++;
    return true;
  }
}

test('BlockEditorSession exposes interactive actions on questions and decisions and applies them by block key', async () => {
  const initial = [
    '---',
    'smd: 2',
    'title: Block Editor Interactive',
    '---',
    '',
    ':::question What timeout should we set?',
    'Default is unknown.',
    ':::',
    '',
    ':::decision{#D1} Use 30s timeout',
    'Matches gateway.',
    ':::',
    '',
  ].join('\n');

  const doc = new FakeDoc(initial);
  const sent: HostMessage[] = [];
  const session = new BlockEditorSession(doc, {
    render: (t) => renderBlocks(t, { today: TODAY }),
    segment: (t) => segmentSmd(t, { today: TODAY }),
    templates: [],
    post: (m) => sent.push(m),
    reviewer: () => '@maya',
    today: () => TODAY,
  });

  const all = (views: readonly BlockView[]): BlockView[] => views.flatMap((v) => [v, ...all(v.children ?? [])]);
  const find = (r: RenderMessage, prefix: string) => all(r.blocks).find((b) => b.kind === 'block' && b.source.startsWith(prefix))!;

  const r1 = session.render();
  const qView = find(r1, ':::question');
  const dView = find(r1, ':::decision');
  assert.deepEqual(qView.interactive, { kind: 'question', status: 'open', actions: ['answer', 'withdraw'] });
  assert.deepEqual(dView.interactive, { kind: 'decision', id: 'D1', status: 'proposed', actions: ['accept', 'reject', 'comment'] });

  assert.deepEqual(
    readEditorMessage({ type: 'interactive', key: qView.key, action: 'answer', text: '30 seconds.', editId: 'e1' }),
    { type: 'interactive', key: qView.key, action: 'answer', text: '30 seconds.', editId: 'e1' },
  );

  const send = async (m: SessionMessage) => {
    const before = sent.length;
    await session.handle(m);
    return sent.slice(before).at(-1);
  };

  const ack1 = await send({ type: 'interactive', key: qView.key, action: 'answer', text: '30 seconds.', editId: 'e1' });
  assert.equal(ack1?.type, 'ack');
  assert.match(doc.text, /:::question\{#Q1 status=answered by=@maya on=2026-12-20\}/);
  assert.match(doc.text, /:::comment\{for=Q1 author=@maya date=2026-12-20 rev=[0-9a-f]+ kind=answer\}\n30 seconds\.\n:::/);

  const r2 = session.render();
  const ack2 = await send({ type: 'interactive', key: find(r2, ':::decision').key, action: 'accept', editId: 'e2' });
  assert.equal(ack2?.type, 'ack');
  assert.match(doc.text, /:::decision\{#D1 status=accepted date=2026-12-20\} Use 30s timeout/);
});

test('previewActions webview script enforces closed Shadow DOM, origin checks, zero innerHTML, and zero core runtime imports', () => {
  const actionsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'webview', 'previewActions.ts'), 'utf8');
  const modelSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'webview', 'previewActionsModel.ts'), 'utf8');
  const combined = `${actionsSource}\n${modelSource}`;

  assert.doesNotMatch(combined, /\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|document\.write/);
  assert.match(actionsSource, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.match(actionsSource, /if \(event\.origin !== window\.origin\) return;/);
  assert.doesNotMatch(combined, /acquireVsCodeApi|setState\(/, 'uses window.smdRuntime handle and saveAppState');

  for (const source of [actionsSource, modelSource]) {
    const imports = [...source.matchAll(/^import (type )?[\s\S]*?from '([^']+)';/gm)].map((m) => [m[1] ?? '', m[2]]);
    for (const [kind, from] of imports) {
      if (from === '../previewActionProtocol') assert.equal(kind, 'type ', 'only type imports from outside webview');
      else assert.ok(from === './blockEditorState' || from === './previewActionsModel', `unexpected import: ${from}`);
    }
  }
});

test('compiled preview-actions.js bundle hydrates closed Shadow DOM controls, skips includes, submits answers and announces results', () => {
  const bundlePath = path.join(__dirname, '..', 'dist', 'webview', 'preview-actions.js');
  if (!fs.existsSync(bundlePath)) return; // Pre-build clean-state shard skipped when dist/ is absent.
  const bundleCode = fs.readFileSync(bundlePath, 'utf8');

  type Listener = (e: Record<string, unknown>) => void;
  const createdShadows: MiniEl[] = [];

  class MiniEl {
    id = '';
    tagName: string;
    className = '';
    textContent = '';
    value = '';
    hidden = false;
    disabled = false;
    selected = false;
    checked = false;
    parent: MiniEl | null = null;
    readonly children: MiniEl[] = [];
    readonly dataset: Record<string, string> = {};
    private readonly attrs = new Map<string, string>();
    private readonly listeners = new Map<string, Listener[]>();
    readonly classList = {
      add: (...cs: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cs.forEach((c) => set.add(c));
        this.className = [...set].join(' ');
      },
      remove: (...cs: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cs.forEach((c) => set.delete(c));
        this.className = [...set].join(' ');
      },
    };

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    append(...nodes: MiniEl[]): void {
      for (const n of nodes) {
        if (!n) continue;
        n.parent = this;
        this.children.push(n);
      }
    }
    prepend(...nodes: MiniEl[]): void {
      for (const n of [...nodes].reverse()) {
        if (!n) continue;
        n.parent = this;
        this.children.unshift(n);
      }
    }
    before(node: MiniEl): void {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) {
        node.parent = this.parent;
        this.parent.children.splice(idx, 0, node);
      }
    }
    remove(): void {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) this.parent.children.splice(idx, 1);
      this.parent = null;
    }
    replaceChildren(...nodes: MiniEl[]): void {
      for (const c of this.children) c.parent = null;
      this.children.length = 0;
      this.append(...nodes);
    }
    attachShadow(init: { mode: string }): MiniEl {
      assert.equal(init.mode, 'closed');
      const sr = new MiniEl('#shadow-root');
      createdShadows.push(sr);
      return sr;
    }
    addEventListener(type: string, fn: Listener): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    dispatch(type: string, extra: Record<string, unknown> = {}): void {
      const evt = {
        type,
        target: this,
        preventDefault() {},
        stopPropagation() {},
        ...extra,
      };
      for (const fn of this.listeners.get(type) ?? []) fn(evt);
    }
    focus(): void {}
    closest(selector: string): MiniEl | null {
      const cls = selector.startsWith('.') ? selector.slice(1) : '';
      for (let cur: MiniEl | null = this; cur; cur = cur.parent) {
        if (cls && cur.className.split(/\s+/).includes(cls)) return cur;
      }
      return null;
    }
    querySelector<T = MiniEl>(selector: string): T | null {
      return (this.querySelectorAll(selector)[0] as unknown as T) ?? null;
    }
    querySelectorAll(selector: string): MiniEl[] {
      const selectors = selector.split(',').map((s) => s.trim());
      if (selectors.length > 1) {
        const seen = new Set<MiniEl>();
        const combined: MiniEl[] = [];
        for (const sub of selectors) {
          for (const el of this.querySelectorAll(sub)) {
            if (!seen.has(el)) {
              seen.add(el);
              combined.push(el);
            }
          }
        }
        return combined;
      }
      const direct = selector.startsWith(':scope > ');
      const clean = direct ? selector.slice(':scope > '.length).trim() : selector.trim();
      const out: MiniEl[] = [];
      const matches = (el: MiniEl): boolean => {
        if (clean === 'button' || clean === 'input' || clean === 'select' || clean === 'textarea') {
          return el.tagName === clean.toUpperCase();
        }
        if (clean === '[role="tab"]') {
          return el.getAttribute('role') === 'tab';
        }
        const m = /^\.([\w-]+)(?:\[data-line="(\d+)"\])?$/.exec(clean);
        if (!m) return false;
        if (!el.className.split(/\s+/).includes(m[1]!)) return false;
        if (m[2] !== undefined && el.getAttribute('data-line') !== m[2]) return false;
        return true;
      };
      const visit = (node: MiniEl) => {
        for (const child of node.children) {
          if (matches(child)) out.push(child);
          if (!direct) visit(child);
        }
      };
      visit(this);
      return out;
    }
  }

  const viewBar = new MiniEl('div');
  viewBar.className = 'smd-preview-viewbar';
  const tabPreview = new MiniEl('button');
  tabPreview.setAttribute('role', 'tab');
  tabPreview.setAttribute('data-view-tab', 'preview');
  const tabEdit = new MiniEl('button');
  tabEdit.setAttribute('role', 'tab');
  tabEdit.setAttribute('data-view-tab', 'edit');
  const tabGraph = new MiniEl('button');
  tabGraph.setAttribute('role', 'tab');
  tabGraph.setAttribute('data-view-tab', 'graph');
  viewBar.append(tabPreview, tabEdit, tabGraph);

  const root = new MiniEl('main');
  root.id = 'smd-root';
  root.dataset.smdSync = JSON.stringify({ version: 4 });
  root.dataset.smdInteractive = JSON.stringify([
    { line: 10, kind: 'question', status: 'open', actions: ['answer', 'withdraw'] },
    { line: 16, kind: 'decision', id: 'D1', status: 'proposed', actions: ['accept', 'reject', 'comment'] },
  ]);
  root.dataset.smdEditable = JSON.stringify([
    {
      line: 22,
      kind: 'constraint',
      id: 'C-AUDIENCE',
      title: 'Pre-selection audience isolation',
      hasTitle: true,
      body: 'Sections marked {agent=skip} MUST be blanked.',
      fields: [
        { name: 'scope', kind: 'select', label: 'Scope', value: 'document', options: ['', 'document', 'section'] },
        { name: 'level', kind: 'select', label: 'Level', value: 'must', options: ['', 'must', 'should'] },
      ],
    },
  ]);

  const editRoot = new MiniEl('section');
  editRoot.id = 'smd-edit-root';
  editRoot.hidden = true;
  const graphRoot = new MiniEl('section');
  graphRoot.id = 'smd-graph-root';
  graphRoot.hidden = true;

  const qCard = new MiniEl('div');
  qCard.className = 'smd-callout smd-callout-question';
  qCard.setAttribute('data-line', '10');

  // Transcluded block inside `.smd-include` with colliding data-line="16" must be ignored.
  const incWrap = new MiniEl('div');
  incWrap.className = 'smd-include';
  const fakeIncDecision = new MiniEl('div');
  fakeIncDecision.className = 'smd-decision';
  fakeIncDecision.setAttribute('data-line', '16');
  incWrap.append(fakeIncDecision);

  const dCard = new MiniEl('div');
  dCard.className = 'smd-decision smd-decision-proposed';
  dCard.setAttribute('data-line', '16');

  const cCard = new MiniEl('div');
  cCard.className = 'smd-block smd-constraint smd-constraint-must';
  cCard.setAttribute('data-line', '22');

  root.append(qCard, incWrap, dCard, cCard);

  const body = new MiniEl('body');
  body.dataset.smdPaCss = 'vscode-resource://test/preview-actions.css';
  body.append(viewBar, root, editRoot, graphRoot);

  const posted: Array<Record<string, unknown>> = [];
  const announced: string[] = [];
  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];
  let savedAppState: unknown;
  const winListeners = new Map<string, Listener[]>();

  class FakeCustomEvent {
    constructor(readonly type: string, init?: { detail?: unknown }) {
      this.detail = init?.detail;
    }
    readonly detail?: unknown;
  }

  const fakeWindow = {
    origin: 'vscode-webview://preview',
    addEventListener(type: string, fn: Listener) {
      winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
    },
    dispatchEvent(evt: { type: string; detail?: unknown }) {
      dispatchedEvents.push({ type: evt.type, detail: evt.detail });
      return true;
    },
    smdRuntime: {
      mode: 'preview',
      vscode: { postMessage: (m: Record<string, unknown>) => posted.push(JSON.parse(JSON.stringify(m))) },
      announce: (t: string) => announced.push(t),
      appState: () => savedAppState,
      saveAppState: (v: unknown) => {
        savedAppState = v;
      },
    },
  };
  const fakeDocument = {
    body,
    createElement: (tag: string) => new MiniEl(tag),
    querySelector: (selector: string) => body.querySelector(selector),
    getElementById: (id: string) =>
      id === 'smd-root' ? root : id === 'smd-edit-root' ? editRoot : id === 'smd-graph-root' ? graphRoot : null,
  };

  const context = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    globalThis: fakeWindow,
    CustomEvent: FakeCustomEvent,
  });
  vm.runInContext(bundleCode, context);

  // Hydrated 2 triage blocks + 1 quick-editable constraint card (skipping `.smd-include`).
  assert.deepEqual(posted[0], { type: 'interactiveHydrated', count: 2, editable: 1 });
  assert.equal(fakeIncDecision.children.length, 0, 'included block untouched');
  assert.equal(createdShadows.length, 4); // qShadow, dShadow, cDrawerShadow, cCornerShadow

  // Open Answer form on question shadow root, type text, press Ctrl+Enter.
  const qShadow = createdShadows[0]!;
  const findAllByTag = (el: MiniEl, tag: string): MiniEl[] =>
    el.children.flatMap((c) => [...(c.tagName === tag ? [c] : []), ...findAllByTag(c, tag)]);
  const qButtons = findAllByTag(qShadow, 'BUTTON');
  assert.equal(qButtons[0]?.textContent, 'Answer…');
  qButtons[0]!.dispatch('click');

  const textarea = findAllByTag(qShadow, 'TEXTAREA')[0]!;
  assert.ok(textarea, 'answer textarea opened');
  textarea.value = 'Cache tokens for 5 minutes.';
  textarea.dispatch('input');
  assert.ok(savedAppState, 'draft persisted while typing');
  textarea.dispatch('keydown', { key: 'Enter', ctrlKey: true, metaKey: false });

  assert.deepEqual(posted[1], {
    type: 'interactiveAction',
    requestId: 'pa-1',
    version: 4,
    line: 10,
    kind: 'question',
    action: 'answer',
    text: 'Cache tokens for 5 minutes.',
  });

  // Deliver reply from host and verify announcement + draft cleanup.
  for (const fn of winListeners.get('message') ?? []) {
    fn({
      origin: 'vscode-webview://preview',
      data: { type: 'interactiveResult', requestId: 'pa-1', ok: true, message: 'Answered Q1.', version: 5 },
    });
  }
  assert.equal(savedAppState, undefined, 'draft cleared on success');
  assert.match(announced.at(-1) ?? '', /Answered Q1\./);

  // 1-click Accept on decision card.
  const dShadow = createdShadows[1]!;
  const dButtons = findAllByTag(dShadow, 'BUTTON');
  assert.equal(dButtons[0]?.textContent, '✓ Accept');
  dButtons[0]!.dispatch('click');
  assert.deepEqual(posted[2], {
    type: 'interactiveAction',
    requestId: 'pa-2',
    version: 4,
    line: 16,
    kind: 'decision',
    action: 'accept',
  });

  // Hover `✎ Edit` button on constraint card opens inline form, updates `level=should` + title + body, and submits `editBlock`.
  const cDrawerShadow = createdShadows[2]!;
  const cCornerShadow = createdShadows[3]!;
  const cornerBtn = findAllByTag(cCornerShadow, 'BUTTON')[0]!;
  assert.equal(cornerBtn.textContent, '✎ Edit');
  cornerBtn.dispatch('click');

  const selects = findAllByTag(cDrawerShadow, 'SELECT');
  assert.equal(selects.length, 2);
  selects[1]!.value = 'should';
  const titleInput = findAllByTag(cDrawerShadow, 'INPUT')[0]!;
  titleInput.value = 'Audience isolation (advisory)';
  const bodyArea = findAllByTag(cDrawerShadow, 'TEXTAREA')[0]!;
  bodyArea.value = 'Sections marked {agent=skip} should be blanked.';
  const saveBtn = findAllByTag(cDrawerShadow, 'BUTTON').find((b) => b.textContent === 'Save Changes')!;
  saveBtn.dispatch('click');

  assert.deepEqual(posted[3], {
    type: 'editBlock',
    requestId: 'pa-edit-3',
    version: 4,
    line: 22,
    kind: 'constraint',
    title: 'Audience isolation (advisory)',
    attrs: { level: 'should' },
    body: 'Sections marked {agent=skip} should be blanked.',
  });

  // Clicking the `Edit` tab switches panes and notifies the embedded Block Editor.
  tabEdit.dispatch('click');
  assert.equal(root.hidden, true);
  assert.equal(editRoot.hidden, false);
  assert.equal(graphRoot.hidden, true);
  assert.equal(dispatchedEvents.at(-1)?.type, 'smd:edit-tab-show');

  // Clicking `Preview` hides `Edit` cleanly.
  tabPreview.dispatch('click');
  assert.equal(root.hidden, false);
  assert.equal(editRoot.hidden, true);
  assert.equal(dispatchedEvents.at(-1)?.type, 'smd:edit-tab-hide');
});

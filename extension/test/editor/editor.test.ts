import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRenameEdits,
  documentOutline,
  findReferences,
  hasNavigationTarget,
  prepareRenameTarget,
  type EditorWorkspace,
} from '../../src/editor/navigation';
import { formatDocumentEdit } from '../../src/editor/formatting';
import { completionsAt, hoverAt } from '../../src/editor/assist';

function workspace(files: Record<string, string>): EditorWorkspace {
  const docs = Object.entries(files).map(([key, text]) => ({ key, text }));
  const keys = new Set(Object.keys(files));
  return {
    docs,
    resolve: (from, rel) => {
      if (!rel) return from;
      return keys.has(rel) ? rel : undefined;
    },
  };
}

test('editor/navigation: findReferences and computeRenameEdits handle block ids across documents', () => {
  const docA = [
    '---',
    'smd: 2',
    '---',
    '',
    ':::requirement{#R1} Fast search',
    'Must finish in 50ms.',
    ':::',
    '',
    'See :ref[R1] and [requirement](#R1).',
  ].join('\n');
  const docB = [
    '---',
    'smd: 2',
    '---',
    '',
    ':::evidence{#E1 supports="a.smd#R1"} Bench',
    'Passed.',
    ':::',
  ].join('\n');
  const ws = workspace({ 'a.smd': docA, 'b.smd': docB });

  assert.equal(hasNavigationTarget(docA, 4, 16), true);
  assert.equal(hasNavigationTarget(docA, 5, 2), false);

  const refs = findReferences(ws, 'a.smd', docA, 4, 16, true);
  assert.equal(refs.length, 4);
  assert.ok(refs.some((r) => r.key === 'b.smd' && r.line === 4));

  const prep = prepareRenameTarget(ws, 'a.smd', docA, 4, 16);
  assert.equal(prep.kind, 'ok');
  if (prep.kind === 'ok') assert.equal(prep.placeholder, 'R1');

  const rename = computeRenameEdits(ws, 'a.smd', docA, 4, 16, 'REQ-1');
  assert.equal(rename.kind, 'ok');
  if (rename.kind === 'ok') {
    assert.equal(rename.edits.length, 4);
    assert.ok(rename.edits.every((e) => e.newText === 'REQ-1'));
  }
});

test('editor/navigation: heading rename updates links and naming uses across documents', () => {
  const docA = '---\nsmd: 2\n---\n\n## Old Title\n\nSee [here](#old-title).\n';
  const docB = '---\nsmd: 2\n---\n\nSee [there](a.smd#old-title).\n';
  const ws = workspace({ 'a.smd': docA, 'b.smd': docB });

  const prep = prepareRenameTarget(ws, 'a.smd', docA, 4, 5);
  assert.equal(prep.kind, 'ok');
  if (prep.kind === 'ok') assert.equal(prep.placeholder, 'Old Title');

  const rename = computeRenameEdits(ws, 'a.smd', docA, 4, 5, 'New Title');
  assert.equal(rename.kind, 'ok');
  if (rename.kind === 'ok') {
    assert.ok(rename.edits.some((e) => e.key === 'a.smd' && e.line === 4 && e.newText === 'New Title'));
    assert.ok(rename.edits.some((e) => e.key === 'a.smd' && e.line === 6 && e.newText === 'new-title'));
    assert.ok(rename.edits.some((e) => e.key === 'b.smd' && e.line === 4 && e.newText === 'new-title'));
  }
});

test('editor/navigation: documentOutline includes headings, decisions and risks', () => {
  const text = [
    '---',
    'smd: 2',
    '---',
    '',
    '## Architecture',
    '',
    ':::decision{#D1 status=accepted} Use SQLite',
    'Simple.',
    ':::',
    '',
    ':::risk{#S1 impact=high} Disk full',
    'Monitor.',
    ':::',
  ].join('\n');
  const kinds = documentOutline(text).map((s) => s.kind);
  assert.deepEqual(kinds, ['heading', 'decision', 'risk']);
});

test('editor/formatting and editor/assist work without host APIs', () => {
  assert.equal(formatDocumentEdit('---\nsmd: 2\n---\n\nHello.\n'), undefined);
  const edit = formatDocumentEdit(':::note   Title\nHi\n:::\n');
  assert.ok(edit && edit.newText.includes(':::note Title'));

  const comp = completionsAt(':::note\n:::', 0, 5, {});
  assert.ok(comp && comp.items.some((i) => i.label === 'note'));
  const hov = hoverAt(':::note Title\nHi\n:::', 0, 4, {});
  assert.ok(hov && hov.markdown.includes('note'));
});

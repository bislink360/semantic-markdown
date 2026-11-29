import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentView, formatSmd, parseSmd, querySmd } from '../src/core';
import { findFootnotes } from '../src/core/footnotes';
import { parseFrontMatter } from '../src/core/frontmatter';
import { scanBlocks, SmdLineScanner } from '../src/core/scanBlocks';

const corpusDir = path.join(__dirname, 'compat', 'corpus');
const samplesDir = path.join(__dirname, 'samples');

function allDocs(): Array<{ name: string; text: string }> {
  return [samplesDir, corpusDir].flatMap((dir) =>
    fs.readdirSync(dir)
      .filter((f) => f.endsWith('.smd'))
      .sort()
      .map((f) => ({ name: `${path.basename(dir)}/${f}`, text: fs.readFileSync(path.join(dir, f), 'utf8') })),
  );
}

test('CE1 / t-38: scanBlocks tracks code fences, display math and colon-paired containers consistently', () => {
  const doc = [
    '---',
    'smd: 2',
    '---',
    '::::tabs',
    ':::tab One',
    '```ts',
    ':::',
    '$$',
    '```',
    ':::',
    ':::tab Two',
    '$$',
    ':::',
    '$$',
    ':::',
    '::::',
  ].join('\n');
  const lines = doc.split('\n');
  const fm = parseFrontMatter(doc);
  const res = scanBlocks(lines, fm.bodyStartLine);
  assert.deepEqual(res.codeFences.map((f) => [f.start, f.end, f.closed]), [[5, 9, true]]);
  assert.deepEqual(res.mathBlocks, [[11, 14]]);
  assert.deepEqual(
    res.containers.map((c) => [c.name, c.start, c.end, c.closed]),
    [
      ['tabs', 3, 16, true],
      ['tab', 4, 10, true],
      ['tab', 10, 15, true],
    ],
  );
});

test('CE1: footnotes ignores 4-space indented fence-like lines (CommonMark 0-3 space rule)', () => {
  const doc = [
    'Text with a ref [^a].',
    '',
    '    ```',
    '    indented code, NOT a fence opener',
    '',
    '[^a]: Real footnote definition after indented code.',
  ].join('\n');
  const found = findFootnotes(doc);
  assert.equal(found.references.length, 1);
  assert.equal(found.definitions.length, 1);
  assert.equal(found.definitions[0].label, 'A');
});

test('t-38: SmdLineScanner code fences agree with parseSmd on top-level fenced code in corpus and samples', () => {
  for (const { name, text } of allDocs()) {
    const lines = text.split(/\r?\n/);
    const fm = parseFrontMatter(text);
    const scanned = scanBlocks(lines, fm.bodyStartLine);
    const parsed = parseSmd(text);
    const parsedCode = new Set<number>();
    for (const [s, e] of parsed.code) {
      for (let l = s; l < e; l++) parsedCode.add(l);
    }
    // Every top-level fenced code line scanned (excluding fences nested inside list/quote blocks where markdown-it indents)
    // must be recognized as code by parseSmd when the fence itself starts at column 0..3 outside lists/quotes.
    for (const f of scanned.codeFences) {
      if (/^\s{0,3}(`{3,}|~{3,})/.test(lines[f.start])) {
        assert.ok(parsedCode.has(f.start), `${name}: fence at line ${f.start} must be in parseSmd.code`);
      }
    }
  }
});

test('r-07: formatSmd is idempotent (fmt(fmt(x)) === fmt(x)) and preserves query/agentView across all samples and corpus', () => {
  const today = '2026-10-15';
  for (const { name, text } of allDocs()) {
    const once = formatSmd(text);
    const twice = formatSmd(once);
    assert.equal(twice, once, `${name}: formatSmd must be idempotent`);

    // Query match types and titles stay invariant after formatting.
    const beforeMatches = querySmd(text, '*', { today }).map((m) => `${m.type}:${m.title}`);
    const afterMatches = querySmd(once, '*', { today }).map((m) => `${m.type}:${m.title}`);
    assert.deepEqual(afterMatches, beforeMatches, `${name}: formatSmd preserves querySmd matches`);

    // Agent view without line refs stays invariant (formatting only touches whitespace/colons/attr order).
    const beforeView = agentView(text, { today, lineRefs: false }).text;
    const afterView = agentView(once, { today, lineRefs: false }).text;
    assert.equal(afterView, beforeView, `${name}: formatSmd preserves agentView semantics`);
  }
});

test('SmdLineScanner step API handles unclosed fences and backtick-in-info per CommonMark', () => {
  const scanner = new SmdLineScanner();
  // CommonMark: backtick fence info string cannot contain a backtick, so this is NOT a fence.
  const notFence = scanner.step('```a`b', 0);
  assert.equal(notFence.kind, 'content');
  assert.equal(scanner.currentFence, null);

  const open = scanner.step('~~~ts', 1);
  assert.equal(open.kind, 'fence-open');
  assert.equal(scanner.step('code', 2).kind, 'fence-body');
  assert.equal(scanner.step('~~~~', 3).kind, 'fence-close');
  assert.equal(scanner.currentFence, null);
});

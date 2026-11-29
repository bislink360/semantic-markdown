import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseSmd, renderSmd } from '../src/core';
import { anchorIds } from '../src/core/links';
import { inlineMathLines, literalLines, mathOnLine, resetParseCache } from '../src/core/parse';
import { allDocuments, anchorIdsFromHtml, repo } from './parseSamples';

// The random-edit test of incremental parsing is in parseIncremental1-4.test.ts, two parts per seed.

const EVERY_ID_SOURCE = [
  '---', 'smd: 1', 'title: Guide [x]{#title-span}', 'summary: Read [this]{#summary-span} first', '---', '',
  '# Guide', '## Setup', '## Setup', '### API {#custom-api .wide}', 'Setext heading', '--------------', '',
  ...['note', 'info', 'tip', 'success', 'warning', 'danger', 'question', 'details', 'card', 'box', 'steps', 'agent', 'human', 'timeline']
    .flatMap((name) => [`:::${name}{#c-${name}} Title [t]{#t-${name}} <a id="t-html-${name}"></a>`, 'Body', ':::', '']),
  '::::tabs{#c-tabs} [t]{#t-tabs}', ':::tab{#c-tab} One [t]{#t-tab}', 'x', ':::', '::::', '',
  '::::columns{#c-columns} [t]{#t-columns}', ':::column{#c-column} [t]{#t-column}', 'x', ':::', '::::', '',
  ':::decision{#c-decision status=accepted date=2026-01-01 owner=@a} D [t]{#t-decision}', 'x', ':::', '',
  ':::risk{#c-risk impact=high} R [t]{#t-risk}', 'x', ':::', '',
  ':::api{#c-api method=GET path=/x} A [t]{#t-api}', 'x', ':::', '',
  ':::note{title="Attr [t]{#t-attr}"}', 'x', ':::', '',
  ':::unknownthing{#c-unknown} U [t]{#t-unknown}', 'x', ':::', '',
  'A [span]{#inline-span color=red} and <a id="raw-inline"></a> and <span name="raw-name"></span>.', '',
  '<div id="raw-block" class="x">', 'block', '</div>', '',
  '- [list [item]{#in-list}]', '', '> quote with [q]{#in-quote}', '',
  '```html', '<a id="not-in-code"></a>', '```', '', '`[code]{#not-inline-code}`', '',
  '| a | b |', '| - | - |', '| [c]{#in-table} | d |',
].join('\n');

test('anchor ids from tokens match the ids in the rendered HTML', () => {
  const docs = allDocuments().map((f) => [path.relative(repo, f), fs.readFileSync(f, 'utf8')] as const);
  assert.ok(docs.length >= 10, `found ${docs.length} documents`);
  for (const [name, text] of [...docs, ['every id source', EVERY_ID_SOURCE] as const]) {
    assert.deepEqual([...anchorIds(text)].sort(), [...anchorIdsFromHtml(text)].sort(), name);
  }
  const ids = anchorIds(EVERY_ID_SOURCE);
  for (const id of ['title-span', 'summary-span', 'setup-1', 'custom-api', 'c-agent', 'c-column', 't-risk', 't-tab', 't-attr', 'inline-span', 'raw-block', 'in-table']) {
    assert.ok(ids.has(id), id);
  }
  assert.ok(!ids.has('not-in-code') && !ids.has('not-inline-code'));
  assert.ok(!ids.has('t-steps') && !ids.has('t-html-note'), 'titles that are not rendered, and raw HTML in titles, add no ids');
});

test('parseSmd lists the lines of code and of display math as markdown-it reads them, after an edit too', () => {
  const lines = [
    '---', 'smd: 2', '---', '$$', 'a', '$$', '', '$$b$$', '', '- item', '', '  $$', '  c', '  $$', '', ':::note', '$$', 'd', 'e', '$$', ':::', '',
    'Text', '    $$ not math $$', '', '    $$ code $$', '', '```', '$$', 'fenced', '$$', '```', '', '$$', 'never closed',
  ];
  const ranges = (text: string) => ({ code: parseSmd(text).code, math: parseSmd(text).math });
  const expected = { code: [[25, 26], [27, 32]], math: [[3, 6], [7, 8], [11, 14], [16, 20]] };
  resetParseCache();
  assert.deepEqual(ranges(lines.join('\n')), expected);
  // An edit above moves them; one that removes a closing `$$` leaves no math there.
  const moved = { code: expected.code.map(([a, b]) => [a + 1, b + 1]), math: expected.math.map(([a, b]) => [a + 1, b + 1]) };
  assert.deepEqual(ranges(['---', 'smd: 2', '---', 'Intro', ...lines.slice(3)].join('\n')), moved);
  assert.deepEqual(ranges(lines.filter((_, i) => i !== 5).join('\n')).math, [[3, 11], [12, 16], [18, 28], [29, 33]]);
});

/** The inline math of a document's body as the line-based views read it (mathOnLine), joined over line ends. */
function viewMath(text: string, bodyStart: number): string[] {
  const known = inlineMathLines(text);
  const literal = literalLines(text);
  const found: string[] = [];
  let open = false;
  text.split('\n').forEach((line, i) => {
    if (i < bodyStart || literal.has(i)) return;
    for (const [start, end] of mathOnLine(known, i, line)) {
      const piece = line.slice(start, end);
      if (open) found[found.length - 1] += `\n${piece}`;
      else found.push(piece);
      open = !piece.endsWith('$');
    }
  });
  return found.map((m) => m.slice(1, -1));
}

/** The TeX of the inline math renderSmd renders. */
const renderedMath = (text: string) => [...renderSmd(text).html.matchAll(/<annotation encoding="application\/x-tex">([^<]*)<\/annotation>/g)].map((m) => m[1]);

test('parseSmd reads inline math over the whole text of a paragraph, as rendering does, after an edit too', () => {
  const lines = [
    '---', 'smd: 1', '---', 'The cost $a +', 'b$ grows and $c$ stays.', '', '- item $x', '  times y$ and $5 and', '  $10 money', '',
    '> quote $p', '> q$ end', '', 'Lazy $m', 'n$ `code $o', 'p$` and $s$', '', 'one $line$ only', '', 'x $e +', 'f$g and h$ after', '',
    '    $code$', '    $more$', '', 'Pay $5 and', '$10 money.',
  ];
  const text = lines.join('\n');
  const expected = [
    [3, ['$a +']], [4, ['b$', '$c$']], [6, ['$x']], [7, ['times y$']], [8, []], [10, ['$p']], [11, ['q$']], [13, ['$m']], [14, ['n$']], [15, ['$s$']],
    [19, ['$e +']], [20, ['f$']], [25, []], [26, []],
  ];
  const pieces = (t: string) => [...parseSmd(t).inlineMath].map(([line, spans]) => [line, spans.map(([a, b]) => t.split('\n')[line].slice(a, b))]);
  resetParseCache();
  assert.deepEqual(pieces(text), expected);
  // Read the line-based way, it is the math that renders: `$g and h$` is not math, `$o\np$` is code, money is text.
  assert.deepEqual(viewMath(text, 3), renderedMath(text));
  assert.deepEqual(viewMath(text, 3), ['a +\nb', 'c', 'x\ntimes y', 'p\nq', 'm\nn', 's', 'line', 'e +\nf']);
  // An edit above moves the lines.
  const edited = ['---', 'smd: 1', '---', 'Intro', '', ...lines.slice(3)].join('\n');
  assert.deepEqual(pieces(edited), expected.map(([line, spans]) => [(line as number) + 2, spans]));
});

test('parseSmd returns the same headings as renderSmd and reuses results for the same text', () => {
  for (const f of allDocuments()) {
    const text = fs.readFileSync(f, 'utf8');
    assert.deepEqual(parseSmd(text).headings, renderSmd(text).headings, f);
  }
  const text = '# A\n\n## B\n';
  assert.equal(parseSmd(text), parseSmd(`${text}`), 'cached for equal text');
  assert.notEqual(parseSmd(text), parseSmd(`${text}\n`));
});

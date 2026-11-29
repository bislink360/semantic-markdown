import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import MarkdownIt from 'markdown-it';
import {
  agentView, applyFixes, extractTasks, formatSmd, getDocumentInfo, querySmd, renderSmd, smdToMarkdown, validateSmd,
} from '../src/core';
import smd from '../src/core/markdownIt';
import { segmentSmd, type Segment } from '../src/core/blocks';
import { findChangelogs } from '../src/core/changelog';
import { closedBy, displayMath } from '../src/core/containers';
import { findGlossary, findTermUses } from '../src/core/glossary';
import { containerEnd, findIncludes } from '../src/core/include';
import { parseSmd, resetParseCache } from '../src/core/parse';
import { findQuotes } from '../src/core/quote';
import { containerAt, wrapLines } from '../src/core/refactors';
import { scanTasks } from '../src/core/taskLines';
import { findVariables, substituteLine } from '../src/core/variables';
import { containerRanges, createObsidianMarkdownIt } from '../src/obsidianEngine';

const TODAY = '2026-10-17';
const doc = (body: string) => `---\nsmd: 2\n---\n${body}`;
const corpus = (name: string) => readFileSync(join(__dirname, 'compat', 'corpus', name), 'utf8').replaceAll('\r\n', '\n');
const codes = (text: string) => validateSmd(text, { today: TODAY }).map((d) => `${d.line}:${d.severity}:${d.code}`);
const shape = (segments: Segment[]): unknown[] => segments.map((s) => [s.type ?? s.kind, s.start, s.end, ...(s.children ? [shape(s.children)] : [])]);
const mathTex = (html: string) => [...html.matchAll(/<annotation encoding="application\/x-tex">([^<]*)<\/annotation>/g)].map((m) => m[1]);

test('closedBy: closes the innermost with as many colons, else the innermost', () => {
  assert.equal(closedBy([], 3, 2), -1);
  assert.equal(closedBy([4, 3], 4, 2), 0);
  assert.equal(closedBy([3, 4, 3], 3, 2), 2);
  assert.equal(closedBy([4, 3], 5, 2), 1, 'no container has five colons');
});

test('displayMath: opens on a line that is only $$ (or $$…$$) and closes on a line that is only $$', () => {
  const lines = ['$$ x', 'y $$', '$$', 'a $$', '$$', '$$ z $$'];
  const v2 = displayMath(lines);
  assert.deepEqual(lines.map((_, i) => v2(i)), [false, false, true, true, true, true]);
});

const PRICING = 'Pricing:\n$$5 per seat\n\n## Plans\n\n- [ ] Ship {{nope}}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThe plan costs $$\n';

test('math: render, parse, the plugin and the Block Editor read text beside $$ as text', () => {
  const v2 = doc(PRICING);
  assert.doesNotMatch(renderSmd(v2).html, /smd-math-block/);
  assert.match(renderSmd(v2).html, /<h2 id="plans" data-line="6">Plans<\/h2>/);
  assert.deepEqual(parseSmd(v2).math, []);
  assert.deepEqual(parseSmd(v2).headings.map((h) => h.slug), ['plans']);
  const plugin = new MarkdownIt().use(smd, { frontMatter: true });
  assert.match(plugin.render(v2), /<h2>Plans<\/h2>/);
  assert.match(plugin.render(PRICING), /<h2>Plans<\/h2>/);
  assert.deepEqual(shape(segmentSmd(v2)).filter((s) => (s as unknown[])[0] !== 'gap').map((s) => (s as unknown[])[0]),
    ['frontmatter', 'paragraph', 'heading', 'list', 'table', 'paragraph']);
});

test('math: the agent view, to-md, tasks, query, meta, the validator and fmt agree', () => {
  const v2 = doc(PRICING);
  assert.match(agentView(v2).text, /## Plans {2}\[L7\]/);
  assert.equal(extractTasks(v2).length, 1);
  assert.deepEqual(scanTasks(v2).map((t) => t.kind), ['heading', 'task']);
  assert.deepEqual(querySmd(v2, 'task').map((m) => m.line), [8]);
  assert.equal(getDocumentInfo(v2, { today: TODAY }).tasks.total, 1);
  assert.deepEqual(codes(v2), ['8:info:variable/undefined']);
  assert.match(formatSmd(v2), /\| a {3}\| b {3}\|/);
  assert.match(formatSmd(v2), /Pricing:\n\$\$5 per seat/);
  assert.match(smdToMarkdown('---\nsmd: 2\ntitle: T\n---\n$$ {{title}}\n\n$$\n'), /\$\$ T/);
  assert.equal(substituteLine('$$ {{title}}', { title: 'T' }), '$$ T');
  assert.equal(substituteLine('$$ {{title}} $$', { title: 'T' }), '$$ {{title}} $$', 'math on one line is math');
  assert.deepEqual(findVariables(['$$ {{a}}', '{{b}}', '$$'], 0, () => false).map((v) => v.name), ['a', 'b']);
});

test('math: only a line that is just $$ closes, in every reader; math still interrupts a paragraph on its own line', () => {
  const body = 'Text\n$$\nx = 1 $$\ny\n$$\n\nAfter.\n';
  assert.deepEqual(parseSmd(doc(body)).math, [[4, 8]]);
  assert.match(renderSmd(doc(body)).html, /<div class="smd-math-block" data-line="4">[\s\S]*<p data-line="9">After\.<\/p>/);
  assert.ok(codes(doc(body)).every((c) => c.endsWith('math/syntax')));
  for (const one of ['$$ E = mc^2 $$\n', ':::note\n$$\n:::\n$$\nIn.\n:::\n\nOut.\n']) {
    assert.ok(mathTex(renderSmd(doc(one)).html).length === 1, one);
    assert.deepEqual(codes(doc(one)), []);
  }
});

test('math: the glossary, changelog, include and quote scans skip display math only', () => {
  const lines = ['$$ x', ':::glossary', '- **Term**: A definition.', ':::', 'y $$', 'Use the Term.'];
  const v2 = findGlossary(lines, 0);
  assert.deepEqual(v2.entries.map((e) => e.term), ['Term']);
  assert.deepEqual(findTermUses(lines, 0, v2).map((u) => u.line), [5]);
  const changelog = ['$$ x', ':::changelog', '## 1.0.0', ':::', 'y $$'];
  assert.deepEqual(findChangelogs(changelog, 0).map((b) => b.entries.map((e) => e.line)), [[2]]);
  const include = ['$$ x', ':::include{file="a.smd"}', ':::', 'y $$'];
  assert.deepEqual(findIncludes(include, 0).map((b) => b.line), [1]);
});

test('math: an incremental parse equals a full one when an edit adds or removes a closing $$', () => {
  const base = `${doc('Intro\n\n$$\nx\n')}${'\npara\n'.repeat(200)}`;
  const edits = [`${base}\n$$\n`, base.replace('x\n', 'x $$\n'), `${base}\n$$\n`.replace('$$\nx\n', '$$ x\n')];
  for (const text of [base, ...edits]) {
    const incremental = parseSmd(text);
    resetParseCache();
    assert.deepEqual(parseSmd(text).math, incremental.math, text.slice(0, 40));
  }
});

const TABS = '::::tabs\n:::tab A\nOne\n::::\n\nAfter.\n';

test('fences: render, the plugin, the Block Editor and Obsidian close the tabs and the tab with them', () => {
  const v2 = renderSmd(doc(TABS)).html;
  assert.match(v2, /<\/section>\n<\/div>\n<p data-line="8">After\.<\/p>/);
  assert.match(new MarkdownIt().use(smd).render(TABS), /<\/div>\n<p>After\.<\/p>/);
  assert.deepEqual(shape(segmentSmd(doc(TABS))), [
    ['frontmatter', 0, 3], ['container', 3, 7, [['container', 4, 6, [['paragraph', 5, 6]]]]], ['gap', 7, 8], ['paragraph', 8, 9], ['gap', 9, 10],
  ]);
  const md = createObsidianMarkdownIt({ containers: true, directives: true } as Parameters<typeof createObsidianMarkdownIt>[0]);
  const lines = TABS.split('\n');
  assert.deepEqual(containerRanges(md, lines, 0), [{ start: 0, end: 3 }]);
});

test('fences: the agent view, to-md, query, meta, quotes and includes pair closing fences by colon count', () => {
  const agent = '::::agent Do\n:::note\nx\n::::\n\nAfter.\n';
  assert.equal(agentView(doc(agent)).text, '<agent-instructions title="Do">\n<note>\nx\n</note>\n</agent-instructions>\n\nAfter.\n');
  assert.match(smdToMarkdown(doc(agent)), /> > x\n>\n\nAfter\.\n$/);
  assert.deepEqual(querySmd(doc(agent), '*').map((m) => [m.type, m.line, m.endLine]), [['agent', 3, 6], ['note', 4, 5]]);
  assert.deepEqual(getDocumentInfo(doc(agent)).agentBlocks, [{ title: 'Do', line: 3, content: ':::note\nx' }]);
  const quote = ['::::note', ':::quote{author="A"}', 'Words.', '::::', 'After.'];
  assert.deepEqual(findQuotes(quote, 0).map((q) => q.empty), [false]);
  assert.equal(containerEnd(quote, 1), 2, 'the quote ends before the note\'s fence');
  assert.equal(containerEnd(quote, 0), 3);
});

test('fences: the validator reports a container closed with one around it, and a fence that matches none', () => {
  const nested = ':::::details More\n::::note\n:::tip\nx\n:::::\n\nAfter.\n';
  assert.deepEqual(codes(doc(nested)), ['4:warning:container/unclosed', '5:warning:container/unclosed']);
  const fixed = applyFixes(doc(nested), validateSmd(doc(nested))).text;
  assert.equal(fixed, doc(':::::details More\n::::note\n:::tip\nx\n:::\n::::\n:::::\n\nAfter.\n'));
  assert.deepEqual(codes(fixed), []);
  assert.equal(renderSmd(fixed).html.replaceAll(/ data-line="\d+"/g, ''), renderSmd(doc(nested)).html.replaceAll(/ data-line="\d+"/g, ''));
  const loose = ':::warning\nx\n:::::\n\nAfter.\n';
  const v2 = validateSmd(doc(loose));
  assert.deepEqual(v2.map((d) => `${d.line}:${d.severity}:${d.code}`), ['5:warning:container/colons']);
  assert.equal(v2[0].fix?.replacement, ':::');
});

test('fences: fmt writes canonical colons only where every container has its own fence', () => {
  const loose = ':::note\n::::warning\nx\n:::::\n:::\n';
  assert.equal(formatSmd(doc(loose)), doc('\n::::note\n:::warning\nx\n:::\n::::\n'));
  const lineless = (text: string) => renderSmd(text).html.replaceAll(/ data-line="\d+"/g, '');
  assert.equal(lineless(formatSmd(doc(loose))), lineless(doc(loose)));
  assert.equal(formatSmd(doc(TABS)), doc(`\n${TABS}`));
});

test('fences: refactors find containers and wrap lines by colon count', () => {
  const text = doc('::::note\n:::tip\nx\n::::\n\nAfter.\n');
  assert.deepEqual(containerAt(text, 5), { name: 'tip', openLine: 4, closeLine: 5, nameColumn: 3 });
  assert.equal(containerAt(text, 8), undefined);
  assert.equal(wrapLines(text, 4, 6, 'box'), undefined);
  assert.ok(wrapLines(text, 4, 5, 'box') === undefined, 'an unclosed tip is not balanced either');
});

test('corpus/v2-math.smd and corpus/v2-fences.smd: valid and formatted', () => {
  const math = corpus('v2-math.smd');
  assert.deepEqual(codes(math), []);
  assert.equal(formatSmd(math), math);
  assert.deepEqual(parseSmd(math).math.length, 3);
  assert.ok(parseSmd(math).headings.some((h) => h.slug === 'plans'));

  const fences = corpus('v2-fences.smd');
  assert.deepEqual(codes(fences), ['22:warning:container/unclosed', '32:warning:container/colons', '39:warning:container/unclosed', '40:warning:container/unclosed']);
  assert.equal(formatSmd(fences), fences);
});

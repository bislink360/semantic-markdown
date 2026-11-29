import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import {
  agentView, extractTasks, formatSmd, outline, parseSmd, renderSmd, smdToMarkdown, validateSmd,
} from '../src/core';
import { smdToConfluence } from '../src/core/experimental';
import { escapeQuoted, findAttrsEnd, parseAttrs } from '../src/core/attrs';
import { setAttr, setContainerAttr } from '../src/core/attrEdit';
import { renderBlocks } from '../src/core/blocks';
import { formatAttrs, quote } from '../src/core/format';
import { editInline, scanInline } from '../src/core/inlineEdit';
import smd from '../src/core/markdownIt';
import { headingAttrList, withoutHeadingAttrs } from '../src/core/sections';
import { inlineFields } from '../src/blockEditorSession';
import { prng } from './fuzz/generate';

const TODAY = '2026-10-17';
const doc = (body: string) => `---\nsmd: 2\n---\n\n${body}\n`;
const html = (text: string) => renderSmd(text, { today: TODAY }).html.replaceAll(/ data-line="\d+"/g, '');
const codes = (text: string) => validateSmd(text, { today: TODAY }).map((d) => d.code);
const agent = (text: string) => agentView(text, { today: TODAY, lineRefs: false }).text.trim();
const body = (markdown: string) => markdown.split('---\n').slice(2).join('---\n').trim();

test('headings: reads an empty {} or a bare {word} as text', () => {
  for (const [line, v2] of [
    ['## Object {}', '<h2 id="object-">Object {}</h2>'],
    ['## Returns {ok}', '<h2 id="returns-ok">Returns {ok}</h2>'],
    ['## Flag {agent}', '<h2 id="flag-agent">Flag {agent}</h2>'],
    ['## Mixed {#m ok}', '<h2 id="mixed-m-ok">Mixed {#m ok}</h2>'],
    ['## Kept {#k .c agent=skip}', '<h2 id="k" class="smd-u-c" data-agent="skip">Kept</h2>'],
  ]) {
    assert.match(html(doc(line)), new RegExp(v2.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)), line);
  }
  assert.equal(headingAttrList('Returns {ok}'), undefined);
  assert.equal(headingAttrList('Object {}'), undefined);
  assert.deepEqual(headingAttrList('Setup {#s .c key=v}')?.attrs, { values: { key: 'v' }, classes: ['c'], id: 's' });
  assert.equal(withoutHeadingAttrs('Bad {a="b}'), 'Bad {a="b}');
});

test('headings: every reader keeps {word} as heading text, with the id made from it', () => {
  const text = doc('## Returns {ok}\n\n- [ ] Task\n\n## Setup {#setup-guide}\n\nSee [returns](#returns-ok).');
  assert.deepEqual(parseSmd(text).headings.map((h) => [h.text, h.slug]), [['Returns {ok}', 'returns-ok'], ['Setup', 'setup-guide']]);
  assert.match(agent(text), /^## Returns \{ok\}$/m);
  assert.match(agent(text), /^## Setup$/m);
  assert.match(outline(text), /## Returns \{ok\}/);
  assert.match(smdToMarkdown(text), /^## Returns \{ok\}$/m);
  assert.doesNotMatch(smdToMarkdown(text), /<a id="returns-ok">/);
  assert.equal(extractTasks(text)[0].section, 'Returns {ok}');
  assert.deepEqual(codes(text), []);
  assert.equal(formatSmd(doc('## Spaced { ok }')), doc('## Spaced { ok }'));
  assert.equal(formatSmd(doc('## Real {  #id   .c }')), doc('## Real {#id .c}'));
  const blocks = renderBlocks(text, { today: TODAY }).blocks;
  assert.match(blocks.map((b) => b.html).join(''), /Returns \{ok\}/);
});

test('escapes: \\\\ is one backslash and a value cannot end in a single one', () => {
  const src = String.raw`p="C:\docs\\" q="\\\\server\share" r="a\b" s='it\'s \\'`;
  assert.deepEqual(parseAttrs(src)?.values, { p: String.raw`C:\docs\ `.trim(), q: String.raw`\\server\share`, r: String.raw`a\b`, s: String.raw`it's \ `.trim() });
  const old = String.raw`title="C:\docs\" next=1`;
  assert.equal(parseAttrs(old), null);
  const line = String.raw`[x]{title="C:\docs\"} after}`;
  assert.equal(findAttrsEnd(line, 3), -1);
});

test('escapes: escapeQuoted writes any value so that parseAttrs reads it back', () => {
  const random = prng(20261017);
  const alphabet = ['\\', '"', "'", 'a', ' ', 'b'];
  for (let n = 0; n < 2000; n++) {
    const value = Array.from({ length: Math.floor(random() * 8) }, () => alphabet[Math.floor(random() * alphabet.length)]).join('');
    for (const q of ['"', "'"] as const) {
      const written = `k=${q}${escapeQuoted(value, q)}${q}`;
      assert.equal(parseAttrs(written)?.values.k, value, written);
    }
  }
  assert.equal(escapeQuoted(String.raw`C:\docs\ `.trim(), '"'), String.raw`C:\docs\\`);
  assert.equal(escapeQuoted(String.raw`C:\Users\docs`, '"'), String.raw`C:\Users\docs`);
});

test('escapes: fmt, quote() and the attribute editors write v2 escapes', () => {
  assert.equal(quote('title', String.raw`C:\docs\ `.trim(), [], 2), String.raw`"C:\docs\\"`);
  assert.equal(quote('title', String.raw`\\server`, [], 2), String.raw`"\\\\server"`);
  assert.equal(quote('title', 'say "hi"', [], 2), `'say "hi"'`);
  assert.equal(quote('title', String.raw`it's "x" \ `.trim(), [], 2), String.raw`"it's \"x\" \\"`);
  assert.equal(formatAttrs(String.raw`title="C:\\docs\\"`, [], 2), String.raw`title="C:\docs\\"`);
  const v2 = doc(String.raw`:::note{title="\\\\server\share"}` + '\nx\n:::');
  assert.equal(formatSmd(v2), v2);
  assert.equal(setAttr('', 'title', String.raw`C:\docs\ `.trim(), [], 2), String.raw`title="C:\docs\\"`);
  assert.equal(setContainerAttr(':::note', 'title', String.raw`\\server`, 2), String.raw`:::note{title="\\\\server"}`);
  const line = String.raw`Saved :metric[3]{label="C:\temp\\" trend=up}`;
  const [item] = scanInline([line]);
  assert.equal(item.values.label, String.raw`C:\temp\ `.trim());
  assert.equal(editInline(line, item, { attrs: { label: String.raw`D:\\x` } }), String.raw`Saved :metric[3]{label="D:\\\\x" trend=up}`);
});

test('escapes: rendering, validation, the agent view and to-md read escaped values', () => {
  const text = doc(String.raw`:::note{title="\\\\server\share"}` + '\nUNC.\n:::\n\n' + String.raw`Saved :metric[3]{label="C:\temp\\" trend=up} today.`);
  assert.deepEqual(codes(text), []);
  assert.match(agent(text), /<note title="\\\\server\\share">/);
  assert.match(agent(text), /Saved C:\\temp\\: 3 \(up\) today\./);
  assert.match(smdToMarkdown(text), /\*\*3\*\* C:\\temp\\ today/);
  assert.match(html(text), /<span class="smd-metric-label">C:\\temp\\<\/span>/);
  const old = doc(String.raw`Saved :metric[3]{label="C:\temp\" trend=up} today.`);
  assert.ok(codes(old).includes('attrs/syntax'));
  assert.match(html(old), /Saved :metric\[3\]/);
  assert.match(agent(old), /Saved :metric\[3\]\{label="C:\\temp\\" trend=up\} today\./);
  assert.match(smdToMarkdown(old), /Saved :metric\[3\]\{label="C:\\temp\\" trend=up\} today\./);
});

test('directives: renders an unknown name\'s content in a smd-directive span, styled as a span', () => {
  const text = doc('Read :abbr[**HTML**]{color=blue .pill #ab}, :sep{.wide} and :x[1].');
  assert.match(html(text), /Read <span class="smd-directive smd-directive-abbr smd-u-pill" style="color:var\(--smd-blue\)" id="ab"><strong>HTML<\/strong><\/span>, <span class="smd-directive smd-directive-sep smd-u-wide"><\/span> and <span class="smd-directive smd-directive-x">1<\/span>\./);
  assert.match(html(doc('10:30, note:[x], \\:abbr[y] and `:z[1]`.')), /<p>10:30, note:\[x\], :abbr\[y\] and <code>:z\[1\]<\/code>\.<\/p>/);
  assert.match(html(doc('See :abbr[x]{a="b}.')), /See :abbr\[x\]\{a=&quot;b\}\./);
});

test('directives: names are read in any case', () => {
  const text = doc(':Badge[Shipped]{color=green} :STATUS[ok]{color=green} :Kbd[Ctrl+S]');
  const out = html(text);
  assert.match(out, /<span class="smd-badge" style="--smd-badge:var\(--smd-green\)">Shipped<\/span>/);
  assert.match(out, /class="smd-status"/);
  assert.match(out, /<kbd>Ctrl<\/kbd>/);
  assert.equal(agent(text), '[Shipped] [status: ok (ok)] Ctrl+S');
  assert.equal(body(smdToMarkdown(text)), '`Shipped` 🟢 ok <kbd>Ctrl</kbd>+<kbd>S</kbd>');
  assert.deepEqual(codes(text), []);
  assert.equal(formatSmd(doc(':Badge[x]{ color=green }')), doc(':Badge[x]{color=green}'));
  const tasks = doc('- [ ] Ship :Due[2026-10-01] :PRIORITY[P1] :Mention[@dana]\n\n:::figure{#f} Flow\nx\n:::\n\nSee :Ref[f].');
  assert.deepEqual(extractTasks(tasks, TODAY).map((t) => [t.due, t.priority, t.assignees, t.overdue]), [['2026-10-01', 'P1', ['@dana'], true]]);
  assert.ok(codes(tasks).includes('task/overdue'));
  assert.match(html(tasks), /<a class="smd-ref" href="#f">Figure 1<\/a>/);
  assert.match(agent(tasks), /See Figure 1 \(f\)\./);
});

test('directives: agent view, to-md and exports show an unknown directive\'s content', () => {
  const text = doc('Read :abbr[HTML]{weight=bold} and :term[a *b*].');
  assert.equal(agent(text), 'Read HTML and a *b*.');
  assert.equal(body(smdToMarkdown(text)), 'Read **HTML** and a *b*.');
  assert.match(smdToConfluence(text), /HTML/);
  assert.doesNotMatch(smdToConfluence(text), /:abbr/);
});

test('directives: validator reports every unknown name with a fix for a near one', () => {
  const text = doc('Read :abbr[HTML], :badg[x] and :tag[y]{color=bleu}.');
  const found = validateSmd(text, { today: TODAY }).map((d) => `${d.code}:${d.severity}:${d.fix?.replacement ?? ''}`);
  assert.deepEqual(found, ['directive/unknown:warning:', 'directive/unknown:warning:badge', 'directive/unknown:warning:flag', 'attrs/value:error:blue']);
  assert.deepEqual(codes(doc('Read :abbr[HTML]{title="HyperText"}.')), ['directive/unknown']);
});

test('directives: Block Editor scans unknown directives and offers the generic form', () => {
  const line = 'Read :Abbr[HTML]{color=red} and :badge[ok].';
  const items = scanInline([line]);
  assert.deepEqual(items.map((i) => [i.name, i.content, i.at?.start]), [['abbr', 'HTML', 5], ['badge', 'ok', 32]]);
  assert.deepEqual(inlineFields(items[0])?.map((f) => f.name), ['content', 'color', 'bg', 'border']);
  assert.equal(editInline(line, items[0], { content: 'XML', attrs: { color: null } }), 'Read :Abbr[XML] and :badge[ok].');
  const blocks = renderBlocks(doc(line), { today: TODAY, inlineIndex: true }).blocks;
  assert.deepEqual(blocks.flatMap((b) => b.inline ?? []).map((i) => i.name), ['abbr', 'badge']);
});

test('directives: markdown-it plugin reads generic directives and mixed-case names', () => {
  const md = new MarkdownIt().use(smd);
  assert.match(md.render('See :abbr[x] and :Badge[y].'), /smd-directive-abbr[^]*smd-badge/);
  assert.match(md.render(doc('See :abbr[x].')), /smd-directive-abbr/);
});

test('tasks: a character written with a backslash escape stays in the checkbox label', () => {
  assert.match(renderSmd(String.raw`- [ ] Pay \$5 and \:x[y]` + '\n').html, /aria-label="Pay \$5 and :x\[y\]"/);
});

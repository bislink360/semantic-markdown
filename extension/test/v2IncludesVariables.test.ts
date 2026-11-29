import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import MarkdownIt from 'markdown-it';
import {
  agentView, extractTasks, getDocumentInfo, parseSmd, querySmd, renderSmd, smdToMarkdown, validateSmd,
} from '../src/core';
import { smdToConfluence, smdToNotion } from '../src/core/experimental';
import smd from '../src/core/markdownIt';
import { renderBlocks } from '../src/core/blocks';
import { exportTree, inlineText } from '../src/core/exportTree';
import { parseFrontMatter, sourceSpelledData } from '../src/core/frontmatter';
import { findSection, sectionsOf } from '../src/core/sections';
import { documentVariables, shownValues, variableCompletion, variableHover } from '../src/core/variables';

const today = '2026-10-17';
const corpus = path.join(__dirname, 'compat', 'corpus');
const read = (name: string) => fs.readFileSync(path.join(corpus, name), 'utf8').replaceAll('\r\n', '\n');
const codes = (text: string, options = {}) => validateSmd(text, { today, ...options }).map((d) => `${d.line}:${d.code}:${d.severity}`);

const TERMS = '---\nsmd: 2\n---\n\n## Rapid deployment\n\nShip it.\n\n## Deploy {#d1}\n\nThe deploy steps.\n\n## Refunds\n\nWithin 30 days.\n';
const files: Record<string, string> = {
  'terms.smd': TERMS,
  'outer.smd': '---\nsmd: 2\n---\n\n## Outer\n\n:::include{file="terms.smd" section="refund"}\nNested fallback.\n:::\n',
};
const readFile = (p: string) => files[p];
const including = (smdLine: string, section: string) => `---\n${smdLine}\n---\n\n## Here\n\n:::include{file="terms.smd" section="${section}"}\nThe fallback.\n:::\n`;

test('findSection: takes an id, or the whole text in any case', () => {
  const sections = sectionsOf(parseSmd(TERMS).headings, TERMS.split('\n').length);
  const found = (q: string) => findSection(sections, q)?.heading.text;
  assert.equal(found('deploy'), 'Deploy', 'whole text, not a part');
  assert.equal(found('refund'), undefined);
  for (const q of ['refunds', '#refunds', 'REFUNDS', '  Refunds ', 'd1', 'rapid-deployment', 'Rapid Deployment']) assert.ok(found(q), q);
  assert.equal(found('d1'), 'Deploy', 'a custom id');
});

test('render: include finds an exact id or heading text; a part of it is a missing section with its fallback', () => {
  const v2 = (section: string) => renderSmd(including('smd: 2', section), { readFile, today }).html;
  assert.match(v2('REFUNDS'), /Within 30 days/);
  assert.match(v2('#refunds'), /Within 30 days/);
  assert.doesNotMatch(v2('refund'), /Within 30 days/);
  assert.match(v2('refund'), /The fallback/);
  assert.match(v2('deploy'), /The deploy steps/);
  const none = including('title: T', 'refund');
  assert.doesNotMatch(renderSmd(none, { readFile, today }).html, /Within 30 days/);
});

test('render: nested includes match exact section names', () => {
  const root = '---\nsmd: 2\n---\n\n:::include{file="outer.smd"}\n:::\n';
  const v2 = renderSmd(root, { readFile, today }).html;
  assert.match(v2, /Outer/);
  assert.doesNotMatch(v2, /Within 30 days/);
  assert.match(v2, /Nested fallback/);
});

test('markdown-it plugin: sections match exactly', () => {
  const md = new MarkdownIt().use(smd, { readFile: (p: string) => files[p] });
  assert.doesNotMatch(md.render(including('smd: 2', 'refund')), /Within 30 days/);
  assert.doesNotMatch(md.render(':::include{file="terms.smd" section="refund"}\n:::\n'), /Within 30 days/);
  assert.match(md.render(':::include{file="terms.smd" section="Refunds"}\n:::\n'), /Within 30 days/);
});

test('agent view, to-md, Block Editor and exporters: include does not match a part of a heading', () => {
  const v2 = including('smd: 2', 'refund');
  assert.match(agentView(v2, { readFile, today }).text, /\[include: terms\.smd § refund — no section "refund" in the file\]/);
  assert.doesNotMatch(smdToMarkdown(v2, { readFile }), /Within 30 days/);
  assert.match(smdToMarkdown(v2, { readFile }), /The fallback/);
  const blocks = (text: string) => renderBlocks(text, { readFile, today }).blocks.map((b) => b.html).join('');
  assert.doesNotMatch(blocks(v2), /Within 30 days/);
  assert.doesNotMatch(smdToConfluence(v2, { readFile }), /Within 30 days/);
  assert.doesNotMatch(JSON.stringify(smdToNotion(v2, { readFile })), /Within 30 days/);
});

test('validate: partial include section reports include/missing-section warning', () => {
  assert.deepEqual(codes(including('smd: 2', 'refund'), { readFile }), ['6:include/missing-section:warning']);
  assert.deepEqual(codes(including('smd: 2', 'Refunds'), { readFile }), []);
  assert.deepEqual(codes(including('smd: 2', 'refunds'), { readFile }), []);
});

test('smd agent --section keeps matching a part of a heading: it is for people typing', () => {
  const view = agentView(`---\nsmd: 2\n---\n\n${TERMS.split('---\n')[2]}`, { sections: ['deploy'], today });
  assert.match(view.text, /Rapid deployment/);
  assert.deepEqual(view.missingSections, []);
});

test('corpus/v2-includes.smd: includes exact sections and shows fallback for a part', () => {
  const text = read('v2-includes.smd');
  const reader = (p: string) => (fs.existsSync(path.join(corpus, p)) ? read(p) : undefined);
  const v2 = renderSmd(text, { readFile: reader, today }).html;
  assert.match(v2, /Plans are billed monthly/);
  assert.equal(v2.match(/Refunds within 30 days/g)?.length, 1, 'only the id include');
  assert.match(v2, /The refund policy is in/);
  assert.deepEqual(validateSmd(text, { readFile: reader, today }), [], 'the missing section is suppressed');
});

const FRONT = [
  'title: T', 'status: draft', 'version: 2.10', 'updated: 2026-10-05', 'owners: ["@a"]', 'tags: [docs, 1.10, true]', 'build: 007', 'flag: True',
  'quoted: "3.10"', 'single: \'4.10\'', 'block: |\n  5.10', 'hex: 0x1F', 'big: 1e3', 'none: null', 'release:\n  number: 4.0',
].join('\n');
const BODY = '## In {{version}}\n\nV {{version}} b {{build}} f {{flag}} q {{quoted}} s {{single}} k {{block}} h {{hex}} e {{big}} r {{release.number}} t {{tags}} u {{updated}} n {{none}}.\n\n- [ ] Ship {{version}} :due[2026-11-02]\n\n:::note Upgrade to {{version}}\nx\n:::\n';
const variablesDoc = (smdLine: string) => `---\n${smdLine}\n${FRONT}\n---\n\n${BODY}`;
const V2_LINE = 'V 2.10 b 007 f True q 3.10 s 4.10 k 5.10  h 0x1F e 1e3 r 4.0 t docs, 1.10, true u 2026-10-05 n {{none}}.';

test('sourceSpelledData: plain numbers and booleans as written; quoted, block, date and null values as YAML reads them', () => {
  const data = sourceSpelledData(variablesDoc('smd: 2'));
  assert.deepEqual(data, {
    smd: '2', title: 'T', status: 'draft', version: '2.10', updated: '2026-10-05', owners: ['@a'], tags: ['docs', '1.10', 'true'], build: '007',
    flag: 'True', quoted: '3.10', single: '4.10', block: '5.10\n', hex: '0x1F', big: '1e3', none: null, release: { number: '4.0' },
  });
  assert.equal(sourceSpelledData('# No front matter'), undefined);
  assert.equal(sourceSpelledData('---\n: : bad\n---\n'), undefined);
});

test('shownValues: source spelling when front matter source parses, else parsed data', () => {
  const text = variablesDoc('smd: 2');
  const data = parseFrontMatter(text).data;
  assert.equal(shownValues(data, undefined), data);
  assert.equal(shownValues(data, '# body only'), data);
  assert.equal(shownValues(data, text).version, '2.10');
  assert.equal(shownValues(data, text).updated, data.updated);
});

test('render: {{key}} and the header keep the source spelling', () => {
  const v2 = renderSmd(variablesDoc('smd: 2'), { today }).html;
  assert.ok(v2.includes(`>${V2_LINE}</p>`), v2);
  assert.match(v2, /<span>v2\.10<\/span>/);
  assert.match(v2, /<span class="smd-tag">1\.10<\/span>/);
  assert.match(v2, /Updated 2026-10-05/);
  assert.match(v2, /<h2 id="in-version"[^>]*>In 2\.10<\/h2>/);
  assert.match(v2, /Upgrade to 2\.10/);
});

test('markdown-it plugin: variables and the front matter header keep the source spelling', () => {
  const md = new MarkdownIt().use(smd, { frontMatter: true });
  const v2 = md.render(variablesDoc('smd: 2'));
  assert.ok(v2.includes(V2_LINE));
  assert.match(v2, /<span>v2\.10<\/span>/);
  assert.equal(new MarkdownIt().use(smd).render('V {{version}}.', { smdVariables: { smd: 2, version: 2.1 } }), '<p>V 2.1.</p>\n');
});

test('agent view, outline, to-md, tasks, query and meta: preserve source spelling', () => {
  const text = variablesDoc('smd: 2');
  const agent = agentView(text, { today, lineRefs: false }).text;
  assert.ok(agent.includes(V2_LINE), agent);
  assert.match(agent, /version: 2\.10 ·/);
  assert.ok(smdToMarkdown(text).includes(V2_LINE));
  assert.equal(extractTasks(text, today)[0].text, 'Ship 2.10');
  assert.equal(extractTasks(text, today)[0].section, 'In 2.10');
  assert.equal(querySmd(text, 'note', { today })[0].title, 'Upgrade to 2.10');
  assert.equal(getDocumentInfo(text, { today }).outline[0].text, 'In 2.10');
  assert.equal(parseSmd(text).headings[0].text, 'In 2.10');
});

test('exporters and the Block Editor: header facts and {{key}} keep the source spelling', () => {
  const text = variablesDoc('smd: 2');
  const tree = exportTree(text);
  const plain = tree.blocks.map((b) => ('content' in b ? inlineText(b.content as never) : JSON.stringify(b))).join('\n');
  assert.ok(plain.includes('v2.10'), plain);
  assert.ok(plain.includes(V2_LINE), plain);
  assert.ok(smdToConfluence(text).includes(V2_LINE));
  assert.ok(renderBlocks(text, { today }).blocks.some((b) => b.html.includes(V2_LINE)));
});

test('documentVariables, hover and completion: show source-spelled values', () => {
  const v2 = variablesDoc('smd: 2');
  assert.equal(documentVariables(v2.split('\n')).version, '2.10');
  const at = v2.split('\n').findIndex((l) => l.startsWith('V {{version}}'));
  assert.match(variableHover(v2, at, 4)?.markdown ?? '', /`2\.10`/);
  const typing = `${v2}{{`;
  assert.equal(variableCompletion(typing, typing.split('\n').length - 1, 2)?.names.find((n) => n.name === 'version')?.text, '2.10');
});

test('corpus/v2-variables.smd: shows its values as written and validates clean', () => {
  const text = read('v2-variables.smd');
  const v2 = renderSmd(text, { today }).html;
  assert.match(v2, /Version 2\.10 \(&quot;Juniper&quot;, release 4\.0\) is build 007, updated 2026-10-05\./);
  assert.match(v2, /Ratio 1\.50, beta True, quoted 3\.10, tags release, 1\.10\./);
  assert.match(v2, /<span>v2\.10<\/span>/);
  assert.deepEqual(validateSmd(text, { today }), []);
});

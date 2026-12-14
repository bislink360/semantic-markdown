import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTasks, getDocumentInfo, inlineText, parseFrontMatter, parseSmd, renderSmd, smdToMarkdown, validateSmd,
} from '../src/core';
import { documentBlocks } from '../src/core/documentBlocks';
import { sliceLines } from '../src/core/fence';
import { findRefs } from '../src/core/figures';
import { findGlossary, findTermUses } from '../src/core/glossary';
import { findLinks, linkCompletionContext } from '../src/core/links';
import { idOwners, parseCounts, resetParseCache } from '../src/core/parse';
import { parseSmdTokens } from '../src/core/render';
import { blockRevision } from '../src/core/revision';
import { scanBlocks } from '../src/core/scanBlocks';
import { tagBlocks } from '../src/core/semanticTags';
import { findVariables, substituteLine } from '../src/core/variables';

test('scanners: inline backtick spans (```foo```), leading tabs, and 4-space indented lines inside fences follow CommonMark', () => {
  const doc = [
    '---', 'smd: 2', 'version: 1.0', '---',
    '```not a fence```',
    '- [ ] Real task after inline code',
    ':::decision{#D1 status=accepted} Real decision',
    'Body with {{version}} and [link](other.smd).',
    ':::',
    '',
    '::::note Outer',
    '```ts',
    '    ```',
    'still inside code fence: :::stray',
    '```',
    '::::',
    '',
    '\t:::decision Tab-indented code, not a container',
    '\t:::',
  ].join('\n');

  assert.equal(extractTasks(doc).length, 1);
  assert.deepEqual(tagBlocks(doc).map((b) => b.name), ['decision', 'note']);
  assert.deepEqual(documentBlocks(doc).filter((b) => b.type !== 'task').map((b) => b.type), ['decision', 'note']);
  assert.equal(findVariables(doc.split('\n'), 4).length, 1);
  assert.equal(findLinks(doc).links.length, 1);
  assert.equal(getDocumentInfo(doc).decisions.length, 1);
  assert.equal(validateSmd(doc).filter((d) => d.code.startsWith('container/')).length, 0);
  const html = renderSmd(doc).html;
  assert.match(html, /still inside code fence: :::stray/);
});

test('displayMath, SmdLineScanner, and sliceLines handle code fences inside math, math inside code fences, and empty/CR slices', () => {
  const mathWithTicks = [
    '$$',
    '```',
    '$$',
    ':::warning Real warning after closed math',
    'Body.',
    ':::',
  ].join('\n');
  const scanned = scanBlocks(mathWithTicks.split('\n'));
  assert.deepEqual(scanned.mathBlocks, [[0, 3]]);
  assert.equal(scanned.codeFences.length, 0);
  assert.deepEqual(scanned.containers.map((c) => c.name), ['warning']);

  const mathInCode = [
    '```tex',
    '$$',
    '```',
    ':::warning Real warning after code fence',
    ':::',
    '$$',
  ].join('\n');
  assert.deepEqual(tagBlocks(mathInCode).map((b) => b.name), ['warning']);

  const indentedMathClose = ['$$', '    $$', 'x', '$$'].join('\n');
  assert.deepEqual(parseSmd(indentedMathClose).math, [[0, 4]]);
  assert.deepEqual(scanBlocks(indentedMathClose.split('\n')).mathBlocks, [[0, 4]]);

  assert.deepEqual(sliceLines(''), { text: '', outOfRange: false });
  assert.deepEqual(sliceLines('', [1, 1]), { text: '', outOfRange: true });
  assert.deepEqual(sliceLines('a\rb\rc', [2, 3]), { text: 'b\nc\n', outOfRange: false });
});

test('multi-backtick code spans and variable math/comment scanners handle embedded backticks, escaped $ and inline <!--', () => {
  const vars = { version: '8.0' };
  assert.equal(substituteLine('Code ``a ` {{version}}`` and {{version}}', vars), 'Code ``a ` {{version}}`` and 8.0');
  assert.equal(inlineText('Code ``a ` :badge[NO]`` and :badge[YES]', { variables: vars }), 'Code ``a ` :badge[NO]`` and [YES]');
  assert.equal(smdToMarkdown('Code ``a ` :badge[NO]`` and :badge[YES]').trim(), 'Code ``a ` :badge[NO]`` and `YES`');

  assert.equal(substituteLine(String.raw`Price \$5 and {{version}} $ end`, vars), String.raw`Price \$5 and 8.0 $ end`);
  assert.equal(substituteLine(String.raw`Math $a + \$b + {{version}}$ end`, vars), String.raw`Math $a + \$b + {{version}}$ end`);

  const lines = [
    '`<!--` {{v1}}',
    '{{v2}}',
    '$$',
    'unclosed math {{v3}}',
  ];
  assert.deepEqual(findVariables(lines, 0).map((u) => u.name), ['v1', 'v2', 'v3']);

  // Multi-backtick code span before link completion cursor does not false-trigger odd backtick-run check
  const ctx = linkCompletionContext('Use ``a ` b`` then [see](docs/pl', 0, 'Use ``a ` b`` then [see](docs/pl'.length);
  assert.equal(ctx?.target, 'docs/pl');
});

test('block HTML comments are skipped across scanners and Setext headings shift in :::include{level=N}', () => {
  const commented = [
    '# Doc',
    '<!--',
    ':::requirement{#R_GHOST} Ghost',
    ':::',
    '[broken](missing.smd) and :ref[fig-ghost]',
    '```mermaid',
    'graph TD',
    '```',
    '-->',
    ':::glossary',
    '- **API**: Application interface.',
    ':::',
    '`<!--` Use the API here.',
  ].join('\n');

  assert.equal(tagBlocks(commented).filter((b) => b.name === 'requirement').length, 0);
  assert.equal(documentBlocks(commented).filter((b) => b.type === 'requirement').length, 0);
  assert.equal(findLinks(commented).links.length, 0);
  assert.equal(findRefs(commented.split('\n'), 0).length, 0);
  assert.equal(getDocumentInfo(commented).diagrams.length, 0);
  const glossary = findGlossary(commented.split('\n'), 0);
  assert.equal(findTermUses(commented.split('\n'), 0, glossary).length, 1);

  const host = ':::include{file="part.smd" level=3}\n:::\n';
  const part = 'Setext Title\n============\n\nBody.\n';
  const md = smdToMarkdown(host, { readFile: (p) => (p === 'part.smd' ? part : undefined) });
  assert.match(md, /### Setext Title/);

  // Heading revision strips {.class} alongside {#id}
  const revA = blockRevision('## Heading {#sec}\n\nBody.\n', 'sec');
  const revB = blockRevision('## Heading {#sec .featured}\n\nBody.\n', 'sec');
  assert.equal(revA.status === 'resolved' && revB.status === 'resolved' && revA.revision === revB.revision, true);
});

test('incremental parser retains 3 distinct documents, deduplicates glossary term-* IDs, and matches renderSmd on footnotes', () => {
  resetParseCache();
  const makeDoc = (label: string, n: number) =>
    Array.from({ length: 12 }, (_, i) => `## ${label} section ${i}\n\nParagraph ${label} ${i} v${n}.\n`).join('\n');

  const a1 = makeDoc('Alpha', 1);
  const b1 = makeDoc('Beta', 1);
  const c1 = makeDoc('Gamma', 1);
  parseSmd(a1);
  parseSmd(b1);
  parseSmd(c1);

  const beforeInc = parseCounts.incremental;
  const a2 = a1.replace('Paragraph Alpha 5 v1.', 'Paragraph Alpha 5 v2.');
  const b2 = b1.replace('Paragraph Beta 5 v1.', 'Paragraph Beta 5 v2.');
  parseSmd(a2);
  parseSmd(b2);
  assert.equal(parseCounts.incremental - beforeInc, 2, 'all 3 open documents stay cached for incremental edits');

  // Glossary term-* deduplication across incremental edits
  resetParseCache();
  const filler = Array.from({ length: 20 }, (_, i) => `Paragraph ${i}.\n`).join('\n');
  const twoGlossaries = [
    ':::glossary First', '- **API**: First def.', ':::', '',
    filler,
    ':::glossary Second', '- **API**: Duplicate def.', ':::', '',
    'Tail line 1.',
  ].join('\n');
  parseSmd(twoGlossaries);
  assert.equal(idOwners(twoGlossaries).get('term-api')?.length, 1);

  const editedTail = twoGlossaries.replace('Tail line 1.', 'Tail line 2.');
  parseSmd(editedTail);
  assert.equal(idOwners(editedTail).get('term-api')?.length, 1, 'incremental edit near second glossary does not duplicate term-api');

  const removedFirst = editedTail.replace(':::glossary First\n- **API**: First def.\n:::', 'Intro paragraph.');
  parseSmd(removedFirst);
  assert.equal(idOwners(removedFirst).get('term-api')?.length, 1, 'deleting first glossary promotes second glossary to own term-api');

  // Unreferenced footnote headings and undefined [^...*x*] inline tokenization match renderSmd
  const footnoteDoc = [
    '## Title[^undef*em*]', '',
    'Body with[^used].', '',
    '[^used]: Used footnote.', '',
    '[^unused]:', '    ## Ghost Heading',
  ].join('\n');
  assert.deepEqual(parseSmd(footnoteDoc).headings, renderSmd(footnoteDoc).headings);
  assert.equal(parseSmd(footnoteDoc).headings.length, 1);
});

test('frontmatter cloneYaml guards __proto__ and framedFence preserves ParsedTokens', () => {
  const yamlDoc = '---\n"__proto__":\n  polluted: yes\ntitle: Safe\n---\nBody.\n';
  const fm1 = parseFrontMatter(yamlDoc);
  const fm2 = parseFrontMatter(yamlDoc); // hits yamlCache + cloneYaml
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.getPrototypeOf(fm2.data), Object.prototype);
  assert.equal(Object.hasOwn(fm2.data, '__proto__'), true);
  assert.equal(fm1.data.title, 'Safe');

  const embedDoc = '```ts file="app.ts" lines="1-1" {1}\n```\n';
  const parsed = parseSmdTokens(embedDoc, { readFile: () => 'const x = 1;\n' });
  const fenceToken = parsed.tokens.find((t) => t.type === 'fence')!;
  const origInfo = fenceToken.info;
  const origContent = fenceToken.content;
  parsed.md.renderer.render(parsed.tokens, parsed.md.options, parsed.env);
  assert.equal(fenceToken.info, origInfo, 'rendering does not mutate token.info');
  assert.equal(fenceToken.content, origContent, 'rendering does not mutate token.content');
});

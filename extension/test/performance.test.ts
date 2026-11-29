import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DocumentGraph, parseFrontMatter, renderSmd, validateSmd,
} from '../src/core';

test('P2: cached MarkdownIt instances remain isolated across options, locales, spec versions and headings', () => {
  const docHtml = '---\ntitle: One\nlang: de\nsmd: 2\nauthor: Ada\n---\n# Intro\n\n<div class="raw">hi</div>\n\n:::note\nHello {{author}}\n:::\n';
  const docPlain = '---\ntitle: Two\nlang: en\nsmd: 1\nauthor: Bob\n---\n# Intro\n\n<div class="raw">hi</div>\n\n:::agent\nSecret\n:::\n';

  const r1 = renderSmd(docHtml, { allowHtml: true });
  const r2 = renderSmd(docPlain, { allowHtml: false, agentBlocks: 'hidden' });
  const r3 = renderSmd(docHtml, { allowHtml: true });
  const r4 = renderSmd(docPlain, { allowHtml: true, agentBlocks: 'expanded' });

  assert.equal(r1.html, r3.html, 'repeated render produces identical HTML');
  assert.match(r1.html, /<div class="raw">hi<\/div>/);
  assert.match(r1.html, /Hello Ada/);
  assert.match(r1.html, /lang="de"/);

  assert.doesNotMatch(r2.html, /<div class="raw">/);
  assert.match(r2.html, /class="smd-agent"[^>]* hidden/);
  assert.doesNotMatch(r2.html, /Ada/);
  assert.deepEqual(r2.headings.map((h) => h.slug), ['intro'], 'slugs do not leak across renders');

  assert.match(r4.html, /<div class="raw">hi<\/div>/);
  assert.doesNotMatch(r4.html, /class="smd-agent"[^>]* hidden/);
  assert.match(r4.html, /Secret/);
  assert.deepEqual(r4.headings.map((h) => h.slug), ['intro']);
});

test('P5: parseFrontMatter LRU cache returns isolated clones and preserves line offsets', () => {
  const src = '---\ntitle: Cached\ntags:\n  - a\n  - b\n---\n# Body\nLine 2\n';
  const first = parseFrontMatter(src);
  first.data.title = 'Mutated';
  (first.data.tags as string[]).push('c');
  const second = parseFrontMatter(src);
  assert.equal(second.data.title, 'Cached');
  assert.deepEqual(second.data.tags, ['a', 'b']);
  assert.equal(second.bodyStartLine, 6);
  assert.equal(second.body, '# Body\nLine 2\n');
});

test('P3: validateSmd memoizes include reads so each included file is read once per call', () => {
  const files: Record<string, string> = {
    'a.smd': '# Part A {#part-a}\n\n:::figure{#fig-a}\n```mermaid\nflowchart LR\n  A --> B\n```\n:::\n',
    'b.smd': '# Part B {#part-b}\n\nAlpha is used here.\n',
    'c.smd': '# Part C {#part-c}\n\nSee [A](#part-a) and :ref[fig-a].\n',
  };
  let reads = 0;
  const readFile = (rel: string): string | undefined => {
    reads++;
    return files[rel];
  };
  const doc = [
    '---',
    'title: Main',
    '---',
    '# Main',
    '',
    ':::include{file="a.smd"}',
    ':::',
    '',
    ':::include{file="b.smd"}',
    ':::',
    '',
    ':::include{file="c.smd"}',
    ':::',
    '',
    'See [Part A](#part-a) and :ref[fig-a].',
    '',
    ':::glossary',
    '- **Alpha**: first letter',
    ':::',
    '',
  ].join('\n');

  const diags = validateSmd(doc, { readFile, fileExists: (p) => p in files });
  assert.deepEqual(diags.filter((d) => d.severity === 'error'), []);
  assert.equal(reads, 3, `expected 3 reads (one per included file), got ${reads}`);
});

test('P9: DocumentGraph caches id resolution and outgoing edges across >3 linked documents', () => {
  const docs = [1, 2, 3, 4, 5].map((n) => ({
    path: `d${n}.smd`,
    text: `---\ntitle: Doc ${n}\nrelated:\n  - d${(n % 5) + 1}.smd\n---\n# Heading ${n} {#h${n}}\n\nSee [next](d${(n % 5) + 1}.smd#h${(n % 5) + 1}).\n`,
  }));
  const graph = new DocumentGraph(docs);
  const all = graph.allEdges();
  assert.equal(all.length, 10);
  const d1Node = graph.documentNode('d1.smd')!;
  const out1 = graph.outgoing(d1Node);
  const out2 = graph.outgoing(d1Node);
  assert.equal(out1.length, 1);
  assert.equal(out1[0].type, 'related');
  assert.deepEqual(out1, out2);
});

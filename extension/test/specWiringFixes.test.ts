import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { agentView, renderSmd, smdToMarkdown, smdToPandocHtml } from '../src/core';
import { smdToConfluence } from '../src/core/confluence';
import { docxParts, smdToDocx } from '../src/core/docxWriter';
import { exportTree } from '../src/core/exportTree';
import { markdownItSmd } from '../src/core/markdownIt';
import { buildSite } from '../src/core/site';
import { documentSymbols } from '../src/core/symbols';

const words = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');

test('budget: registry-driven key tiers honor all 9 new tags, active states, and ignore spoofed titles and hidden blocks', () => {
  const doc = [
    '# Plan', '',
    '## Plain', '', words(80, 'plain'), '',
    '## Spoofed', '', ':::decision Title says status=accepted', words(80, 'spoof'), ':::', '',
    '## Closed risk', '', ':::risk{status=closed} Old risk', words(80, 'closed'), ':::', '',
    '## Waived gate', '', ':::gate{status=waived} Skipped check', words(80, 'waived'), ':::', '',
    '## Human non-goals', '', '::::human', ':::non-goals', 'Only for human readers.', ':::', '::::', '', words(80, 'hum'), '',
    '## Commented agent', '', '<!--', ':::agent', 'Commented out.', ':::', '-->', '', words(80, 'cmt'), '',
    '## Active milestone', '', ':::milestone{status=in-progress target=2026-11-01} M1', words(80, 'ms'), ':::', '',
    '## Active incident', '', ':::incident{severity=sev2 status=active} Outage', words(80, 'inc'), ':::', '',
    '## Schema contract', '', ':::schema{format=json} Order', words(80, 'sch'), ':::', '',
  ].join('\n');

  const full = agentView(doc, { brief: true });
  // Tight budget that drops all 6 tier-0 sections while keeping the 3 tier-1 active key sections
  const tight = agentView(doc, { maxTokens: full.tokens - 750 });
  const omitted = tight.budget?.omitted.map((o) => o.heading) ?? [];
  // Tier-0 sections (including spoofed title, closed/waived lifecycle blocks, and human/commented mandatory blocks) are omitted first
  for (const h of ['Plain', 'Spoofed', 'Closed risk', 'Waived gate', 'Human non-goals', 'Commented agent']) {
    assert.ok(omitted.includes(h), `expected ${h} to be omitted before active key content (got ${omitted.join(', ')})`);
  }
  for (const h of ['Active milestone', 'Active incident', 'Schema contract']) {
    assert.ok(!omitted.includes(h), `expected ${h} to be kept longer as key content (got ${omitted.join(', ')})`);
  }
});

test('symbols: emits alternatives, option, schema, milestone, gate, incident and ignores inline code backticks & comments', () => {
  const doc = [
    '# Spec', '',
    '```not a fence```', '',
    '::::alternatives{#ALT1 decides=D1} Storage choice',
    ':::option{#OPT1 status=chosen effort=low} Postgres',
    'Use Postgres.',
    ':::',
    '::::', '',
    ':::schema{#SCH1 format=protobuf version=2} OrderEvent',
    ':::', '',
    ':::milestone{#M1 status=at-risk target=2026-12-01} GA Launch',
    ':::', '',
    ':::gate{#G1 kind=security status=ready} AppSec Review',
    ':::', '',
    ':::incident{#INC1 severity=sev1 status=mitigated} Checkout 502s',
    ':::', '',
    '<!--',
    ':::decision Ghost decision',
    ':::',
    '-->',
  ].join('\n');

  const syms = documentSymbols(doc);
  assert.deepEqual(
    syms.map((s) => [s.kind, s.name, s.detail]),
    [
      ['heading', 'Spec', 'H1'],
      ['alternatives', 'ALT1 — Storage choice', 'for D1'],
      ['option', 'OPT1 — Postgres', 'chosen · effort low'],
      ['schema', 'SCH1 — OrderEvent', 'PROTOBUF · v2'],
      ['milestone', 'M1 — GA Launch', 'at-risk · target 2026-12-01'],
      ['gate', 'G1 — AppSec Review', 'security · ready'],
      ['incident', 'INC1 — Checkout 502s', 'SEV1 · mitigated'],
    ],
  );
});

test('computed blocks: work in standalone markdown-it plugin, expand includes, ignore suggestion bodies & answer comments', () => {
  const files: Record<string, string> = {
    'reqs.smd': [
      ':::requirement{#R1 status=accepted} Fast login',
      ':::',
      ':::acceptance{#AC1 verifies=R1} Under 200ms',
      ':::',
      '- [ ] Ship login :due[2026-09-01]',
    ].join('\n'),
  };
  const doc = [
    '---', 'smd: 2', '---',
    ':::include{file="reqs.smd"}',
    ':::requirement{#FALLBACK status=accepted} Should not appear',
    ':::',
    '- [ ] Fallback task should not count',
    ':::',
    '',
    ':::question{#Q1} Unanswered despite claim?',
    ':::question{status=answered} Claimed answered without answer block',
    ':::',
    '::::',
    '',
    ':::question{#Q2} Answered via answer comment',
    ':::',
    ':::comment{kind=answer for=Q2 author=@maya}',
    'Yes, settled.',
    ':::',
    '',
    ':::suggestion{for=R1 author=@bob}',
    ':::requirement{#R1_DUP status=accepted} Proposed replacement',
    ':::',
    '- [ ] Proposed task inside suggestion',
    ':::',
    '',
    '<!--',
    ':::risk{impact=critical likelihood=critical} Commented risk',
    ':::',
    '-->',
    '',
    ':::trace-matrix',
    ':::',
    ':::dependency-graph',
    ':::',
    ':::doc-health',
    ':::',
  ].join('\n');

  const md = new MarkdownIt().use(markdownItSmd, {
    preset: 'smd',
    today: '2026-09-15',
    readFile: (p) => files[p],
  });
  const pluginHtml = md.render(doc);
  const traceSlice = /<table class="smd-trace-table">[\s\S]*?<\/table>/.exec(pluginHtml)?.[0] ?? '';
  assert.ok(traceSlice.length > 0, 'standalone markdown-it renders trace-matrix');
  assert.match(traceSlice, /Fast login/);
  assert.doesNotMatch(traceSlice, /FALLBACK|R1_DUP/, 'fallback body and suggestion body excluded from trace-matrix');
  assert.match(pluginHtml, /smd-graph-svg/, 'standalone markdown-it renders dependency-graph');
  assert.match(pluginHtml, /smd-health-grid/, 'standalone markdown-it renders doc-health');

  // Q2 has an answer comment: Q2 is not an open question AND its answer comment is not an open review on Q2's backlinks or doc-health!
  // Open questions = 2 (Q1 + the nested question claiming status=answered without an answer).
  // Open reviews = 1 (only the open suggestion on R1, NOT the kind=answer comment on Q2).
  // Open risks = 0 (commented risk ignored).
  // Open tasks = 1 (only the included task, NOT fallback or suggestion tasks), 1 overdue.
  const rendered = renderSmd(doc, { today: '2026-09-15', readFile: (p) => files[p] }).html;
  assert.doesNotMatch(rendered, /id="Q2"[\s\S]*?open review/, 'kind=answer comment does not add open review backlink');
  const mdHiddenReviews = smdToMarkdown(doc, { today: '2026-09-15', readFile: (p) => files[p] });
  assert.match(mdHiddenReviews, /1 open task\(s\) \(1 overdue\) · 2 open question\(s\) · 0 unvalidated assumption\(s\) · 0 open risk\(s\) · 0 open review\(s\)/);
  const mdShownReviews = smdToMarkdown(doc, { today: '2026-09-15', readFile: (p) => files[p], comments: true });
  assert.match(mdShownReviews, /1 open task\(s\) \(1 overdue\) · 2 open question\(s\) · 0 unvalidated assumption\(s\) · 0 open risk\(s\) · 1 open review\(s\)/);
});

test('traceMatrixMarkdown: escapes pipe characters in acceptance titles and statuses', () => {
  const doc = [
    ':::requirement{#R1 status="a|b"} Login | Auth',
    ':::',
    ':::acceptance{verifies=R1} Case A | Case B',
    ':::',
    ':::trace-matrix',
    ':::',
  ].join('\n');
  const md = smdToMarkdown(doc);
  assert.match(md, /\| \[R1\]\(#R1\) \| Login \\\| Auth \| a\\\|b \| Case A \\\| Case B \| — \|/);
});

test('exporters and Pandoc: synthesize computed blocks, export new tags & anchors, and strip SVG/smd classes in Pandoc', async () => {
  const doc = [
    '---', 'smd: 2', 'title: Export check', '---',
    ':::requirement{#R1 status=accepted} Fast login',
    ':::',
    ':::acceptance{#AC1 verifies=R1} Under 200ms',
    ':::',
    '- [ ] Ship it :depends[other.smd#X1, R1] :file[src/login.ts:10-20] {#T1}',
    '',
    'See [Req](#R1) and [Task](#T1). [Styled]{style="italic underline"} :metric[99%]{label="SLO" target="99.9%" series="95,97,99"} :sparkline[1,2,3]',
    '',
    '::::alternatives{#ALT1 decides=D1} Pick DB',
    ':::option{#OPT1 status=chosen effort=medium owner=@db} Postgres',
    'Solid.',
    ':::',
    '::::',
    '',
    ':::trace-matrix',
    ':::',
    ':::dependency-graph',
    ':::',
    ':::doc-health',
    ':::',
  ].join('\n');

  const tree = exportTree(doc);
  const json = JSON.stringify(tree);
  assert.match(json, /"italic":true,"underline":true/, 'multi-style spanMarks preserves both italic and underline');
  assert.match(json, /"href":"other\.smd#X1"/, ':depends preserves cross-file href in exportTree');
  assert.match(json, /"href":"src\/login\.ts#L10-L20"/, ':file preserves safe href in exportTree');
  assert.match(json, /target 99\.9%.*\(95 → 99\)/, ':metric exports target and series summary');
  assert.match(json, /"title":"Option OPT1: Postgres"/, 'option exports tagPanel with ID');
  assert.match(json, /Covered by acceptance/, 'trace-matrix synthesizes table in exportTree');

  const confluence = smdToConfluence(doc);
  assert.match(confluence, /<ac:parameter ac:name="">R1<\/ac:parameter>/, 'Confluence emits anchor macro for linked container #R1');
  assert.match(confluence, /<ac:parameter ac:name="">T1<\/ac:parameter>/, 'Confluence emits anchor macro for linked task #T1');

  const docxResult = smdToDocx(doc);
  assert.ok(docxResult.data.byteLength > 1000);
  const docXml = new TextDecoder().decode(docxParts(doc).entries.find((e) => e.name === 'word/document.xml')!.data);
  assert.match(docXml, /w:name="smd_R1"/, 'Word export emits bookmark for linked container #R1');
  assert.match(docXml, /w:name="smd_T1"/, 'Word export emits bookmark for linked task #T1');

  const pandoc = smdToPandocHtml(doc);
  assert.ok(!/<script|<iframe|onclick|style=|data-|aria-|smd-/.test(pandoc), `Pandoc output leaked disallowed markup:\n${pandoc}`);
  assert.match(pandoc, /Sparkline from 1 to 3/);
  assert.match(pandoc, /Dependency graph with 3 block\(s\) and 2 edge\(s\)/);
});

test('kbd, details summary, nested blockquote closes, cross-file :depends, and site build assets & search', () => {
  assert.match(renderSmd(':kbd[+] and :kbd[Ctrl++] and :kbd[<Enter>]').html,
    /<kbd>\+<\/kbd> and <kbd>Ctrl<\/kbd><span class="smd-kbd-plus">\+<\/span><kbd>\+<\/kbd> and <kbd>&lt;Enter&gt;<\/kbd>/);
  assert.equal(smdToMarkdown(':kbd[+] and :kbd[Ctrl++] and :kbd[<Enter>]').trim(),
    '<kbd>+</kbd> and <kbd>Ctrl</kbd>+<kbd>+</kbd> and <kbd>&lt;Enter&gt;</kbd>');

  const detailsInCard = [
    '::::card Outer',
    ':::details Use <tag> & :kbd[Ctrl+P]',
    'Hidden.',
    ':::',
    '::::',
  ].join('\n');
  const md = smdToMarkdown(detailsInCard);
  assert.match(md, /> <details><summary>Use &lt;tag&gt; &amp; <kbd>Ctrl<\/kbd>\+<kbd>P<\/kbd><\/summary>/);
  assert.match(md, /> Hidden\.\n>\n> <\/details>/, 'closing </details> stays inside outer > blockquote');

  const depHtml = renderSmd('- [ ] Run :depends[spec.smd#R1, R2]').html;
  assert.match(depHtml, /<a class="smd-ref smd-ref-document" href="spec\.smd#R1">spec\.smd#R1<\/a>, <a class="smd-ref" href="#R2">R2<\/a>/);

  const site = buildSite(
    [
      {
        path: 'index.smd',
        text: [
          '# Home', '',
          '## Intro', 'Root intro words.', '',
          ':::include{file="sub.smd"}', ':::', '',
          '## Code ref', 'Check :file[src/app.ts:42] and ![diagram](img/flow.png).',
        ].join('\n'),
      },
    ],
    {
      readFile: () => (rel) => (rel === 'sub.smd' ? '## Included section\nIncluded search words.\n' : undefined),
    },
  );
  assert.deepEqual(site.assets, ['img/flow.png'], ':file[...] reference is not copied as a site asset');
  const searchJs = site.files.find((f) => f.path.endsWith('search-index.js'))?.content ?? '';
  assert.match(searchJs, /Root intro words\./, 'root section before include keeps its excerpt');
  assert.match(searchJs, /Included search words\./, 'included section is indexed in site search');
  assert.match(searchJs, /src\/app\.ts:42/, 'root section after include keeps its excerpt');
});

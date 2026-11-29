import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  agentView, formatSmd, querySmd, renderSmd, smdToMarkdown, validateSmd,
} from '../src/core';
import { smdToConfluence, smdToNotion } from '../src/core/experimental';

const require = createRequire(__filename);
const runtime = require(join(__dirname, '..', 'media', 'runtime.js')) as {
  gwtKeyword: (text: string) => { word: string; kind: string; rest: string } | null;
  clampPopoverPos: (rect: { left: number; top: number; bottom: number }, w: number, h: number, vw: number, vh: number) => { left: number; top: number };
};

const doc = (body: string) => `---\nsmd: 2\ntitle: Test\n---\n\n${body}\n`;

// ---------- Phase 1: Preview UX upgrades ----------

test('Phase 1: incoming backlinks render on referenced requirements and omit when unreferenced', () => {
  const smd = doc([
    ':::requirement{#R1 priority=P0 status=accepted} Export works',
    'Details.',
    ':::',
    '',
    ':::requirement{#R2 status=proposed} Unreferenced',
    ':::',
    '',
    ':::acceptance{#AC1 verifies=R1}',
    'Given a doc',
    'When exported',
    'Then valid',
    ':::',
    '',
    ':::evidence{#E1 supports=R1 method=test result=pass} CI green',
    ':::',
    '',
    ':::limitation{#L1 affects=R1 status=open} Large files are slow',
    ':::',
    '',
    ':::comment{for=R1 author=@sam date=2026-11-29} Clarify edge case',
    ':::',
  ].join('\n'));
  const html = renderSmd(smd, { today: '2026-11-29' }).html;
  assert.match(html, /smd-block-backlinks/);
  assert.match(html, /verified by.*href="#AC1"/);
  assert.match(html, /supported by.*href="#E1"/);
  assert.match(html, /limited by.*href="#L1"/);
  assert.match(html, /1 open review\(s\)/);
  // R2 has no incoming links, so no backlinks footer inside R2's block
  const r2Idx = html.indexOf('id="R2"');
  const ac1Idx = html.indexOf('id="AC1"');
  assert.ok(r2Idx > 0 && ac1Idx > r2Idx);
  assert.ok(!html.slice(r2Idx, ac1Idx).includes('smd-block-backlinks'));
});

test('Phase 1: runtime helpers gwtKeyword and clampPopoverPos behave deterministically', () => {
  assert.deepEqual(runtime.gwtKeyword('Given a valid file'), { lead: '', word: 'Given', kind: 'given', rest: 'a valid file', space: ' ' });
  assert.deepEqual(runtime.gwtKeyword('  Then output matches'), { lead: '  ', word: 'Then', kind: 'then', rest: 'output matches', space: ' ' });
  assert.equal(runtime.gwtKeyword('Otherwise nothing'), null);
  const clamped = runtime.clampPopoverPos({ left: 950, top: 750, bottom: 770 }, 300, 120, 1000, 800);
  assert.ok(clamped.left <= 1000 - 300 - 8);
  assert.ok(clamped.top < 750);
});

// ---------- Phase 2: Computed visual blocks ----------

test('Phase 2: trace-matrix, dependency-graph, and doc-health render, condense in agent view, and export to Markdown', () => {
  const smd = doc([
    ':::doc-health Health',
    ':::',
    '',
    ':::trace-matrix Coverage',
    ':::',
    '',
    ':::dependency-graph Graph',
    ':::',
    '',
    ':::requirement{#R1 priority=P0 status=accepted} Base requirement',
    ':::',
    '',
    ':::requirement{#R2 priority=P1 status=accepted depends-on=R1} Dependent requirement',
    ':::',
    '',
    ':::acceptance{#AC1 verifies=R1}',
    'Given x When y Then z',
    ':::',
    '',
    ':::evidence{#E1 supports=R1 method=test result=pass} Passed',
    ':::',
    '',
    '- [ ] Overdue task :due[2026-11-01] @sam',
    '',
    ':::question{#Q1 status=open} Open q?',
    ':::',
    '',
    ':::assumption{#A1 status=unvalidated} Unchecked',
    ':::',
  ].join('\n'));

  assert.deepEqual(validateSmd(smd, { today: '2026-11-29' }).filter((d) => d.severity === 'error'), []);
  const html = renderSmd(smd, { today: '2026-11-29' }).html;
  // trace-matrix keeps Covered and Verified meters separate (C4 / AF26)
  assert.match(html, /smd-trace-meter-covered/);
  assert.match(html, /smd-trace-meter-verified/);
  assert.match(html, /smd-trace-warn/); // R2 is accepted & uncovered
  // dependency-graph emits clickable inline SVG nodes
  assert.match(html, /<svg class="smd-graph-svg"/);
  assert.match(html, /<a href="#R1" class="smd-graph-node/);
  assert.match(html, /<a href="#R2" class="smd-graph-node/);
  // doc-health counts tasks, overdue, questions, assumptions
  assert.match(html, /smd-health-grid/);
  assert.match(html, /1 overdue/);

  // Agent view condenses computed blocks to single pointer lines
  const av = agentView(smd, { today: '2026-11-29' }).text;
  assert.match(av, /\[trace matrix: Coverage —/);
  assert.match(av, /\[dependency graph: Graph —/);
  assert.match(av, /\[doc health: Health —/);

  // Plain Markdown exports cleanly without raw ::: fences
  const md = smdToMarkdown(smd);
  assert.doesNotMatch(md, /^:::/m);
  assert.match(md, /\*\*Traceability:\*\*/);
  assert.match(md, /\*\*Document health:\*\*/);
  assert.match(md, /\[R2\]\(#R2\) — `depends-on` → \[R1\]\(#R1\)/);
});

// ---------- Phase 3: Comparison and KPI blocks ----------

test('Phase 3: alternatives/option, compare/before/after, and metrics + sparklines work across surfaces', () => {
  const smd = doc([
    ':::decision{#D1 status=accepted date=2026-11-29 owner=@maya} Use Postgres',
    'Chosen for operational simplicity.',
    ':::',
    '',
    '::::alternatives{decides=D1} Storage options',
    ':::option{status=chosen effort=medium} PostgreSQL JSONB',
    '- + Zero new infra',
    '- - Harder ad-hoc analytics',
    ':::',
    '',
    ':::option{status=rejected effort=high} Separate store',
    '- + Flexible',
    '- - Extra ops burden',
    ':::',
    '::::',
    '',
    '::::compare{mode=split} API response',
    ':::before{label="v1"}',
    'Legacy shape.',
    ':::',
    '',
    ':::after{label="v2"}',
    'Normalized shape.',
    ':::',
    '::::',
    '',
    ':::metrics Launch KPIs',
    ':metric[42%]{label="Activation" delta="+3%" trend=up target="50%" series="31,34,36,39,42"}',
    ':::',
  ].join('\n'));

  assert.deepEqual(validateSmd(smd, { today: '2026-11-29' }).filter((d) => d.severity === 'error'), []);
  const html = renderSmd(smd, { today: '2026-11-29' }).html;
  assert.match(html, /smd-alternatives/);
  assert.match(html, /smd-option-chosen/);
  assert.match(html, /smd-option-rejected/);
  assert.match(html, /smd-compare-split/);
  assert.match(html, /smd-compare-before/);
  assert.match(html, /smd-compare-after/);
  assert.match(html, /smd-metrics-grid/);
  assert.match(html, /smd-metric-target/);
  assert.match(html, /<svg class="smd-sparkline"/);

  const av = agentView(smd, { today: '2026-11-29' }).text;
  assert.match(av, /<alternatives decides="D1">/);
  assert.match(av, /<option status="chosen" effort="medium"> PostgreSQL JSONB/);
  assert.match(av, /<option status="rejected" effort="high"> Separate store/);
  assert.match(av, /<before title="v1">/);
  assert.match(av, /<after title="v2">/);
  assert.match(av, /target 50%/);

  const rejected = querySmd(smd, 'option[status=rejected]', { today: '2026-11-29' });
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].title, 'Separate store');

  const md = smdToMarkdown(smd);
  assert.doesNotMatch(md, /^:::/m);
  assert.equal(formatSmd(formatSmd(smd)), formatSmd(smd));
});

// ---------- Phase 4: Engineering & operations blocks ----------

test('Phase 4: schema, milestone, gate, and incident render rich preview widgets and query cleanly', () => {
  const smd = doc([
    ':::schema{#Order format=json version=1} Order payload',
    '- `id` `string` — UUID',
    '- `cents` `int64` — Integer cents',
    ':::',
    '',
    ':::milestone{#M1 status=in-progress target=2026-12-15 owner=@platform} Phase 1',
    '- [x] Core parser',
    '- [ ] Docs',
    ':::',
    '',
    ':::gate{#G1 kind=release status=blocked owner=@qa depends-on=M1} Launch gate',
    '- [x] Unit tests',
    '- [ ] Accessibility sign-off',
    ':::',
    '',
    ':::incident{#INC-1 severity=sev2 status=resolved detected="2026-11-20 00:05Z" mitigated="2026-11-20 00:20Z" resolved="2026-11-20 01:05Z" commander=@alice} Checkout outage',
    'Pool exhaustion fixed via rollback.',
    ':::',
  ].join('\n'));

  assert.deepEqual(validateSmd(smd, { today: '2026-11-29' }).filter((d) => d.severity === 'error'), []);
  const html = renderSmd(smd, { today: '2026-11-29' }).html;
  assert.match(html, /smd-schema-json/);
  assert.match(html, /smd-milestone-progress/);
  assert.match(html, /1 of 2 tasks checked/);
  assert.match(html, /smd-gate-blocked/);
  assert.match(html, /data-gate-checked="1" data-gate-total="2"/);
  assert.match(html, /smd-incident-sev2/);
  assert.match(html, /TTM 15m/);
  assert.match(html, /TTR 1h/);
  assert.match(html, /smd-incident-bar/);

  const blocked = querySmd(smd, 'gate[status=blocked]', { today: '2026-11-29' });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].attrs.id, 'G1');

  const av = agentView(smd, { today: '2026-11-29' }).text;
  assert.match(av, /<schema id="Order" format="json" version="1">/);
  assert.match(av, /<milestone id="M1" status="in-progress" target="2026-12-15"/);
  assert.match(av, /<gate id="G1" kind="release" status="blocked"/);
  assert.match(av, /<incident id="INC-1" severity="sev2" status="resolved"/);

  // Exporters handle every new block without throwing
  assert.ok(smdToConfluence(smd).includes('Order payload'));
  assert.ok(smdToNotion(smd).length > 0);
});

// ---------- Phase 5: Compact spec v2 inline directives ----------

test('Phase 5: :file, :http, :sparkline, :flag, and :role work in spec v2 and leave spec v1 untouched', () => {
  const smd = doc([
    'See :file[src/core/spec.ts:42] returning :http[201 Created] and :http[429 Too Many Requests].',
    'Trend :sparkline[10,14,12,18,22]{color=green label="Latency"} under :flag[saved_searches]{state=rollout} owned by @maya :role[DRI].',
  ].join('\n'));

  const diagsMissing = validateSmd(smd, { fileExists: () => false });
  assert.ok(diagsMissing.some((d) => d.code === 'link/missing-file' && d.message.includes('src/core/spec.ts')));
  assert.deepEqual(validateSmd(smd, { fileExists: () => true }), []);

  const html = renderSmd(smd).html;
  assert.match(html, /<a class="smd-file" href="src\/core\/spec\.ts#L42"/);
  assert.match(html, /<span class="smd-http smd-http-2xx">201 Created<\/span>/);
  assert.match(html, /<span class="smd-http smd-http-4xx">429 Too Many Requests<\/span>/);
  assert.match(html, /<svg class="smd-sparkline"/);
  assert.match(html, /<span class="smd-flag smd-flag-rollout"><code>saved_searches<\/code> <span class="smd-flag-state">rollout<\/span><\/span>/);
  assert.match(html, /<span class="smd-role smd-role-dri">DRI<\/span>/);

  const av = agentView(smd).text;
  assert.match(av, /`src\/core\/spec\.ts:42`/);
  assert.match(av, /HTTP 201 Created/);
  assert.match(av, /\[Latency: 10 → 22 \(5 pts\)\]/);
  assert.match(av, /\[flag: saved_searches \(rollout\)\]/);
  assert.match(av, /\(DRI\)/);

  const md = smdToMarkdown(smd);
  assert.match(md, /\[`src\/core\/spec\.ts:42`\]\(src\/core\/spec\.ts#L42\)/);
  assert.match(md, /`201 Created`/);
  assert.match(md, /10 → 22/);
  assert.match(md, /`saved_searches` \(rollout\)/);
  assert.match(md, /\*\(DRI\)\*/);
});

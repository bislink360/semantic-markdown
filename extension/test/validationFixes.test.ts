import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFixes, extractTasks, indexEntry, querySmd, renderSmd, validateSmd,
} from '../src/core';
import { idUses, renameIdEdits } from '../src/core/idRefs';
import { blockRevision } from '../src/core/revision';
import { idChoices } from '../src/core/semanticTags';
import { feedbackUpdates } from '../src/core/updates';

const doc = (...body: string[]) => ['---', 'smd: 2', 'title: Test', '---', '', ...body, ''].join('\n');

test('8.0.0 directive/content rejects empty brackets while allowing color-only :status dots', () => {
  const bad = doc(
    ':file[] :kbd[   ] :http[] :sparkline[] :badge[] :due[] :priority[] :status[]',
  );
  const contentErrors = validateSmd(bad).filter((d) => d.code === 'directive/content');
  assert.equal(contentErrors.length, 8);
  assert.ok(contentErrors.every((d) => d.severity === 'error'));

  const ok = doc(':status[]{color=green} and :status{color=red}');
  assert.deepEqual(validateSmd(ok), []);
});

test('8.0.0 enumerated attributes and dependency-graph root= validate and rename cleanly', () => {
  const enumErrors = validateSmd(doc(
    '::::alternatives',
    ':::option{status=maybe effort=giant} Opt',
    ':::',
    '::::',
    '::::compare{mode=carousel}',
    '::::',
    ':::schema{format=xml} Payload',
    ':::',
    ':::milestone{status=cancelled} M',
    ':::',
    ':::gate{kind=ops status=skipped} G',
    ':::',
    ':::incident{severity=p0 status=closed} Inc',
    ':::',
    'Flag :flag[f]{state=paused}',
  )).filter((d) => d.code === 'attrs/value');
  assert.equal(enumErrors.length, 10);
  assert.ok(enumErrors.every((d) => d.severity === 'error'));

  const graphDoc = doc(
    ':::requirement{#R1 status=accepted} Req 1',
    ':::',
    ':::dependency-graph{root=R1} Scoped',
    ':::',
    ':::dependency-graph{root=MISSING} Bad',
    ':::',
  );
  const rootDiags = validateSmd(graphDoc).filter((d) => d.code === 'ref/unknown');
  assert.equal(rootDiags.length, 1);
  assert.match(rootDiags[0]!.message, /MISSING/);
  assert.deepEqual(idChoices(graphDoc, 'dependency-graph', 'root'), ['R1']);

  const cleanGraph = doc(
    ':::requirement{#R1 status=accepted} Req 1',
    ':::',
    ':::dependency-graph{root=R1} Scoped',
    ':::',
  );
  const renamed = renameIdEdits([{ key: 'doc.smd', text: cleanGraph }], { key: 'doc.smd', id: 'R1' }, 'REQ-1', (_f, p) => p || 'doc.smd');
  assert.ok('edits' in renamed);
  assert.equal(renamed.edits.length, 2);
});

test('alternatives, incident, metrics, dates, :file, :http, :sparkline, and :depends validation', () => {
  const smd = doc(
    ':::requirement{#R1 status=accepted} Not a decision',
    ':::',
    '::::alternatives{decides=R1} Pick one',
    ':::option{status=chosen effort=low} Option A',
    ':::',
    ':::option{status=chosen effort=high} Option B',
    ':::',
    '::::',
    ':::metrics{columns=9} Too wide',
    ':metric[42%]{label="A" series="10"}',
    ':::',
    ':::milestone{#M1 target=2026/9/5} Bad date',
    ':::',
    ':::incident{#I1 severity=sev2 detected="2026-11-20 02:00Z" mitigated="2026-11-20 01:00Z" resolved="bad-ts"} Outage',
    ':::',
    'Prose :depends[R1] and :http[999 Unknown] and :sparkline[42] and :sparkline[1,nope,3].',
  );
  const diags = validateSmd(smd);
  const codes = diags.map((d) => d.code);
  assert.ok(codes.includes('alternatives/decides-type'));
  assert.ok(codes.includes('alternatives/multiple-chosen'));
  assert.ok(codes.includes('incident/order'));
  assert.ok(codes.includes('depends/outside-task'));
  assert.equal(diags.find((d) => d.code === 'depends/outside-task')?.severity, 'info');

  // Date quick fix normalizes 2026/9/5 -> 2026-09-05
  const fixed = applyFixes(smd, diags.filter((d) => d.message.includes('"target"'))).text;
  assert.match(fixed, /target=2026-09-05/);

  // :file supports :line:col, #L10-L20, and checks Windows drive paths via fileExists
  const filesDoc = doc(
    'See :file[src/app.ts:42:10], :file[src/other.ts#L10-L20], and :file[C:\\secret\\key.ts:5].',
  );
  const seenPaths: string[] = [];
  const fileDiags = validateSmd(filesDoc, {
    fileExists: (p) => {
      seenPaths.push(p);
      return p === 'src/app.ts' || p === 'src/other.ts';
    },
  });
  assert.deepEqual(seenPaths, ['src/app.ts', 'src/other.ts', 'C:\\secret\\key.ts']);
  assert.equal(fileDiags.length, 1);
  assert.equal(fileDiags[0]!.code, 'link/missing-file');
  const fileHtml = renderSmd(':file[src/app.ts:42:10] :file[src/app.ts#L10-L20]').html;
  assert.match(fileHtml, /href="src\/app\.ts#L42" data-file-path="src\/app\.ts"/);
  assert.match(fileHtml, /href="src\/app\.ts#L10-L20" data-file-path="src\/app\.ts"/);
});

test('milestone and gate task blockers, catalog tags, feedbackUpdates, and query effort/severity ordering', () => {
  const smd = doc(
    ':::milestone{#M1 status=in-progress} Phase 1',
    ':::',
    ':::milestone{#M2 status=completed} Phase 0',
    ':::',
    ':::gate{#G1 kind=release status=open} Release gate',
    ':::',
    ':::gate{#G2 kind=security status=waived} Waived gate',
    ':::',
    '- [ ] Blocked by M1 and G1 :depends[M1, M2, G1, G2] {#T1}',
    '::::alternatives{#ALT1}',
    ':::option{#O1 effort=low} Fast',
    ':::',
    ':::option{#O2 effort=high} Heavy',
    ':::',
    '::::',
    ':::incident{#INC1 severity=sev1 status=active} Critical',
    ':::',
    ':::incident{#INC2 severity=sev3 status=resolved} Minor',
    ':::',
  );
  const tasks = extractTasks(smd);
  assert.deepEqual(tasks[0]!.blocked, ['M1', 'G1']);

  const cat = indexEntry(smd, 'plan.smd');
  assert.deepEqual(cat.counts.tags, { alternatives: 1, option: 2, milestone: 2, gate: 2, incident: 2 });

  assert.deepEqual(querySmd(smd, 'option[effort<=medium]').map((m) => m.attrs.id), ['O1']);
  assert.deepEqual(querySmd(smd, 'incident[severity<=sev2]').map((m) => m.attrs.id), ['INC1']);

  const after = smd.replace('status=in-progress', 'status=completed').replace('status=open', 'status=ready');
  const updates = feedbackUpdates(smd, after);
  assert.deepEqual(updates.changes.map((c) => [c.kind, c.id, c.change]), [
    ['milestone', 'M1', 'status'],
    ['gate', 'G1', 'status'],
  ]);
});

test('ID definition columns ignore prose #id, frontmatter views participate in rename & include resolution, and partial rev= does not verify omitted targets', () => {
  const proseDoc = [
    '---',
    'smd: 2',
    'views:',
    '  work:',
    '    mandatory: [foo, RI]',
    '    optional:',
    '      - foo',
    '---',
    '',
    ':::include{file="inc.smd"}',
    ':::',
    '',
    '- [ ] Fix #foo issue {#foo}',
    ':::acceptance{#AC1 verifies=RI} Checks included req',
    ':::',
    '',
  ].join('\n');
  const incDoc = '---\nsmd: 2\n---\n\n:::requirement{#RI status=accepted} Included\n:::\n';

  // Included ID resolves cleanly in both frontmatter `views:` and `verifies=RI`
  assert.deepEqual(validateSmd(proseDoc, { readFile: (p) => (p === 'inc.smd' ? incDoc : undefined) }), []);

  // Definition column points to `{#foo}`, not `Fix #foo`, and frontmatter views are renamed too
  const uses = idUses(proseDoc).filter((u) => u.id === 'foo');
  const def = uses.find((u) => u.kind === 'definition')!;
  assert.equal(proseDoc.split('\n')[def.line]!.slice(def.column - 1, def.endColumn + 1), '#foo}');
  assert.equal(uses.filter((u) => u.key === 'mandatory' || u.key === 'optional').length, 2);

  const renamed = renameIdEdits([{ key: 'doc.smd', text: proseDoc }], { key: 'doc.smd', id: 'foo' }, 'bar', (_f, p) => p || 'doc.smd');
  assert.ok('edits' in renamed);
  assert.equal(renamed.edits.length, 3);

  // Partial rev=R1@hash omits R2 -> R2 triggers requirement/verified and evidence/rev
  const baseReqs = doc(
    ':::requirement{#R1 status=verified} First',
    ':::',
    ':::requirement{#R2 status=verified} Second',
    ':::',
  );
  const r1Rev = blockRevision(baseReqs, 'R1');
  assert.equal(r1Rev.status, 'resolved');
  const withPartialRev = `${baseReqs}\n:::evidence{#E1 supports=R1,R2 method=test result=pass rev=R1@${r1Rev.status === 'resolved' ? r1Rev.revision : ''}}\nPassed.\n:::\n`;
  const revDiags = validateSmd(withPartialRev);
  assert.ok(revDiags.some((d) => d.code === 'evidence/rev' && d.message.includes('R2')));
  assert.ok(revDiags.some((d) => d.code === 'requirement/verified' && d.message.includes('R2') && d.message.includes('records no rev for R2')));
  assert.ok(!revDiags.some((d) => d.code === 'requirement/verified' && d.message.startsWith('R1 ')));
});

test('applySuppressions preserves active suppressions on smd-enable lines and supports wildcard enable', () => {
  const sameLine = [
    '<!-- smd-disable attrs/value, container/unknown -->',
    ':::warnign <!-- smd-enable attrs/value -->',
    '[bad]{color=blu}',
    ':::',
  ].join('\n');
  const d1 = validateSmd(sameLine);
  assert.deepEqual(d1.map((d) => `${d.line}:${d.code}`), ['2:attrs/value']);

  const wildcardEnable = [
    '<!-- smd-disable link/missing-file -->',
    '[a](missing1.smd)',
    '<!-- smd-enable link/* -->',
    '[b](missing2.smd)',
  ].join('\n');
  const d2 = validateSmd(wildcardEnable, { fileExists: () => false });
  assert.deepEqual(d2.map((d) => `${d.line}:${d.code}`), ['3:link/missing-file']);

  const specificFromWildcard = [
    '<!-- smd-disable link/* -->',
    '[a](missing1.smd) and [anchor](#nope1)',
    '<!-- smd-enable link/missing-file -->',
    '[b](missing2.smd) and [anchor](#nope2)',
  ].join('\n');
  const d3 = validateSmd(specificFromWildcard, { fileExists: () => false });
  assert.deepEqual(d3.map((d) => `${d.line}:${d.code}`), ['3:link/missing-file']);
});

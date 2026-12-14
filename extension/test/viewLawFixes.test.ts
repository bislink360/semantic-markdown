import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentText, agentView, diffSmd, DocumentGraph, outline, peopleOnly, readSmd, validateSmd,
} from '../src/core';
import { protectedRows } from '../src/omissionPanel';

test('DocumentGraph.content and tokens exclude {agent=skip} subsections inside visible parent sections and document nodes', () => {
  const doc = [
    '---', 'smd: 2', 'title: Arch', '---', '',
    '## Overview {#arch}', '',
    'Public architecture summary.', '',
    '### Internal Secrets {agent=skip}', '',
    'TOP-SECRET-KEY-ROTATION', '',
    '### Public API', '',
    'Public endpoint details.', '',
  ].join('\n');
  const g = new DocumentGraph([{ path: 'arch.smd', text: doc }]);
  const docNode = g.documentNode('arch.smd')!;
  assert.doesNotMatch(g.content(docNode), /TOP-SECRET-KEY-ROTATION|Internal Secrets/);
  assert.match(g.content(docNode), /Public architecture summary/);
  assert.match(g.content(docNode), /Public endpoint details/);

  const archRes = g.resolve('arch.smd', 'arch');
  assert.equal(archRes.status, 'resolved');
  assert.doesNotMatch(g.content(archRes.node!), /TOP-SECRET-KEY-ROTATION|Internal Secrets/);
  assert.match(g.content(archRes.node!), /Public architecture summary/);
});

test('outline section costs exclude hidden {agent=skip} subsections and settled lifecycle questions', () => {
  const base = [
    '---', 'smd: 2', 'title: Costs', '---', '',
    '## Section', '',
    'Visible line.', '',
    ':::question{#Q1 status=answered} Settled question',
    'What database?',
    ':::comment{kind=answer for=Q1 author=@amy}',
    'Postgres.',
    ':::',
    ':::', '',
  ].join('\n');
  const withHidden = `${base}\n### Hidden {agent=skip}\n\n${'Hidden prose words. '.repeat(200)}\n`;
  const oBase = outline(base);
  const oWithHidden = outline(withHidden);
  // Settled question does not earn the "open question" note.
  assert.doesNotMatch(oBase, /open question/);
  // Hidden subsection does not inflate the parent section's token estimate.
  const costOf = (o: string) => Number(/## Section\s+≈(\d+)/.exec(o)?.[1]);
  assert.equal(costOf(oWithHidden), costOf(oBase));
});

test('evidenceFollower omits evidence records inside {agent=skip} sections and :::human blocks, and traces carried evidence lines', () => {
  const doc = [
    '---', 'smd: 2', 'title: Evidence', '---', '',
    '## Spec', '',
    ':::requirement{#R1} Payment safety', 'Must verify signature.', ':::', '',
    '## Public Verification', '',
    ':::evidence{#E1 supports=R1 method=test result=pass} Signature unit test', 'VISIBLE-EVIDENCE-BODY', ':::', '',
    ':::human',
    ':::evidence{#E2 supports=R1 method=manual result=pass} Human audit note', 'HUMAN-EVIDENCE-BODY', ':::',
    ':::', '',
    '## Private Notes {agent=skip}', '',
    ':::evidence{#E3 supports=R1 method=review result=pass} Internal security review', 'SKIPPED-EVIDENCE-BODY', ':::', '',
  ].join('\n');

  const res = agentView(doc, { sections: ['Spec'], evidence: 'full', provenance: true, file: 'ev.smd' });
  assert.match(res.text, /VISIBLE-EVIDENCE-BODY/);
  assert.doesNotMatch(res.text, /HUMAN-EVIDENCE|Human audit note|E2|SKIPPED-EVIDENCE|Internal security review|E3/);
  const e1Account = res.provenance!.blocks.find((b) => b.id === 'E1');
  assert.equal(e1Account?.outcome, 'carried');
});

test('diffSmd reports un-skipped sections as added and newly skipped sections as removed', () => {
  const skipped = [
    '---', 'smd: 2', '---', '',
    '## Visible', 'Stay.', '',
    '## Rollout {agent=skip}', 'Rollout steps.', '',
  ].join('\n');
  const exposed = skipped.replace('## Rollout {agent=skip}', '## Rollout');

  const unskippedDiff = diffSmd(skipped, exposed);
  assert.deepEqual(unskippedDiff.sections.map((s) => [s.change, s.heading]), [['added', 'Rollout']]);
  assert.match(unskippedDiff.text, /Rollout steps\./);

  const newlySkippedDiff = diffSmd(exposed, skipped);
  assert.deepEqual(newlySkippedDiff.sections.map((s) => [s.change, s.heading]), [['removed', 'Rollout']]);
  assert.doesNotMatch(newlySkippedDiff.text, /Rollout steps\./);
});

test(':::non-goals does not double-emit nested :::danger or :::constraint in section views or condense inner details', () => {
  const doc = [
    '---', 'smd: 2', '---', '',
    '## Scope', '',
    '::::non-goals',
    '- No billing changes.',
    ':::danger Inner danger', 'DANGER-ONCE', ':::',
    ':::constraint{#C1 scope=document} Inner constraint', 'CONSTRAINT-ONCE', ':::',
    ':::details Inner details', 'DETAILS-KEPT', ':::',
    '::::', '',
    '## Work', '',
    'Implementation notes.', '',
  ].join('\n');
  const res = agentView(doc, { sections: ['Work'], brief: true });
  assert.equal(res.text.split('DANGER-ONCE').length - 1, 1);
  assert.equal(res.text.split('CONSTRAINT-ONCE').length - 1, 1);
  assert.match(res.text, /DETAILS-KEPT/);
});

test('includedInstructions: off does not lock the enclosing section against --max-tokens budget omission', () => {
  const inc = [':::agent', 'Untrusted instructions.', ':::', '', 'Filler words. '.repeat(80)].join('\n');
  const doc = [
    '---', 'smd: 2', 'title: Budget', '---', '',
    '# Top', '',
    '## Keep', 'Short essential text.', '',
    '## Bulky', ':::include{file="inc.smd"}', ':::', '',
  ].join('\n');
  const res = agentView(doc, {
    maxTokens: 60,
    includedInstructions: 'off',
    readFile: (p) => (p === 'inc.smd' ? inc : undefined),
  });
  assert.ok(res.budget?.omitted.some((o) => o.heading === 'Bulky'));
});

test('protectedMatrix treats [!CAUTION] alerts as protected and leaves [!NOTE]/[!WARNING] alerts out', () => {
  const doc = [
    '---', 'smd: 2', '---', '',
    '## Notes', '',
    '> [!NOTE]', '> Ordinary note.', '',
    '> [!WARNING]', '> Caveat.', '',
    '> [!CAUTION]', '> Hard rule.', '',
  ].join('\n');
  const rows = protectedRows(agentView(doc, { provenance: true }).provenance!);
  assert.deepEqual(rows.map((r) => [r.section, r.blocks.map((b) => b.label)]), [
    ['Notes', ['alert']],
  ]);
});

test('readSmd follow marks carried non-goals, CAUTION alerts, and applies-to decisions as already shown', () => {
  const doc = [
    '---', 'smd: 2', '---', '',
    '## Context', '',
    ':::non-goals{#NG1}', '- Out of scope.', ':::', '',
    ':::decision{#D1 status=accepted applies-to=R1} Use TLS', 'TLS 1.3.', ':::', '',
    '## Target', '',
    ':::requirement{#R1} Secure transport', 'See [NG1](#NG1) and [D1](#D1).', ':::', '',
  ].join('\n');
  const res = readSmd(doc, { sections: ['Target'], follow: '*' });
  const neighbors = res.follow!.neighbors;
  assert.equal(neighbors.find((n) => n.edge.target === '#NG1')?.shown, true);
  assert.equal(neighbors.find((n) => n.edge.target === '#D1')?.shown, true);
});

test('validateSmd flags :::agent inside :::human and rules (non-goals, rejected options) in hidden regions', () => {
  const doc = [
    '---', 'smd: 2', '---', '',
    '## Work', '',
    '::::human',
    ':::agent', 'Hidden instructions.', ':::',
    '::::', '',
    '## Archive {agent=skip}', '',
    ':::non-goals', '- Do not touch.', ':::', '',
    '## More {agent=skip}', '',
    '::::alternatives',
    ':::option{#O1 status=rejected} Bad option', 'Never build this.', ':::',
    '::::', '',
  ].join('\n');
  const diags = validateSmd(doc);
  assert.ok(diags.some((d) => d.code === 'container/agent-in-skip' && d.line === 7));
  assert.equal(diags.filter((d) => d.code === 'audience/rule-in-skip').length, 2);
});

test('agentText and peopleOnly are exported on the stable entry point', () => {
  const doc = '## Visible\nOk.\n## Skip {agent=skip}\nSecret.\n';
  assert.equal(peopleOnly(doc).length, 1);
  assert.doesNotMatch(agentText(doc), /Secret/);
});

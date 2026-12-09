import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agentView, outline, sectionCosts } from '../src/core/agentView';
import { readDocument } from '../src/readView';
import { DIGESTS, digest, viewCases } from './bench/viewCases';

// The digests were written by the view code before the budget path and include loading were made faster
// (docs/reports/performance.md), and rewritten for the research contract fixes (docs/rfcs/research-contract.smd, GAP-1 to GAP-5
// and GAP-7), for the C04 decision that section views show the dangers of other sections, and for G1 (a `:metric`
// keeps its trend and tone, `--max-tokens` never omits a section with a danger, and a view over its budget ends with
// an overflow line; each of the 131 changed cases was checked against the code before, one change at a time). Rewritten again for the read-contract follow-ups of 2026-11-12: 48 cases changed, all section views, constraint passes, budgeted sections or manifests, because carried agent blocks and dangers now name their line and every omission names its command, and again when manifests gained the effective date, the settings and output digests and block accounting, which also brought back the completed-task count of a brief section read that ends with completed tasks. Rewritten for 4.1.0, where `smd read` returns the compact outline: only the 16 read cases that return an outline changed. Rewritten for strict audience filtering: only the 16 provenance cases changed, because a section marked {agent=skip} records `noRetrieve` instead of an `smd agent --section` command that would exclude it again. Rewritten for 6.0.0, where the outline no longer lists sections marked {agent=skip}: only the 16 outline and read cases changed, each by dropping the rows of skipped sections. Rewritten for 6.0.0, where no agent command shows a :::human block: only the 14 provenance cases of documents with one changed, each by its omission's reason and a `noRetrieve` in place of the `--include-human` command. Any change to a view's text, budget, provenance or outline shows up here.
// Rewritten for 8.0.0: sectionViews/sectionCosts exclude {agent=skip} subsections, budget.ts honors registry-driven budgetTier: 'key' containers (e.g. :::api, :::risk), and protectedMatrix classifies only [!CAUTION] alerts as dangers. Any change to a view's text, budget, provenance or outline shows up here.
test('views are byte-identical to the views before the performance changes', () => {
  const expected = JSON.parse(readFileSync(DIGESTS, 'utf8')) as Record<string, string>;
  const { cases, cleanup } = viewCases();
  try {
    assert.deepEqual(cases.map((c) => c.name).sort(), Object.keys(expected).sort());
    const changed = cases.filter((c) => digest(c.run({ agentView, outline, sectionCosts, readDocument })) !== expected[c.name]).map((c) => c.name);
    assert.deepEqual(changed, []);
  } finally {
    cleanup();
  }
});

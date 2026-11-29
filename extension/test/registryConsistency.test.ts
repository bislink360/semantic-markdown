import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTAINERS, INLINE_DIRECTIVES, RULE_CODES, type RuleCode } from '../src/core';
import { smdToConfluence, smdToNotion } from '../src/core/experimental';

test('r-10 / CE4: every container in CONTAINERS declares category and budgetTier metadata', () => {
  const validCategories = new Set(['callout', 'layout', 'audience', 'project', 'semantic', 'review', 'developer']);
  const validTiers = new Set(['mandatory', 'key', 'normal', 'condense', 'skip']);
  for (const [name, spec] of Object.entries(CONTAINERS)) {
    assert.ok(spec.category && validCategories.has(spec.category), `CONTAINERS.${name} must declare a valid category`);
    assert.ok(spec.budgetTier && validTiers.has(spec.budgetTier), `CONTAINERS.${name} must declare a valid budgetTier`);
  }
  assert.equal(CONTAINERS.agent.budgetTier, 'mandatory');
  assert.equal(CONTAINERS.human.budgetTier, 'skip');
  assert.equal(CONTAINERS.danger.carriedIntoSections, true);
  assert.equal(CONTAINERS.constraint.carriedIntoSections, true);
  assert.equal(CONTAINERS.details.budgetTier, 'condense');
});

test('r-10: every inline directive in INLINE_DIRECTIVES declares description', () => {
  for (const [name, spec] of Object.entries(INLINE_DIRECTIVES)) {
    assert.ok(spec.description.length > 0, `INLINE_DIRECTIVES.${name} must declare a description`);
  }
});

test('t-33: RuleCode union covers all keys of RULE_CODES', () => {
  const sample: RuleCode = 'frontmatter/version';
  assert.ok(RULE_CODES[sample].length > 0);
  assert.ok(Object.keys(RULE_CODES).length > 50);
});

test('CE4: Confluence and Notion visitors handle every Block kind without throwing', () => {
  const doc = [
    '---', 'smd: 2', 'title: All blocks', '---',
    '# Heading {#h1}', '',
    'Paragraph with footnote[^1] and [link](#h1).', '',
    '- [ ] Task', '- Item', '',
    '```ts', 'const x = 1;', '```', '',
    '$$', 'a + b', '$$', '',
    '> Quote', '',
    ':::note Title', 'Body', ':::', '',
    ':::details More', 'Hidden', ':::', '',
    ':::decision{status=accepted} Use it', 'Reason', ':::', '',
    '---', '',
    '| a | b |', '|---|---|', '| 1 | 2 |', '',
    '[^1]: Footnote body.',
  ].join('\n');
  const xml = smdToConfluence(doc);
  assert.ok(xml.includes('<h1>') && xml.includes('<hr />') && xml.includes('<ac:task-list>'));
  const blocks = smdToNotion(doc);
  assert.ok(blocks.length >= 10);
});

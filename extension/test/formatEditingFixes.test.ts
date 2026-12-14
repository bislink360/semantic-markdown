import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFixes, fillTemplate, formatSmd, markdownToSmd, validateSmd,
} from '../src/core';
import { madrToSmd, specKitTasksToSmd } from '../src/core/experimental';
import { isFrontMatterRefusal, setFrontMatterValue } from '../src/core/frontMatterEdit';
import { editInline, scanInline } from '../src/core/inlineEdit';
import { blockquoteToCallout, wrapLines } from '../src/core/refactors';
import { applyLineEdits, applyTextEdit, minimalEdit } from '../src/core/sourceEdit';
import { parseTable } from '../src/core/tableEdit';
import { stripTrailingHashes } from '../src/core/util';
import { formatDocumentEdit } from '../src/editor/formatting';

test('formatSmd is idempotent on unclosed code fences, display math, and raw HTML blocks', () => {
  const cases = [
    '```ts\nconst x = 1;\n',
    '$$\nx = 1\n',
    '<pre>\nraw html\n',
    '<!--\nunclosed comment\n',
  ];
  for (const input of cases) {
    const once = formatSmd(input);
    const twice = formatSmd(once);
    assert.equal(twice, once, `idempotent for: ${JSON.stringify(input)}`);
  }
});

test('formatSmd handles autolinks, inline HTML, $5…$10 currency, escaped ] in directives, and emoji/ZWJ table widths', () => {
  // Autolinks and inline HTML do not swallow subsequent containers or skip inline formatting
  const autolinkDoc = '<https://example.com>\n::: note   Hello  \nBody.\n:::\n';
  assert.equal(formatSmd(autolinkDoc), '<https://example.com>\n\n:::note Hello\nBody.\n:::\n');

  const inlineHtmlDoc = '<em>Note:</em> see [span]{ weight=bold  color=red }.\n';
  assert.equal(formatSmd(inlineHtmlDoc), '<em>Note:</em> see [span]{color=red weight=bold}.\n');

  // Currency $5 ... $10 does not mask spans between them, and :badge[a \] b]{...} keeps directive attr order
  const currencyLine = 'Costs $5 for [item]{ weight=bold  color=red } and $10 total :metric[1\\]2]{ trend=up  label="A" }\n';
  assert.equal(
    formatSmd(currencyLine),
    'Costs $5 for [item]{color=red weight=bold} and $10 total :metric[1\\]2]{label="A" trend=up}\n',
  );

  // Table splitting runs per-cell before formatInline, and skin-tone / ZWJ emoji take 2 columns
  const table = [
    '| Who | Status |',
    '| - | - |',
    '| 👍🏽 | [ok]{ weight=bold  color=green } |',
    '| 👩‍💻 | done |',
  ].join('\n');
  const formattedTable = formatSmd(table);
  assert.equal(formatSmd(formattedTable), formattedTable);
  const rows = formattedTable.trim().split('\n');
  assert.equal(rows[2]!.startsWith('| 👍🏽  |'), true, '👍🏽 counts as 2 visual columns (1 padding space under Who)');
  assert.equal(rows[3]!.startsWith('| 👩‍💻  |'), true, '👩‍💻 counts as 2 visual columns (1 padding space under Who)');
});

test('stripTrailingHashes preserves C# and F#, minimalEdit preserves surrogates/CRLF, and applyLineEdits orders insertion + replacement', () => {
  assert.equal(stripTrailingHashes('Learn C#'), 'Learn C#');
  assert.equal(stripTrailingHashes('Learn F#   '), 'Learn F#');
  assert.equal(stripTrailingHashes('Title ##'), 'Title');
  assert.equal(stripTrailingHashes('###'), '');

  // Surrogate pair in newText when oldText had a lone low surrogate
  const oldSurr = 'x\udc00';
  const newSurr = 'x😀';
  const edit = minimalEdit(oldSurr, newSurr)!;
  assert.equal(applyTextEdit(oldSurr, edit), newSurr);
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(edit.insert), false);

  // CRLF pair in newText when oldText had lone LF
  const crlfEdit = minimalEdit('a\nb', 'a\r\nb')!;
  assert.equal(applyTextEdit('a\nb', crlfEdit), 'a\r\nb');

  // applyLineEdits applies insertion {start:1, end:1} and replacement {start:1, end:2} deterministically regardless of input order
  const r1 = applyLineEdits(['a', 'b', 'c'], [
    { start: 1, end: 1, lines: ['INS'] },
    { start: 1, end: 2, lines: ['REP'] },
  ]);
  const r2 = applyLineEdits(['a', 'b', 'c'], [
    { start: 1, end: 2, lines: ['REP'] },
    { start: 1, end: 1, lines: ['INS'] },
  ]);
  assert.deepEqual(r1, ['a', 'INS', 'REP', 'c']);
  assert.deepEqual(r2, ['a', 'INS', 'REP', 'c']);
});

test('refactors guard prototype keys and enclosing code/math, inlineEdit places duplicate/escaped table cells, and tableEdit checks backslash parity', () => {
  // Prototype key guard on > **Constructor:**
  assert.equal(blockquoteToCallout('> **Constructor:** text', 0), undefined);
  assert.equal(blockquoteToCallout('> [!CONSTRUCTOR]\n> text', 0), undefined);

  // Enclosing code fence blocks wrapLines and blockquoteToCallout
  const fenced = ['```md', '> [!NOTE]', '> Inside code', '```'].join('\n');
  assert.equal(blockquoteToCallout(fenced, 1), undefined);
  assert.equal(wrapLines(fenced, 1, 2, 'note'), undefined);

  // wrapLines picks minimum indent across non-blank selected lines and ignores ::: inside code fences
  const mixedIndent = ['  indented first', 'plain second', '```', '::::::fake', '```'].join('\n');
  const wrapped = wrapLines(mixedIndent, 0, 4, 'card')!;
  assert.equal(wrapped.lines[0], ':::card');

  // inlineEdit places identical table cells on their own columns and refuses unbalanced brackets
  const dupTable = ['| A | B |', '|---|---|', '| :badge[OK] | :badge[OK]'];
  const items = scanInline(dupTable);
  assert.equal(items.length, 2);
  assert.notEqual(items[0]!.at?.start, items[1]!.at?.start);
  assert.equal(editInline(dupTable[2]!, items[0]!, { content: 'FIRST' }), '| :badge[FIRST] | :badge[OK]');
  assert.equal(editInline(':badge[OK]', scanInline([':badge[OK]'])[0]!, { content: 'bad ] bracket' }), null);

  // format.ts splitRow agrees with tableEdit and markdown-it on \\| (pipe after any backslash is escaped)
  const parsed = parseTable(['| A |', '|---|', '| path\\\\|next |'])!;
  assert.equal(parsed.rows[1]!.cells.length, 1);
  assert.equal(formatSmd(['| A |', '|---|', '| path\\\\|next |'].join('\n')), '| A           |\n| ----------- |\n| path\\\\|next |\n');
});

test('fixes ignore prose after }, frontMatterEdit keeps trailing comments, formatting normalizes mixed EOLs, and importers handle code fences & $ patterns', () => {
  // Quick fix works even when attribute name repeats in container title after `}`
  const typoInTitle = '---\nsmd: 2\n---\n:::decision{status=proposd} Why status=proposd fails\nBody.\n:::\n';
  assert.match(applyFixes(typoInTitle, validateSmd(typoInTitle)).text, /:::decision\{status=proposed\} Why status=proposd fails/);

  // frontMatterEdit preserves trailing comment when rewriting flow list to string
  const fmLines = ['---', 'smd: 2', 'team: [core, platform] # core team', '---'];
  const fmEdits = setFrontMatterValue(fmLines, 'team', 'core');
  assert.equal(!isFrontMatterRefusal(fmEdits) && applyLineEdits(fmLines, fmEdits).join('\n').includes('# core team'), true);

  // formatDocumentEdit emits an edit when mixed CRLF/LF line endings are the only formatting difference
  const mixedEol = '# Title\r\n\nParagraph.\r\n';
  const fmtEdit = formatDocumentEdit(mixedEol);
  assert.ok(fmtEdit, 'mixed EOL document gets a normalizing edit');
  assert.equal(fmtEdit.newText, '# Title\r\n\r\nParagraph.\r\n');

  // markdownToSmd ignores `# comment` and `> [!NOTE]` inside code fences, and fillTemplate preserves `$$` / `$&`
  const rawMd = '```python\n# not the title\n> [!NOTE]\n```\n\n# Real C# Title\n\nMath $a :foo[1] b$ and :foo[2].\n';
  const converted = markdownToSmd(rawMd, 'Fallback');
  assert.match(converted, /title: "Real C# Title"/);
  assert.match(converted, /> \[!NOTE\]/);
  assert.match(converted, /Math \$a :foo\[1\] b\$ and \\:foo\[2\]\./);
  assert.equal(fillTemplate('title: "{{title}}"', 'Save $$ & $& now', '2026-12-09'), 'title: "Save $$ & $& now"');

  // madrToSmd ignores object placeholders in deciders, and specKitTasksToSmd resolves lowercase (depends on t001)
  const madr = madrToSmd('---\ndeciders:\n  - { template: true }\nstatus: accepted\n---\n# Use Postgres\n', 'ADR');
  assert.doesNotMatch(madr.text, /\[object Object\]/);
  const specKit = specKitTasksToSmd('# Tasks\n\n- [ ] T001 Setup\n- [ ] T002 Build (depends on t001)\n', 'Tasks');
  assert.match(specKit.text, /:depends\[T001\] \{#T002\}/);
});

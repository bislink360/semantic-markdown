import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ID_ATTRIBUTES, parseSmd, renderSmd, validateSmd, type Diagnostic } from '../src/core';
import { parseContainerInfo } from '../src/core/containers';
import { idOwners } from '../src/core/parse';
import { querySmd } from '../src/core/query';
import { Sandbox, smdTools } from '../src/mcp';
import {
  block, checkDottedId, checkDuplicate, checkNoUnwrittenValue, checkQueryDefault, checkRejected, checkUnreferencedId, checkWrittenDefault, doc,
  errors, ID_CODES, idOf, kinds, REJECTED, showsId, view,
} from './viewFidelityChecks';

/**
 * The view fidelity rules, stated over the block registry (CONTAINERS): each test runs one check of
 * viewFidelityChecks.ts on every declared kind, so a kind added to the registry is covered with no new test. Fixed
 * examples sit beside them.
 */

// R1 (AC1), R3 (AC7): an id with a dot is given, shown and resolved as written, on every kind.

test('R1 AC1 R3 AC7: an id with a dot is given, shown and resolved as written, on every registered kind', () => {
  for (const kind of kinds()) checkDottedId(kind);
});

test('R1 AC1: an id with a dot is read as written on a heading and a task, and references to them resolve', () => {
  const text = doc('## Section {#s.1}', '', '- [ ] Task one {#t.1}', '- [ ] Task two :depends[t.1]', '', 'See [the section](#s.1).');
  const owners = idOwners(text);
  assert.ok(owners.has('s.1') && owners.has('t.1'));
  assert.deepEqual(validateSmd(text).filter((d) => ID_CODES.includes(d.code)), []);
  assert.doesNotMatch(view(text), /Not satisfied|incomplete/);
});

test('R1 AC1: an id with a dot in another document resolves', () => {
  const other = doc(...block('requirement', { id: 'R-2.1-1' }));
  const text = doc(...block('acceptance', { id: 'AC.1', attrs: 'verifies=other.smd#R-2.1-1', body: 'Given x\nWhen y\nThen z' }));
  const diagnostics = validateSmd(text, { fileExists: () => true, readFile: () => other });
  assert.deepEqual(diagnostics.filter((d) => ID_CODES.includes(d.code)), []);
});

// R1 (AC2): an id the grammar rejects is an error that names the character, the construct and the rule.

test('R1 AC2: an id with a character the grammar rejects is an error naming it, on every registered kind', () => {
  for (const kind of kinds()) checkRejected(kind);
});

test('R1 AC2: an id the grammar rejects on a heading and on a task is an error naming the character and the construct', () => {
  for (const [id, char] of REJECTED) {
    const heading = errors(doc(`## Heading {#${id}}`), ['id/grammar']);
    assert.equal(heading.length, 1, `heading {#${id}}`);
    assert.ok(heading[0].message.includes(`"${char}"`) && heading[0].message.includes('heading'), heading[0].message);
    const task = errors(doc(`- [ ] Task {#${id}}`), ['id/grammar']);
    assert.equal(task.length, 1, `task {#${id}}`);
    assert.ok(task[0].message.includes(`"${char}"`) && task[0].message.includes('task'), task[0].message);
  }
});

// R1 (AC3): `{#id .class}` with a space is still an id and a class.

test('R1 AC3: {#id .class} with a space reads as an id and a class on a container, a heading and in the preview', () => {
  const info = parseContainerInfo('note{#a.b .wide}', 2);
  assert.equal(info?.attrs.id, 'a.b');
  assert.deepEqual(info?.attrs.classes, ['wide']);
  const text = doc('## Heading {#h.1 .wide}', '', ':::note{#a.b .wide}', 'x', ':::');
  const html = renderSmd(text).html;
  assert.match(html, /id="h\.1"/);
  assert.match(html, /id="a\.b"[^>]*class="[^"]*smd-u-wide/);
  assert.ok(parseSmd(text).ids.has('h.1'));
});

// R2 (AC4, AC5, AC6): a view prints no value the author did not write; a written value is printed; queries keep defaults.

test('R2 AC4: a block written with no optional attribute shows no attribute it does not have, on every registered kind', () => {
  for (const kind of kinds()) checkNoUnwrittenValue(kind);
});

test('R2 AC5: a value the author wrote is shown even when it equals the default, on every registered kind', () => {
  for (const kind of kinds()) checkWrittenDefault(kind);
});

test('R2 AC6: a query that relies on a default gives the same result, on every registered kind', () => {
  for (const kind of kinds()) checkQueryDefault(kind);
});

test('R2 AC6: the defaults queries relied on before still apply', () => {
  const text = doc(':::decision{#D1}', 'd', ':::', '', ':::risk{#K1}', 'r', ':::', '', ':::requirement{#R1}', 'q', ':::');
  assert.equal(querySmd(text, 'decision[status=proposed]').length, 1);
  assert.equal(querySmd(text, 'risk[impact=medium]').length, 1);
  assert.equal(querySmd(text, 'requirement[status=proposed]').length, 1);
});

// R3: one rule decides id display for every kind (Q4 fallback: kinds that showed an id keep it, a referenced id shows).

test('R3: an id nothing refers to is shown exactly on the kinds the registry marks, on every registered kind', () => {
  for (const kind of kinds()) checkUnreferencedId(kind);
});

test('R3 AC7: a decision, a risk and a note named by a reference in the view each show their id', () => {
  const text = doc(':::decision{#D-1.2}', 'd', ':::', '', ':::risk{#K.1}', 'r', ':::', '', ':::note{#N.1}', 'n', ':::', '', '- [ ] x :depends[D-1.2, K.1, N.1]');
  const shown = view(text);
  for (const id of ['D-1.2', 'K.1', 'N.1']) assert.ok(showsId(shown, id), `${id}\n${shown}`);
});

test('R3: a heading id named by a reference in the view is shown on the heading', () => {
  const shown = view(doc('## Section {#s.1}', '', 'x', '', '- [ ] Back :depends[s.1]'));
  assert.match(shown, /^## Section \{#s\.1\}/m);
  assert.match(view(doc('## Section {#s.1}', '', 'x')), /^## Section {2}\[L6\]/m);
});

// R7 (AC13): a state that makes the view differ from the source is an error that says what the agent will see.

test('R7 AC13: an id given twice is an error naming the id and what the agent sees, on every registered kind', () => {
  for (const kind of kinds()) checkDuplicate(kind);
});

test('R7 AC13: an id given twice across constructs (heading, task, block) is an error', () => {
  for (const second of ['## Again {#x.1}', '- [ ] Task {#x.1}', ':::note{#x.1}\nn\n:::']) {
    const found = errors(doc('## First {#x.1}', '', second), ['id/duplicate']);
    assert.equal(found.length, 1, second);
    assert.match(found[0].message, /agent/i);
  }
});

const isViewError = (d: Diagnostic, id: string) => d.severity === 'error' && d.message.includes(id) && /agent/i.test(d.message);

test('R7 AC13: a reference that names nothing is an error naming the id and what the agent sees, on every id attribute and kind', () => {
  for (const [key, owners] of Object.entries(ID_ATTRIBUTES)) {
    for (const kind of owners) {
      const diagnostics = validateSmd(doc(...block(kind, { id: idOf(kind), attrs: `${key}=nope.1` })));
      assert.ok(diagnostics.some((d) => isViewError(d, 'nope.1')), `${key} on ${kind}: ${JSON.stringify(diagnostics)}`);
    }
  }
});

test('R7 AC13: a :ref, a task :depends and a link that name nothing are errors naming the id and what the agent sees', () => {
  for (const line of ['See :ref[nope.1].', '- [ ] x :depends[nope.1]', 'See [there](#nope.1).']) {
    const diagnostics = validateSmd(doc('## H', '', line));
    assert.ok(diagnostics.some((d) => isViewError(d, 'nope.1')), `${line}: ${JSON.stringify(diagnostics)}`);
  }
});

// R11 (AC18): a kind added to the registry with no other change is covered by the tests of R1, R2, R3 and R7.

test('R11 AC18: a kind added to the registry runs the R1, R2, R3 and R7 tests with no other change', () => {
  // The registry is frozen once it loads, so the kind is declared in a process of its own (registryProbe.ts).
  const extension = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const run = spawnSync(process.execPath, ['--import', 'tsx', join('test', 'registryProbe.ts')], { cwd: extension, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}
${run.stderr}`);
  assert.match(run.stdout, /probe-kind: 7 checks passed/);
});

// C4: every surface gives the same ids and attributes.

test('C4: the CLI view, the MCP read tool, smd query and the preview agree on ids and attributes', async () => {
  const text = doc('## Section {#s.1}', '', ':::requirement{#R-2.1-1}', 'One.', ':::', '', '- [ ] x :depends[R-2.1-1]');
  const root = mkdtempSync(join(tmpdir(), 'smd-fidelity-'));
  try {
    writeFileSync(join(root, 'a.smd'), text);
    const tools = new Map(smdTools(new Sandbox(root)).map((t) => [t.name, t]));
    const read = String(await tools.get('read')!.run({ file: 'a.smd' }));
    assert.match(read, /<requirement id="R-2\.1-1">/);
    assert.match(view(text), /<requirement id="R-2\.1-1">/);
    const [match] = querySmd(text, 'requirement');
    assert.equal(match.attrs.id, 'R-2.1-1');
    assert.match(match.text, /<requirement id="R-2\.1-1">/);
    assert.match(renderSmd(text).html, /id="R-2\.1-1"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('C4: both editor grammars read an id with a dot as one id', () => {
  for (const file of ['../syntaxes/smd-directives.injection.json', '../../integrations/jetbrains/bundle/syntaxes/smd.tmLanguage.json']) {
    const grammar = readFileSync(new URL(file, import.meta.url), 'utf8');
    const rule = /"match": "(#[^"]+)",\s*"name": "entity\.other\.attribute-name\.id\.smd"/.exec(grammar);
    assert.ok(rule, `${file} has an id rule`);
    const pattern = new RegExp(`^${JSON.parse(`"${rule[1]}"`)}`);
    assert.equal(pattern.exec('#R-2.1-1 .wide')?.[0], '#R-2.1-1', file);
  }
});

// The reproduction file of the work queue, as a fixed example.

test('the reproduction file reads its ids as written, shows no default and validates clean', () => {
  const text = [
    '---', 'smd: 2', 'title: "t"', '---', '', '## A {#s.1}', '', ':::requirement{#R-2.1-1}', 'One.', ':::', '',
    ':::requirement{#R-2.1-2}', 'Two :depends[R-2.1-1].', ':::', '', ':::constraint{#C-1 scope=document}', 'It is recommended that x.', ':::', '',
    ':::decision{#D-1.2}', 'd', ':::', '', '- [ ] Task one {#T.1}', '- [ ] Task two :depends[T.1]', '',
  ].join('\n');
  assert.deepEqual(validateSmd(text).filter((d) => d.severity !== 'info'), []);
  const shown = view(text);
  assert.match(shown, /<requirement id="R-2\.1-1">\nOne\./);
  assert.match(shown, /<requirement id="R-2\.1-2">\nTwo \(depends on R-2\.1-1\)\./);
  assert.match(shown, /<constraint id="C-1" scope="document">\nIt is recommended/);
  assert.match(shown, /<decision>\nd/);
  assert.doesNotMatch(shown, /status="proposed"|level="must"|Not satisfied|incomplete/);
});

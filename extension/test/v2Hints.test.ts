import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { applyFixes, renderSmd, specVersion, validateSmd, type Diagnostic, type ValidateOptions } from '../src/core';

/**
 * Validation rules carried forward from the v2 hints: attrs/duplicate and container/title-conflict are errors,
 * priority on :::agent is an attrs/unknown warning, container/colons reports mismatched colon counts, and
 * frontmatter/version warns on smd: 1, newer versions, and non-integer values while staying silent when missing.
 */

const doc = (body: string, smd = 'smd: 2') => `---\n${smd}\n---\n\n${body}\n`;
const only = (code: string, text: string, options: ValidateOptions = {}) => validateSmd(text, options).filter((d) => d.code === code);
const found = (diagnostics: Diagnostic[]) => diagnostics.map((d) => `${d.line}:${d.code}:${d.severity}`);
const fixed = (code: string, text: string, options: ValidateOptions = {}) => applyFixes(text, only(code, text, options)).text;

test('container/colons: a closer whose colon count does not match any open container is a warning, fixed to the innermost', () => {
  const text = doc('::::note\nBody\n:::');
  const warnings = only('container/colons', text);
  assert.deepEqual(found(warnings), ['6:container/colons:warning']);
  const after = fixed('container/colons', text);
  assert.equal(after, doc('::::note\nBody\n::::'));
  assert.deepEqual(only('container/colons', after), []);
});

test('container/colons: matching closers, stray closers and fences in code are not reported', () => {
  assert.deepEqual(only('container/colons', doc('::::tabs\n:::tab A\nOne\n:::\n::::')), []);
  assert.deepEqual(only('container/colons', doc(':::note\nx\n:::\n::::')), [], 'a stray closer is container/stray-close');
  assert.deepEqual(only('container/colons', doc('::::note\n```\n:::\n```\n::::')), []);
  const indented = doc('- item\n\n  ::::note\n  x\n  :::');
  assert.deepEqual(only('container/colons', indented).map((d) => [d.column, d.endColumn]), [[2, 5]]);
  assert.match(fixed('container/colons', indented), /\n {2}::::\n$/);
});

test('attrs/duplicate: a key, an id or a class given twice, in every kind of attribute list', () => {
  const text = doc([
    ':::note{color=red color=blue} Title', 'x', ':::', '',
    '## Heading {#a #b .c}', '',
    'A [span]{color=red bg=yellow color=blue} and :badge[B]{color=red color=green} and [c]{.x .y .x}.',
  ].join('\n'));
  const hints = only('attrs/duplicate', text);
  assert.deepEqual(found(hints), ['4:attrs/duplicate:error', '8:attrs/duplicate:error', '10:attrs/duplicate:error', '10:attrs/duplicate:error', '10:attrs/duplicate:error']);
  assert.equal(hints[0].message, '"color" is given more than once in this attribute list. The last one is used, but an attribute may be given only once. Remove the earlier ones.');
  assert.match(hints[1].message, /^"#id" is given more than once/);
  const after = fixed('attrs/duplicate', text);
  assert.equal(after, doc([
    ':::note{color=blue} Title', 'x', ':::', '',
    '## Heading {#b .c}', '',
    'A [span]{color=blue bg=yellow} and :badge[B]{color=green} and [c]{.x .y}.',
  ].join('\n')));
  assert.equal(renderSmd(after).html, renderSmd(text).html.replace('smd-u-x smd-u-y smd-u-x', 'smd-u-x smd-u-y'));
});

test('attrs/duplicate: distinct items, code and malformed lists are not reported', () => {
  assert.deepEqual(only('attrs/duplicate', doc('[a]{color=red bg=red .x .y #id} :badge[b]{color=red}\n\n## H {#id .x}')), []);
  assert.deepEqual(only('attrs/duplicate', doc('`[a]{color=red color=blue}`\n\n```\n[a]{color=red color=blue}\n```')), []);
  assert.deepEqual(only('attrs/duplicate', doc('[a]{color=red color=}')), []);
  const escaped = doc(':::note{title="Say \\"hi\\" twice" title="Final"}\nx\n:::');
  assert.deepEqual(found(only('attrs/duplicate', escaped)), ['4:attrs/duplicate:error']);
  assert.equal(fixed('attrs/duplicate', escaped), doc(':::note{title="Final"}\nx\n:::'));
  const both = only('attrs/duplicate', doc('[a]{color=red .x color=blue .x}'));
  assert.equal(both.length, 1);
  assert.match(both[0].message, /^"color", "\.x" are given more than once/);
});

test('container/title-conflict: title= and title text, with a fix that drops the text', () => {
  const text = doc(':::note{title="Attribute title"} Text title\nBody\n:::');
  const hints = only('container/title-conflict', text);
  assert.deepEqual(found(hints), ['4:container/title-conflict:error']);
  assert.equal(hints[0].message, 'This title text is not shown: title="Attribute title" in the attributes wins. A container is titled either by title="…" or by text after its attributes, not both. Remove the text, or move it into title="…".');
  assert.deepEqual([hints[0].column, hints[0].endColumn], [33, 43]);
  const after = fixed('container/title-conflict', text);
  assert.equal(after, doc(':::note{title="Attribute title"}\nBody\n:::'));
  assert.equal(renderSmd(after).html, renderSmd(text).html);
});

test('container/title-conflict: a fix for an unknown attribute never makes one (fuzz seed 20260928, case 2150)', () => {
  const text = doc(':::warning{ible} Heads up\nx\n:::');
  const [unknown] = only('attrs/unknown', text);
  assert.equal(unknown.fix, undefined);
  assert.equal(only('attrs/unknown', doc(':::warning{ible}\nx\n:::'))[0].fix?.replacement, 'title', 'without title text, title is still offered');
});

test('container/title-conflict: one title, comments and unknown containers are not reported', () => {
  for (const line of [':::note{title="A"}', ':::note Text', ':::note{.x} Text', ':::note{title="A"} <!-- a comment -->', ':::notte{title="A"} Text']) {
    assert.deepEqual(only('container/title-conflict', doc(`${line}\nx\n:::`)), [], line);
  }
  const [hint] = only('container/title-conflict', doc(':::note{title="A"} B <!-- c -->\nx\n:::'));
  assert.equal(hint.fix, undefined);
});

test('priority on :::agent, removed in 2.0: an attrs/unknown warning on the attribute, with a fix that removes it', () => {
  const text = doc(':::agent{priority=high} Read this\nx\n:::\n\n:::agent{title="T" priority=1}\ny\n:::');
  const hints = only('attrs/unknown', text);
  assert.deepEqual(found(hints), ['4:attrs/unknown:warning', '8:attrs/unknown:warning']);
  assert.equal(hints[0].message, 'Unknown attribute "priority" on ":::agent". It was removed in Semantic Markdown 2.0, since no tool read it. Remove it.');
  assert.deepEqual([hints[1].column, hints[1].endColumn], [19, 27]);
  const after = fixed('attrs/unknown', text);
  assert.equal(after, doc(':::agent Read this\nx\n:::\n\n:::agent{title="T"}\ny\n:::'));
  assert.equal(renderSmd(after).html, renderSmd(text).html);
  assert.deepEqual(validateSmd(after).filter((d) => d.severity !== 'info'), []);
  const [other] = only('attrs/unknown', doc(':::note{priority=high}\nx\n:::'));
  assert.equal(other.message, 'Unknown attribute "priority" on ":::note".');
  assert.equal(found(validateSmd(':::agent{priority=high}\nx\n:::\n', {}))[0], '0:attrs/unknown:warning', 'without front matter too');
});

test('an invalid figure kind is an attrs/value error (figure/kind until 2.0), in every document', () => {
  for (const text of [':::figure{kind=tabel}\nx\n:::\n', doc(':::figure{kind=tabel}\nx\n:::', 'smd: 1'), doc(':::figure{kind=tabel}\nx\n:::', 'smd: 2')]) {
    const [d] = validateSmd(text).filter((x) => x.code !== 'frontmatter/version');
    assert.deepEqual([d.code, d.severity], ['attrs/value', 'error'], text);
    assert.equal(d.message, 'Invalid kind "tabel" on ":::figure" — did you mean "table"? Use one of: figure, table, listing.');
  }
});

test('duplicates and title conflicts are errors in every document: no front matter, smd: 1 and smd: 2', () => {
  const body = '[a]{color=red color=blue}\n\n:::note{title="A"} B\nx\n:::';
  for (const text of [`${body}\n`, doc(body, 'smd: 1'), doc(body, 'smd: 2')]) {
    const codes = validateSmd(text).filter((d) => d.code !== 'frontmatter/version').map((d) => `${d.code}:${d.severity}`);
    assert.deepEqual(codes, ['attrs/duplicate:error', 'container/title-conflict:error'], text);
  }
});

test('frontmatter/version: a value that is not a whole number is a warning, reads as version 2 and is fixed to smd: 2', () => {
  const cases: Array<[string, string]> = [
    ['smd: true', 'a boolean'], ['smd: [1]', 'a list'], ['smd: [2]', 'a list'], ['smd: 1.5', 'a decimal'],
    ['smd: 0', 'not a positive number'], ['smd: -2', 'not a positive number'], ['smd: "0"', 'not a positive number'],
    ['smd: "1.0"', 'a string that is not a whole number'], ['smd: " 2"', 'a string that is not a whole number'], ['smd: v2', 'a string that is not a whole number'],
    ['smd: 2.0 # v2', 'a decimal'],
  ];
  for (const [line, kind] of cases) {
    const text = doc('Body', line);
    const [d, ...rest] = only('frontmatter/version', text);
    assert.equal(rest.length, 0, line);
    assert.equal(d.severity, 'warning', line);
    assert.equal(d.line, 1);
    assert.ok(d.message.endsWith(` is ${kind}, but the spec version is a whole number: this tool reads the document with the version 2 rules. Write "smd: 2".`), `${line}: ${d.message}`);
    assert.equal(specVersion(text), 2, line);
    const after = fixed('frontmatter/version', text);
    assert.equal(after.split('\n')[1], line.endsWith('# v2') ? 'smd: 2 # v2' : 'smd: 2', line);
    assert.deepEqual(only('frontmatter/version', after), [], line);
  }
  const [block] = only('frontmatter/version', doc('Body', 'smd:\n  - 2'));
  assert.equal(block.severity, 'warning');
  assert.equal(block.fix, undefined);
  assert.equal(only('frontmatter/version', doc('Body', 'smd:'))[0].severity, 'warning');
});

test('frontmatter/version: smd: 2 passes; smd: 1 warns with fix to smd: 2; newer warns; missing is silent', () => {
  for (const line of ['smd: 2', 'smd: "2"', 'smd: 2 # spec v2']) {
    assert.deepEqual(only('frontmatter/version', doc('Body', line)), [], line);
  }
  for (const line of ['smd: 1', 'smd: "1"', "smd: '01'"]) {
    const [legacy] = only('frontmatter/version', doc('Body', line));
    assert.equal(legacy.severity, 'warning', line);
    assert.equal(legacy.fix?.replacement, '2', line);
    assert.equal(specVersion(doc('Body', line)), 2, line);
  }
  for (const line of ['smd: 3', 'smd: "3"', 'smd: 12']) {
    const [newer] = only('frontmatter/version', doc('Body', line));
    const n = line.replaceAll(/\D/g, '');
    assert.deepEqual([newer.severity, newer.message, newer.fix], ['warning',
      `Semantic Markdown version ${n} is newer than this tool knows, so it reads the document with the version 2 rules. Update Semantic Markdown, or write "smd: 2".`, undefined], line);
    assert.equal(specVersion(doc('Body', line)), 2, line);
  }
  assert.deepEqual(only('frontmatter/version', '---\ntitle: x\n---\n'), [], 'missing smd key is silent');
});

test('the v2 validation rules can be configured and suppressed like other rules', () => {
  const text = doc('::::note\n[a]{color=red color=blue}\n:::\n\n:::agent{priority=high}\nx\n:::');
  const codes = (options: ValidateOptions = {}, t = text) => found(validateSmd(t, options));
  assert.deepEqual(codes(), ['5:attrs/duplicate:error', '6:container/colons:warning', '8:attrs/unknown:warning']);
  assert.deepEqual(codes({ rules: { 'attrs/duplicate': 'warning', 'attrs/unknown': 'off' } }),
    ['5:attrs/duplicate:warning', '6:container/colons:warning']);
  assert.deepEqual(codes({ rules: { 'container/colons': 'error' } })[1], '6:container/colons:error');
  const suppressed = text.replace(':::agent{', '<!-- smd-disable-next-line attrs/unknown -->\n:::agent{');
  assert.deepEqual(codes({}, suppressed), ['5:attrs/duplicate:error', '6:container/colons:warning']);
});

const corpus = path.join(__dirname, 'compat', 'corpus');
const corpusOptions: ValidateOptions = { readFile: (p) => { try { return fs.readFileSync(path.join(corpus, p), 'utf8'); } catch { return undefined; } } };
const corpusDiagnostics = (name: string, unsuppressed = false) => {
  const text = fs.readFileSync(path.join(corpus, name), 'utf8');
  return validateSmd(unsuppressed ? text.replaceAll('smd-disable', 'smd-xisable').replaceAll('smd-enable', 'smd-xnable') : text, corpusOptions);
};

test('the corpus pins the 2.0 errors in v2-hints.smd and v2-validation.smd, silenced so that both pass validation', () => {
  for (const name of ['v2-hints.smd', 'v2-validation.smd']) {
    assert.deepEqual(corpusDiagnostics(name).filter((d) => d.severity === 'error'), [], name);
    const errors = corpusDiagnostics(name, true).filter((d) => d.severity === 'error' || (d.code === 'attrs/unknown' && /priority/.test(d.message)));
    const codes = [...new Set(errors.map((d) => `${d.code}:${d.severity}`))].sort();
    const expected = ['attrs/duplicate:error', 'attrs/unknown:warning', 'container/title-conflict:error'];
    assert.deepEqual(codes, name === 'v2-validation.smd' ? [...expected, 'attrs/value:error'].sort() : expected, name);
  }
});

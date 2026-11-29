// The TextMate injection grammar in extension/syntaxes (VS Code, and JetBrains through its generated bundle): its
// directive rule names exactly the inline directives of spec.ts, so a new directive can't be left unhighlighted, the way
// the Tree-sitter highlights are kept (treeSitter.test.ts). Semantic tags R8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INLINE_DIRECTIVES } from '../src/core/spec';

const injection = JSON.parse(readFileSync(join(__dirname, '..', 'syntaxes', 'smd-directives.injection.json'), 'utf8')) as {
  repository: Record<string, { match: string; captures: Record<string, { name?: string }> }>;
};
const rule = injection.repository.directive;
const directive = new RegExp(rule.match);

test('R8: the TextMate directive rule names exactly the inline directives of spec.ts, :ref, :depends and :since included', () => {
  const alternation = /\(:\)\(([^)]+)\)/.exec(rule.match);
  assert.ok(alternation, 'the rule opens with (:)(name|name|…)');
  const written = alternation[1].split('|');
  assert.deepEqual([...written].sort((a, b) => a.localeCompare(b)), Object.keys(INLINE_DIRECTIVES).sort((a, b) => a.localeCompare(b)));
  for (const name of ['ref', 'depends', 'since']) assert.ok(written.includes(name), name);
});

test('R8: :ref[R1], :depends[R1,R2] and :since[1.6] highlight as directives with their content, in prose and in a task', () => {
  const examples: Array<[string, string, string]> = [
    ['See :ref[R1] for the rule.', 'ref', 'R1'],
    ['- [ ] Write it :depends[R1,R2] {#T1}', 'depends', 'R1,R2'],
    ['Added in :since[1.6] of the spec.', 'since', '1.6'],
    [':depends[spec.smd#R1]', 'depends', 'spec.smd#R1'],
  ];
  for (const [line, name, content] of examples) {
    const m = directive.exec(line);
    assert.ok(m, line);
    // Capture 1 is the colon, 2 the name (support.function.directive), 4 the text inside the brackets.
    assert.deepEqual([m[1], m[2], m[4]], [':', name, content], line);
  }
  assert.equal(rule.captures['2'].name, 'support.function.directive.smd');
});

test('R8: a word that only starts with a directive name is not a directive', () => {
  // The names are short English words, so `:since` must not light up `:sincere` or `:ref` `:references`.
  for (const text of ['Plain text: refs and depends', 'a:ref[R1]', 'so :sincere[x] and :references and :depends-on and :refs[x]']) {
    assert.equal(directive.exec(text), null, text);
  }
  assert.deepEqual(directive.exec('and :since')?.slice(1, 3), [':', 'since']);
});

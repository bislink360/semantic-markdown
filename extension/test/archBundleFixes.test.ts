import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dueState as coreDueState, renderSmd } from '../src/core';
import { alertCallout } from '../src/core/alerts';
import { blockMerge } from '../src/core/blockMerge';
import { dueState as clockDueState } from '../src/core/clock';
import { EN, format, messagesFor, term } from '../src/core/i18n';
import { tagValue } from '../src/core/semanticTags';
import { cdata, xmlAttr, xmlText } from '../src/core/xml';
import { completionsAt } from '../src/lspAssist';

test('dueState is exported from L0 clock.ts and matches core re-export', () => {
  assert.equal(clockDueState, coreDueState);
  assert.equal(clockDueState('2026-09-30', '2026-10-01'), 'overdue');
  assert.equal(clockDueState('2026-10-05', '2026-10-01'), 'soon');
  assert.equal(clockDueState('2026-10-20', '2026-10-01'), 'later');
  assert.equal(clockDueState('not-a-date', '2026-10-01'), 'invalid');
});

test('xml.ts escapes XML text, attributes, and nested CDATA terminators', () => {
  assert.equal(xmlText('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  assert.equal(xmlAttr('x="1" & <y>'), 'x=&quot;1&quot; &amp; &lt;y&gt;');
  assert.equal(cdata('one ]]> two'), '<![CDATA[one ]]]]><![CDATA[> two]]>');
});

test('blockMerge detects declared spec version mismatches while treating omitted smd as LATEST_SPEC', () => {
  const base = '---\nsmd: 2\ntitle: Spec\n---\n\n## Alpha\n\nBase.\n\n## Beta\n\nBase.\n';
  const legacyOurs = '---\nsmd: 1\ntitle: Spec\n---\n\n## Alpha\n\nOurs.\n\n## Beta\n\nBase.\n';
  const v2Theirs = '---\nsmd: 2\ntitle: Spec\n---\n\n## Alpha\n\nBase.\n\n## Beta\n\nTheirs.\n';
  const mismatch = blockMerge(base, legacyOurs, v2Theirs);
  assert.ok('doubt' in mismatch);
  assert.match(mismatch.doubt, /different spec versions/);

  const implicitOurs = '---\ntitle: Spec\n---\n\n## Alpha\n\nOurs.\n\n## Beta\n\nBase.\n';
  const ok = blockMerge(base, implicitOurs, v2Theirs);
  assert.ok('text' in ok);
});

test('prototype keys do not leak through i18n, alertCallout, or tagValue lookups', () => {
  assert.equal(format('Hello {constructor} {toString} {name}', { name: 'Ada' }), 'Hello {constructor} {toString} Ada');
  assert.equal(term(EN, 'color', 'toString'), 'toString');
  assert.equal(messagesFor('constructor'), messagesFor('en'));
  assert.equal(alertCallout('[!constructor]'), undefined);
  assert.equal(tagValue({ name: 'constructor', line: 0, endLine: 1, title: '', values: {} }, 'toString'), undefined);
});

test('incident container renders Mitigated and Resolved timestamps even when detected is omitted', () => {
  const doc = [
    ':::incident{severity=sev2 status=resolved mitigated="2026-10-01T12:15Z" resolved="2026-10-01T12:45Z"} Checkout outage',
    'Summary.',
    ':::',
  ].join('\n');
  const { html } = renderSmd(doc);
  assert.match(html, /Mitigated 2026-10-01T12:15Z/);
  assert.match(html, /Resolved 2026-10-01T12:45Z/);

  const deHtml = renderSmd(`---\nlang: de\n---\n\n${doc}`).html;
  assert.match(deHtml, /2026-10-01T12:15Z/);
  assert.match(deHtml, /2026-10-01T12:45Z/);
});

test('lspAssist completes mixed-case directive attributes and bracket/quote-prefixed directives', () => {
  const attrComp = completionsAt(':Badge[ship]{', 0, ':Badge[ship]{'.length);
  assert.ok(attrComp);
  assert.ok(attrComp.items.some((item) => item.label === 'color'));

  const valComp = completionsAt(':Flag[x]{state=', 0, ':Flag[x]{state='.length);
  assert.ok(valComp);
  assert.ok(valComp.items.some((item) => item.label === 'rollout'));

  for (const prefix of ['[:ht', '":fl', ':Bad']) {
    const dirComp = completionsAt(prefix, 0, prefix.length);
    assert.ok(dirComp, `expected directive completions for ${prefix}`);
    assert.ok(dirComp.items.some((item) => item.label === 'http'));
  }

  assert.equal(completionsAt(':12', 0, 3), undefined);
});

test('npm ESM build deduplicates shared core engine across index.mjs and experimental.mjs', () => {
  const npmDist = join(__dirname, '..', '..', 'npm', 'dist');
  if (!existsSync(join(npmDist, 'experimental.mjs'))) return;
  const expSize = statSync(join(npmDist, 'experimental.mjs')).size;
  const idxSize = statSync(join(npmDist, 'index.mjs')).size;
  const chunks = readdirSync(npmDist).filter((f) => /^chunk-.*\.mjs$/.test(f));
  assert.ok(chunks.length >= 1, 'expected shared ESM chunk in npm/dist');
  assert.ok(expSize < 200_000, `expected experimental.mjs < 200 KB with splitting, got ${expSize} bytes`);
  assert.ok(idxSize < 200_000, `expected index.mjs < 200 KB with splitting, got ${idxSize} bytes`);
});

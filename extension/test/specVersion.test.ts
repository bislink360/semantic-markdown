import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LATEST_SPEC, SPEC_VERSIONS, declaresSpec, isSpecVersion, readSpec, specEnv, specVersion,
} from '../src/core/specVersion';
import { renderSmd, validateSmd } from '../src/core';

test('sv-02: every document reads with spec v2 rules regardless of smd: key', () => {
  assert.equal(LATEST_SPEC, 2);
  assert.deepEqual(SPEC_VERSIONS, [2]);
  assert.equal(isSpecVersion(2), true);
  assert.equal(isSpecVersion(1), false);

  assert.deepEqual(readSpec(undefined), { version: 2, status: 'missing' });
  assert.deepEqual(readSpec(2), { version: 2, status: 'valid', declared: 2 });
  assert.deepEqual(readSpec('2'), { version: 2, status: 'valid', declared: 2 });
  assert.deepEqual(readSpec(1), { version: 2, status: 'legacy', declared: 1 });
  assert.deepEqual(readSpec(3), { version: 2, status: 'newer', declared: 3 });
  assert.deepEqual(readSpec('v2'), { version: 2, status: 'invalid' });

  assert.equal(specVersion('---\nsmd: 1\n---\n\nHi'), 2);
  assert.equal(specVersion('---\nsmd: 2\n---\n\nHi'), 2);
  assert.equal(specVersion('Hi'), 2);
  assert.equal(declaresSpec({ smd: 2 }), true);
  assert.equal(declaresSpec({ smd: 1 }), true);
  assert.equal(declaresSpec({ smd: 3 }), true);
  assert.equal(declaresSpec({}), false);
  assert.deepEqual(specEnv({ smdTypography: true }), { smdSpec: 2, smdTypography: true });
});

test('sv-02: frontmatter/version warns on smd: 1 with fix to smd: 2, silent when missing, warns on newer', () => {
  const missing = validateSmd('---\ntitle: Test\n---\n\nHello.\n');
  assert.equal(missing.filter((d) => d.code === 'frontmatter/version').length, 0);

  const valid = validateSmd('---\nsmd: 2\ntitle: Test\n---\n\nHello.\n');
  assert.equal(valid.filter((d) => d.code === 'frontmatter/version').length, 0);

  const legacy = validateSmd('---\nsmd: 1\ntitle: Test\n---\n\nHello.\n');
  const legacyDiag = legacy.find((d) => d.code === 'frontmatter/version');
  assert.ok(legacyDiag);
  assert.equal(legacyDiag.severity, 'warning');
  assert.equal(legacyDiag.fix?.replacement, '2');

  const newer = validateSmd('---\nsmd: 3\ntitle: Test\n---\n\nHello.\n');
  const newerDiag = newer.find((d) => d.code === 'frontmatter/version');
  assert.ok(newerDiag);
  assert.equal(newerDiag.severity, 'warning');
  assert.match(newerDiag.message, /newer than this tool knows/);
});

test('sv-02: renderSmd reads documents with v2 rules even without smd: 2', () => {
  const withoutKey = renderSmd('## Heading {bareword}\n\nVisit example.com and "quotes".\n');
  assert.equal(withoutKey.spec, 2);
  // Spec v2 leaves bareword in heading text, does not auto-link bare domain, does not curl quotes by default.
  assert.match(withoutKey.html, /Heading \{bareword\}/);
  assert.doesNotMatch(withoutKey.html, /href="http:\/\/example\.com"/);
  assert.match(withoutKey.html, /&quot;quotes&quot;/);
});

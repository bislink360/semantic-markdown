import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from '../src/cliOptions';
import { runGraphSubcommand } from '../src/cli/graphCommand';
import { computeEdgeId } from '../src/core/adaptiveGraphModel';
import { AdaptiveGraphEngine } from '../src/services/adaptiveGraphStore';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-r5-'));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

function runCli(argv: string[]): { code: number; stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const code = runGraphSubcommand(parseArgs(['graph', ...argv]), {
    out: (t) => { stdout += t; },
    err: (t) => { stderr += t; },
  });
  return { code, stdout, stderr };
}

function writeFixtureA(root: string): void {
  fs.writeFileSync(
    path.join(root, 'a.smd'),
    [
      '---',
      'smd: 2',
      'title: Policy',
      '---',
      '# Policy',
      '',
      '## Rules {#rules}',
      '',
      ':::constraint{#C-POL-1 applies-to="b.smd#verify" level=must}',
      'POLICY_RULE_MARKER every verifier must use mutual TLS.',
      ':::',
      '',
      '## Catering {#catering}',
      '',
      'Lunch menus rotate weekly between soup and salad.',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(
    path.join(root, 'b.smd'),
    [
      '---',
      'smd: 2',
      'title: Auth',
      '---',
      '# Auth',
      '',
      ':::constraint{#C-B-1 scope=document level=must}',
      'B_DOC_RULE_MARKER never skip the clock skew check.',
      ':::',
      '',
      '## Verify {#verify}',
      '',
      'Check the signature before trusting any claim.',
      '',
      ':::human',
      'HUMAN_SECRET_ONE',
      ':::',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(
    path.join(root, 'c.smd'),
    [
      '---',
      'smd: 2',
      'title: Rotation',
      '---',
      '# Rotation',
      '',
      '## Rotate {#rotate}',
      '',
      'Publish the new key first. Then see [verify](b.smd#verify).',
    ].join('\n') + '\n',
  );
}

test('R5 / AC7, AC8, AC9, AC25: typed APPLIES_TO edge, cross-file rule carry at top-k 1, decay immunity, and JSON carriedRules', async () => {
  await withTempDir((root) => {
    writeFixtureA(root);
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    const eng = new AdaptiveGraphEngine(root);
    try {
      // AC7: a.smd#rules -> b.smd#verify has type APPLIES_TO (distinct from c.smd#rotate -> b.smd#verify REFERENCES)
      const appliesRow = eng.open()
        .prepare("SELECT edge_id, edge_type FROM edges WHERE source_id = 'a.smd#rules' AND target_id = 'b.smd#verify'")
        .get();
      const linkRow = eng.open()
        .prepare("SELECT edge_id, edge_type FROM edges WHERE source_id = 'c.smd#rotate' AND target_id = 'b.smd#verify'")
        .get();
      assert.equal(appliesRow?.edge_type, 'APPLIES_TO');
      assert.equal(linkRow?.edge_type, 'REFERENCES');
      assert.notEqual(appliesRow?.edge_type, linkRow?.edge_type);

      // AC8: querying c.smd#rotate --hops 1 --top-k 1 --context --no-seed carries C-POL-1 attributed to a.smd next to b.smd#verify
      const q1 = runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '1', '--top-k', '1', '--context', '--no-seed']);
      assert.equal(q1.code, 0);
      assert.match(q1.stdout, /POLICY_RULE_MARKER/);
      assert.match(q1.stdout, /C-POL-1/);
      assert.match(q1.stdout, /a\.smd/);

      // AC25: --context --json reports both C-POL-1 (applies-to b.smd#verify) and C-B-1 (document scope)
      const qJson = JSON.parse(runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '1', '--top-k', '1', '--context', '--no-seed', '--json']).stdout);
      const pol = qJson.carriedRules.find((r: { id: string }) => r.id === 'C-POL-1');
      const doc = qJson.carriedRules.find((r: { id: string }) => r.id === 'C-B-1');
      assert.ok(pol && pol.file === 'a.smd' && pol.line === 9 && /applies-to/.test(pol.reason) && /b\.smd#verify/.test(pol.reason));
      assert.ok(doc && doc.file === 'b.smd' && /document scope/.test(doc.reason));

      // AC9: rejecting the APPLIES_TO edge 5 times never removes POLICY_RULE_MARKER
      const appliesEdgeId = computeEdgeId('a.smd#rules', 'b.smd#verify', 'APPLIES_TO');
      for (let i = 0; i < 5; i++) {
        assert.equal(runCli(['feedback', '--dir', root, '--edge', appliesEdgeId, '--signal', 'rejected']).code, 0);
      }
      const qAfterReject = runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '1', '--top-k', '1', '--context', '--no-seed']);
      assert.match(qAfterReject.stdout, /POLICY_RULE_MARKER/, 'applies-to carry must survive 5x rejected feedback');
    } finally {
      eng.close();
    }
  });
});

test('R5 / AC10 & AC11: cross-file applies-to rule is not attached to unrelated sections of its own file, and hidden inside :::human', async () => {
  await withTempDir((root) => {
    writeFixtureA(root);
    // Add link from c.smd#rotate to a.smd#catering only (remove link to b.smd#verify)
    fs.writeFileSync(
      path.join(root, 'c.smd'),
      '---\nsmd: 2\ntitle: Rotation\n---\n# Rotation\n\n## Rotate {#rotate}\n\nSee [catering](a.smd#catering).\n',
    );
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    // AC10: returning a.smd#catering without b.smd#verify must NOT include POLICY_RULE_MARKER
    const qCatering = runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '1', '--top-k', '1', '--context', '--no-seed']);
    assert.equal(qCatering.code, 0);
    assert.match(qCatering.stdout, /Lunch menus rotate weekly/);
    assert.doesNotMatch(qCatering.stdout, /POLICY_RULE_MARKER/, 'C-POL-1 applies to b.smd#verify, not a.smd#catering');
  });

  // AC11: C-POL-1 moved inside :::human produces no APPLIES_TO edge and no POLICY_RULE_MARKER
  await withTempDir((root) => {
    writeFixtureA(root);
    fs.writeFileSync(
      path.join(root, 'a.smd'),
      [
        '---',
        'smd: 2',
        'title: Policy',
        '---',
        '# Policy',
        '',
        '## Rules {#rules}',
        '',
        ':::human',
        ':::constraint{#C-POL-1 applies-to="b.smd#verify" level=must}',
        'POLICY_RULE_MARKER every verifier must use mutual TLS.',
        ':::',
        ':::',
      ].join('\n') + '\n',
    );
    assert.equal(runCli(['init', '--dir', root]).code, 0);
    const eng = new AdaptiveGraphEngine(root);
    try {
      const edgeRow = eng.open()
        .prepare("SELECT * FROM edges WHERE source_id = 'a.smd#rules' AND target_id = 'b.smd#verify'")
        .get();
      assert.equal(edgeRow, undefined, 'human-only block must not create an edge');
      const q = runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '1', '--top-k', '1', '--context']);
      assert.doesNotMatch(q.stdout, /POLICY_RULE_MARKER/);
    } finally {
      eng.close();
    }
  });
});

test('R5 / AC12: incremental edits to applies-to match a clean crawl on nodes, edges, edge types, and base weights', async () => {
  await withTempDir(async (rootInc) => {
    await withTempDir((rootClean) => {
      writeFixtureA(rootInc);
      assert.equal(runCli(['init', '--dir', rootInc]).code, 0);

      // Edit a.smd: retarget applies-to from b.smd#verify to c.smd#rotate
      const editedA = fs.readFileSync(path.join(rootInc, 'a.smd'), 'utf8')
        .replace('applies-to="b.smd#verify"', 'applies-to="c.smd#rotate"');
      fs.writeFileSync(path.join(rootInc, 'a.smd'), editedA);
      assert.equal(runCli(['index', '--dir', rootInc]).code, 0);

      // Clean crawl on identical files
      for (const f of ['a.smd', 'b.smd', 'c.smd']) fs.copyFileSync(path.join(rootInc, f), path.join(rootClean, f));
      assert.equal(runCli(['init', '--dir', rootClean]).code, 0);

      const e1 = new AdaptiveGraphEngine(rootInc);
      const e2 = new AdaptiveGraphEngine(rootClean);
      try {
        const dumpNodes = (e: AdaptiveGraphEngine) =>
          e.open().prepare('SELECT node_id, content_hash FROM nodes ORDER BY node_id').all();
        const dumpEdges = (e: AdaptiveGraphEngine) =>
          e.open().prepare('SELECT edge_id, source_id, target_id, edge_type, base_weight FROM edges ORDER BY edge_id').all();
        assert.deepEqual(dumpNodes(e1), dumpNodes(e2));
        assert.deepEqual(dumpEdges(e1), dumpEdges(e2));
      } finally {
        e1.close();
        e2.close();
      }
    });
  });
});

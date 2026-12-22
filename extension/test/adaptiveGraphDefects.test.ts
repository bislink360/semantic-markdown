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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-defects-'));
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

test('R1 / AC1 (E6): indexing survives a file with duplicate heading ids without raw SQLite error', async () => {
  await withTempDir((root) => {
    fs.writeFileSync(path.join(root, 'y.smd'), '# Big\n\n## Body {#big}\n\ntext\n');
    fs.writeFileSync(path.join(root, 'z.smd'), '# Fine\n\n## Ok\n\ntext\n');

    const res = runCli(['init', '--dir', root]);
    assert.equal(res.code, 0, `expected exit 0, got ${res.code}: ${res.stderr}`);
    assert.doesNotMatch(res.stderr, /UNIQUE constraint failed/i, 'must not emit raw SQLite error');
    assert.match(res.stderr, /y\.smd/, 'warning must name y.smd');
    assert.match(res.stderr, /big/, 'warning must name duplicate id');

    const eng = new AdaptiveGraphEngine(root);
    try {
      assert.equal(eng.inspectFile('z.smd').tracked, true, 'z.smd must be indexed');
      assert.equal(eng.inspectFile('y.smd').tracked, true, 'y.smd indexed with distinct node ids');
      const yNodes = eng.inspectFile('y.smd').sections;
      assert.equal(new Set(yNodes.map((n) => n.nodeId)).size, yNodes.length, 'distinct node ids');
    } finally {
      eng.close();
    }
  });
});

test('R2 / AC2 (E2): repeated feedback calls in one session count ignored candidates at most once', async () => {
  await withTempDir((root) => {
    writeFixtureA(root);
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    const qRes = runCli(['query', 'c.smd#rotate', '--dir', root, '--hops', '2', '--top-k', '10', '--session', 'sX', '--json']);
    assert.equal(qRes.code, 0);
    const hits = JSON.parse(qRes.stdout) as Array<{ nodeId: string; traversedEdgeIds: string[] }>;
    const allCandidateEdges = [...new Set(hits.flatMap((h) => h.traversedEdgeIds))];
    const edgeVerify = computeEdgeId('c.smd#rotate', 'b.smd#verify', 'REFERENCES');
    const otherExplicit = allCandidateEdges.find((e) => e !== edgeVerify)!;
    assert.ok(otherExplicit, 'need a second candidate edge');

    const eng = new AdaptiveGraphEngine(root);
    try {
      const streakOf = (eid: string) =>
        Number(eng.open().prepare('SELECT ignore_streak FROM edges WHERE edge_id = ?').get(eid)?.ignore_streak);

      // Call 1: accept edgeVerify
      assert.equal(runCli(['feedback', '--dir', root, '--edge', edgeVerify, '--signal', 'accepted', '--session', 'sX']).code, 0);
      assert.equal(streakOf(edgeVerify), 0);

      // Call 2: reject otherExplicit
      assert.equal(runCli(['feedback', '--dir', root, '--edge', otherExplicit, '--signal', 'rejected', '--session', 'sX']).code, 0);
      assert.equal(streakOf(edgeVerify), 0, 'accepted edge must stay at streak 0 after call 2');

      // Call 3: accept edgeVerify again
      assert.equal(runCli(['feedback', '--dir', root, '--edge', edgeVerify, '--signal', 'accepted', '--session', 'sX']).code, 0);
      assert.equal(streakOf(edgeVerify), 0, 'accepted edge must stay at streak 0 after call 3');

      for (const eid of allCandidateEdges) {
        if (eid === edgeVerify || eid === otherExplicit) {
          assert.equal(streakOf(eid), 0);
        } else {
          assert.equal(streakOf(eid), 1, `untouched candidate ${eid} must have ignore_streak 1, not double-counted`);
        }
      }
      const implicitRows = eng.open().prepare('SELECT * FROM feedback_events WHERE signal = -0.05').all();
      assert.equal(implicitRows.length, 0, 'no implicit -0.05 decay from one session');
    } finally {
      eng.close();
    }
  });
});

test('R3 / AC3 & AC4 (E3): incremental sync and --force rebuild agree on all four learned edge columns', async () => {
  await withTempDir(async (root1) => {
    await withTempDir((root2) => {
      writeFixtureA(root1);
      assert.equal(runCli(['init', '--dir', root1]).code, 0);
      assert.equal(runCli(['query', 'c.smd#rotate', '--dir', root1, '--hops', '2', '--top-k', '10', '--session', 'sX']).code, 0);
      const edgeVerify = computeEdgeId('c.smd#rotate', 'b.smd#verify', 'REFERENCES');
      assert.equal(runCli(['feedback', '--dir', root1, '--edge', edgeVerify, '--signal', 'accepted', '--session', 'sX']).code, 0);

      // Clone root1 (including .semantic-md/graph.db) to root2
      for (const f of ['a.smd', 'b.smd', 'c.smd']) fs.copyFileSync(path.join(root1, f), path.join(root2, f));
      fs.mkdirSync(path.join(root2, '.semantic-md'), { recursive: true });
      fs.copyFileSync(path.join(root1, '.semantic-md', 'graph.db'), path.join(root2, '.semantic-md', 'graph.db'));

      // Rewrite b.smd#verify in both copies
      const rewrittenB = fs.readFileSync(path.join(root1, 'b.smd'), 'utf8').replace(
        'Check the signature before trusting any claim.',
        'Completely rewritten: billing invoices are archived yearly.',
      );
      fs.writeFileSync(path.join(root1, 'b.smd'), rewrittenB);
      fs.writeFileSync(path.join(root2, 'b.smd'), rewrittenB);

      assert.equal(runCli(['index', '--dir', root1]).code, 0);
      assert.equal(runCli(['index', '--force', '--dir', root2]).code, 0);

      const e1 = new AdaptiveGraphEngine(root1);
      const e2 = new AdaptiveGraphEngine(root2);
      try {
        const dump = (e: AdaptiveGraphEngine) =>
          e.open()
            .prepare('SELECT edge_id, current_weight, reinforcement_count, decay_count, ignore_streak FROM edges ORDER BY edge_id')
            .all();
        assert.deepEqual(dump(e1), dump(e2), 'incremental and --force must match on all 4 learned columns');
      } finally {
        e1.close();
        e2.close();
      }
    });
  });
});

test('R4 / AC5 & AC6 (E4): rules before body text under cross-file budget, and overflow line when rules alone exceed budget', async () => {
  await withTempDir((root) => {
    const bigBody = Array.from({ length: 60 }, (_, i) => `AA_BODY_LINE ${i + 1} detailed operational prose for testing budget truncation.`).join('\n');
    fs.writeFileSync(path.join(root, 'aa.smd'), `---\nsmd: 2\ntitle: AA\n---\n\n## Body {#big}\n\n${bigBody}\n`);
    fs.writeFileSync(
      path.join(root, 'zz.smd'),
      '---\nsmd: 2\ntitle: ZZ\n---\n\n:::danger\nZZ_DANGER_MARKER never skip validation.\n:::\n\n## Part {#small}\n\nSmall body.\n',
    );
    fs.writeFileSync(
      path.join(root, 'd.smd'),
      '---\nsmd: 2\ntitle: D\n---\n\n## Start {#s}\n\nSee [big](aa.smd#big) and [small](zz.smd#small).\n',
    );
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    // AC5: max-tokens 200 retains ZZ_DANGER_MARKER and cuts/omits aa.smd#big body with receipt naming aa.smd#big and line range
    const q200 = runCli(['query', 'd.smd#s', '--dir', root, '--hops', '1', '--top-k', '3', '--context', '--max-tokens', '200']);
    assert.equal(q200.code, 0);
    assert.match(q200.stdout, /ZZ_DANGER_MARKER/, 'later file danger rule must be preserved');
    const bodyLinesKept = (q200.stdout.match(/AA_BODY_LINE/g) ?? []).length;
    assert.ok(bodyLinesKept < 60, `expected aa.smd#big body to be cut/omitted, got ${bodyLinesKept} lines`);
    assert.match(q200.stdout, /aa\.smd.*L\d+-L\d+|omitted/i, 'cut/omitted body must include receipt with line range');

    // AC6: budget too small for rules alone still prints all rules and ends with "required content does not fit"
    const q15 = runCli(['query', 'd.smd#s', '--dir', root, '--hops', '1', '--top-k', '3', '--context', '--max-tokens', '15']);
    assert.equal(q15.code, 0);
    assert.match(q15.stdout, /ZZ_DANGER_MARKER/, 'all rules printed even when rules exceed budget');
    assert.match(q15.stdout.trimEnd(), /required content does not fit\]?$/i, 'must end with required content does not fit line');
  });
});

test('R9 / AC22 (E5): people-only edit with same line count leaves files, nodes, and edges untouched', async () => {
  await withTempDir((root) => {
    writeFixtureA(root);
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    const eng = new AdaptiveGraphEngine(root);
    const snapshot = () => ({
      files: eng.open().prepare('SELECT file_path, file_hash, anchors_json, refs_json FROM files ORDER BY file_path').all(),
      nodes: eng.open().prepare('SELECT node_id, content_hash, content_preview FROM nodes ORDER BY node_id').all(),
      edges: eng.open().prepare('SELECT edge_id, source_id, target_id, edge_type, base_weight, current_weight FROM edges ORDER BY edge_id').all(),
    });
    try {
      const before = snapshot();
      const bEdited = fs.readFileSync(path.join(root, 'b.smd'), 'utf8').replace('HUMAN_SECRET_ONE', 'HUMAN_SECRET_TWO');
      fs.writeFileSync(path.join(root, 'b.smd'), bEdited);

      const syncRes = runCli(['index', '--dir', root, '--json']);
      assert.equal(syncRes.code, 0);
      const summary = JSON.parse(syncRes.stdout);
      assert.equal(summary.filesIndexed, 0, 'people-only edit must not re-index file');
      assert.equal(summary.filesSkipped, 3, 'all 3 files must be skipped as unchanged');
      assert.deepEqual(snapshot(), before, 'files, nodes, and edges must be unchanged');
    } finally {
      eng.close();
    }
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from '../src/cliOptions';
import { runGraphSubcommand } from '../src/cli/graphCommand';
import { computeEdgeId } from '../src/core/adaptiveGraphModel';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-r10-'));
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

test('R10 / AC23 & AC24: workspace config sets graph parameters, records them in graph.db, and refuses mismatched settings without --force', async () => {
  await withTempDir((root) => {
    fs.writeFileSync(
      path.join(root, 'smd.config.json'),
      JSON.stringify({
        graph: {
          alpha: 0.3,
          beta: 0.4,
          hopDecay: 0.7,
          semanticThreshold: 0.75,
          ignoreStreakThreshold: 2,
          implicitIgnoreSignal: -0.1,
        },
      }),
    );
    fs.writeFileSync(
      path.join(root, 'a.smd'),
      '---\nsmd: 2\ntitle: A\n---\n\n## Start {#start}\nLinks to [B](b.smd#target).\n',
    );
    fs.writeFileSync(
      path.join(root, 'b.smd'),
      '---\nsmd: 2\ntitle: B\n---\n\n:::constraint{#C-B-1 scope=document level=must}\nRule B.\n:::\n\n## Target {#target}\nBody B.\n',
    );

    assert.equal(runCli(['init', '--dir', root]).code, 0);

    // AC23: `smd graph info --json` prints stored smd version, schema version, and configured values
    const infoRes = runCli(['info', '--dir', root, '--json']);
    assert.equal(infoRes.code, 0, infoRes.stderr);
    const expectedPkgVersion = (JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'),
    ) as { version: string }).version;
    const info = JSON.parse(infoRes.stdout);
    assert.equal(info.smdVersion, expectedPkgVersion);
    assert.equal(info.schemaVersion, 2);
    assert.equal(info.config.alpha, 0.3);
    assert.equal(info.config.beta, 0.4);
    assert.equal(info.config.hopDecay, 0.7);
    assert.equal(info.config.semanticThreshold, 0.75);
    assert.equal(info.config.ignoreStreakThreshold, 2);
    assert.equal(info.config.implicitIgnoreSignal, -0.1);

    // Query score follows hopDecay = 0.7: 1.0 * 0.85 * 0.7 = 0.595
    const qRes = runCli(['query', 'a.smd#start', '--dir', root, '--hops', '1', '--json']);
    assert.equal(qRes.code, 0);
    const hits = JSON.parse(qRes.stdout) as Array<{ nodeId: string; relevanceScore: number }>;
    const bHit = hits.find((h) => h.nodeId === 'b.smd#target');
    assert.ok(bHit && Math.abs(bHit.relevanceScore - 0.595) < 1e-4, `expected 0.595 with hopDecay=0.7, got ${bHit?.relevanceScore}`);

    // Feedback weight follows alpha = 0.3: 0.85 + 0.3 * 1.0 * (1 - 0.85) = 0.895
    const edgeId = computeEdgeId('a.smd#start', 'b.smd#target', 'REFERENCES');
    const fbRes = runCli(['feedback', '--dir', root, '--edge', edgeId, '--signal', 'accepted', '--json']);
    assert.equal(fbRes.code, 0);
    const fb = JSON.parse(fbRes.stdout);
    assert.equal(fb.newWeight, 0.895);

    // AC25 (document scope): `--context --json` includes carriedRules with id, file, line, reason
    const ctxRes = runCli(['query', 'a.smd#start', '--dir', root, '--hops', '1', '--context', '--json']);
    assert.equal(ctxRes.code, 0);
    const ctx = JSON.parse(ctxRes.stdout);
    assert.ok(Array.isArray(ctx.carriedRules), 'carriedRules array present in JSON');
    const bRule = ctx.carriedRules.find((r: { id: string }) => r.id === 'C-B-1');
    assert.ok(bRule && bRule.file === 'b.smd' && bRule.line > 0 && /document scope/i.test(bRule.reason));

    // AC24: changing an index-affecting parameter (semanticThreshold) refuses `smd graph index` without `--force`
    fs.writeFileSync(
      path.join(root, 'smd.config.json'),
      JSON.stringify({ graph: { semanticThreshold: 0.55 } }),
    );
    const mismatchRes = runCli(['index', '--dir', root]);
    assert.equal(mismatchRes.code, 1, 'mismatched index-affecting config must fail without --force');
    assert.match(mismatchRes.stderr, /semanticThreshold/, 'error must name changed parameter');
    assert.match(mismatchRes.stderr, /--force/, 'error must ask for rebuild');

    // `--force` succeeds and updates stored config
    assert.equal(runCli(['index', '--force', '--dir', root]).code, 0);
    const infoAfter = JSON.parse(runCli(['info', '--dir', root, '--json']).stdout);
    assert.equal(infoAfter.config.semanticThreshold, 0.55);
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from '../src/cliOptions';
import { GRAPH_HELP, runGraphSubcommand } from '../src/cli/graphCommand';
import { computeEdgeId } from '../src/core/adaptiveGraphModel';
import { AdaptiveGraphEngine } from '../src/services/adaptiveGraphStore';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-r6-'));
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

test('R6 / AC13, AC14, AC15: feedback source provenance, cap-at-base default for agent signals, deterministic replay, and session revert', async () => {
  assert.match(GRAPH_HELP, /base_weight/i, 'CLI help documents default agent-source policy');

  await withTempDir(async (root1) => {
    await withTempDir((root2) => {
      const writeDocs = (r: string) => {
        fs.writeFileSync(path.join(r, 'a.smd'), '---\nsmd: 2\ntitle: A\n---\n\n## Start {#start}\nSee [X](b.smd#x) and [Y](b.smd#y).\n');
        fs.writeFileSync(path.join(r, 'b.smd'), '---\nsmd: 2\ntitle: B\n---\n\n## X {#x}\nBody X.\n\n## Y {#y}\nBody Y.\n');
      };
      writeDocs(root1);
      writeDocs(root2);
      assert.equal(runCli(['init', '--dir', root1]).code, 0);
      assert.equal(runCli(['init', '--dir', root2]).code, 0);

      const eX = computeEdgeId('a.smd#start', 'b.smd#x', 'REFERENCES');
      const eY = computeEdgeId('a.smd#start', 'b.smd#y', 'REFERENCES');

      // AC15: 10 accepted signals from `--source agent` with no validation/review signal do NOT raise eX above base_weight (0.85)
      for (let i = 0; i < 10; i++) {
        assert.equal(runCli(['feedback', '--dir', root1, '--edge', eX, '--signal', 'accepted', '--source', 'agent', '--session', `ag-${i}`]).code, 0);
      }
      const eng1 = new AdaptiveGraphEngine(root1);
      const eng2 = new AdaptiveGraphEngine(root2);
      try {
        const wAfterAgent = Number(eng1.open().prepare('SELECT current_weight FROM edges WHERE edge_id = ?').get(eX)?.current_weight);
        assert.equal(wAfterAgent, 0.85, 'positive agent signals must not raise edge above base_weight without validation/review');

        // Default omitted --source is recorded as 'unknown'
        assert.equal(runCli(['feedback', '--dir', root1, '--edge', eY, '--signal', 'rejected', '--session', 's-unk']).code, 0);
        const unkRow = eng1.open().prepare("SELECT source FROM feedback_events WHERE session_id = 's-unk'").get();
        assert.equal(unkRow?.source, 'unknown');

        // Reset root1 cleanly for AC13 & AC14 comparison against root2 (which only ever receives s1)
        assert.equal(runCli(['index', '--force', '--reset-weights', '--dir', root1]).code, 0);
        eng1.open().exec('DELETE FROM feedback_events; DELETE FROM retrieval_evaluations;');

        // Apply session s1 to both root1 and root2
        for (const r of [root1, root2]) {
          assert.equal(runCli(['query', 'a.smd#start', '--dir', r, '--hops', '1', '--top-k', '5', '--session', 's1']).code, 0);
          assert.equal(runCli(['feedback', '--dir', r, '--edge', eX, '--signal', 'accepted', '--source', 'validation', '--session', 's1']).code, 0);
        }

        // Apply session s2 ONLY to root1
        assert.equal(runCli(['query', 'a.smd#start', '--dir', root1, '--hops', '1', '--top-k', '5', '--session', 's2']).code, 0);
        assert.equal(runCli(['feedback', '--dir', root1, '--edge', eX, '--signal', 'rejected', '--source', 'review', '--session', 's2']).code, 0);
        assert.equal(runCli(['feedback', '--dir', root1, '--edge', eY, '--signal', 'accepted', '--source', 'validation', '--session', 's2']).code, 0);

        // AC13: replay reproduces exact stored current_weight on every edge
        const dump = (e: AdaptiveGraphEngine) =>
          e.open().prepare('SELECT edge_id, current_weight, reinforcement_count, decay_count, ignore_streak FROM edges ORDER BY edge_id').all();
        const beforeReplay = dump(eng1);
        assert.equal(runCli(['replay', '--dir', root1]).code, 0);
        assert.deepEqual(dump(eng1), beforeReplay, 'replay must reproduce exact stored learned columns');

        // AC14: reverting s2 on root1 matches root2 (which only ever received s1) on all four learned columns
        assert.equal(runCli(['revert', '--dir', root1, '--session', 's2']).code, 0);
        assert.deepEqual(dump(eng1), dump(eng2), 'reverting s2 must match DB that only ever received s1');
      } finally {
        eng1.close();
        eng2.close();
      }
    });
  });
});

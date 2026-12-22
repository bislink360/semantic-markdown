import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from '../src/cliOptions';
import { runGraphSubcommand } from '../src/cli/graphCommand';
import { AdaptiveGraphEngine } from '../src/services/adaptiveGraphStore';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-r7-'));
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

test('R7 / AC16: written link outranks inferred SHARES_CONCEPT edge with 5 shared concepts when no feedback is recorded', async () => {
  await withTempDir((root) => {
    fs.writeFileSync(
      path.join(root, 'seed.smd'),
      [
        '---',
        'smd: 2',
        'title: Seed',
        '---',
        '',
        '## Entry {#entry}',
        'Uses `ALPHA`, `BRAVO`, `CHARLIE`, `DELTA`, `ECHO` components. See [Explicit Target](x.smd#target-x).',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(root, 'x.smd'),
      '---\nsmd: 2\ntitle: X\n---\n\n## Target X {#target-x}\nExplicitly linked section.\n',
    );
    fs.writeFileSync(
      path.join(root, 'y.smd'),
      '---\nsmd: 2\ntitle: Y\n---\n\n## Target Y {#target-y}\nMentions `ALPHA`, `BRAVO`, `CHARLIE`, `DELTA`, `ECHO` repeatedly.\n',
    );

    assert.equal(runCli(['init', '--dir', root]).code, 0);
    const hits = JSON.parse(runCli(['query', 'seed.smd#entry', '--dir', root, '--hops', '1', '--top-k', '10', '--json']).stdout) as Array<{ nodeId: string }>;
    const idxX = hits.findIndex((h) => h.nodeId === 'x.smd#target-x');
    const idxY = hits.findIndex((h) => h.nodeId === 'y.smd#target-y');
    assert.ok(idxX >= 0, 'x.smd#target-x must be returned');
    assert.ok(idxY >= 0, 'y.smd#target-y must be returned');
    assert.ok(idxX < idxY, `expected written link X (idx ${idxX}) to rank above inferred Y (idx ${idxY})`);
  });
});

test('R7 / AC17: free-text seeding matches terms appearing only beyond the first 220 characters of a section body', async () => {
  await withTempDir((root) => {
    const padding = 'Generic boilerplate introductory sentence for section padding. '.repeat(6); // > 360 chars
    fs.writeFileSync(
      path.join(root, 'deep.smd'),
      `---\nsmd: 2\ntitle: Deep Body\n---\n\n## Overview {#overview}\n${padding}\nUnique deep body keyword: xylophone_quasar_protocol.\n`,
    );
    assert.equal(runCli(['init', '--dir', root]).code, 0);
    const hits = JSON.parse(runCli(['query', 'xylophone_quasar_protocol', '--dir', root, '--hops', '1', '--json']).stdout) as Array<{ nodeId: string; depth: number }>;
    assert.ok(hits.some((h) => h.nodeId === 'deep.smd#overview' && h.depth === 0), 'deep body term must match as depth=0 seed');
  });
});

test('R7 / AC18: tied free-text neighbors are ordered by query similarity before alphabetical node_id', async () => {
  await withTempDir((root) => {
    fs.writeFileSync(
      path.join(root, 'hub.smd'),
      '---\nsmd: 2\ntitle: Index\nsummary: Root index\n---\n\n## Hub {#hub}\nGateway dispatch router anchor. See [Alpha](aa.smd#alpha) and [Zeta](zz.smd#zeta).\n',
    );
    // aa.smd is alphabetically BEFORE zz.smd, but zz.smd shares the query term "telemetry"
    fs.writeFileSync(
      path.join(root, 'aa.smd'),
      '---\nsmd: 2\ntitle: Alpha\n---\n\n## Alpha {#alpha}\nUnrelated pantry inventory list.\n',
    );
    fs.writeFileSync(
      path.join(root, 'zz.smd'),
      '---\nsmd: 2\ntitle: Zeta\n---\n\n## Zeta {#zeta}\nTelemetry collector metrics.\n',
    );

    assert.equal(runCli(['init', '--dir', root]).code, 0);
    const eng = new AdaptiveGraphEngine(root);
    try {
      // Query matches hub.smd#hub as top seed; its 1-hop neighbors aa.smd#alpha and zz.smd#zeta tie on path score
      const res = eng.retrieveContextSync('gateway dispatch router anchor telemetry', { hops: 1, topK: 1, includeSeeds: false });
      assert.equal(res.length, 1);
      assert.equal(res[0]!.nodeId, 'zz.smd#zeta', 'neighbor sharing query terms must win tie over alphabetical aa.smd#alpha');
    } finally {
      eng.close();
    }
  });
});

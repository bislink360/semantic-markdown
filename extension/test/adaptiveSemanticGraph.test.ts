import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  computeEdgeId,
  computeUpdatedEdgeWeight,
  parseAdaptiveDocument,
  WEIGHT_MAX,
  WEIGHT_MIN,
} from '../src/core/adaptiveGraphModel';
import { parseArgs } from '../src/cliOptions';
import { adaptiveFollowAppendix, runGraphSubcommand } from '../src/cli/graphCommand';
import { Sandbox, serverInstructions, smdTools } from '../src/mcp';
import { McpServer, type JsonRpcResponse } from '../src/mcpProtocol';
import {
  AdaptiveGraphEngine,
  discoverGraphWorkspaceRoot,
  evaluateRankingMetrics,
  resolveGraphDbPath,
  tryLoadVisualWeights,
} from '../src/services/adaptiveGraphStore';

function withTempWorkspace(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-adaptive-graph-'));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
}

test('Phase 1 & Multi-Session WAL: workspace discovery, section granularity, intra/cross-doc edges, and concurrent sessions', async () => {
  await withTempWorkspace(async (root) => {
    fs.mkdirSync(path.join(root, 'docs', 'sub'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'docs', 'auth.smd'),
      [
        '---',
        'smd: 2',
        'title: Authentication Spec',
        'tags: [security, jwt]',
        'related: [sub/session.smd]',
        '---',
        '',
        '## Token Issuance {#issuance}',
        'Issues signed `JWT` access tokens via `SQLite` session store. See [Session Rotation](sub/session.smd#rotation).',
        '',
        '### Key Rotation {#keys}',
        'Rotates asymmetric signing keys every 24 hours.',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(root, 'docs', 'sub', 'session.smd'),
      [
        '---',
        'smd: 2',
        'title: Session Lifecycle',
        'tags: [security, session]',
        '---',
        '',
        '## Session Rotation {#rotation}',
        'Validates `JWT` refresh tokens in `SQLite` session store and rotates asymmetric signing keys.',
      ].join('\n'),
    );

    const sessionA = new AdaptiveGraphEngine(root);
    const sessionB = new AdaptiveGraphEngine(root);
    try {
      const initSummary = sessionA.reindexWorkspace({ force: true });
      assert.equal(initSummary.mode, 'bootstrap');
      assert.equal(initSummary.filesIndexed, 2);
      assert.ok(fs.existsSync(resolveGraphDbPath(root)));
      assert.equal(sessionA.journalMode(), 'wal');

      // FR-1.2: Upward workspace auto-discovery from nested subdirectory
      const discovered = discoverGraphWorkspaceRoot(path.join(root, 'docs', 'sub'));
      assert.equal(discovered, root);

      // FR-4.1, FR-4.2, FR-4.3: Non-flattened section hierarchy + explicit & semantic cross-doc edges
      const inspected = sessionB.inspectFile('docs/auth.smd');
      assert.equal(inspected.tracked, true);
      assert.equal(inspected.sections.length, 3, 'root H0 + H2 + H3');
      const intraTypes = new Set(inspected.intraEdges.map((e) => e.edgeType));
      assert.ok(intraTypes.has('PARENT_OF'));
      assert.ok(intraTypes.has('CHILD_OF'));
      const crossTypes = new Set(inspected.crossDocumentEdges.map((e) => e.edgeType));
      assert.ok(crossTypes.has('REFERENCES'));
      assert.ok(crossTypes.has('SHARES_CONCEPT') || crossTypes.has('SEMANTIC'));

      // FR-1.3: Concurrent Reader Session B retrieves ranked neighborhood immediately without a daemon
      const ranked = await sessionB.retrieveContext('docs/auth.smd#issuance', { hops: 2, topK: 10 });
      assert.ok(ranked.some((r) => r.nodeId === 'docs/sub/session.smd#rotation'));

      // Visual weight bridge returns live weights for VS Code Preview | Graph tab
      const visualWeights = tryLoadVisualWeights(
        path.join(root, 'docs', 'auth.smd'),
        fs.readFileSync(path.join(root, 'docs', 'auth.smd'), 'utf8'),
      );
      assert.ok(visualWeights.size > 0);
    } finally {
      sessionA.close();
      sessionB.close();
    }
  });
});

test('Phase 2 & NFR-4: WriteCoordinator incremental mutations, weight preservation, heading rename continuity, and full-index topology parity', async () => {
  await withTempWorkspace(async (root) => {
    const fileA = path.join(root, 'a.smd');
    const fileB = path.join(root, 'b.smd');
    const fileC = path.join(root, 'c.smd');

    fs.writeFileSync(fileA, '---\nsmd: 2\ntitle: Doc A\ntags: [storage]\n---\n\n## Alpha {#alpha}\nLinks to [Beta](b.smd#beta) and [Old](c.smd#old).\n\n## Stable {#stable}\nConnects to [Beta](b.smd#beta) with `WAL` and `CTE`.\n');
    fs.writeFileSync(fileB, '---\nsmd: 2\ntitle: Doc B\ntags: [storage]\n---\n\n## Beta {#beta}\nUses `WAL` and `CTE` transactions.\n');
    fs.writeFileSync(fileC, '---\nsmd: 2\ntitle: Doc C\n---\n\n## Old {#old}\nTemporary section.\n');

    const engine = new AdaptiveGraphEngine(root);
    try {
      engine.reindexWorkspace({ force: true });

      // Reinforce the surviving edge from a.smd#stable -> b.smd#beta
      const stableEdgeId = computeEdgeId('a.smd#stable', 'b.smd#beta', 'REFERENCES');
      const events = engine.recordFeedbackSync('sess-1', [{ edgeId: stableEdgeId, signal: 1.0 }]);
      assert.equal(events.length, 1);
      assert.ok(events[0]!.newWeight > 0.85);

      // Edit a.smd: drop link to c.smd#old in #alpha, keep #stable intact; delete c.smd
      const updatedA = '---\nsmd: 2\ntitle: Doc A\ntags: [storage]\n---\n\n## Alpha {#alpha}\nUpdated text without old link, only [Beta](b.smd#beta).\n\n## Stable {#stable}\nConnects to [Beta](b.smd#beta) with `WAL` and `CTE`.\n';
      fs.writeFileSync(fileA, updatedA);
      const diff = await engine.onFileWrite(fileA, updatedA);
      assert.ok(diff.prunedEdges >= 1, 'stale reference to c.smd#old pruned');
      assert.ok(diff.preservedWeightedEdges >= 1, 'accumulated feedback weight on #stable -> #beta preserved');

      fs.unlinkSync(fileC);
      await engine.onFileDelete(fileC);

      // Verify surviving reinforced weight is still intact after incremental edits AND atomic --force reindex!
      const inspectBeforeForce = engine.inspectFile(fileA);
      const reinforcedBefore = inspectBeforeForce.crossDocumentEdges.find((e) => e.edgeId === stableEdgeId);
      assert.ok(reinforcedBefore && reinforcedBefore.currentWeight > 0.85);

      const forceSummary = engine.reindexWorkspace({ force: true, resetWeights: false });
      assert.equal(forceSummary.mode, 'atomic-force');
      assert.ok(forceSummary.preservedWeights >= 1);

      // NFR-4: Compare incremental topology against a brand-new clean full index in a second workspace
      await withTempWorkspace(async (cleanRoot) => {
        fs.writeFileSync(path.join(cleanRoot, 'a.smd'), updatedA);
        fs.copyFileSync(fileB, path.join(cleanRoot, 'b.smd'));
        const cleanEngine = new AdaptiveGraphEngine(cleanRoot);
        try {
          // Reset weights on original via incremental sync + resetWeights, then compare topologies
          const engineInc = new AdaptiveGraphEngine(root);
          try {
            // Re-apply incremental write after force to test incremental topology parity directly
            await engineInc.onFileWrite(fileA, updatedA);
            cleanEngine.reindexWorkspace({ force: true });

            const incA = engineInc.inspectFile('a.smd');
            const cleanA = cleanEngine.inspectFile('a.smd');
            assert.deepEqual(
              incA.sections.map((s) => ({ id: s.nodeId, hash: s.contentHash, start: s.startLine, end: s.endLine })),
              cleanA.sections.map((s) => ({ id: s.nodeId, hash: s.contentHash, start: s.startLine, end: s.endLine })),
            );
            assert.deepEqual(
              incA.crossDocumentEdges.map((e) => e.edgeId).sort(),
              cleanA.crossDocumentEdges.map((e) => e.edgeId).sort(),
            );
          } finally {
            engineInc.close();
          }
        } finally {
          cleanEngine.close();
        }
      });
    } finally {
      engine.close();
    }
  });
});

test('Phase 4: bounded reinforcement/decay math, implicit ignore decay, and NDCG/Recall@K evaluation', async () => {
  // Asymptotic upper bound <= 1.0 and lower floor >= 0.05
  let w = 0.5;
  for (let i = 0; i < 50; i++) w = computeUpdatedEdgeWeight(w, 1.0);
  assert.ok(w <= WEIGHT_MAX && w > 0.999);
  for (let i = 0; i < 60; i++) w = computeUpdatedEdgeWeight(w, -1.0);
  assert.equal(w, WEIGHT_MIN);

  const metrics = evaluateRankingMetrics(['n1', 'n2', 'n3', 'n4'], ['n1', 'n3'], 4);
  assert.equal(metrics.recallAtK, 1);
  assert.ok(metrics.ndcgAtK > 0.9 && metrics.ndcgAtK <= 1);

  await withTempWorkspace(async (root) => {
    fs.writeFileSync(path.join(root, 'x.smd'), '---\nsmd: 2\ntitle: X\n---\n\n## Start {#start}\nSee [Good](y.smd#good) and [Noisy](y.smd#noisy).\n');
    fs.writeFileSync(path.join(root, 'y.smd'), '---\nsmd: 2\ntitle: Y\n---\n\n## Good {#good}\nHelpful target.\n\n## Noisy {#noisy}\nIrrelevant target.\n');

    const engine = new AdaptiveGraphEngine(root, { ignoreDecayStreakThreshold: 3 });
    try {
      engine.reindexWorkspace({ force: true });
      const goodEdge = computeEdgeId('x.smd#start', 'y.smd#good', 'REFERENCES');
      const noisyEdge = computeEdgeId('x.smd#start', 'y.smd#noisy', 'REFERENCES');

      // 3 sessions where `goodEdge` is cited and `noisyEdge` is ignored triggers implicit -0.05 decay on `noisyEdge`
      let events = engine.recordCandidateOutcomeSync('s1', [goodEdge, noisyEdge], [goodEdge]);
      assert.equal(events.length, 1);
      events = engine.recordCandidateOutcomeSync('s2', [goodEdge, noisyEdge], [goodEdge]);
      assert.equal(events.length, 1);
      events = engine.recordCandidateOutcomeSync('s3', [goodEdge, noisyEdge], [goodEdge]);
      assert.equal(events.length, 2, '3rd consecutive ignore emits implicit -0.05 decay signal');

      // Explicit strong negative decay sinks noisyEdge below 0.25 retrieval cutoff
      for (let i = 0; i < 8; i++) {
        engine.recordFeedbackSync(`neg-${i}`, [{ edgeId: noisyEdge, signal: -1.0 }]);
      }
      const ranked = engine.retrieveContextSync('x.smd#start', { hops: 1, minWeight: 0.25 });
      assert.ok(ranked.some((r) => r.nodeId === 'y.smd#good'));
      assert.ok(!ranked.some((r) => r.nodeId === 'y.smd#noisy'), 'decayed noisy edge pruned from top-K');
      assert.ok(engine.counts().feedbackEvents >= 12);
    } finally {
      engine.close();
    }
  });
});

test('NFR-3 benchmark: 2-hop weighted Recursive CTE traversal across 10,000 sections executes in < 25 ms p95', async () => {
  await withTempWorkspace(async (root) => {
    const engine = new AdaptiveGraphEngine(root);
    try {
      const conn = engine.open();
      const now = Date.now();
      const totalFiles = 500;
      const sectionsPerFile = 20; // 500 * 20 = 10,000 sections

      conn.exec('BEGIN TRANSACTION;');
      const insFile = conn.prepare('INSERT INTO files (file_path, file_hash, last_indexed_at) VALUES (?, ?, ?)');
      const insNode = conn.prepare(
        `INSERT INTO nodes (node_id, file_path, heading_level, heading_title, section_slug, content_hash, content_preview, start_line, end_line, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insEdge = conn.prepare(
        `INSERT INTO edges (edge_id, source_id, target_id, edge_type, base_weight, current_weight, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let f = 0; f < totalFiles; f++) {
        const fp = `docs/doc-${f}.smd`;
        insFile.run(fp, `fh-${f}`, now);
        for (let s = 0; s < sectionsPerFile; s++) {
          const nid = `${fp}#sec-${s}`;
          insNode.run(nid, fp, s === 0 ? 1 : 2, `Section ${f}-${s}`, `sec-${s}`, `ch-${f}-${s}`, 'Preview', s * 10 + 1, s * 10 + 9, now);
        }
      }
      for (let f = 0; f < totalFiles; f++) {
        const fp = `docs/doc-${f}.smd`;
        for (let s = 0; s < sectionsPerFile; s++) {
          const nid = `${fp}#sec-${s}`;
          if (s > 0) {
            const prev = `${fp}#sec-${s - 1}`;
            insEdge.run(`e-next-${f}-${s}`, prev, nid, 'NEXT_SECTION', 0.85, 0.85, now);
          }
          // Cross-document links (out-degree ~2-3 per node => ~25,000 total edges)
          const peerF1 = (f + 1) % totalFiles;
          const peerS1 = (s * 3 + 1) % sectionsPerFile;
          insEdge.run(`e-ref1-${f}-${s}`, nid, `docs/doc-${peerF1}.smd#sec-${peerS1}`, 'REFERENCES', 0.85, 0.85, now);
          if (s % 2 === 0) {
            const peerF2 = (f + 7) % totalFiles;
            const peerS2 = (s + 5) % sectionsPerFile;
            insEdge.run(`e-sem-${f}-${s}`, nid, `docs/doc-${peerF2}.smd#sec-${peerS2}`, 'SEMANTIC', 0.74, 0.74, now);
          }
        }
      }
      conn.exec('COMMIT;');

      assert.equal(engine.counts().nodes, 10_000);

      // Warm up prepared statement / SQLite page cache once, then measure 25 2-hop traversals
      engine.retrieveContextSync('docs/doc-0.smd#sec-0', { hops: 2, topK: 10, minWeight: 0.25 });

      const samples: number[] = [];
      for (let i = 0; i < 25; i++) {
        const seed = `docs/doc-${(i * 19) % totalFiles}.smd#sec-${(i * 3) % sectionsPerFile}`;
        const t0 = performance.now();
        const res = engine.retrieveContextSync(seed, { hops: 2, topK: 10, minWeight: 0.25 });
        const dt = performance.now() - t0;
        assert.ok(res.length > 0);
        samples.push(dt);
      }
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.floor(samples.length * 0.95)]!;
      assert.ok(p95 < 25, `Expected 2-hop p95 < 25 ms across 10,000 sections, measured ${p95.toFixed(2)} ms`);
    } finally {
      engine.close();
    }
  });
});

test('CLI commands: smd graph init, index, query, feedback, and inspect work end-to-end', async () => {
  await withTempWorkspace(async (root) => {
    fs.writeFileSync(path.join(root, 'one.smd'), '---\nsmd: 2\ntitle: One\n---\n\n## Intro {#intro}\nLinks to [Two](two.smd#details).\n');
    fs.writeFileSync(path.join(root, 'two.smd'), '---\nsmd: 2\ntitle: Two\n---\n\n## Details {#details}\nTarget details.\n');

    const runCli = (argv: string[]) => {
      let stdout = '';
      let stderr = '';
      const code = runGraphSubcommand(parseArgs(['graph', ...argv]), {
        out: (t) => { stdout += t; },
        err: (t) => { stderr += t; },
      });
      return { code, stdout, stderr };
    };

    const initRes = runCli(['init', '--dir', root, '--json']);
    assert.equal(initRes.code, 0, initRes.stderr);
    const initJson = JSON.parse(initRes.stdout);
    assert.equal(initJson.filesIndexed, 2);

    const queryRes = runCli(['query', 'one.smd#intro', '--dir', root, '--hops', '2', '--json']);
    assert.equal(queryRes.code, 0, queryRes.stderr);
    const queryJson = JSON.parse(queryRes.stdout);
    assert.ok(Array.isArray(queryJson) && queryJson.length >= 1);
    const edgeId = queryJson[0].traversedEdgeIds[0];
    assert.ok(typeof edgeId === 'string' && edgeId.length > 0);

    const fbRes = runCli(['feedback', '--dir', root, '--edge', edgeId, '--signal', '+1', '--json']);
    assert.equal(fbRes.code, 0, fbRes.stderr);
    const fbJson = JSON.parse(fbRes.stdout);
    assert.ok(fbJson.newWeight > fbJson.previousWeight);

    const inspRes = runCli(['inspect', path.join(root, 'one.smd'), '--dir', root, '--json']);
    assert.equal(inspRes.code, 0, inspRes.stderr);
    const inspJson = JSON.parse(inspRes.stdout);
    assert.equal(inspJson.tracked, true);
    assert.ok(inspJson.crossDocumentEdges.length >= 1);

    const forceRes = runCli(['index', '--dir', root, '--force', '--json']);
    assert.equal(forceRes.code, 0, forceRes.stderr);
    assert.equal(JSON.parse(forceRes.stdout).mode, 'atomic-force');
  });
});

test('parseAdaptiveDocument isolates parent section content_hash from child subsection edits', () => {
  const v1 = parseAdaptiveDocument('doc.smd', '# Main\nParent text.\n\n## Sub\nChild v1.\n');
  const v2 = parseAdaptiveDocument('doc.smd', '# Main\nParent text.\n\n## Sub\nChild v2 edited.\n');
  const main1 = v1.nodes.find((n) => n.sectionSlug === 'main')!;
  const main2 = v2.nodes.find((n) => n.sectionSlug === 'main')!;
  const sub1 = v1.nodes.find((n) => n.sectionSlug === 'sub')!;
  const sub2 = v2.nodes.find((n) => n.sectionSlug === 'sub')!;
  assert.equal(main1.contentHash, main2.contentHash, 'parent H1 hash stays unchanged when H2 child changes');
  assert.notEqual(sub1.contentHash, sub2.contentHash, 'edited H2 child hash updates');
});

test('Retrieval integration: audience isolation ({agent=skip} & :::human), free-text depth=0 seeds, --context agentView, session decay, and MCP read/graph', async () => {
  await withTempWorkspace(async (root) => {
    fs.writeFileSync(
      path.join(root, 'arch.smd'),
      [
        '---',
        'smd: 2',
        'title: Storage Architecture',
        'tags: [sqlite, wal]',
        '---',
        '',
        ':::agent',
        'Always enable foreign_keys = ON before mutating edges.',
        ':::',
        '',
        '## WAL Concurrency {#wal-concurrency}',
        'SQLite WAL mode allows concurrent multi-session readers with busy_timeout 5000.',
        'See [Query Planner](planner.smd#cte-traversal) and [Fallback Notes](fallback.smd#legacy-notes).',
        '',
        ':::human',
        'CONFIDENTIAL_HUMAN_ONLY_NOTE_DO_NOT_LEAK',
        ':::',
        '',
        '## Private Brainstorming {agent=skip}',
        'TOP_SECRET_SKIPPED_SECTION_TOKEN',
        '',
        '### Nested Private Subheading',
        'NESTED_SKIPPED_SUBSECTION_TOKEN',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(root, 'planner.smd'),
      [
        '---',
        'smd: 2',
        'title: Query Planner',
        'tags: [sqlite, cte]',
        '---',
        '',
        ':::danger Cycle Guard Required',
        'Every Recursive CTE must track visited_path to prevent infinite loops.',
        ':::',
        '',
        '## CTE Traversal {#cte-traversal}',
        'Weighted multi-hop Recursive CTE ranking over SQLite WAL edges.',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(root, 'fallback.smd'),
      [
        '---',
        'smd: 2',
        'title: Fallback Notes',
        '---',
        '',
        '## Legacy Notes {#legacy-notes}',
        'Unrelated historical fallback notes.',
      ].join('\n'),
    );

    const engine = new AdaptiveGraphEngine(root, { ignoreDecayStreakThreshold: 2 });
    try {
      engine.reindexWorkspace({ force: true });

      // 1. Audience isolation: {agent=skip} subtrees and :::human blocks never enter nodes or previews
      const allHits = engine.retrieveContextSync('TOP_SECRET_SKIPPED_SECTION_TOKEN CONFIDENTIAL_HUMAN_ONLY_NOTE_DO_NOT_LEAK', { hops: 2, topK: 10 });
      assert.equal(allHits.length, 0, 'people-only tokens must never match or be indexed');
      const archInspect = engine.inspectFile(path.join(root, 'arch.smd'));
      assert.ok(!archInspect.sections.some((s) => s.sectionSlug.includes('private')), '{agent=skip} sections and subsections are excluded');

      // 2. Free-text query retains direct depth=0 seed matches alongside depth>=1 multi-hop neighbors
      const freeTextHits = engine.retrieveContextSync('SQLite WAL mode concurrent readers', { hops: 2, topK: 10 });
      assert.ok(freeTextHits.some((h) => h.nodeId === 'arch.smd#wal-concurrency' && h.depth === 0), 'free-text search keeps direct depth=0 seed match');
      assert.ok(freeTextHits.some((h) => h.nodeId === 'planner.smd#cte-traversal' && h.depth >= 1), 'free-text search also expands multi-hop neighbors');

      // Explicit node_id seed still expands neighbors only (depth >= 1)
      const explicitHits = engine.retrieveContextSync('arch.smd#wal-concurrency', { hops: 1, topK: 10 });
      assert.ok(!explicitHits.some((h) => h.nodeId === 'arch.smd#wal-concurrency'), 'explicit node_id seed excludes depth=0 self');

      // 3. Budgeted rule-carrying agentView projection (`--context`) carries :::agent and :::danger safeguards
      const viewRes = engine.retrieveContextViewSync('SQLite WAL mode concurrent readers', { hops: 1, topK: 4, maxTokens: 1500 });
      assert.match(viewRes.text, /foreign_keys = ON/, 'carries :::agent instruction from arch.smd');
      assert.match(viewRes.text, /Cycle Guard Required/, 'carries :::danger constraint from planner.smd');
      assert.doesNotMatch(viewRes.text, /CONFIDENTIAL_HUMAN_ONLY_NOTE_DO_NOT_LEAK/);
      assert.doesNotMatch(viewRes.text, /TOP_SECRET_SKIPPED_SECTION_TOKEN/);

      // 4. Session candidate ignore-streak decay via `smd graph feedback --session <id> --signal accepted`
      const runCli = (argv: string[]) => {
        let stdout = '';
        let stderr = '';
        const code = runGraphSubcommand(parseArgs(['graph', ...argv]), {
          out: (t) => { stdout += t; },
          err: (t) => { stderr += t; },
        });
        return { code, stdout, stderr };
      };

      const weightOf = (eid: string) =>
        Number(engine.open().prepare('SELECT current_weight FROM edges WHERE edge_id = ?').get(eid)?.current_weight);
      const chosenEdge = computeEdgeId('arch.smd#wal-concurrency', 'planner.smd#cte-traversal', 'REFERENCES');
      const unchosenEdge = computeEdgeId('arch.smd#wal-concurrency', 'fallback.smd#legacy-notes', 'REFERENCES');
      const wBefore = weightOf(unchosenEdge);

      // Run 2 sessions retrieving both edges, accepting only `chosenEdge` in each session (threshold = 2)
      engine.retrieveContextSync('arch.smd#wal-concurrency', { hops: 1, topK: 10, sessionId: 'sess-1' });
      engine.recordSessionFeedbackSync('sess-1', [{ edgeId: chosenEdge, signal: 1.0 }]);
      engine.retrieveContextSync('arch.smd#wal-concurrency', { hops: 1, topK: 10, sessionId: 'sess-2' });
      const s2 = engine.recordSessionFeedbackSync('sess-2', [{ edgeId: chosenEdge, signal: 1.0 }]);

      assert.ok(s2.implicitDecay.some((ev) => ev.edgeId === unchosenEdge), 'untouched candidate edge decays automatically after ignore_streak threshold');
      assert.ok(weightOf(unchosenEdge) < wBefore, 'unchosen edge weight decreased');
      assert.ok(weightOf(chosenEdge) > 0.85, 'accepted edge weight increased');

      // Named `--signal accepted` and `--context` work through CLI subcommand
      const cliCtx = runCli(['query', 'SQLite WAL mode', '--dir', root, '--context']);
      assert.equal(cliCtx.code, 0, cliCtx.stderr);
      assert.match(cliCtx.stdout, /foreign_keys = ON/);
      const cliFb = runCli(['feedback', '--dir', root, '--edge', chosenEdge, '--signal', 'accepted', '--json']);
      assert.equal(cliFb.code, 0, cliFb.stderr);

      // 5. `adaptiveFollowAppendix` and MCP `read` + callable `graph` tool work while keeping tools/list < 500 tokens
      const appendix = adaptiveFollowAppendix(path.join(root, 'arch.smd'), ['wal-concurrency']);
      assert.match(appendix, /planner\.smd#cte-traversal/);

      const box = new Sandbox(root);
      const server = new McpServer({ name: 'smd', version: '8.0.0', tools: smdTools(box), instructions: serverInstructions() });
      const listed = ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as JsonRpcResponse).result as { tools: Array<{ name: string }> };
      const listTokens = Math.ceil((JSON.stringify(listed) + serverInstructions()).length / 4);
      assert.ok(listTokens < 500, `MCP tools/list + instructions stays < 500 tokens (got ${listTokens})`);

      const mcpRead = ((await server.handle({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'read', arguments: { file: 'arch.smd', sections: ['WAL Concurrency'] } },
      })) as JsonRpcResponse).result as { content: Array<{ text: string }> };
      assert.match(mcpRead.content[0]!.text, /Adaptive semantic graph neighbors/);
      assert.match(mcpRead.content[0]!.text, /planner\.smd#cte-traversal/);

      const mcpGraph = ((await server.handle({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'graph', arguments: { action: 'query', query: 'SQLite WAL mode', hops: 1 } },
      })) as JsonRpcResponse).result as { content: Array<{ text: string }> };
      assert.match(mcpGraph.content[0]!.text, /Cycle Guard Required/);
    } finally {
      engine.close();
    }
  });
});

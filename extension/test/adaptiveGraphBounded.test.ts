import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { roundWeight } from '../src/core/adaptiveGraphModel';
import { AdaptiveGraphEngine } from '../src/services/adaptiveGraphStore';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-v9-r8-'));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test('R8 / AC19: 50 seeded 2-hop best-first queries on 10,000-section corpus complete with p95 < 25 ms', async () => {
  await withTempDir((root) => {
    const engine = new AdaptiveGraphEngine(root);
    try {
      const conn = engine.open();
      const now = Date.now();
      const totalFiles = 500;
      const sectionsPerFile = 20; // 10,000 sections

      conn.exec('BEGIN TRANSACTION;');
      const insFile = conn.prepare('INSERT INTO files (file_path, file_hash, last_indexed_at) VALUES (?, ?, ?)');
      const insNode = conn.prepare(
        `INSERT INTO nodes (node_id, file_path, heading_level, heading_title, section_slug, content_hash, content_preview, body_text, start_line, end_line, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          insNode.run(nid, fp, s === 0 ? 1 : 2, `Section ${f}-${s}`, `sec-${s}`, `ch-${f}-${s}`, 'Preview', 'Body', s * 10 + 1, s * 10 + 9, now);
        }
      }
      // Populate bounded inferred edges (24 per node) + structural edges => ~260,000 edges across 10,000 nodes
      for (let f = 0; f < totalFiles; f++) {
        const fp = `docs/doc-${f}.smd`;
        for (let s = 0; s < sectionsPerFile; s++) {
          const nid = `${fp}#sec-${s}`;
          if (s > 0) {
            insEdge.run(`e-next-${f}-${s}`, `${fp}#sec-${s - 1}`, nid, 'NEXT_SECTION', 0.85, 0.85, now);
          }
          insEdge.run(`e-ref-${f}-${s}`, nid, `docs/doc-${(f + 1) % totalFiles}.smd#sec-${(s + 1) % sectionsPerFile}`, 'REFERENCES', 0.85, 0.85, now);
          for (let m = 0; m < 24; m++) {
            const peerF = (f + m + 2) % totalFiles;
            const peerS = (s + m * 3) % sectionsPerFile;
            const w = roundWeight(0.80 - m * 0.005);
            insEdge.run(`e-inf-${f}-${s}-${m}`, nid, `docs/doc-${peerF}.smd#sec-${peerS}`, 'SHARES_CONCEPT', w, w, now);
          }
        }
      }
      conn.exec('COMMIT;');

      assert.equal(engine.counts().nodes, 10_000);
      engine.retrieveContextSync('docs/doc-0.smd#sec-0', { hops: 2, topK: 10, minWeight: 0.25 });

      const samples: number[] = [];
      for (let i = 0; i < 50; i++) {
        const seed = `docs/doc-${(i * 11) % totalFiles}.smd#sec-${(i * 3) % sectionsPerFile}`;
        const t0 = performance.now();
        const res = engine.retrieveContextSync(seed, { hops: 2, topK: 10, minWeight: 0.25 });
        const dt = performance.now() - t0;
        assert.equal(res.length, 10);
        samples.push(dt);
      }
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
      assert.ok(p95 < 25, `AC19 failed: expected 2-hop p95 < 25 ms on 10,000 sections, measured ${p95.toFixed(2)} ms`);
    } finally {
      engine.close();
    }
  });
});

test('R8 / AC20: best-first traversal returns exact same node ids and scores as v8.0.0 recursive CTE', async () => {
  await withTempDir((root) => {
    const docs: Record<string, string> = {
      'a.smd': '---\nsmd: 2\ntitle: A\ntags: [core, net]\n---\n\n## S1 {#s1}\nSee [B1](b.smd#s1) and [C1](c.smd#s1).\n',
      'b.smd': '---\nsmd: 2\ntitle: B\ntags: [core, net]\n---\n\n## S1 {#s1}\nSee [C1](c.smd#s1) and [D1](d.smd#s1).\n',
      'c.smd': '---\nsmd: 2\ntitle: C\ntags: [core, storage]\n---\n\n## S1 {#s1}\nSee [D1](d.smd#s1) and [A1](a.smd#s1).\n',
      'd.smd': '---\nsmd: 2\ntitle: D\ntags: [storage]\n---\n\n## S1 {#s1}\nTerminal section with `SQLite` `WAL` `CTE`.\n',
    };
    for (const [k, v] of Object.entries(docs)) fs.writeFileSync(path.join(root, k), v);

    const engine = new AdaptiveGraphEngine(root);
    try {
      engine.reindexWorkspace({ force: true });
      const conn = engine.open();

      const edgePenaltySql = `CASE WHEN e.edge_type IN ('APPLIES_TO','DEPENDS_ON','INCLUDES','VERIFIES','SUPPORTS','CONTRADICTS','SUPERSEDES','REFERENCES') THEN 0 WHEN e.edge_type IN ('PARENT_OF','CHILD_OF','NEXT_SECTION') THEN 2 ELSE 1 END`;
      const runV8Cte = (seedId: string, maxHops: number, topK: number, bidirectional: boolean) => {
        const sql = bidirectional
          ? `WITH RECURSIVE
             traversal(node_id, path_score, edge_penalty, depth, visited_path) AS (
               SELECT ?, 1.0, 0, 0, '|' || ? || '|'
               UNION ALL
               SELECT CASE WHEN e.source_id = t.node_id THEN e.target_id ELSE e.source_id END,
                      t.path_score * e.current_weight * 0.85,
                      t.edge_penalty + (${edgePenaltySql}),
                      t.depth + 1,
                      t.visited_path || (CASE WHEN e.source_id = t.node_id THEN e.target_id ELSE e.source_id END) || '|'
               FROM traversal t JOIN edges e ON (e.source_id = t.node_id OR e.target_id = t.node_id)
               WHERE t.depth < ? AND e.current_weight >= 0.25
                 AND instr(t.visited_path, '|' || (CASE WHEN e.source_id = t.node_id THEN e.target_id ELSE e.source_id END) || '|') = 0
             ),
             ranked AS (
               SELECT node_id, path_score, edge_penalty, depth, ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY path_score DESC, edge_penalty ASC, depth ASC) AS rn
               FROM traversal WHERE depth >= 1
             )
             SELECT node_id, path_score FROM ranked WHERE rn = 1 ORDER BY path_score DESC, edge_penalty ASC, depth ASC, node_id ASC LIMIT ?`
          : `WITH RECURSIVE
             traversal(node_id, path_score, edge_penalty, depth, visited_path) AS (
               SELECT ?, 1.0, 0, 0, '|' || ? || '|'
               UNION ALL
               SELECT e.target_id, t.path_score * e.current_weight * 0.85, t.edge_penalty + (${edgePenaltySql}), t.depth + 1, t.visited_path || e.target_id || '|'
               FROM traversal t JOIN edges e ON e.source_id = t.node_id
               WHERE t.depth < ? AND e.current_weight >= 0.25 AND instr(t.visited_path, '|' || e.target_id || '|') = 0
             ),
             ranked AS (
               SELECT node_id, path_score, edge_penalty, depth, ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY path_score DESC, edge_penalty ASC, depth ASC) AS rn
               FROM traversal WHERE depth >= 1
             )
             SELECT node_id, path_score FROM ranked WHERE rn = 1 ORDER BY path_score DESC, edge_penalty ASC, depth ASC, node_id ASC LIMIT ?`;
        return conn.prepare(sql).all(seedId, seedId, maxHops, topK).map((r) => ({
          nodeId: String(r.node_id),
          score: roundWeight(Number(r.path_score)),
        }));
      };

      for (const seed of ['a.smd#s1', 'b.smd#s1', 'c.smd#s1']) {
        for (const hops of [1, 2, 3]) {
          for (const bi of [false, true]) {
            const expected = runV8Cte(seed, hops, 8, bi);
            const actual = engine.retrieveContextSync(seed, { hops, topK: 8, minWeight: 0.25, bidirectional: bi }).map((r) => ({
              nodeId: r.nodeId,
              score: r.relevanceScore,
            }));
            assert.deepEqual(actual, expected, `AC20 mismatch for seed=${seed} hops=${hops} bi=${bi}`);
          }
        }
      }
    } finally {
      engine.close();
    }
  });
});

test('R8 / AC21 + NFR-4: bounded Top-M inferred edge set matches clean crawl after incremental edits and deletions', async () => {
  await withTempDir(async (rootInc) => {
    await withTempDir((rootClean) => {
      // Configure small Top-M = 2 so edits actively trigger evictions and refills across peers!
      const cfg = JSON.stringify({ graph: { maxInferredEdgesPerNode: 2, conceptMinShared: 2 } });
      fs.writeFileSync(path.join(rootInc, 'smd.config.json'), cfg);
      fs.writeFileSync(path.join(rootClean, 'smd.config.json'), cfg);

      const files: Record<string, string> = {
        'f0.smd': '---\nsmd: 2\ntitle: F0\ntags: [shared]\n---\n\n## S {#s}\nUses `ALPHA` `BETA` `GAMMA` `DELTA`.\n',
        'f1.smd': '---\nsmd: 2\ntitle: F1\ntags: [shared]\n---\n\n## S {#s}\nUses `ALPHA` `BETA`.\n',
        'f2.smd': '---\nsmd: 2\ntitle: F2\ntags: [shared]\n---\n\n## S {#s}\nUses `ALPHA` `BETA` `GAMMA`.\n',
        'f3.smd': '---\nsmd: 2\ntitle: F3\ntags: [shared]\n---\n\n## S {#s}\nUses `ALPHA` `BETA` `GAMMA` `DELTA`.\n',
        'f4.smd': '---\nsmd: 2\ntitle: F4\ntags: [shared]\n---\n\n## S {#s}\n:::constraint{#R1 applies-to="f0.smd#s"}\nRule.\n:::\nUses `ALPHA` `BETA` `GAMMA` `DELTA` `EPSILON`.\n',
      };
      for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(rootInc, k), v);

      const inc = new AdaptiveGraphEngine(rootInc);
      try {
        inc.reindexWorkspace({ force: true });

        // Verify Top-M bound <= 2 outgoing inferred edges per node
        const maxOut = Number(
          inc.open()
            .prepare("SELECT MAX(c) AS m FROM (SELECT COUNT(*) AS c FROM edges WHERE edge_type IN ('SHARES_CONCEPT','SEMANTIC') GROUP BY source_id)")
            .get()?.m ?? 0,
        );
        assert.ok(maxOut <= 2, `expected <= 2 inferred edges per node, got ${maxOut}`);

        // Edit f1.smd to become the strongest match for f0.smd (evicting a weaker peer from f0.smd's Top-2)
        const editedF1 = '---\nsmd: 2\ntitle: F1\ntags: [shared]\n---\n\n## S {#s}\nUses `ALPHA` `BETA` `GAMMA` `DELTA` `EPSILON`.\n';
        fs.writeFileSync(path.join(rootInc, 'f1.smd'), editedF1);
        inc.onFileWriteSync(path.join(rootInc, 'f1.smd'), editedF1);

        // Delete f3.smd (peers that pointed to f3.smd must deterministically refill their Top-2)
        fs.unlinkSync(path.join(rootInc, 'f3.smd'));
        inc.deleteTrackedFileSync(path.join(rootInc, 'f3.smd'));

        // Mirror final files into rootClean and run clean bootstrap
        for (const f of fs.readdirSync(rootInc)) {
          if (f.endsWith('.smd')) fs.copyFileSync(path.join(rootInc, f), path.join(rootClean, f));
        }
        const clean = new AdaptiveGraphEngine(rootClean);
        try {
          clean.reindexWorkspace({ force: true });
          const dumpEdges = (e: AdaptiveGraphEngine) =>
            e.open().prepare('SELECT edge_id, source_id, target_id, edge_type, base_weight FROM edges ORDER BY edge_id').all();
          assert.deepEqual(dumpEdges(inc), dumpEdges(clean), 'AC21: incremental bounded edge set must equal clean crawl edge for edge');
        } finally {
          clean.close();
        }
      } finally {
        inc.close();
      }
    });
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from '../src/cliOptions';
import { GRAPH_HELP, runGraphSubcommand } from '../src/cli/graphCommand';
import type { CarriedRuleRecord, ContextRankedSection } from '../src/core/adaptiveGraphModel';
import { Sandbox, serverInstructions, smdTools } from '../src/mcp';
import { McpServer, type JsonRpcResponse } from '../src/mcpProtocol';
import { AdaptiveGraphEngine } from '../src/services/adaptiveGraphStore';

function withTempDir(fn: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-graph-ctx-fixes-'));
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

function writeFourFileFixture(root: string): void {
  fs.writeFileSync(
    path.join(root, 'gateway.smd'),
    [
      '---',
      'smd: 2',
      'title: API Gateway',
      '---',
      '',
      '## Route {#route}',
      'Forwards requests to [Login Endpoint](service.smd#endpoint) and [Charge](billing.smd#charge).',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(
    path.join(root, 'service.smd'),
    [
      '---',
      'smd: 2',
      'title: Auth Service',
      '---',
      '',
      '## Login Endpoint {#endpoint}',
      'Validates incoming tokens.',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(
    path.join(root, 'policy.smd'),
    [
      '---',
      'smd: 2',
      'title: Security Policy',
      '---',
      '',
      '## Token Rules {#rules}',
      '',
      ':::constraint{#C-POL-1 applies-to="service.smd#endpoint"}',
      'MUST validate JWT audience claim on every request.',
      ':::',
    ].join('\n') + '\n',
  );
  fs.writeFileSync(
    path.join(root, 'billing.smd'),
    [
      '---',
      'smd: 2',
      'title: Billing',
      '---',
      '',
      ':::danger Idempotency Key Required',
      'Never retry a charge without an idempotency key.',
      ':::',
      '',
      '## Charge {#charge}',
      'Processes payment charges.',
    ].join('\n') + '\n',
  );
}

test('R1 (AC1, AC2): identifier context query returns queried section at depth 0 with governing applies-to rules in CLI and MCP', async () => {
  await withTempDir(async (root) => {
    writeFourFileFixture(root);
    const init = JSON.parse(runCli(['init', '--dir', root, '--json']).stdout) as {
      filesIndexed: number;
      totalNodes: number;
      totalEdges: number;
    };
    assert.equal(init.filesIndexed, 4);
    assert.equal(init.totalNodes, 8);
    assert.equal(init.totalEdges, 11);

    // AC1: smd graph query "service.smd#endpoint" --context --json
    const res = runCli(['query', 'service.smd#endpoint', '--dir', root, '--context', '--json']);
    assert.equal(res.code, 0, res.stderr);
    const parsed = JSON.parse(res.stdout) as {
      sections: ContextRankedSection[];
      carriedRules: CarriedRuleRecord[];
      text: string;
    };

    const seed = parsed.sections.find((s) => s.nodeId === 'service.smd#endpoint');
    assert.ok(seed, 'sections must include service.smd#endpoint');
    assert.equal(seed.depth, 0);
    assert.equal(seed.delivered, true);

    const rule = parsed.carriedRules.find((r) => r.id === 'C-POL-1');
    assert.ok(rule, 'carriedRules must include C-POL-1');
    assert.equal(rule.file, 'policy.smd');
    assert.equal(rule.line, 8);

    const constraintIdx = parsed.text.indexOf('MUST validate JWT audience claim on every request.');
    const bodyIdx = parsed.text.indexOf('Validates incoming tokens.');
    assert.ok(constraintIdx >= 0, 'rendered text must include C-POL-1 constraint');
    assert.ok(bodyIdx > constraintIdx, 'C-POL-1 constraint must appear before Login Endpoint body');

    // AC2: MCP graph tool with {"action":"query","query":"service.smd#endpoint"}
    const box = new Sandbox(root);
    const server = new McpServer({
      name: 'smd',
      version: '9.0.0',
      tools: smdTools(box, { allowGraph: true }),
      instructions: serverInstructions({ allowGraph: true }),
    });
    const mcpReply = ((await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'graph', arguments: { action: 'query', query: 'service.smd#endpoint' } },
    })) as JsonRpcResponse).result as { content: Array<{ text: string }> };
    assert.match(mcpReply.content[0]!.text, /C-POL-1/);
    assert.match(mcpReply.content[0]!.text, /MUST validate JWT audience claim on every request\./);
  });
});

test('R2 (AC3): cross-file rule is delivered when a context query returns only the document root or an ancestor section', async () => {
  await withTempDir((root) => {
    writeFourFileFixture(root);
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    // Force neighbours-only (--no-seed) on service.smd#endpoint so the sole returned node is `service.smd` (the document root)
    const rootOnly = runCli(['query', 'service.smd#endpoint', '--dir', root, '--hops', '1', '--top-k', '1', '--context', '--no-seed', '--json']);
    assert.equal(rootOnly.code, 0, rootOnly.stderr);
    const parsed = JSON.parse(rootOnly.stdout) as {
      sections: ContextRankedSection[];
      carriedRules: CarriedRuleRecord[];
      text: string;
    };
    assert.deepEqual(parsed.sections.map((s) => s.nodeId), ['service.smd']);
    assert.match(parsed.text, /## Login Endpoint/);
    assert.match(parsed.text, /C-POL-1/);
    assert.match(parsed.text, /MUST validate JWT audience claim on every request\./);
    assert.ok(parsed.carriedRules.some((r) => r.id === 'C-POL-1' && r.file === 'policy.smd'));
  });
});

test('R3, R4, R5 (AC4, AC5, AC6, AC7, AC8): per-section Pass 2 budget, author-link tie-break over structural edges, and JSON delivered/omitted fields on repo docs', async () => {
  await withTempDir((scratch) => {
    const repoDocs = path.resolve(__dirname, '..', '..', 'docs');
    const docsCopy = path.join(scratch, 'docs');
    fs.cpSync(repoDocs, docsCopy, { recursive: true });

    assert.equal(runCli(['init', '--dir', docsCopy]).code, 0);

    // AC4 & AC8: reference/features.md#syntax-highlighting-with-tree-sitter under 2,000-token budget
    const ac4Res = runCli([
      'query',
      'reference/features.md#syntax-highlighting-with-tree-sitter',
      '--dir', docsCopy,
      '--hops', '2',
      '--top-k', '8',
      '--context',
      '--max-tokens', '2000',
      '--json',
    ]);
    assert.equal(ac4Res.code, 0, ac4Res.stderr);
    const ac4 = JSON.parse(ac4Res.stdout) as { sections: ContextRankedSection[]; text: string; tokens: number };

    const editorsTarget = ac4.sections.find((s) => s.nodeId === 'guides/editors.md#syntax-highlighting-with-tree-sitter');
    assert.ok(editorsTarget, 'guides/editors.md#syntax-highlighting-with-tree-sitter must be ranked');
    assert.equal(editorsTarget.delivered, true, 'AC4: 12-line linked section must be delivered in full');
    assert.doesNotMatch(ac4.text, /\[graph section omitted \(budget\): guides\/editors\.md#syntax-highlighting-with-tree-sitter/);

    // AC8: omitted sections carry delivered: false & omitted: "budget"; delivered sections carry delivered: true
    const omittedSections = ac4.sections.filter((s) => !s.delivered);
    assert.ok(omittedSections.length >= 1, 'AC8: large structural sections must be omitted under 2000 tokens');
    for (const s of ac4.sections) {
      assert.equal(typeof s.nodeId, 'string');
      assert.equal(typeof s.filePath, 'string');
      assert.equal(typeof s.headingLevel, 'number');
      assert.equal(typeof s.startLine, 'number');
      assert.equal(typeof s.endLine, 'number');
      assert.equal(typeof s.relevanceScore, 'number');
      assert.equal(typeof s.depth, 'number');
      assert.ok(Array.isArray(s.traversedEdgeIds));
      assert.equal(typeof s.delivered, 'boolean');
      if (!s.delivered) {
        assert.equal(s.omitted, 'budget');
      } else {
        assert.equal(s.omitted, undefined);
      }
    }

    // AC5 & AC6: guides/spec-driven.md#prompts-that-work under 2,000-token budget
    const ac5Res = runCli([
      'query',
      'guides/spec-driven.md#prompts-that-work',
      '--dir', docsCopy,
      '--hops', '2',
      '--top-k', '8',
      '--context',
      '--max-tokens', '2000',
      '--json',
    ]);
    assert.equal(ac5Res.code, 0, ac5Res.stderr);
    const ac5 = JSON.parse(ac5Res.stdout) as { sections: ContextRankedSection[]; text: string };

    const idxLinked = ac5.sections.findIndex((s) => s.nodeId === 'guides/install.md#set-up-an-ai-agent');
    const idxParent = ac5.sections.findIndex((s) => s.nodeId === 'guides/spec-driven.md#spec-driven-work-with-semantic-markdown');
    assert.ok(idxLinked >= 0, 'guides/install.md#set-up-an-ai-agent must be in sections');
    assert.ok(idxParent >= 0, 'guides/spec-driven.md#spec-driven-work-with-semantic-markdown must be in sections');
    assert.ok(idxLinked < idxParent, `AC6: linked section (idx ${idxLinked}) must precede structural parent (idx ${idxParent})`);
    assert.equal(ac5.sections[idxLinked]!.delivered, true, 'AC5: 4-line linked section must be delivered in full');
    assert.doesNotMatch(ac5.text, /\[graph section omitted \(budget\): guides\/install\.md#set-up-an-ai-agent/);

    // AC7: Across identifier queries on docs/ with cross-file section REFERENCES, every ranked linked section that fits remaining budget is delivered
    const eng = new AdaptiveGraphEngine(docsCopy);
    try {
      const refEdges = eng.open().prepare(
        `SELECT e.source_id, e.target_id, ns.file_path AS sf, nt.file_path AS tf, nt.start_line, nt.end_line
         FROM edges e
         JOIN nodes ns ON e.source_id = ns.node_id
         JOIN nodes nt ON e.target_id = nt.node_id
         WHERE e.edge_type = 'REFERENCES' AND ns.file_path != nt.file_path AND nt.heading_level > 0`,
      ).all();
      assert.ok(refEdges.length >= 20, `expected >= 20 cross-file section links in docs/, found ${refEdges.length}`);

      const bySource = new Map<string, string[]>();
      for (const r of refEdges) {
        const src = String(r.source_id);
        const dst = String(r.target_id);
        const arr = bySource.get(src) ?? [];
        arr.push(dst);
        bySource.set(src, arr);
      }

      for (const [srcId, targets] of bySource) {
        const view = eng.retrieveContextViewSync(srcId, { hops: 2, topK: 8, maxTokens: 2000 });
        for (const dstId of targets) {
          const hit = view.sections.find((s) => s.nodeId === dstId);
          if (!hit) continue;
          // Every linked section ranked within top-8 whose small range fits remaining budget after earlier higher-ranked items must be delivered
          const lineSpan = hit.endLine - hit.startLine + 1;
          if (lineSpan <= 40 && view.tokens < 1600) {
            assert.equal(hit.delivered, true, `AC7: short linked section ${dstId} (${lineSpan} lines) from ${srcId} should be delivered`);
          }
        }
      }
    } finally {
      eng.close();
    }
  });
});

test('R6 (AC9, AC10): CLI help states applied defaults without "Recursive CTE", and CLI --context matches MCP query output', async () => {
  assert.match(GRAPH_HELP, /\[--top-k 8\]/);
  assert.match(GRAPH_HELP, /\[--max-tokens 2000\]/);
  assert.doesNotMatch(GRAPH_HELP, /Recursive CTE/i);

  await withTempDir(async (root) => {
    writeFourFileFixture(root);
    assert.equal(runCli(['init', '--dir', root]).code, 0);

    const cliOut = runCli(['query', 'gateway.smd#route', '--dir', root, '--context']);
    assert.equal(cliOut.code, 0, cliOut.stderr);

    const box = new Sandbox(root);
    const server = new McpServer({
      name: 'smd',
      version: '9.0.0',
      tools: smdTools(box, { allowGraph: true }),
      instructions: serverInstructions({ allowGraph: true }),
    });
    const mcpReply = ((await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'graph', arguments: { action: 'query', query: 'gateway.smd#route' } },
    })) as JsonRpcResponse).result as { content: Array<{ text: string }> };

    assert.equal(cliOut.stdout, mcpReply.content[0]!.text, 'AC10: CLI --context and MCP default query must return identical text and token count');
  });
});

test('R7 (AC11): incremental single-file sync after adding a section is fast and matches a clean crawl edge-for-edge', async () => {
  await withTempDir(async (dirInc) => {
    await withTempDir((dirClean) => {
      for (let f = 0; f < 50; f++) {
        const cluster = f % 10;
        const lines = ['---', 'smd: 2', `title: Doc ${f}`, `tags: [topic-${cluster}]`, '---', ''];
        for (let s = 0; s < 19; s++) {
          lines.push(`## Section ${f}-${s} {#s-${f}-${s}}`);
          lines.push(`Service \`mod_${s % 8}\` in cluster_${cluster} validates \`JWT\` tokens.`);
          lines.push('');
        }
        const content = lines.join('\n');
        fs.writeFileSync(path.join(dirInc, `doc-${f}.smd`), content);
        fs.writeFileSync(path.join(dirClean, `doc-${f}.smd`), content);
      }

      assert.equal(runCli(['init', '--dir', dirInc]).code, 0);

      const addedSection = '\n## New Section {#new-sec}\nAdded section for `mod_0` and `JWT` in cluster_0.\n';
      fs.appendFileSync(path.join(dirInc, 'doc-0.smd'), addedSection);
      fs.appendFileSync(path.join(dirClean, 'doc-0.smd'), addedSection);

      const t0 = performance.now();
      assert.equal(runCli(['index', '--dir', dirInc]).code, 0);
      const syncMs = performance.now() - t0;
      // ~115 ms standalone; allow up to 2000 ms under 24-worker parallel test runner contention
      assert.ok(syncMs < 2000, `expected 1,000-section single-file sync < 2000 ms, took ${syncMs.toFixed(1)} ms`);

      assert.equal(runCli(['init', '--dir', dirClean]).code, 0);

      const e1 = new AdaptiveGraphEngine(dirInc);
      const e2 = new AdaptiveGraphEngine(dirClean);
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

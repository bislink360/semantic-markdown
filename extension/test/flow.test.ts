import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  agentView,
  applyFixes,
  DocumentGraph,
  estimateTokens,
  FLOW_ICON_PATHS,
  FLOW_KIND_SPECS,
  FLOW_KINDS,
  FLOW_PRIMARY_KINDS,
  FLOW_SUBRESOURCE_KINDS,
  flowToMermaid,
  layoutFlowScope,
  parseFlowBlock,
  projectFlowScope,
  queryDocuments,
  querySmd,
  renderSmd,
  renderStandaloneHtml,
  smdToMarkdown,
  validateSmd,
} from '../src/core';
import { smdToConfluence, smdToNotion } from '../src/core/experimental';
import { smdToDocx } from '../src/core/docxWriter';
import { idUses, renameIdEdits } from '../src/core/idRefs';
import { completionsAt, hoverAt } from '../src/lspAssist';

test('R15 / D3: 58 vendor-independent component archetypes (52 L2 + 6 L3) with < 8 KB pure-SVG icon sprite', () => {
  assert.equal(FLOW_KINDS.length, 58);
  assert.equal(FLOW_PRIMARY_KINDS.length, 52);
  assert.equal(FLOW_SUBRESOURCE_KINDS.length, 6);

  let totalBytes = 0;
  for (const kind of FLOW_KINDS) {
    const path = FLOW_ICON_PATHS[kind];
    assert.ok(path && path.length > 10, `Missing SVG glyph for kind="${kind}"`);
    assert.ok(FLOW_KIND_SPECS[kind].mermaidShape.length > 0);
    totalBytes += Buffer.byteLength(path, 'utf8');
  }
  assert.ok(totalBytes < 8192, `58-icon SVG sprite paths must weigh < 8 KB (got ${totalBytes} bytes)`);
});

test('R1 / AC1: arbitrary-depth NodePath (a.b.c) parsing, implicit ancestor synthesis, attrs/value and flow/unknown-node --fix', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: AC1 Flow Check',
    '---',
    '',
    '```flow title="AC1"',
    'gw "Edge Gateway" {kind=gatway stage=ingest}',
    'kafka "Event Bus" {kind=bus stage=process}',
    'platform.kafka.orders "orders.v2" {kind=topic}',
    'gw -> kafak "Publish"',
    '```',
  ].join('\n');

  const block = parseFlowBlock([
    'gw "Edge Gateway" {kind=gatway stage=ingest}',
    'kafka "Event Bus" {kind=bus stage=process}',
    'platform.kafka.orders "orders.v2" {kind=topic}',
    'gw -> kafak "Publish"',
  ]);
  const leaf = block.nodes.find((n) => n.id === 'platform.kafka.orders');
  assert.ok(leaf);
  assert.equal(leaf.depth, 3);
  assert.equal(leaf.parentId, 'platform.kafka');
  const mid = block.nodes.find((n) => n.id === 'platform.kafka');
  assert.ok(mid?.implicit);
  assert.equal(mid?.parentId, 'platform');

  const diags = validateSmd(doc);
  const kindErr = diags.find((d) => d.code === 'attrs/value');
  assert.ok(kindErr, 'expected attrs/value on misspelled kind=gatway');
  assert.equal(kindErr.fix?.replacement, 'gateway');

  const nodeErr = diags.find((d) => d.code === 'flow/unknown-node');
  assert.ok(nodeErr, 'expected flow/unknown-node on kafak');
  assert.equal(nodeErr.fix?.replacement, 'kafka');

  const fixed = applyFixes(doc, diags);
  assert.match(fixed.text, /kind=gateway/);
  assert.match(fixed.text, /gw -> kafka "Publish"/);
});

test('R15 / AC15: flow/vendor-kind warns on cloud brands (s3, vault, efs, cloudwatch) and --fix rewrites to vendor-neutral kind + tech=', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Devendoring',
    '---',
    '',
    '```flow',
    'raw "Raw Bucket" {kind=s3 stage=ingest}',
    'sec "App Secrets" {kind=vault stage=ingest}',
    ' existing "Custom S3" {kind=s3 tech="MinIO S3" stage=process}',
    'raw -> existing "Sync"',
    'sec -.> existing "Keys"',
    '```',
  ].join('\n');

  const diags = validateSmd(doc);
  const vendorDiags = diags.filter((d) => d.code === 'flow/vendor-kind');
  assert.equal(vendorDiags.length, 3);

  const { text: fixed } = applyFixes(doc, diags);
  assert.match(fixed, /raw "Raw Bucket" \{kind=object-store tech="S3" stage=ingest\}/);
  assert.match(fixed, /sec "App Secrets" \{kind=secrets tech="Vault" stage=ingest\}/);
  assert.match(fixed, /existing "Custom S3" \{kind=object-store tech="MinIO S3" stage=process\}/);
  assert.deepEqual(validateSmd(fixed), []);
});

test('R2 / AC2: DocumentGraph, F2 workspace rename, idUses, and smd query --follow resolve governance & drill= refs inside flow blocks', () => {
  const mainDoc = [
    '---',
    'smd: 2',
    'title: Main Architecture',
    '---',
    '',
    '## Governance {#gov}',
    '',
    ':::decision{#D1 status=accepted} Adopt Kafka over Pulsar',
    'Chosen for ecosystem maturity.',
    ':::',
    '',
    ':::risk{#RK3 impact=high likelihood=low} RAG latency spike',
    'Mitigate with vector cache.',
    ':::',
    '',
    '```flow title="Core Pipeline"',
    'boundary vpc "Data VPC" {lens=zone runbook=ops.smd#recovery decision=#D1}',
    'kafka "Event Bus" {kind=bus zone=vpc decision=#D1}',
    'ai "RAG Agent" {kind=ai zone=vpc drill=ai-flow.smd#l2 risk=#RK3}',
    'kafka -> ai "Context"',
    '```',
  ].join('\n');

  const opsDoc = '---\nsmd: 2\ntitle: Ops Runbook\n---\n\n## Lag Recovery {#recovery}\n\nRestart consumer group.\n';
  const aiDoc = '---\nsmd: 2\ntitle: AI Drill\n---\n\n:::figure{#l2} RAG Internals\n```flow\na "Retriever" {kind=vector}\nb "LLM" {kind=ai}\na -> b "Prompt"\n```\n:::\n';

  const files: Record<string, string> = { 'ops.smd': opsDoc, 'ai-flow.smd': aiDoc };
  const diags = validateSmd(mainDoc, {
    fileExists: (p) => p in files,
    readFile: (p) => files[p],
  });
  assert.deepEqual(diags, []);

  // idUses & F2 rename on #D1 updates both :::decision{#D1} and flow references `decision=#D1` keeping `#` intact!
  const uses = idUses(mainDoc).filter((u) => u.id === 'D1');
  assert.equal(uses.length, 3); // 1 definition + boundary + kafka
  const renamed = renameIdEdits(
    [{ key: 'main.smd', text: mainDoc }],
    { key: 'main.smd', id: 'D1' },
    'D1_KAFKA',
    (from, p) => (p ? p : from),
  );
  assert.ok('edits' in renamed);
  assert.equal(renamed.edits.length, 3);

  // DocumentGraph incoming references on D1 and smd query --follow
  const graph = new DocumentGraph([
    { path: 'main.smd', text: mainDoc },
    { path: 'ops.smd', text: opsDoc },
    { path: 'ai-flow.smd', text: aiDoc },
  ]);
  const d1Node = graph.resolve('main.smd', 'D1').node!;
  const incoming = graph.incoming(d1Node);
  assert.equal(incoming.length, 2);
  assert.ok(incoming.every((e) => e.from.type === 'flow' && e.from.title === 'Core Pipeline'));

  const qRes = queryDocuments(
    [{ path: 'main.smd', text: mainDoc }, { path: 'ops.smd', text: opsDoc }, { path: 'ai-flow.smd', text: aiDoc }],
    'decision[id=D1]',
    { follow: '*', direction: 'in' },
  );
  assert.equal(qRes.matches.length, 1);
  assert.ok(qRes.graph?.[0]?.neighbors.some((n) => n.node?.type === 'flow' && n.node?.title === 'Core Pipeline'));
});

test('R10 / AC10: 3-layer semantic zoom (L1 -> L2 -> L3) with automatic upward edge roll-up and external context stubs', () => {
  const src = [
    'gw "Edge Gateway" {kind=gateway stage=ingest}',
    'platform "Data Platform" {kind=service stage=process}',
    'platform.kafka "Kafka Cluster" {kind=bus stage=process}',
    'platform.flink "Flink Engine" {kind=compute stage=serve}',
    'platform.kafka.orders "orders.v2" {kind=topic}',
    'platform.kafka.cg "cg-enricher" {kind=consumer}',
    'gw -> platform.kafka.orders "Avro"',
    'platform.kafka.orders -> platform.kafka.cg "Read"',
    'platform.kafka.cg -> platform.flink "Enrich"',
  ].join('\n');

  const block = parseFlowBlock(src);
  assert.equal(block.maxDepth, 3);

  // L1 Root Overview: only `gw` and `platform` (⊕ 2 direct children), with `gw -> platform.kafka.orders` rolled up to `gw -> platform`!
  const l1 = projectFlowScope(block, null);
  assert.deepEqual(l1.nodes.map((n) => n.id), ['gw', 'platform']);
  assert.equal(l1.nodes.find((n) => n.id === 'platform')?.zoomable, true);
  assert.equal(l1.edges.length, 1);
  assert.equal(`${l1.edges[0]!.from}->${l1.edges[0]!.to}`, 'gw->platform');

  // L2 Zoom into `platform`: shows `platform.kafka` (⊕ 2) and `platform.flink`, plus external ingress stub `◀ gw`!
  const l2 = projectFlowScope(block, 'platform');
  assert.equal(l2.breadcrumbs.length, 2);
  assert.ok(l2.nodes.some((n) => n.stub === 'ingress' && n.sourceNode.id === 'gw'));
  assert.ok(l2.nodes.some((n) => n.id === 'platform.kafka' && n.zoomable && n.childCount === 2));
  assert.ok(l2.nodes.some((n) => n.id === 'platform.flink'));
  assert.ok(l2.edges.some((e) => e.from === '__in__:gw' && e.to === 'platform.kafka'));
  assert.ok(l2.edges.some((e) => e.from === 'platform.kafka' && e.to === 'platform.flink'));

  // L3 Zoom into `platform.kafka`: shows `orders` and `cg`, flanked by `◀ gw` ingress stub and `flink ▶` egress stub!
  const l3 = projectFlowScope(block, 'platform.kafka');
  assert.equal(l3.breadcrumbs.length, 3);
  assert.ok(l3.nodes.some((n) => n.stub === 'ingress' && n.sourceNode.id === 'gw'));
  assert.ok(l3.nodes.some((n) => n.stub === 'egress' && n.sourceNode.id === 'platform.flink'));
  assert.ok(l3.edges.some((e) => e.from === 'platform.kafka.orders' && e.to === 'platform.kafka.cg'));
});

test('R9 / AC9: Lifecycle timeline filtering (As-Is -> Phase 1 -> Target)', () => {
  const src = [
    'phase as-is "As-Is"',
    'phase p1 "Phase 1"',
    'phase target "Target"',
    'legacy "Legacy DB" {kind=db lifecycle=deprecated sunset="2027-Q2"}',
    'oltp "Orders DB" {kind=db lifecycle=live}',
    'kafka "Kafka" {kind=bus lifecycle=live}',
    'ai "AI Agent" {kind=ai lifecycle=planned phase=target}',
    'legacy -.> kafka "Batch" {mode=batch lifecycle=deprecated}',
    'oltp -> kafka "CDC" {mode=stream phase=p1}',
    'kafka -> ai "RAG" {mode=stream lifecycle=planned phase=target}',
  ].join('\n');

  const block = parseFlowBlock(src);
  const asIs = projectFlowScope(block, null, 'as-is');
  assert.ok(asIs.nodes.some((n) => n.id === 'legacy'));
  assert.ok(!asIs.nodes.some((n) => n.id === 'ai'), 'As-Is hides target planned AI node');
  assert.ok(!asIs.edges.some((e) => e.from === 'oltp' && e.to === 'kafka'), 'As-Is hides p1 CDC stream');

  const p1 = projectFlowScope(block, null, 'p1');
  assert.ok(p1.nodes.some((n) => n.id === 'legacy'));
  assert.ok(p1.edges.some((e) => e.from === 'oltp' && e.to === 'kafka'), 'Phase 1 includes CDC stream alongside legacy');
  assert.ok(!p1.nodes.some((n) => n.id === 'ai'));

  const target = projectFlowScope(block, null, 'target');
  assert.ok(!target.nodes.some((n) => n.id === 'legacy'), 'Target state retires deprecated legacy DB');
  assert.ok(target.nodes.some((n) => n.id === 'ai'), 'Target state activates AI node');
});

test('R12 / AC12: Enterprise Architecture policy lints (unmasked-pii, residency-violation, untrusted-direct-access, tier-inversion, tier0-readiness, orphan-node, drill-cycle)', () => {
  const docA = [
    '---',
    'smd: 2',
    'title: Policy Audit',
    '---',
    '',
    '```flow',
    'boundary pub "Public" {lens=zone trust=untrusted region=global}',
    'boundary eu  "EU Restricted" {lens=zone trust=restricted region=eu-gdpr}',
    'boundary us  "US AI" {lens=zone trust=private region=us-east}',
    '',
    'client "Web App" {kind=client zone=pub tier=0 lifecycle=live}',
    'coreDb "Core Ledger" {kind=db zone=eu tier=0 lifecycle=live}',
    'slowSvc "Reporting" {kind=service zone=eu tier=2}',
    'aiSink "US LLM" {kind=ai zone=us drill=b.smd#sub}',
    'orphan "Unused Box" {kind=cache zone=eu}',
    '',
    'client -> coreDb "Bypass DMZ" {mode=sync data=pii}',
    'coreDb -> slowSvc "Blocking" {mode=sync}',
    'coreDb -> aiSink "Raw EU PII" {mode=stream data=pii}',
    '```',
  ].join('\n');

  const docB = [
    '---',
    'smd: 2',
    'title: Sub Flow',
    '---',
    '',
    ':::figure{#sub} Sub Diagram',
    '```flow',
    'x "Node X" {kind=service drill=a.smd}',
    '```',
    ':::',
  ].join('\n');

  const files: Record<string, string> = { 'a.smd': docA, 'b.smd': docB };
  const diags = validateSmd(docA, {
    fileExists: (p) => p in files,
    readFile: (p) => files[p],
  });
  const codes = new Set(diags.map((d) => d.code));

  assert.ok(codes.has('flow/untrusted-direct-access'), 'expected flow/untrusted-direct-access');
  assert.ok(codes.has('flow/residency-violation'), 'expected flow/residency-violation');
  assert.ok(codes.has('flow/unmasked-pii'), 'expected flow/unmasked-pii');
  assert.ok(codes.has('flow/tier-inversion'), 'expected flow/tier-inversion');
  assert.ok(codes.has('flow/tier0-readiness'), 'expected flow/tier0-readiness');
  assert.ok(codes.has('flow/orphan-node'), 'expected flow/orphan-node');
  assert.ok(codes.has('flow/drill-cycle'), 'expected flow/drill-cycle on a.smd -> b.smd -> a.smd');

  // Configurable via smd.config.json rules
  const silenced = validateSmd(docA, {
    fileExists: (p) => p in files,
    readFile: (p) => files[p],
    rules: { 'flow/*': 'off' },
  });
  assert.equal(silenced.filter((d) => d.code.startsWith('flow/')).length, 0);
});

test('R3 / AC3 / TG-3: Deterministic 50-node, 70-edge stage-lane SVG layout completes in < 15 ms p95', () => {
  const stages = ['s1', 's2', 's3', 's4', 's5'];
  const lines: string[] = [
    'lens zone',
    'direction lr',
    ...stages.map((s, i) => `stage ${s} "Stage ${i + 1}"`),
    'boundary z1 "Zone A" {lens=zone color=blue}',
    'boundary z2 "Zone B" {lens=zone color=teal}',
  ];
  for (let i = 0; i < 50; i++) {
    const st = stages[Math.floor(i / 10)]!;
    const zn = i % 2 === 0 ? 'z1' : 'z2';
    const kind = FLOW_PRIMARY_KINDS[i % FLOW_PRIMARY_KINDS.length]!;
    lines.push(`n${i} "Component ${i}" {kind=${kind} stage=${st} zone=${zn} cost="$${100 + i}/mo" p99="${5 + i}ms" saturation="${20 + i}%"}`);
  }
  let edgeCount = 0;
  for (let s = 0; s < 4; s++) {
    for (let k = 0; k < 10; k++) {
      const from = s * 10 + k;
      const to1 = (s + 1) * 10 + k;
      lines.push(`n${from} -> n${to1} "RPC" {mode=sync}`);
      edgeCount++;
      if (edgeCount < 70 && k < 7) {
        const to2 = (s + 1) * 10 + ((k + 1) % 10);
        lines.push(`n${from} -> n${to2} "Events" {mode=stream}`);
        edgeCount++;
      }
    }
  }
  const src = lines.join('\n');
  const block = parseFlowBlock(src);

  // Verify byte-identical coordinate determinism + 30 JIT warmup runs + 100 timed runs for p95
  const firstProj = projectFlowScope(block, null);
  const firstLayout = layoutFlowScope(block, firstProj, 'zone');
  const secondLayout = layoutFlowScope(block, projectFlowScope(block, null), 'zone');
  assert.deepEqual(firstLayout, secondLayout, 'Layout coordinates must be 100% deterministic');

  for (let w = 0; w < 30; w++) {
    layoutFlowScope(block, projectFlowScope(block, null), 'zone');
  }

  const durations: number[] = [];
  for (let run = 0; run < 100; run++) {
    const t0 = performance.now();
    const p = projectFlowScope(block, null);
    layoutFlowScope(block, p, 'zone');
    durations.push(performance.now() - t0);
  }
  durations.sort((a, b) => a - b);
  const p50 = durations[Math.floor(durations.length * 0.5)]!;
  const p95 = durations[Math.floor(durations.length * 0.95)]!;
  const underCoverage = Boolean(process.env.NODE_V8_COVERAGE) || process.execArgv.some((a) => a.includes('test-coverage'));
  const winCi = Boolean(process.env.CI) && process.platform === 'win32';
  const p95BudgetMs = underCoverage ? 100 : (winCi ? 60 : 15);
  assert.ok(p50 < (underCoverage ? 100 : 15), `Expected 50-node p50 layout < 15 ms, got ${p50.toFixed(2)} ms`);
  assert.ok(p95 < p95BudgetMs, `Expected 50-node p95 layout < ${p95BudgetMs} ms, got ${p95.toFixed(2)} ms`);
});

test('R13 / AC13: Export flow blocks to GitHub Mermaid (--to md) across all 52 L2 shapes, standalone HTML, DOCX, Confluence, and Notion', () => {
  // Verify all 52 primary archetypes emit valid Mermaid shapes
  const allKindsFlow = [
    '```flow title="All 52 Archetypes"',
    ...FLOW_PRIMARY_KINDS.map((k, i) => `k${i} "Node ${k}" {kind=${k}}`),
    'k0 -> k1 "Link"',
    '```',
  ].join('\n');
  const directMermaid = flowToMermaid('a "API" {kind=gateway}\nb "Bus" {kind=bus}\na -> b "Events"');
  assert.match(directMermaid, /flowchart LR/);
  const mdOut = smdToMarkdown(`---\nsmd: 2\ntitle: Export\n---\n\n${allKindsFlow}\n`);
  assert.match(mdOut, /```mermaid\n---\ntitle: "All 52 Archetypes"\n---\nflowchart LR/);
  assert.match(mdOut, /\[\("Node db"\)\]/);       // cylinder
  assert.match(mdOut, /\{\{"Node bus"\}\}/);      // hexagon
  assert.match(mdOut, />"Node queue"\]/);         // asymmetric
  assert.match(mdOut, /\[\["Node compute"\]\]/);  // subroutine
  assert.match(mdOut, /\(\["Node actor"\]\)/);    // stadium
  assert.match(mdOut, /\{"Node gateway"\}/);      // rhombus
  assert.match(mdOut, /\["Node service"\]/);      // rect

  // Verify zoom=2 rolls up L3 sub-resource edges in --to md
  const multiDoc = [
    '---',
    'smd: 2',
    'title: Multi Export',
    '---',
    '',
    '```flow title="Order Flow"',
    'zoom 2',
    'boundary vpc "Core VPC" {lens=zone}',
    'gw "Gateway" {kind=gateway zone=vpc}',
    'kafka "Kafka" {kind=bus zone=vpc}',
    'kafka.orders "orders.v2" {kind=topic}',
    'gw -> kafka.orders "Avro" {mode=async data=pii}',
    '```',
  ].join('\n');

  const mdRolled = smdToMarkdown(multiDoc);
  assert.match(mdRolled, /subgraph sg_vpc\["Core VPC"\]/);
  assert.match(mdRolled, /gw -->\|"Avro \[PII\]"\| kafka/);
  assert.doesNotMatch(mdRolled, /kafka__orders/, 'L3 sub-resource topic must roll up to L2 kafka in GitHub Mermaid export');

  // HTML, Standalone HTML, Confluence, Notion, DOCX
  const html = renderSmd(multiDoc).html;
  assert.match(html, /class="smd-flow"/);
  assert.match(html, /<svg class="smd-flow-svg"/);
  assert.match(html, /⊕ 1/);

  const standalone = renderStandaloneHtml(multiDoc, '', '');
  assert.match(standalone, /data-smd-flow="/);

  const confluence = smdToConfluence(multiDoc);
  assert.match(confluence, /Gateway/);
  assert.match(confluence, /flowchart LR/);

  const notion = smdToNotion(multiDoc);
  assert.ok(notion.some((b) => b.type === 'table'));
  assert.ok(notion.some((b) => b.type === 'code'));

  const docx = smdToDocx(multiDoc);
  assert.ok(docx.data.byteLength > 1000);
  assert.deepEqual(docx.warnings, []);
});

test('R14 / AC14 / T4-2 / T4-3: smd agent --brief (< 25 tokens), smd query flow[...] selectors, and LSP completions/hovers', () => {
  const doc = [
    '---',
    'smd: 2',
    'title: Agent & Query Surface',
    '---',
    '',
    '## Architecture {#arch}',
    '',
    ':::decision{#D1 status=accepted} Vault secrets',
    'Use OpenBao.',
    ':::',
    '',
    '```flow title="Vault Pipeline"',
    'vault "Secret Vault" {kind=secrets owner=@team-sec tier=0 decision=#D1}',
    'app   "Orders API"   {kind=service owner=@team-core tier=1}',
    'vault -.> app "Dynamic creds" {mode=control data=confidential auth=mtls}',
    '```',
  ].join('\n');

  const brief = agentView(doc, { brief: true }).text;
  const pointerLine = brief.split('\n').find((l) => l.startsWith('[flow'));
  assert.ok(pointerLine, 'Expected [flow ...] summary pointer in --brief view');
  assert.ok(estimateTokens(pointerLine) < 25, `Expected --brief flow pointer < 25 tokens, got ${estimateTokens(pointerLine)}: ${pointerLine}`);

  const full = agentView(doc).text;
  assert.match(full, /<flow title="Vault Pipeline" lens="owner">/);
  assert.match(full, /vault "Secret Vault" \{kind=secrets owner=@team-sec tier=0 decision=#D1\}/);

  assert.equal(querySmd(doc, 'flow[kind=secrets]').length, 1);
  assert.equal(querySmd(doc, 'flow[owner=@team-sec][tier=0]').length, 1);
  assert.equal(querySmd(doc, 'flow[auth=mtls][data=confidential]').length, 1);
  assert.equal(querySmd(doc, 'flow[kind=lakehouse]').length, 0);

  // LSP completions & hover inside ```flow
  const editDoc = '---\nsmd: 2\n---\n:::decision{#D1} d\n:::\n```flow\ngw "GW" {kind=ga}\ngw "GW" {decision=#}\n```\n';
  const kindComp = completionsAt(editDoc, 6, 16);
  assert.ok(kindComp?.items.some((i) => i.label === 'gateway'));
  assert.ok(kindComp?.items.some((i) => i.label === 'object-store'));

  const refComp = completionsAt(editDoc, 7, 19);
  assert.ok(refComp?.items.some((i) => i.label === 'D1'));

  const hov = hoverAt(doc, 12, 26);
  assert.ok(hov?.markdown.includes('Secret & Credential Vault'));
});

test('Cycle-safe Sugiyama layout prevents single-column collapse on cyclic feedback loops, avoids boundary/pill overlaps, and renders live pulses', () => {
  const cyclicDoc = [
    '---',
    'smd: 2',
    'title: Cyclic Dual-Pipeline Flow',
    '---',
    '',
    '```flow title="Dual-Pipeline Data Flow"',
    'lens domain',
    'direction lr',
    '',
    'boundary writer "Writer Pipeline" {lens=domain color=indigo}',
    'boundary store  "Workspace Storage" {lens=domain color=blue trust=restricted}',
    'boundary reader "Reader Pipeline" {lens=domain color=teal}',
    '',
    'author       "Human / Agent Author" {kind=actor domain=writer}',
    'w_entry      "Writer Entry"         {kind=client domain=writer}',
    'w_format     "Layout Formatter"     {kind=document domain=writer}',
    'w_validate   "Validator & Fixer"    {kind=policy domain=writer}',
    'smd_files    ".smd Source Files"    {kind=file-storage domain=store}',
    'r_parse      "Incremental Parser"   {kind=compute domain=reader}',
    'r_index      "Semantic Indexer"     {kind=service domain=reader}',
    'graph_db     "Semantic Graph Index" {kind=graph domain=reader}',
    'r_agent      "Compact Agent View"   {kind=gateway domain=reader}',
    'r_export     "Human Exporter"       {kind=service domain=reader}',
    'agent_client "AI Agent Consumer"    {kind=ai domain=reader}',
    'human_reader "Human Reader"         {kind=actor domain=reader}',
    '',
    'author -> w_entry "Drafts" {mode=sync data=internal}',
    'w_entry -> w_format "Normalize" {mode=sync data=internal}',
    'w_format -> w_validate "Validate" {mode=sync data=internal}',
    'w_validate -.> w_entry "Line-targeted diagnostics" {mode=control data=internal}',
    'w_validate -> smd_files "Persist valid .smd" {mode=sync data=confidential}',
    'smd_files --> r_parse "Read / watch" {mode=stream data=confidential}',
    'r_parse -> r_index "Typed AST" {mode=sync data=internal}',
    'r_index -> graph_db "Build graph" {mode=sync data=internal}',
    'r_index -> r_agent "Emit agent view" {mode=sync data=internal}',
    'r_index -> r_export "Render HTML/PDF" {mode=sync data=internal}',
    'r_agent -> agent_client "Brief + query" {mode=sync data=internal}',
    'r_export -> human_reader "Preview + PDF" {mode=sync data=internal}',
    'agent_client -.> graph_db "Impact trace" {mode=control data=internal}',
    'agent_client -.> w_entry "Write-back patch" {mode=async data=internal}',
    '```',
  ].join('\n');

  const inner = cyclicDoc.slice(cyclicDoc.indexOf('lens domain'), cyclicDoc.lastIndexOf('```')).trim();
  const block = parseFlowBlock(inner);
  const proj = projectFlowScope(block, null);
  const layout = layoutFlowScope(block, proj, 'domain');

  // 1. Must spread across >= 7 horizontal columns instead of collapsing into Column 0
  const distinctCols = new Set(layout.nodes.map((n) => n.col));
  assert.ok(distinctCols.size >= 7, `Expected >= 7 horizontal columns on cyclic pipeline, got ${distinctCols.size}`);

  // 2. All nodes and boundary sub-boxes must fit strictly inside normalized SVG viewBox [0..width, 0..height]
  for (const nb of layout.nodes) {
    assert.ok(nb.x >= 0 && nb.y >= 0 && nb.x + nb.width <= layout.width && nb.y + nb.height <= layout.height);
  }
  const allSubBoxes = layout.boundaries.flatMap((b) => b.subBoxes.map((sb) => ({ id: b.boundaryId, ...sb })));
  for (let i = 0; i < allSubBoxes.length; i++) {
    const a = allSubBoxes[i]!;
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height);
    for (let j = i + 1; j < allSubBoxes.length; j++) {
      const b = allSubBoxes[j]!;
      const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlap, false, `Boundary subBoxes ${a.id} and ${b.id} must not overlap`);
    }
  }

  // 3. Edge label pills must not overlap any node card or any other edge label pill
  const pillBoxes = layout.edges
    .filter((r) => Boolean(r.edge.label))
    .map((r) => {
      const w = Math.round(Math.min(22, r.edge.label.length + 2) * 5.9 + 14);
      return { id: r.id, x: Math.round(r.labelX - w / 2), y: Math.round(r.labelY - 9.5), width: w, height: 19 };
    });
  for (const p of pillBoxes) {
    for (const n of layout.nodes) {
      const hitsNode = p.x < n.x + n.width && p.x + p.width > n.x && p.y < n.y + n.height && p.y + p.height > n.y;
      assert.equal(hitsNode, false, `Edge pill ${p.id} must not overlap node ${n.id}`);
    }
  }
  for (let i = 0; i < pillBoxes.length; i++) {
    for (let j = i + 1; j < pillBoxes.length; j++) {
      const a = pillBoxes[i]!;
      const b = pillBoxes[j]!;
      const hitsPill = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(hitsPill, false, `Edge pills ${a.id} and ${b.id} must not overlap`);
    }
  }

  // 4. Rendered HTML includes live pulses, opaque edge pills, and toolbar ● Live toggle
  const html = renderSmd(cyclicDoc).html;
  assert.match(html, /class="smd-flow-edge-pulse"/);
  assert.match(html, /class="smd-flow-edge-pill"/);
  assert.match(html, /data-flow-action="toggle-live"/);
});

test('Nested zoomed flow views keep scopeFrame, boundary, lane, and feedback pill titles strictly non-overlapping', () => {
  const writerSrc = [
    'lens stage',
    'direction lr',
    'zoom 2',
    'stage validate "3. Validate & Fix"',
    'stage commit "4. Commit, Audit & Export"',
    'scaffold "Scaffolder" {kind=service stage=validate}',
    'scaffold.surgical "Surgical Line Editor" {kind=operator}',
    'val_engine "Validation & Repair Loop" {kind=policy stage=validate}',
    'val_engine.rules "Syntax & View Checks" {kind=operator}',
    'val_engine.fixer "fixUntilStable (<= 5 passes)" {kind=operator}',
    'val_engine.gate "Revision & newErrors Gate" {kind=operator}',
    'sink "Atomic Commit & Verification" {kind=service stage=commit}',
    'sink.disk "Atomic File Writer" {kind=file-storage}',
    'sink.audit "Agent-View Completeness Check" {kind=operator}',
    'sink.export "Human Renderer & Site Builder" {kind=operator}',
    'scaffold.surgical -> val_engine.gate "Line-span candidate"',
    'val_engine.rules -> val_engine.fixer "Diagnostics with safe Fix spans"',
    'val_engine.fixer -> val_engine.rules "Repaired text (up to 5 passes)"',
    'val_engine.rules -> val_engine.gate "Before/after error delta"',
    'val_engine.fixer -> sink.disk "Clean .smd (0 errors)"',
    'val_engine.gate -> sink.disk "Approved surgical edit"',
    'sink.disk -> sink.audit "Verify agent view & dependencies"',
    'sink.disk -> sink.export "Render styled preview & exports"',
  ].join('\n');

  const block = parseFlowBlock(writerSrc);
  const rectsOverlap = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

  for (const scopeId of ['sink', 'val_engine']) {
    const proj = projectFlowScope(block, scopeId);
    const layout = layoutFlowScope(block, proj, 'stage');
    assert.ok(layout.scopeFrame, `Expected scopeFrame when zoomed into ${scopeId}`);
    assert.ok(layout.boundaries.length > 0, `Expected stage boundary inside ${scopeId}`);

    const sf = layout.scopeFrame!;
    const sfTitleChars = Math.min(sf.label.length, Math.max(18, Math.floor((sf.width - 24) / 7)));
    const sfTitleBox = {
      x: sf.x + 12,
      y: sf.y + 5,
      width: Math.min(sf.width - 24, Math.round(sfTitleChars * 7)),
      height: 15,
    };

    // Resolve stage directive human title instead of raw stage slug
    const expectedLabel = scopeId === 'sink' ? '4. Commit, Audit & Export' : '3. Validate & Fix';
    assert.equal(layout.boundaries[0]!.label, expectedLabel);

    for (const b of layout.boundaries) {
      for (const sb of b.subBoxes) {
        // Outer scopeFrame must strictly enclose every inner boundary subBox with room for its own header band
        assert.ok(sf.x <= sb.x - 14, `scopeFrame left (${sf.x}) must wrap boundary left (${sb.x})`);
        assert.ok(sf.y <= sb.y - 26, `scopeFrame top (${sf.y}) must leave >= 26px header clearance above boundary top (${sb.y})`);
        assert.ok(sf.x + sf.width >= sb.x + sb.width + 14, 'scopeFrame right must wrap boundary right');
        assert.ok(sf.y + sf.height >= sb.y + sb.height + 12, 'scopeFrame bottom must leave padding below boundary');

        const capChars = Math.min(b.label.length, Math.max(16, Math.floor(sb.width / 6.5)));
        const bTitleBox = {
          x: sb.x + 10,
          y: sb.y + 3,
          width: Math.min(sb.width - 20, Math.round(capChars * 6.5)),
          height: 14,
        };
        assert.equal(
          rectsOverlap(sfTitleBox, bTitleBox),
          false,
          `scopeFrame title "${sf.label}" must not overlap boundary title "${b.label}" in ${scopeId}.*`,
        );
      }
    }

    // Lane headers and edge label pills (including top feedback loop pills) must not overlap scopeFrame or boundary titles
    for (const lane of layout.lanes) {
      const laneBox = { x: lane.x, y: lane.y - 11, width: lane.width, height: 14 };
      assert.equal(rectsOverlap(laneBox, sfTitleBox), false, `Lane "${lane.label}" must not overlap scopeFrame title`);
    }
    for (const r of layout.edges) {
      if (!r.edge.label) continue;
      const pw = Math.round(Math.min(22, r.edge.label.length + 2) * 5.9 + 14);
      const pillBox = { x: Math.round(r.labelX - pw / 2), y: Math.round(r.labelY - 9.5), width: pw, height: 19 };
      assert.equal(
        rectsOverlap(pillBox, sfTitleBox),
        false,
        `Edge pill "${r.edge.label}" must not overlap scopeFrame title in ${scopeId}.*`,
      );
      if (r.isBackEdge) {
        // Feedback back-edge corridor must route cleanly outside scopeFrame rather than across its header
        assert.ok(
          r.labelY <= sf.y - 12 || r.labelY >= sf.y + sf.height + 12,
          `Back-edge "${r.edge.label}" (labelY=${r.labelY}) must route outside scopeFrame [${sf.y}..${sf.y + sf.height}]`,
        );
      }
    }
  }
});

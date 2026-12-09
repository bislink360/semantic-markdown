import { escapeHtml } from './attrs';
import { todayOf } from './clock';
import { CONTAINER_CLOSE } from './containers';
import { documentBlocks, questionState } from './documentBlocks';
import { DocumentGraph, type GraphNode } from './graph';
import { EN, label, term, type Messages } from './i18n';
import { expandIncludedSource } from './includeText';
import type { ComputedSourceOptions } from './markdownItSetup';
import { htmlCommentLines } from './parse';
import { reviewItems } from './review';
import { tagBlocks } from './semanticTags';
import { extractTasks } from './tasks';
import { traceRequirements, type TraceRequirement } from './trace';

/**
 * Computed visual summary blocks (Phase 2 of preview-ux-tags):
 * - `:::trace-matrix` — Requirement traceability & verification coverage matrix (keeping coverage vs. verification separate, AF26)
 * - `:::dependency-graph` — Clickable inline SVG DAG derived from document reference/dependency edges
 * - `:::doc-health` — Executive document health strip (open/overdue tasks, open questions, unvalidated assumptions, open risks, open reviews, blocked gates)
 */

const DOC_PATH = 'document.smd';
const GRAPH_EDGE_TYPES = new Set(['depends-on', 'applies-to', 'verifies', 'supersedes', 'supports', 'contradicts', 'affects', 'decides']);

/**
 * Prepare a document's source for computed blocks (`:::risk-matrix`, `:::trace-matrix`, `:::dependency-graph`,
 * `:::doc-health`): expand resolved `:::include` blocks (omitting fallback bodies), blank block-level HTML comments,
 * and blank proposed replacement/remark bodies inside `:::suggestion` and `:::comment` containers (removing non-answer
 * review blocks altogether when `reviewBlocks === 'hidden'`).
 */
export function effectiveSource(source: string, options?: ComputedSourceOptions): string {
  const expanded = expandIncludedSource(source, options?.readFile);
  const comments = htmlCommentLines(expanded);
  const blocks = tagBlocks(expanded);
  const reviews = blocks.filter((b) => b.name === 'comment' || b.name === 'suggestion');
  if (!comments.length && !reviews.length) return expanded;
  const eol = expanded.includes('\r\n') ? '\r\n' : '\n';
  const lines = expanded.split(/\r?\n/);
  for (const [start, end] of comments) {
    for (let i = start; i < end && i < lines.length; i++) lines[i] = '';
  }
  const hideReviews = options?.reviewBlocks === 'hidden';
  for (const b of reviews) {
    const isAnswer = b.name === 'comment' && (b.values.kind ?? '').toLowerCase() === 'answer';
    if (hideReviews && !isAnswer) {
      for (let i = b.line; i <= b.endLine && i < lines.length; i++) lines[i] = '';
      continue;
    }
    const closed = b.endLine > b.line && CONTAINER_CLOSE.test(lines[b.endLine] ?? '');
    const to = closed ? b.endLine - 1 : b.endLine;
    for (let i = b.line + 1; i <= to && i < lines.length; i++) lines[i] = '';
  }
  return lines.join(eol);
}

function pct(n: number, total: number): number {
  return total > 0 ? Math.round((n / total) * 100) : 0;
}

// ---------- 1. :::trace-matrix ----------

function progressMeter(caption: string, count: number, total: number, cls: string): string {
  const percent = pct(count, total);
  const text = `${count}/${total} (${percent}%)`;
  return `<div class="smd-trace-meter ${cls}">` +
    `<div class="smd-trace-meter-head"><span>${escapeHtml(caption)}</span><span class="smd-trace-meter-val">${escapeHtml(text)}</span></div>` +
    `<div class="smd-trace-meter-track" role="progressbar" aria-label="${escapeHtml(caption)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${escapeHtml(text)}">` +
    `<span class="smd-trace-meter-fill" style="width:${percent}%"></span></div></div>`;
}

function requirementRowHtml(r: TraceRequirement, m: Messages): string {
  const idCell = r.id
    ? `<a class="smd-ref" href="#${escapeHtml(r.id)}">${escapeHtml(r.id)}</a>`
    : `<span class="smd-trace-noid">L${r.line + 1}</span>`;
  const statusSlug = r.status.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const statusPill = `<span class="smd-pill smd-pill-status smd-pill-status-${statusSlug}">${escapeHtml(term(m, 'requirementStatus', r.status))}</span>`;
  const uncovered = r.coverage.length === 0 && ['accepted', 'implemented', 'verified'].includes(r.status.toLowerCase());
  const covCell = r.coverage.length
    ? r.coverage.map((c) => (c.id ? `<a class="smd-ref" href="#${escapeHtml(c.id)}">${escapeHtml(c.id)}</a>` : escapeHtml(c.title || 'AC'))).join(', ')
    : `<span class="${uncovered ? 'smd-trace-warn' : 'smd-trace-none'}">${escapeHtml(uncovered ? m['traceMatrix.uncovered'] : m['traceMatrix.none'])}</span>`;
  const evParts: string[] = [];
  if (r.evidence.passing > 0) evParts.push(`<span class="smd-pill smd-pill-result-pass">${r.evidence.passing} ${escapeHtml(term(m, 'evidenceResult', 'pass'))}</span>`);
  if (r.evidence.failing > 0) evParts.push(`<span class="smd-pill smd-pill-result-fail">${r.evidence.failing} ${escapeHtml(term(m, 'evidenceResult', 'fail'))}</span>`);
  if (r.evidence.outdated > 0) evParts.push(`<span class="smd-pill smd-pill-status-open">${r.evidence.outdated} ${escapeHtml(m['traceMatrix.outdated'])}</span>`);
  if (r.unsupportedVerified) evParts.push(`<span class="smd-trace-warn">${escapeHtml(m['traceMatrix.unsupported'])}</span>`);
  const evCell = evParts.length ? evParts.join(' ') : `<span class="smd-trace-none">${escapeHtml(m['traceMatrix.none'])}</span>`;
  const accCell = r.acceptance.accepted
    ? `<span class="smd-pill smd-pill-result-pass">${escapeHtml(m['traceMatrix.accepted'])}</span>`
    : `<span class="smd-trace-none">—</span>`;
  return `<tr${uncovered ? ' class="smd-trace-row-warn"' : ''}><td>${idCell}</td><td>${escapeHtml(r.title)}</td><td>${statusPill}</td><td>${covCell}</td><td>${evCell}</td><td>${accCell}</td></tr>`;
}

export function documentTraceMatrixHtml(source: string, m: Messages = EN, today?: string, options?: ComputedSourceOptions): string {
  const text = effectiveSource(source, options);
  const result = traceRequirements([{ path: DOC_PATH, text }], { today: todayOf({ today: today ?? options?.today }) });
  const { requirements, summary } = result;
  if (!requirements.length) {
    return `<div class="smd-computed-empty">${escapeHtml(m['traceMatrix.empty'])}</div>`;
  }
  const bars = '<div class="smd-trace-meters">' +
    progressMeter(m['traceMatrix.covered'], summary.covered, summary.requirements, 'smd-trace-meter-covered') +
    progressMeter(m['traceMatrix.verified'], summary.withPassingEvidence, summary.requirements, 'smd-trace-meter-verified') +
    progressMeter(m['traceMatrix.humanAccepted'], summary.accepted, summary.requirements, 'smd-trace-meter-accepted') +
    '</div>';
  const cols = [
    m['traceMatrix.colId'], m['traceMatrix.colRequirement'], m['traceMatrix.colStatus'],
    m['traceMatrix.colAcceptance'], m['traceMatrix.colEvidence'], m['traceMatrix.colSignoff'],
  ];
  const head = cols.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('');
  const rows = requirements.map((r) => requirementRowHtml(r, m)).join('');
  return `${bars}<div class="smd-table-wrap"><table class="smd-trace-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function traceMatrixMarkdown(source: string, today?: string, options?: ComputedSourceOptions): string[] {
  const text = effectiveSource(source, options);
  const { requirements, summary } = traceRequirements([{ path: DOC_PATH, text }], { today: todayOf({ today: today ?? options?.today }) });
  if (!requirements.length) return ['*No requirements found.*'];
  const escCell = (s: string) => s.replaceAll('|', '\\|');
  const lines = [
    `> **Traceability:** ${summary.covered}/${summary.requirements} covered by acceptance · ${summary.withPassingEvidence}/${summary.requirements} with passing evidence · ${summary.accepted}/${summary.requirements} accepted`,
    '',
    '| ID | Requirement | Status | Acceptance | Evidence |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const r of requirements) {
    const id = r.id ? `[${escCell(r.id)}](#${r.id})` : `L${r.line + 1}`;
    const cov = escCell(r.coverage.map((c) => c.id ?? c.title).join(', ') || '—');
    const ev = [
      r.evidence.passing ? `${r.evidence.passing} pass` : '',
      r.evidence.failing ? `${r.evidence.failing} fail` : '',
      r.evidence.outdated ? `${r.evidence.outdated} outdated` : '',
    ].filter(Boolean).join(', ') || '—';
    lines.push(`| ${id} | ${escCell(r.title)} | ${escCell(r.status)} | ${cov} | ${ev} |`);
  }
  return lines;
}

// ---------- 2. :::dependency-graph ----------

interface DagNode {
  id: string;
  type: string;
  title: string;
}

export interface DagEdge {
  from: string;
  to: string;
  type: string;
  kind: string;
}

function nodeLabel(n: GraphNode): string | undefined {
  return n.id || undefined;
}

export function dependencyGraphEdges(
  source: string,
  rootId?: string,
  today?: string,
  options?: ComputedSourceOptions,
): { edges: DagEdge[]; cycleCount: number } {
  const { edges, cycleEdges } = collectGraph(effectiveSource(source, options), rootId, today ?? options?.today);
  return { edges, cycleCount: cycleEdges.size };
}

function collectGraph(source: string, rootId?: string, today?: string): { nodes: DagNode[]; edges: DagEdge[]; cycleEdges: Set<string> } {
  const graph = new DocumentGraph([{ path: DOC_PATH, text: source }], { today: todayOf({ today }) });
  const rawEdges = graph.edgesOf(DOC_PATH).filter((e) => e.status === 'resolved' && e.to && GRAPH_EDGE_TYPES.has(e.type));
  const nodeMap = new Map<string, DagNode>();
  const edges: DagEdge[] = [];
  const seenEdge = new Set<string>();

  for (const e of rawEdges) {
    const fromId = nodeLabel(e.from);
    const toId = e.to ? nodeLabel(e.to) : undefined;
    if (!fromId || !toId || fromId === toId) continue;
    if (!nodeMap.has(fromId)) nodeMap.set(fromId, { id: fromId, type: e.from.type, title: e.from.title || fromId });
    if (!nodeMap.has(toId)) nodeMap.set(toId, { id: toId, type: e.to!.type, title: e.to!.title || toId });
    const key = `${fromId}\0${toId}\0${e.type}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    edges.push({ from: fromId, to: toId, type: e.type, kind: e.kind });
  }

  let keptNodes = [...nodeMap.values()];
  let keptEdges = edges;
  if (rootId && nodeMap.has(rootId)) {
    const reach = new Set<string>([rootId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of edges) {
        if (reach.has(e.from) && !reach.has(e.to)) { reach.add(e.to); grew = true; }
        if (reach.has(e.to) && !reach.has(e.from)) { reach.add(e.from); grew = true; }
      }
    }
    keptNodes = keptNodes.filter((n) => reach.has(n.id));
    keptEdges = edges.filter((e) => reach.has(e.from) && reach.has(e.to));
  }

  // Detect cycle edges via DFS coloring
  const adj = new Map<string, DagEdge[]>();
  for (const e of keptEdges) {
    const list = adj.get(e.from) ?? [];
    list.push(e);
    adj.set(e.from, list);
  }
  const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const cycleEdges = new Set<string>();
  const dfs = (u: string) => {
    color.set(u, 1);
    for (const e of adj.get(u) ?? []) {
      const c = color.get(e.to) ?? 0;
      if (c === 1) cycleEdges.add(`${e.from}\0${e.to}\0${e.type}`);
      else if (c === 0) dfs(e.to);
    }
    color.set(u, 2);
  };
  for (const n of keptNodes) if ((color.get(n.id) ?? 0) === 0) dfs(n.id);

  return { nodes: keptNodes, edges: keptEdges, cycleEdges };
}

function truncateText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function documentDependencyGraphHtml(
  source: string,
  m: Messages = EN,
  rootId?: string,
  today?: string,
  options?: ComputedSourceOptions,
): string {
  const { nodes, edges, cycleEdges } = collectGraph(effectiveSource(source, options), rootId, today ?? options?.today);
  if (!nodes.length || !edges.length) {
    return `<div class="smd-computed-empty">${escapeHtml(m['depGraph.empty'])}</div>`;
  }

  // Assign columns (layers) via longest non-cycle path from sources
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const out = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (cycleEdges.has(`${e.from}\0${e.to}\0${e.type}`)) continue;
    out.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const layer = new Map<string, number>();
  const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  for (const id of queue) layer.set(id, 0);
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const lu = layer.get(u) ?? 0;
    for (const v of out.get(u) ?? []) {
      layer.set(v, Math.max(layer.get(v) ?? 0, lu + 1));
      indeg.set(v, (indeg.get(v) ?? 1) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  for (const n of nodes) if (!layer.has(n.id)) layer.set(n.id, 0);

  const columns = new Map<number, DagNode[]>();
  for (const n of nodes) {
    const col = layer.get(n.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(n);
    columns.set(col, list);
  }

  const nodeW = 168;
  const nodeH = 48;
  const gapX = 64;
  const gapY = 22;
  const pad = 18;
  const colKeys = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(...colKeys.map((k) => columns.get(k)!.length));
  const width = pad * 2 + colKeys.length * nodeW + Math.max(0, colKeys.length - 1) * gapX;
  const height = pad * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * gapY;

  const pos = new Map<string, { x: number; y: number }>();
  colKeys.forEach((col, ci) => {
    const list = columns.get(col)!;
    const colH = list.length * nodeH + Math.max(0, list.length - 1) * gapY;
    const startY = Math.round((height - colH) / 2);
    list.forEach((n, ri) => {
      pos.set(n.id, { x: pad + ci * (nodeW + gapX), y: startY + ri * (nodeH + gapY) });
    });
  });

  const edgeSvg = edges.map((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return '';
    const isCycle = cycleEdges.has(`${e.from}\0${e.to}\0${e.type}`);
    const cls = `smd-graph-edge smd-graph-edge-${e.kind}${isCycle ? ' smd-graph-edge-cycle' : ''}`;
    const x1 = a.x + nodeW;
    const y1 = a.y + nodeH / 2;
    const x2 = b.x;
    const y2 = b.y + nodeH / 2;
    const dx = Math.max(24, Math.abs(x2 - x1) / 2);
    const d = x2 >= x1
      ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
      : `M ${a.x + nodeW / 2} ${a.y} C ${a.x + nodeW / 2} ${Math.min(a.y, b.y) - 28}, ${b.x + nodeW / 2} ${Math.min(a.y, b.y) - 28}, ${b.x + nodeW / 2} ${b.y}`;
    const mx = Math.round((x1 + x2) / 2);
    const my = Math.round((y1 + y2) / 2) - 5;
    const arrow = x2 >= x1
      ? `<polygon points="${x2},${y2} ${x2 - 7},${y2 - 3.5} ${x2 - 7},${y2 + 3.5}" class="smd-graph-arrow${isCycle ? '-cycle' : ''}"/>`
      : `<polygon points="${b.x + nodeW / 2},${b.y} ${b.x + nodeW / 2 - 3.5},${b.y - 7} ${b.x + nodeW / 2 + 3.5},${b.y - 7}" class="smd-graph-arrow${isCycle ? '-cycle' : ''}"/>`;
    return `<g class="${cls}"><path d="${d}" fill="none"/>${arrow}<text x="${mx}" y="${my}" text-anchor="middle" class="smd-graph-edge-label">${escapeHtml(e.type)}</text></g>`;
  }).join('');

  const nodeSvg = nodes.map((n) => {
    const p = pos.get(n.id)!;
    const typeSlug = n.type.toLowerCase().replace(/[^a-z0-9-]/g, '');
    return `<a href="#${escapeHtml(n.id)}" class="smd-graph-node smd-graph-node-${typeSlug}">` +
      `<title>${escapeHtml(`${n.id} (${n.type}): ${n.title}`)}</title>` +
      `<rect x="${p.x}" y="${p.y}" width="${nodeW}" height="${nodeH}" rx="8" ry="8"/>` +
      `<text x="${p.x + 10}" y="${p.y + 18}" class="smd-graph-node-id">${escapeHtml(truncateText(n.id, 18))}</text>` +
      `<text x="${p.x + nodeW - 10}" y="${p.y + 18}" text-anchor="end" class="smd-graph-node-type">${escapeHtml(truncateText(n.type, 12))}</text>` +
      `<text x="${p.x + 10}" y="${p.y + 36}" class="smd-graph-node-title">${escapeHtml(truncateText(n.title, 22))}</text>` +
      `</a>`;
  }).join('');

  const summary = label(m, 'depGraph.aria', { nodes: nodes.length, edges: edges.length });
  const cycleWarn = cycleEdges.size > 0
    ? `<div class="smd-graph-cycle-note">${escapeHtml(label(m, 'depGraph.cycles', { count: cycleEdges.size }))}</div>`
    : '';
  return `<div class="smd-graph-wrap"><svg class="smd-graph-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeHtml(summary)}">` +
    `<title>${escapeHtml(summary)}</title>${edgeSvg}${nodeSvg}</svg></div>${cycleWarn}`;
}

export function dependencyGraphMarkdown(source: string, rootId?: string, today?: string, options?: ComputedSourceOptions): string[] {
  const { edges } = collectGraph(effectiveSource(source, options), rootId, today ?? options?.today);
  if (!edges.length) return ['*No block dependencies found.*'];
  return edges.map((e) => `- [${e.from}](#${e.from}) — \`${e.type}\` → [${e.to}](#${e.to})`);
}

// ---------- 3. :::doc-health ----------

export interface DocHealthCounts {
  openTasks: number;
  overdueTasks: number;
  openQuestions: number;
  unvalidatedAssumptions: number;
  openRisks: number;
  highRisks: number;
  openReviews: number;
  staleReviews: number;
  blockedGates: number;
}

export function computeDocHealth(source: string, today?: string, options?: ComputedSourceOptions): DocHealthCounts {
  const text = effectiveSource(source, options);
  const date = todayOf({ today: today ?? options?.today });
  const tasks = extractTasks(text, date);
  const openTasks = tasks.filter((t) => !t.done);
  const overdueTasks = openTasks.filter((t) => t.overdue === true);
  const blocks = documentBlocks(text, date);
  const openQuestions = blocks.filter((b) =>
    b.type === 'question'
    && !['answered', 'incorporated', 'withdrawn'].includes(String(questionState.get(b) ?? b.attrs.status ?? 'open').toLowerCase())).length;
  const unvalidatedAssumptions = blocks.filter((b) => b.type === 'assumption' && String(b.attrs.status ?? 'unvalidated').toLowerCase() === 'unvalidated').length;
  const openRisksList = blocks.filter((b) => b.type === 'risk' && String(b.attrs.status ?? 'open').toLowerCase() !== 'closed');
  const highRisks = openRisksList.filter((b) => ['high', 'critical'].includes(String(b.attrs.impact ?? 'medium').toLowerCase())).length;
  const reviews = reviewItems(text);
  const openReviewsList = reviews.filter((r) => r.open && !r.answer);
  const staleReviews = openReviewsList.filter((r) => r.stale).length;
  const blockedGates = blocks.filter((b) => b.type === 'gate' && String(b.attrs.status ?? 'open').toLowerCase() === 'blocked').length;
  return {
    openTasks: openTasks.length,
    overdueTasks: overdueTasks.length,
    openQuestions,
    unvalidatedAssumptions,
    openRisks: openRisksList.length,
    highRisks,
    openReviews: openReviewsList.length,
    staleReviews,
    blockedGates,
  };
}

function healthTile(value: number, tileLabel: string, tone: 'ok' | 'warn' | 'bad' | 'neutral', sub?: string): string {
  return `<div class="smd-health-tile smd-health-${tone}">` +
    `<span class="smd-health-value">${value}</span>` +
    `<span class="smd-health-label">${escapeHtml(tileLabel)}</span>` +
    (sub ? `<span class="smd-health-sub">${escapeHtml(sub)}</span>` : '') +
    `</div>`;
}

export function documentHealthHtml(source: string, m: Messages = EN, today?: string, options?: ComputedSourceOptions): string {
  const h = computeDocHealth(source, today, options);
  const tiles = [
    healthTile(
      h.openTasks, m['docHealth.tasks'],
      h.overdueTasks > 0 ? 'bad' : h.openTasks > 0 ? 'neutral' : 'ok',
      h.overdueTasks > 0 ? label(m, 'docHealth.overdue', { count: h.overdueTasks }) : undefined,
    ),
    healthTile(h.openQuestions, m['docHealth.questions'], h.openQuestions > 0 ? 'warn' : 'ok'),
    healthTile(h.unvalidatedAssumptions, m['docHealth.assumptions'], h.unvalidatedAssumptions > 0 ? 'warn' : 'ok'),
    healthTile(
      h.openRisks, m['docHealth.risks'],
      h.highRisks > 0 ? 'bad' : h.openRisks > 0 ? 'warn' : 'ok',
      h.highRisks > 0 ? label(m, 'docHealth.high', { count: h.highRisks }) : undefined,
    ),
    healthTile(
      h.openReviews, m['docHealth.reviews'],
      h.staleReviews > 0 ? 'bad' : h.openReviews > 0 ? 'warn' : 'ok',
      h.staleReviews > 0 ? label(m, 'docHealth.stale', { count: h.staleReviews }) : undefined,
    ),
  ];
  if (h.blockedGates > 0) {
    tiles.push(healthTile(h.blockedGates, m['docHealth.blockedGates'], 'bad'));
  }
  return `<div class="smd-health-grid" role="region" aria-label="${escapeHtml(m['docHealth.label'])}">${tiles.join('')}</div>`;
}

export function docHealthMarkdown(source: string, today?: string, options?: ComputedSourceOptions): string[] {
  const h = computeDocHealth(source, today, options);
  const parts = [
    `${h.openTasks} open task(s)${h.overdueTasks ? ` (${h.overdueTasks} overdue)` : ''}`,
    `${h.openQuestions} open question(s)`,
    `${h.unvalidatedAssumptions} unvalidated assumption(s)`,
    `${h.openRisks} open risk(s)${h.highRisks ? ` (${h.highRisks} high/critical)` : ''}`,
    `${h.openReviews} open review(s)${h.staleReviews ? ` (${h.staleReviews} stale)` : ''}`,
  ];
  if (h.blockedGates > 0) parts.push(`${h.blockedGates} blocked gate(s)`);
  return [`> **Document health:** ${parts.join(' · ')}`];
}

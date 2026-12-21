import { projectFlowScope, type ProjectedEdge, type ProjectedNode } from './flowLayout';
import { parseFlowBlock, type FlowBlock, type FlowBoundary } from './flowParser';
import { FLOW_KIND_SPECS, type FlowKind, type FlowMermaidShape } from './flowSpec';

/**
 * Transpiles a ```flow``` block into valid, natively rendered GitHub ```mermaid``` (`flowchart LR` / `TB`)
 * at the block's initial zoom depth (rolling up deep sub-resource edges, grouping into `subgraph` blocks
 * for the default boundary lens, and mapping all 52 L2 component archetypes to semantic Mermaid shapes).
 */

const RESERVED_MERMAID_IDS = new Set([
  'end', 'subgraph', 'graph', 'flowchart', 'direction', 'style', 'classdef', 'class', 'click', 'linkstyle', 'default',
]);

export function flowToMermaid(source: string | readonly string[] | FlowBlock, title?: string): string {
  const block = typeof source === 'object' && 'nodes' in source && 'edges' in source
    ? source
    : parseFlowBlock(source, { title });

  const projected = projectFlowScope(block, null, null);
  const dir = block.direction === 'tb' ? 'TB' : 'LR';
  const lines: string[] = [];

  const headingTitle = title ?? block.title;
  if (headingTitle) {
    lines.push('---');
    lines.push(`title: "${escapeMermaidYaml(headingTitle)}"`);
    lines.push('---');
  }
  lines.push(`flowchart ${dir}`);

  const primaryNodes = projected.nodes.filter((n) => !n.stub);
  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const n of primaryNodes) {
    idMap.set(n.id, safeMermaidId(n.id, usedIds));
  }

  const activeLens = block.defaultLens;
  const explicitBoundaries = new Map<string, FlowBoundary>();
  if (activeLens && activeLens !== 'none') {
    for (const b of block.boundaries) {
      if (b.lens === activeLens) explicitBoundaries.set(b.id, b);
    }
  }

  const grouped = new Map<string, ProjectedNode[]>();
  const ungrouped: ProjectedNode[] = [];

  if (activeLens && activeLens !== 'none') {
    for (const n of primaryNodes) {
      const gid = n.lenses[activeLens];
      if (gid) {
        const list = grouped.get(gid) ?? [];
        list.push(n);
        grouped.set(gid, list);
      } else {
        ungrouped.push(n);
      }
    }
  } else {
    ungrouped.push(...primaryNodes);
  }

  const orderedGroupIds = [
    ...[...explicitBoundaries.keys()].filter((k) => grouped.has(k)),
    ...[...grouped.keys()].filter((k) => !explicitBoundaries.has(k)),
  ];

  const stageLabelById = activeLens === 'stage'
    ? new Map(block.stages.map((s) => [s.id, s.label]))
    : undefined;
  for (const gid of orderedGroupIds) {
    const members = grouped.get(gid)!;
    const decl = explicitBoundaries.get(gid);
    const baseLabel = decl?.label ?? stageLabelById?.get(gid) ?? gid;
    const subId = safeMermaidId(`sg_${gid}`, usedIds);
    const meta = [decl?.cidr, decl?.region].filter(Boolean).join(' · ');
    const subLabel = escapeMermaidLabel(meta ? `${baseLabel} (${meta})` : baseLabel);
    lines.push(`  subgraph ${subId}["${subLabel}"]`);
    for (const n of members) {
      lines.push(`    ${formatMermaidNode(idMap.get(n.id)!, n)}`);
    }
    lines.push('  end');
  }

  for (const n of ungrouped) {
    lines.push(`  ${formatMermaidNode(idMap.get(n.id)!, n)}`);
  }

  for (const e of projected.edges) {
    const fromId = idMap.get(e.from);
    const toId = idMap.get(e.to);
    if (!fromId || !toId) continue;
    lines.push(`  ${formatMermaidEdge(fromId, toId, e)}`);
  }

  return lines.join('\n');
}

function safeMermaidId(raw: string, used: Set<string>): string {
  let clean = raw.replace(/^@/, 'team_').replace(/\./g, '__').replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(clean)) clean = `n_${clean}`;
  if (RESERVED_MERMAID_IDS.has(clean.toLowerCase())) clean = `n_${clean}`;
  let candidate = clean;
  let seq = 2;
  while (used.has(candidate)) {
    candidate = `${clean}_${seq++}`;
  }
  used.add(candidate);
  return candidate;
}

function escapeMermaidYaml(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapeMermaidLabel(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatMermaidNode(mId: string, n: ProjectedNode): string {
  const spec = FLOW_KIND_SPECS[n.kind as FlowKind] ?? FLOW_KIND_SPECS.service;
  const shape: FlowMermaidShape = spec.mermaidShape;
  const parts = [n.label];
  if (n.tech) parts.push(`(${n.tech})`);
  if (n.zoomable) parts.push(`[+${n.childCount}]`);
  const text = escapeMermaidLabel(parts.join(' '));

  switch (shape) {
    case 'cylinder': return `${mId}[("${text}")]`;
    case 'hexagon': return `${mId}{{"${text}"}}`;
    case 'asymmetric': return `${mId}>"${text}"]`;
    case 'subroutine': return `${mId}[["${text}"]]`;
    case 'stadium': return `${mId}(["${text}"])`;
    case 'rhombus': return `${mId}{"${text}"}`;
    case 'rect':
    default: return `${mId}["${text}"]`;
  }
}

function formatMermaidEdge(fromId: string, toId: string, e: ProjectedEdge): string {
  const p = e.primaryEdge;
  const isDotted = e.dotted || p.resilience.fallback === true || e.mode === 'control';
  const tags: string[] = [];
  if (e.label) tags.push(e.label);
  if (p.compliance.data && p.compliance.data !== 'internal' && p.compliance.data !== 'public') {
    tags.push(`[${p.compliance.data.toUpperCase()}]`);
  }
  const label = tags.length ? escapeMermaidLabel(tags.join(' ')) : '';

  if (e.bidirectional) {
    return label ? `${fromId} <-->|"${label}"| ${toId}` : `${fromId} <--> ${toId}`;
  }
  if (isDotted) {
    return label ? `${fromId} -.->|"${label}"| ${toId}` : `${fromId} -.-> ${toId}`;
  }
  return label ? `${fromId} -->|"${label}"| ${toId}` : `${fromId} --> ${toId}`;
}

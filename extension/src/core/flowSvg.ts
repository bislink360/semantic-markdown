import { escapeHtml, resolveColor } from './attrs';
import { flowIconGroup, FLOW_ICON_PATHS } from './flowIcons';
import {
  layoutFlowScope,
  projectFlowScope,
  type FlowLayoutResult,
  type LayoutBoundaryBox,
  type LayoutEdgeRoute,
  type LayoutNodeBox,
  type ProjectedFlowScope,
} from './flowLayout';
import { parseFlowBlock, parsePerGbRate, type FlowBlock } from './flowParser';
import type { FlowKind } from './flowSpec';
import { idHref, splitIdRef } from './idTarget';
import { EN, type Messages } from './i18n';

/**
 * Accessible themed SVG & progressive-disclosure Enterprise Architecture widget renderer for ```flow``` blocks.
 * Renders static vector SVG out-of-the-box (working in print, PDF, and JS-disabled HTML) plus compact `data-smd-flow`
 * hydration state for trusted `extension/media/runtime.js`.
 */

const LENS_LABELS: Readonly<Record<string, string>> = {
  zone: 'Network Zones',
  owner: 'Team Ownership',
  domain: 'Bounded Context',
  region: 'Residency Region',
  stage: 'Pipeline Stage',
  lifecycle: 'Lifecycle State',
  none: 'None',
};

export interface RenderFlowOptions {
  readonly title?: string;
  readonly line?: string | number;
  readonly figureId?: string;
  readonly figureCaption?: string;
  readonly messages?: Messages;
}

export function renderFlowHtml(source: string, options: RenderFlowOptions = {}): string {
  const m = options.messages ?? EN;
  const lineNum = typeof options.line === 'number' ? options.line : Number.parseInt(String(options.line ?? '0'), 10) || 0;
  const block = parseFlowBlock(source, {
    fenceLine: lineNum,
    title: options.title,
    figureId: options.figureId,
    figureCaption: options.figureCaption,
  });

  const projected = projectFlowScope(block, null, null);
  const layout = layoutFlowScope(block, projected, block.defaultLens);

  const diagramTitle = block.title || block.figureCaption || m['runtime.diagram'];
  const explicitNodeCount = block.nodes.filter((n) => !n.implicit).length;
  const ariaSummary = `${diagramTitle} — ${explicitNodeCount} components, ${block.edges.length} flows`;

  // Progressive disclosure flags (#RK1): only show controls whose attributes exist in this block
  const hasZoomLayers = block.maxDepth > 1 || block.nodes.some((n) => Boolean(n.drill));
  const hasBoundaries = block.availableLenses.length > 0;
  const hasCompliance = block.edges.some((e) => Boolean(e.compliance.data || e.compliance.transforms.length))
    || block.nodes.some((n) => Boolean(n.compliance.retention || n.compliance.transforms.length || n.compliance.region));
  const hasResilience = block.nodes.some((n) => n.resilience.tier !== undefined || Boolean(n.resilience.ha || n.resilience.rto || n.resilience.rpo))
    || block.edges.some((e) => Boolean(e.resilience.strategy || e.resilience.fallback));
  const hasFinops = block.nodes.some((n) => n.finops.costMonthly !== undefined)
    || block.edges.some((e) => e.finops.costMonthly !== undefined)
    || block.boundaries.some((b) => Boolean(b.egressCost));
  const hasLatency = block.nodes.some((n) => n.finops.p99Ms !== undefined)
    || block.edges.some((e) => e.finops.p99Ms !== undefined);
  const hasSaturation = block.nodes.some((n) => n.finops.saturationPct !== undefined)
    || block.edges.some((e) => e.finops.saturationPct !== undefined);
  const hasTimeline = block.phases.length > 0
    || block.nodes.some((n) => Boolean(n.lifecycle.state && n.lifecycle.state !== 'live') || Boolean(n.lifecycle.phase))
    || block.edges.some((e) => Boolean(e.lifecycle.state && e.lifecycle.state !== 'live') || Boolean(e.lifecycle.phase));

  const toolbarHtml = renderFlowToolbar(block, {
    hasZoomLayers,
    hasBoundaries,
    hasCompliance,
    hasResilience,
    hasFinops,
    hasLatency,
    hasSaturation,
    hasTimeline,
  });

  const svgHtml = renderFlowSvgElement(block, projected, layout, ariaSummary);
  const legendHtml = renderFlowLegend(block);
  const inspectorHtml = renderInitialInspector(block, explicitNodeCount);
  const hiddenRefsHtml = renderHiddenRefAnchors(block);
  const payloadJson = serializeFlowRuntimePayload(block);

  const lineAttr = options.line !== undefined && options.line !== '' ? ` data-line="${escapeHtml(String(options.line))}"` : '';

  return `<div class="smd-flow" role="region" aria-label="${escapeHtml(diagramTitle)}"${lineAttr} data-smd-flow="${escapeHtml(payloadJson)}">` +
    (block.title ? `<div class="smd-flow-header"><span class="smd-flow-title">${escapeHtml(block.title)}</span><span class="smd-flow-meta">${explicitNodeCount} nodes · ${block.edges.length} flows${block.maxDepth > 1 ? ` · L1–L${block.maxDepth}` : ''}</span></div>` : '') +
    toolbarHtml +
    `<div class="smd-flow-viewport"><div class="smd-flow-stage">${svgHtml}</div></div>` +
    legendHtml +
    inspectorHtml +
    hiddenRefsHtml +
    `</div>\n`;
}

interface ToolbarFeatures {
  readonly hasZoomLayers: boolean;
  readonly hasBoundaries: boolean;
  readonly hasCompliance: boolean;
  readonly hasResilience: boolean;
  readonly hasFinops: boolean;
  readonly hasLatency: boolean;
  readonly hasSaturation: boolean;
  readonly hasTimeline: boolean;
}

function renderFlowToolbar(block: FlowBlock, f: ToolbarFeatures): string {
  const parts: string[] = [];

  if (f.hasZoomLayers) {
    parts.push(
      `<div class="smd-flow-crumbs" data-flow-crumbs aria-label="Architecture zoom level">` +
      `<button type="button" class="smd-flow-btn smd-flow-up" data-flow-action="zoom-up" aria-label="Zoom up one level" hidden>← Up</button>` +
      `<span class="smd-flow-crumb-list" data-flow-crumb-list><span class="smd-flow-crumb-current">L1 Overview</span></span>` +
      `</div>`,
    );
  }

  if (f.hasBoundaries) {
    const lenses = [...block.availableLenses, 'none'];
    const options = lenses.map((l) => {
      const sel = l === block.defaultLens ? ' selected' : '';
      return `<option value="${escapeHtml(l)}"${sel}>${escapeHtml(LENS_LABELS[l] ?? l)}</option>`;
    }).join('');
    parts.push(
      `<label class="smd-flow-ctrl"><span class="smd-flow-ctrl-lbl">Boundaries</span>` +
      `<select class="smd-flow-select" data-flow-select="lens" aria-label="Boundary grouping lens">${options}</select></label>`,
    );
  }

  const overlays: Array<[string, string]> = [['lineage', 'Flow Lineage']];
  if (f.hasCompliance) overlays.push(['compliance', 'Compliance & PII']);
  if (f.hasResilience) overlays.push(['outage', 'Simulate Outage']);
  if (f.hasFinops) overlays.push(['finops', 'FinOps Cost ($/mo)']);
  if (f.hasLatency) overlays.push(['latency', 'Tail Latency (p99)']);
  if (f.hasSaturation) overlays.push(['saturation', 'Saturation (%)']);

  if (overlays.length > 1) {
    const opts = overlays.map(([val, lbl], idx) => `<option value="${val}"${idx === 0 ? ' selected' : ''}>${escapeHtml(lbl)}</option>`).join('');
    parts.push(
      `<label class="smd-flow-ctrl"><span class="smd-flow-ctrl-lbl">EA Mode</span>` +
      `<select class="smd-flow-select" data-flow-select="overlay" aria-label="Enterprise architecture analysis mode">${opts}</select></label>`,
    );
  }

  if (f.hasTimeline) {
    const phaseItems: Array<[string, string]> = [['all', 'All Phases']];
    if (block.phases.length > 0) {
      for (const p of block.phases) phaseItems.push([p.id, p.label]);
    } else {
      phaseItems.push(['as-is', 'Current (As-Is)'], ['target', 'Target State']);
    }
    const opts = phaseItems.map(([id, lbl], idx) => `<option value="${escapeHtml(id)}"${idx === 0 ? ' selected' : ''}>${escapeHtml(lbl)}</option>`).join('');
    parts.push(
      `<label class="smd-flow-ctrl"><span class="smd-flow-ctrl-lbl">Timeline</span>` +
      `<select class="smd-flow-select" data-flow-select="phase" aria-label="Lifecycle roadmap timeline">${opts}</select></label>`,
    );
  }

  parts.push(
    `<button type="button" class="smd-flow-btn smd-flow-live-btn" data-flow-action="toggle-live" aria-pressed="true" aria-label="Toggle live data-flow animation">● Live</button>`,
    `<div class="smd-flow-zoom-bar" role="group" aria-label="Viewport zoom">` +
    `<button type="button" class="smd-flow-btn" data-flow-action="opt-out" aria-label="Zoom out">−</button>` +
    `<button type="button" class="smd-flow-btn smd-flow-zoom-pct" data-flow-action="opt-reset" aria-label="Reset zoom to 100%">100%</button>` +
    `<button type="button" class="smd-flow-btn" data-flow-action="opt-in" aria-label="Zoom in">+</button>` +
    `</div>`,
  );

  return `<div class="smd-flow-toolbar" role="toolbar" aria-label="Architecture diagram controls">${parts.join('')}</div>`;
}

export function renderFlowSvgElement(
  _block: FlowBlock,
  _projected: ProjectedFlowScope,
  layout: FlowLayoutResult,
  ariaSummary: string,
): string {
  const { width, height } = layout;

  const lanesSvg = layout.lanes.map((lane) => (
    `<g class="smd-flow-lane" aria-hidden="true">` +
    `<text x="${Math.round(lane.x + lane.width / 2)}" y="${lane.y}" text-anchor="middle" class="smd-flow-lane-title">${escapeHtml(trunc(lane.label, 24))}</text>` +
    `</g>`
  )).join('');

  const scopeFrameSvg = layout.scopeFrame
    ? `<g class="smd-flow-scope-frame">` +
      `<title>${escapeHtml(layout.scopeFrame.label)}</title>` +
      `<rect x="${layout.scopeFrame.x}" y="${layout.scopeFrame.y}" width="${layout.scopeFrame.width}" height="${layout.scopeFrame.height}" rx="12" ry="12"/>` +
      `<text x="${layout.scopeFrame.x + 12}" y="${layout.scopeFrame.y + 17}" class="smd-flow-scope-title">${escapeHtml(trunc(layout.scopeFrame.label, Math.max(18, Math.floor((layout.scopeFrame.width - 24) / 7))))}</text>` +
      `</g>`
    : '';

  const boundariesSvg = layout.boundaries.map((b) => renderBoundarySvg(b)).join('');
  const edgesSvg = layout.edges.map((e) => renderEdgeSvg(e)).join('');
  const nodesSvg = layout.nodes.map((n) => renderNodeSvg(n)).join('');

  return `<svg class="smd-flow-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="${escapeHtml(ariaSummary)}">` +
    `<title>${escapeHtml(ariaSummary)}</title>` +
    lanesSvg +
    scopeFrameSvg +
    `<g class="smd-flow-boundaries">${boundariesSvg}</g>` +
    `<g class="smd-flow-edges">${edgesSvg}</g>` +
    `<g class="smd-flow-nodes">${nodesSvg}</g>` +
    `</svg>`;
}

function renderBoundarySvg(b: LayoutBoundaryBox): string {
  const strokeCss = resolveColor(b.color) ?? 'var(--smd-indigo)';
  const tintCss = `var(--smd-${b.color}-soft, var(--smd-indigo-soft))`;
  const badges = [b.cidr, b.region, b.trust ? `trust:${b.trust}` : '', b.egressCost ? `egress:${b.egressCost}` : ''].filter(Boolean).join(' · ');

  const bridges = b.bridges.map((br) => (
    `<line x1="${br.x1}" y1="${br.y1}" x2="${br.x2}" y2="${br.y2}" class="smd-flow-boundary-bridge" style="stroke:${escapeHtml(strokeCss)}"/>`
  )).join('');

  const rects = b.subBoxes.map((sb, idx) => {
    const caption = idx === 0
      ? (badges ? `${b.label} (${badges})` : b.label)
      : `${b.label} (cont.)`;
    return `<rect x="${sb.x}" y="${sb.y}" width="${sb.width}" height="${sb.height}" rx="10" ry="10" class="smd-flow-boundary-rect" style="stroke:${escapeHtml(strokeCss)};fill:${escapeHtml(tintCss)}"/>` +
      `<text x="${sb.x + 10}" y="${sb.y + 14}" class="smd-flow-boundary-label" style="fill:${escapeHtml(strokeCss)}">${escapeHtml(trunc(caption, Math.max(16, Math.floor(sb.width / 6.5))))}</text>`;
  }).join('');

  return `<g class="smd-flow-boundary" data-flow-boundary="${escapeHtml(b.boundaryId)}" tabindex="0" role="button" aria-label="${escapeHtml(`Boundary ${b.label} (${b.memberIds.length} components)`)}">${bridges}${rects}</g>`;
}

function renderEdgeSvg(route: LayoutEdgeRoute): string {
  const { edge } = route;
  const mode = edge.mode || 'sync';
  const primary = edge.primaryEdge;
  const isFallback = primary.resilience.fallback === true;
  const cls = [
    'smd-flow-edge',
    `smd-flow-edge-${mode.replace(/[^a-z0-9-]/g, '')}`,
    edge.dotted || isFallback ? 'smd-flow-edge-dotted' : '',
    primary.lifecycle.state ? `smd-flow-lifecycle-${primary.lifecycle.state}` : '',
  ].filter(Boolean).join(' ');

  const arrow = `<polygon points="0,0 -8,-3.8 -8,3.8" transform="translate(${route.endX},${route.endY}) rotate(${route.arrowAngleDeg})" class="smd-flow-arrow"/>`;
  const biArrow = edge.bidirectional
    ? `<polygon points="0,0 8,-3.8 8,3.8" transform="translate(${route.startX},${route.startY}) rotate(${route.arrowAngleDeg})" class="smd-flow-arrow"/>`
    : '';

  // Mode marker glyph on midpoint + concise de-overlapped pill badge
  const modeTag = mode === 'batch' ? '⏱ ' : (mode === 'stream' || mode === 'async' ? '≋ ' : '');
  const textLabel = edge.label ? `${modeTag}${trunc(edge.label, 20)}` : (mode !== 'sync' ? mode : '');
  const pillW = textLabel ? Math.round(textLabel.length * 5.9 + 14) : 0;
  const labelSvg = textLabel
    ? `<g class="smd-flow-edge-tag">` +
      `<rect x="${Math.round(route.labelX - pillW / 2)}" y="${Math.round(route.labelY - 9.5)}" width="${pillW}" height="19" rx="5" ry="5" class="smd-flow-edge-pill"/>` +
      `<text x="${route.labelX}" y="${Math.round((route.labelY + 3.5) * 10) / 10}" text-anchor="middle" class="smd-flow-edge-label">${escapeHtml(textLabel)}</text>` +
      `</g>`
    : '';

  const aria = `Flow ${edge.from} to ${edge.to}${edge.label ? `: ${edge.label}` : ''} (${mode})`;
  return `<g class="${cls}" data-flow-edge="${escapeHtml(route.id)}" data-flow-from="${escapeHtml(edge.from)}" data-flow-to="${escapeHtml(edge.to)}" tabindex="0" role="button" aria-label="${escapeHtml(aria)}">` +
    `<path d="${route.pathD}" class="smd-flow-edge-hit" fill="none"/>` +
    `<path d="${route.pathD}" class="smd-flow-edge-line" fill="none"/>` +
    `<path d="${route.pathD}" class="smd-flow-edge-pulse" fill="none" aria-hidden="true"/>` +
    arrow + biArrow + labelSvg +
    `</g>`;
}

function renderNodeSvg(box: LayoutNodeBox): string {
  const { node, x, y, width, height } = box;
  const src = node.sourceNode;
  const state = src.lifecycle.state ?? 'live';

  if (node.stub) {
    const stubLabel = node.stub === 'ingress' ? `◀ ${node.label}` : `${node.label} ▶`;
    return `<g class="smd-flow-node smd-flow-node-stub smd-flow-stub-${node.stub}" data-flow-node="${escapeHtml(node.id)}"${node.stubJumpScope !== undefined ? ` data-flow-jump="${escapeHtml(node.stubJumpScope ?? '')}"` : ''} tabindex="0" role="button" aria-label="${escapeHtml(`External ${node.stub} ${node.label}`)}">` +
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" ry="8" class="smd-flow-card"/>` +
      flowIconGroup(node.kind, x + 10, y + 10, 15) +
      `<text x="${x + 31}" y="${y + 22}" class="smd-flow-node-title">${escapeHtml(trunc(stubLabel, 16))}</text>` +
      `<text x="${x + 31}" y="${y + 38}" class="smd-flow-node-sub">${escapeHtml(node.stub === 'ingress' ? 'External caller' : 'External consumer')}</text>` +
      `</g>`;
  }

  const classes = [
    'smd-flow-node',
    `smd-flow-kind-${node.kind}`,
    `smd-flow-lifecycle-${state}`,
    node.zoomable ? 'smd-flow-node-zoomable' : '',
    node.drill ? 'smd-flow-node-drill' : '',
  ].filter(Boolean).join(' ');

  // Stacked backplate card when container holds zoomable children (`⊕ N`)
  const stackBackplate = node.zoomable
    ? `<rect x="${x + 4}" y="${y + 4}" width="${width}" height="${height}" rx="9" ry="9" class="smd-flow-card-stack" aria-hidden="true"/>`
    : '';

  const subtitleParts: string[] = [];
  if (node.tech) subtitleParts.push(node.tech);
  else subtitleParts.push(node.kind);
  if (src.resilience.tier !== undefined) subtitleParts.push(`T${src.resilience.tier}`);
  if (src.compliance.retention) subtitleParts.push(src.compliance.retention);
  if (src.lifecycle.sunset) subtitleParts.push(`sunset ${src.lifecycle.sunset}`);

  const subtitle = subtitleParts.join(' · ');

  let topRightBadge = '';
  if (node.zoomable) {
    const badgeText = `⊕ ${node.childCount}`;
    const bw = Math.max(32, badgeText.length * 6.5 + 10);
    topRightBadge = `<g class="smd-flow-expand-pill" data-flow-zoom-into="${escapeHtml(node.id)}">` +
      `<rect x="${x + width - bw - 7}" y="${y + 7}" width="${bw}" height="17" rx="8.5" ry="8.5"/>` +
      `<text x="${Math.round(x + width - bw / 2 - 7)}" y="${y + 19}" text-anchor="middle">${escapeHtml(badgeText)}</text>` +
      `</g>`;
  } else if (node.drill) {
    topRightBadge = `<g class="smd-flow-drill-pill" data-flow-drill-ref="${escapeHtml(node.drill)}">` +
      `<rect x="${x + width - 33}" y="${y + 7}" width="26" height="17" rx="8.5" ry="8.5"/>` +
      `<text x="${x + width - 20}" y="${y + 19}" text-anchor="middle">↗</text>` +
      `</g>`;
  } else if (src.resilience.tier === 0) {
    topRightBadge = `<g class="smd-flow-tier0-pill" aria-hidden="true">` +
      `<rect x="${x + width - 31}" y="${y + 7}" width="24" height="16" rx="5" ry="5"/>` +
      `<text x="${x + width - 19}" y="${y + 18.5}" text-anchor="middle">T0</text>` +
      `</g>`;
  }

  const titleMaxChars = (node.zoomable || node.drill || src.resilience.tier === 0) ? 17 : 22;
  const ariaParts = [
    `${node.label} (${node.kind}${node.tech ? `, ${node.tech}` : ''})`,
    node.zoomable ? `contains ${node.childCount} internal components` : '',
    node.drill ? `drills into ${node.drill}` : '',
    src.resilience.tier !== undefined ? `Tier-${src.resilience.tier}` : '',
  ].filter(Boolean).join(', ');

  return `<g class="${classes}" data-flow-node="${escapeHtml(node.id)}" tabindex="0" role="button" aria-label="${escapeHtml(ariaParts)}">` +
    stackBackplate +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="9" ry="9" class="smd-flow-card"/>` +
    `<rect x="${x + 9}" y="${y + 11}" width="26" height="26" rx="6" ry="6" class="smd-flow-icon-box" aria-hidden="true"/>` +
    flowIconGroup(node.kind, x + 14, y + 16, 16) +
    `<text x="${x + 42}" y="${y + 24}" class="smd-flow-node-title">${escapeHtml(trunc(node.label, titleMaxChars))}</text>` +
    `<text x="${x + 42}" y="${y + 41}" class="smd-flow-node-sub">${escapeHtml(trunc(subtitle, 24))}</text>` +
    renderNodeBottomPills(src, x + 10, y + 57, width - 20) +
    topRightBadge +
    `</g>`;
}

function renderNodeBottomPills(node: FlowBlock['nodes'][number], x: number, y: number, maxWidth: number): string {
  const tags: string[] = [];
  if (node.resilience.ha) tags.push(node.resilience.ha);
  if (node.compliance.transforms.length) tags.push(`⛨ ${node.compliance.transforms[0]}`);
  if (node.finops.cost) tags.push(node.finops.cost);
  if (node.finops.p99) tags.push(`p99 ${node.finops.p99}`);
  if (node.lifecycle.state && node.lifecycle.state !== 'live') tags.push(node.lifecycle.state);
  if (!tags.length) return '';
  const line = trunc(tags.join(' · '), Math.floor(maxWidth / 5.6));
  return `<text x="${x}" y="${y}" class="smd-flow-node-meta">${escapeHtml(line)}</text>`;
}

function renderFlowLegend(block: FlowBlock): string {
  const modes = new Set(block.edges.map((e) => e.coupling.mode));
  const items: string[] = [];
  if (modes.has('sync') || modes.size === 0) {
    items.push(`<span class="smd-flow-leg-item"><span class="smd-flow-leg-swatch smd-flow-leg-sync" aria-hidden="true"></span>Sync / Blocking</span>`);
  }
  if (modes.has('async') || modes.has('stream')) {
    items.push(`<span class="smd-flow-leg-item"><span class="smd-flow-leg-swatch smd-flow-leg-stream" aria-hidden="true"></span>Async / Stream</span>`);
  }
  if (modes.has('batch')) {
    items.push(`<span class="smd-flow-leg-item"><span class="smd-flow-leg-swatch smd-flow-leg-batch" aria-hidden="true"></span>Batch</span>`);
  }
  if (modes.has('control') || block.edges.some((e) => e.resilience.fallback)) {
    items.push(`<span class="smd-flow-leg-item"><span class="smd-flow-leg-swatch smd-flow-leg-dotted" aria-hidden="true"></span>Control / Fallback</span>`);
  }
  if (block.maxDepth > 1) {
    items.push(`<span class="smd-flow-leg-item"><strong>⊕ N</strong> Click container to zoom inside</span>`);
  }
  items.push(`<span class="smd-flow-leg-item">Click node, boundary, or arrow to inspect</span>`);
  return `<div class="smd-flow-legend">${items.join('')}</div>`;
}

function renderInitialInspector(block: FlowBlock, explicitNodeCount: number): string {
  const totalNodeCost = block.nodes.reduce((acc, n) => acc + (n.finops.costMonthly ?? 0), 0);
  const totalEdgeCost = block.edges.reduce((acc, e) => acc + (e.finops.costMonthly ?? 0), 0);
  const totalCost = Math.round(totalNodeCost + totalEdgeCost);
  const finopsNote = totalCost > 0 ? ` · Est. run cost: $${totalCost.toLocaleString('en-US')}/mo` : '';
  return `<div class="smd-flow-inspector" data-flow-inspector role="status" aria-live="polite">` +
    `<span class="smd-flow-insp-hint">Ready — ${explicitNodeCount} components, ${block.edges.length} flows${finopsNote}. Click any component to trace lineage, click an arrow for its data contract, or click ⊕ to zoom in.</span>` +
    `</div>`;
}

function resolveRefHref(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('#')) return trimmed;
  const split = splitIdRef(trimmed);
  if (split.path) return idHref(split);
  return `#${trimmed}`;
}

function renderHiddenRefAnchors(block: FlowBlock): string {
  if (!block.refItems.length) return '';
  const seen = new Set<string>();
  const anchors: string[] = [];
  for (const item of block.refItems) {
    if (seen.has(item.raw)) continue;
    seen.add(item.raw);
    const href = resolveRefHref(item.raw);
    anchors.push(`<a data-flow-ref="${escapeHtml(item.raw)}" href="${escapeHtml(href)}">${escapeHtml(item.raw)}</a>`);
  }
  return `<div class="smd-flow-refs" hidden>${anchors.join('')}</div>`;
}

/** Serialize compact AST + used SVG icon glyphs for client-side interactive zoom/lenses/simulation in `runtime.js`. */
function serializeFlowRuntimePayload(block: FlowBlock): string {
  const usedKinds = new Set<FlowKind>(['service']);
  for (const n of block.nodes) usedKinds.add(n.kind);
  const icons: Record<string, string> = {};
  for (const k of usedKinds) icons[k] = FLOW_ICON_PATHS[k] ?? FLOW_ICON_PATHS.service;

  const boundaryEgressRates: Record<string, number> = {};
  for (const b of block.boundaries) {
    const rate = parsePerGbRate(b.egressCost);
    if (rate !== undefined) boundaryEgressRates[`${b.lens}:${b.id}`] = rate;
  }

  const payload = {
    title: block.title ?? '',
    defaultLens: block.defaultLens,
    direction: block.direction,
    explicitZoom: block.explicitZoom ?? null,
    initialZoomDepth: block.initialZoomDepth,
    maxDepth: block.maxDepth,
    availableLenses: block.availableLenses,
    stages: block.stages.map((s) => ({ id: s.id, label: s.label, rank: s.rank })),
    phases: block.phases.map((p) => ({ id: p.id, label: p.label, order: p.order })),
    boundaries: block.boundaries.map((b) => ({
      id: b.id,
      lens: b.lens,
      label: b.label,
      trust: b.trust ?? '',
      cidr: b.cidr ?? '',
      region: b.region ?? '',
      egressCost: b.egressCost ?? '',
      egressRatePerGb: boundaryEgressRates[`${b.lens}:${b.id}`] ?? null,
      owner: b.owner ?? '',
      color: b.color ?? '',
      drill: b.drill ?? '',
      refs: b.refs,
    })),
    nodes: block.nodes.map((n) => ({
      id: n.id,
      path: n.path,
      depth: n.depth,
      parentId: n.parentId,
      childIds: n.childIds,
      label: n.label,
      kind: n.kind,
      tech: n.tech ?? '',
      subresource: Boolean(n.semanticClass.subresource),
      stateful: Boolean(n.semanticClass.stateful),
      buffered: Boolean(n.semanticClass.buffered),
      complianceSink: Boolean(n.semanticClass.complianceSink),
      drill: n.drill ?? '',
      stage: n.stage ?? '',
      lenses: n.lenses,
      tier: n.resilience.tier ?? null,
      ha: n.resilience.ha ?? '',
      rto: n.resilience.rto ?? '',
      rpo: n.resilience.rpo ?? '',
      slo: n.resilience.slo ?? '',
      region: n.compliance.region ?? '',
      retention: n.compliance.retention ?? '',
      transforms: n.compliance.transforms,
      cost: n.finops.cost ?? '',
      costMonthly: n.finops.costMonthly ?? null,
      p99: n.finops.p99 ?? '',
      p99Ms: n.finops.p99Ms ?? null,
      saturation: n.finops.saturation ?? '',
      saturationPct: n.finops.saturationPct ?? null,
      throughput: n.finops.throughput ?? '',
      partitions: n.finops.partitions ?? null,
      lifecycle: n.lifecycle.state ?? 'live',
      phase: n.lifecycle.phase ?? '',
      sunset: n.lifecycle.sunset ?? '',
      refs: n.refs,
      implicit: n.implicit,
    })),
    edges: block.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      op: e.op,
      label: e.label,
      mode: e.coupling.mode,
      bidirectional: e.coupling.bidirectional,
      dotted: e.coupling.dotted,
      schema: e.contract.schema ?? '',
      api: e.contract.api ?? '',
      compat: e.contract.compat ?? '',
      auth: e.contract.auth ?? '',
      throughput: e.contract.throughput ?? '',
      throughputMbps: e.contract.throughputMbps ?? null,
      delivery: e.contract.delivery ?? '',
      idempotent: e.contract.idempotent ?? false,
      sla: e.contract.sla ?? '',
      data: e.compliance.data ?? '',
      transforms: e.compliance.transforms,
      resilience: e.resilience.strategy ?? '',
      fallback: e.resilience.fallback ?? false,
      cost: e.finops.cost ?? '',
      costMonthly: e.finops.costMonthly ?? null,
      p99: e.finops.p99 ?? '',
      p99Ms: e.finops.p99Ms ?? null,
      saturation: e.finops.saturation ?? '',
      saturationPct: e.finops.saturationPct ?? null,
      lifecycle: e.lifecycle.state ?? 'live',
      phase: e.lifecycle.phase ?? '',
      sunset: e.lifecycle.sunset ?? '',
      refs: e.refs,
    })),
    icons,
  };

  return JSON.stringify(payload);
}

function trunc(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

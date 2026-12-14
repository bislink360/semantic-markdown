import { escapeHtml } from './attrs';
import { todayOf } from './clock';
import { documentBlocks, type DocumentBlock } from './documentBlocks';
import { parseFrontMatter } from './frontmatter';
import { DocumentGraph, type DocumentRead, type GraphEdge, type GraphNode } from './graph';
import { parseSmd } from './parse';

/**
 * Interactive multi-scope Semantic Graph visualizer for the VS Code Preview companion tab and Web Playground Graph tab.
 * Pure & browser-safe (core L2): zero external runtime dependencies, deterministic inline SVG layout, progressive HTML
 * fallback, and data-* attributes hydrated by media/runtime.js for filtering, search, zoom, 1-hop inspection, and
 * click-to-source navigation.
 */

export type VisualNodeCategory = 'root' | 'section' | 'semantic' | 'external';
export type VisualEdgeFamily = 'hierarchy' | 'flow' | 'semantic' | 'refs';

export interface VisualGraphNode {
  key: string;
  category: VisualNodeCategory;
  type: string;
  badge: string;
  displayId?: string;
  title: string;
  status?: string;
  priority?: string;
  meta?: string;
  /** Zero-based source line in the current document; undefined for external file nodes. */
  line?: number;
  /** Target fragment id in the rendered preview (heading slug or block id). */
  anchor?: string;
  /** Normalized section key this node sits under, for swimlane layout. */
  bandKey: string;
  depth: number;
}

export interface VisualGraphEdge {
  id: string;
  from: string;
  to: string;
  type: string;
  family: VisualEdgeFamily;
  weight: number;
  cycle?: boolean;
}

export interface SemanticGraphStats {
  nodes: number;
  edges: number;
  sections: number;
  semanticBlocks: number;
  externalDocs: number;
  cycles: number;
}

export interface SemanticGraphModel {
  title: string;
  lang: string;
  theme?: 'light' | 'dark';
  nodes: VisualGraphNode[];
  edges: VisualGraphEdge[];
  stats: SemanticGraphStats;
}

export interface SemanticGraphViewOptions {
  /** Logical path of the current document (default `document.smd`). */
  file?: string;
  /** Optional reader for resolving cross-document links in VS Code. */
  readDocument?: (path: string) => DocumentRead;
  /** Optional adaptive edge weights keyed by `sourceKey\0targetKey\0edgeType` or `sourceId->targetId`. */
  edgeWeights?: ReadonlyMap<string, number>;
  /** Pin YYYY-MM-DD for deterministic tests. */
  today?: string;
}

export interface SemanticGraphViewResult {
  html: string;
  lang: string;
  theme?: 'light' | 'dark';
  stats: SemanticGraphStats;
  model: SemanticGraphModel;
}

const SEMANTIC_CONTAINERS = new Set([
  'requirement', 'constraint', 'acceptance', 'evidence', 'assumption',
  'decision', 'option', 'risk', 'question', 'limitation', 'non-goals',
  'agent', 'milestone', 'gate', 'incident', 'schema', 'api',
  'changelog', 'glossary', 'figure',
]);

const BADGE_SHORT: Readonly<Record<string, string>> = {
  document: 'DOC',
  heading: 'SEC',
  requirement: 'REQ',
  constraint: 'CON',
  acceptance: 'ACC',
  evidence: 'EVI',
  assumption: 'ASM',
  decision: 'DEC',
  option: 'OPT',
  risk: 'RSK',
  question: 'QST',
  limitation: 'LIM',
  'non-goals': 'NGO',
  agent: 'AGT',
  milestone: 'MLS',
  gate: 'GAT',
  incident: 'INC',
  schema: 'SCM',
  api: 'API',
  changelog: 'CHG',
  glossary: 'GLS',
  figure: 'FIG',
  task: 'TSK',
  external: 'EXT',
};

const SEMANTIC_EDGE_TYPES = new Set([
  'depends-on', 'applies-to', 'verifies', 'supports', 'contradicts',
  'supersedes', 'affects', 'decides', 'for',
]);

function strAttr(v: string | string[] | undefined): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v) && v.length) return v.join(', ');
  return undefined;
}

function trunc(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function baseWeightFor(type: string, family: VisualEdgeFamily): number {
  if (family === 'hierarchy') return type === 'PARENT_OF' ? 0.85 : 0.80;
  if (family === 'flow') return 0.70;
  if (type === 'depends-on' || type === 'applies-to') return 0.85;
  if (SEMANTIC_EDGE_TYPES.has(type)) return 0.80;
  return 0.75;
}

function clampWeight(w: number): number {
  return Math.max(0.05, Math.min(1, Math.round(w * 100) / 100));
}

function baseName(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/** Build the pure multi-scope SemanticGraphModel from a `.smd` document's AST and DocumentGraph. */
export function buildSemanticGraphModel(source: string, options: SemanticGraphViewOptions = {}): SemanticGraphModel {
  const file = (options.file ?? 'document.smd').replace(/\\/g, '/');
  const today = todayOf({ today: options.today });
  const fm = parseFrontMatter(source).data;
  const parsed = parseSmd(source);
  const rawTheme = typeof fm.theme === 'string' ? fm.theme.toLowerCase() : '';
  const theme = rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : undefined;
  const lang = typeof fm.lang === 'string' && fm.lang.trim() ? fm.lang.trim() : 'en';
  const docTitle = (typeof fm.title === 'string' && fm.title.trim())
    || parsed.headings[0]?.text
    || baseName(file);

  const nodes: VisualGraphNode[] = [];
  const nodeByKey = new Map<string, VisualGraphNode>();
  const nodeById = new Map<string, VisualGraphNode>();
  const nodeByLine = new Map<number, VisualGraphNode>();
  const sectionBySlug = new Map<string, VisualGraphNode>();

  const addNode = (node: VisualGraphNode): VisualGraphNode => {
    if (nodeByKey.has(node.key)) return nodeByKey.get(node.key)!;
    nodes.push(node);
    nodeByKey.set(node.key, node);
    if (node.displayId && !nodeById.has(node.displayId)) nodeById.set(node.displayId, node);
    if (node.line !== undefined && !nodeByLine.has(node.line)) nodeByLine.set(node.line, node);
    return node;
  };

  const rootNode = addNode({
    key: 'doc:root',
    category: 'root',
    type: 'document',
    badge: 'DOC',
    title: docTitle,
    status: typeof fm.status === 'string' ? fm.status : undefined,
    line: 0,
    bandKey: 'band:root',
    depth: 0,
  });

  const edges: VisualGraphEdge[] = [];
  const seenEdges = new Set<string>();
  const lookupWeight = (from: string, to: string, type: string, fallback: number): number => {
    if (!options.edgeWeights) return fallback;
    const w = options.edgeWeights.get(`${from}\0${to}\0${type}`) ?? options.edgeWeights.get(`${from}->${to}`);
    return typeof w === 'number' && Number.isFinite(w) ? clampWeight(w) : fallback;
  };

  const addEdge = (from: string, to: string, type: string, family: VisualEdgeFamily): void => {
    if (!from || !to || from === to) return;
    if (!nodeByKey.has(from) || !nodeByKey.has(to)) return;
    const dedup = `${from}\0${to}\0${type}`;
    if (seenEdges.has(dedup)) return;
    seenEdges.add(dedup);
    const weight = lookupWeight(from, to, type, baseWeightFor(type, family));
    edges.push({ id: `e${edges.length + 1}`, from, to, type, family, weight });
  };

  // 1. Heading / Section tree (PARENT_OF + NEXT_SECTION)
  const blocks = documentBlocks(source, today);
  const explicitHeadingIds = new Map<number, string>();
  for (const b of blocks) {
    if (b.type === 'heading' && typeof b.attrs.id === 'string' && b.attrs.id) {
      explicitHeadingIds.set(b.line, b.attrs.id);
    }
  }

  const headingStack: Array<{ level: number; node: VisualGraphNode }> = [];
  const lastSiblingByParent = new Map<string, VisualGraphNode>();
  let currentTopBand = 'band:root';
  const sectionLineOrder: Array<{ line: number; node: VisualGraphNode }> = [];

  const minHeadingLevel = parsed.headings.length
    ? Math.min(...parsed.headings.map((h) => h.level))
    : 1;

  for (const h of parsed.headings) {
    while (headingStack.length && headingStack[headingStack.length - 1]!.level >= h.level) {
      headingStack.pop();
    }
    const parent = headingStack.length ? headingStack[headingStack.length - 1]!.node : rootNode;
    if (parent.key === rootNode.key || h.level <= minHeadingLevel) {
      currentTopBand = `band:${h.line}`;
    }
    const depth = Math.min(3, Math.max(1, h.level - minHeadingLevel + 1));
    const explicitId = explicitHeadingIds.get(h.line);
    const secNode = addNode({
      key: `sec:${h.line}`,
      category: 'section',
      type: 'heading',
      badge: `H${h.level}`,
      displayId: explicitId,
      title: h.text,
      meta: h.agent === 'skip' ? 'agent=skip' : undefined,
      line: h.line,
      anchor: explicitId || h.slug,
      bandKey: currentTopBand,
      depth,
    });
    if (!sectionBySlug.has(h.slug)) sectionBySlug.set(h.slug, secNode);
    if (explicitId && !nodeById.has(explicitId)) nodeById.set(explicitId, secNode);
    sectionLineOrder.push({ line: h.line, node: secNode });

    addEdge(parent.key, secNode.key, 'PARENT_OF', 'hierarchy');
    const prevSibling = lastSiblingByParent.get(parent.key);
    if (prevSibling) addEdge(prevSibling.key, secNode.key, 'NEXT_SECTION', 'flow');
    lastSiblingByParent.set(parent.key, secNode);

    headingStack.push({ level: h.level, node: secNode });
  }

  const enclosingSection = (line: number): VisualGraphNode => {
    let found = rootNode;
    for (const entry of sectionLineOrder) {
      if (entry.line > line) break;
      found = entry.node;
    }
    return found;
  };

  // 2. Semantic blocks & addressable tasks
  const keepBlock = (b: DocumentBlock): boolean => {
    if (b.type === 'heading') return false;
    const id = strAttr(b.attrs.id);
    if (b.type === 'task') return Boolean(id || b.attrs.depends);
    return Boolean(id || SEMANTIC_CONTAINERS.has(b.type));
  };

  const keptBlocks = blocks.filter(keepBlock);
  for (const b of keptBlocks) {
    const sec = enclosingSection(b.line);
    const id = strAttr(b.attrs.id);
    const status = b.type === 'task'
      ? (b.attrs.done === 'true' ? 'done' : 'open')
      : strAttr(b.attrs.status);
    const priority = strAttr(b.attrs.priority);
    const fallbackTitle = id ? `${b.type} ${id}` : b.type;
    const blkNode = addNode({
      key: `blk:${b.line}`,
      category: 'semantic',
      type: b.type,
      badge: BADGE_SHORT[b.type] ?? b.type.slice(0, 3).toUpperCase(),
      displayId: id,
      title: b.title || strAttr(b.attrs.path) || fallbackTitle,
      status,
      priority,
      line: b.line,
      anchor: id || sec.anchor,
      bandKey: sec.bandKey,
      depth: Math.min(4, sec.depth + 1),
    });

    // Link from enclosing semantic parent container if one was kept, else from enclosing section
    let parentHolder: VisualGraphNode = sec;
    for (let i = b.ancestors.length - 1; i >= 0; i--) {
      const anc = b.ancestors[i]!;
      const hit = nodeByLine.get(anc.line);
      if (hit && hit.key !== blkNode.key) {
        parentHolder = hit;
        break;
      }
    }
    addEdge(parentHolder.key, blkNode.key, 'CONTAINS', 'hierarchy');
  }

  // 3. Typed semantic edges, :ref, #anchor links, and cross-document references from DocumentGraph
  const docGraph = new DocumentGraph([{ path: file, text: source }], {
    today,
    readDocument: options.readDocument,
  });

  const resolveLocalNode = (gn: GraphNode | undefined, fallbackLine?: number): VisualGraphNode => {
    if (gn) {
      if (gn.id && nodeById.has(gn.id)) return nodeById.get(gn.id)!;
      if (gn.line !== undefined && nodeByLine.has(gn.line)) return nodeByLine.get(gn.line)!;
      if (gn.type === 'document') return rootNode;
      if (gn.title && sectionBySlug.has(gn.title.toLowerCase())) return sectionBySlug.get(gn.title.toLowerCase())!;
      if (gn.line !== undefined) return enclosingSection(gn.line);
    }
    if (fallbackLine !== undefined) {
      return nodeByLine.get(fallbackLine) ?? enclosingSection(fallbackLine);
    }
    return rootNode;
  };

  const resolveEdgeTarget = (e: GraphEdge, fromNode: VisualGraphNode): VisualGraphNode | undefined => {
    if (e.to && e.to.file === file) {
      return resolveLocalNode(e.to);
    }
    // Same-file anchor `#slug` or `#id`
    if (e.target.startsWith('#')) {
      const frag = e.target.slice(1);
      return nodeById.get(frag) ?? sectionBySlug.get(frag);
    }
    // Same-file bare id reference
    if (!e.target.includes('/') && !e.target.endsWith('.smd') && !e.target.endsWith('.md') && !e.target.includes('§')) {
      const hit = nodeById.get(e.target) ?? sectionBySlug.get(e.target);
      if (hit) return hit;
    }
    // Cross-document edge (`related:`, `:::include`, `[link](other.smd#anchor)`, `other.smd#R1`)
    const extTarget = e.to && e.to.file !== file
      ? `${baseName(e.to.file)}${e.to.id ? `#${e.to.id}` : ''}`
      : e.target;
    if (!extTarget) return undefined;
    const extKey = `ext:${extTarget}`;
    return addNode({
      key: extKey,
      category: 'external',
      type: 'external',
      badge: 'EXT',
      title: extTarget,
      meta: e.type,
      bandKey: fromNode.bandKey,
      depth: 5,
    });
  };

  for (const e of docGraph.edgesOf(file)) {
    // Find nearest kept node at or enclosing `e.line`
    let fromNode = resolveLocalNode(e.from, e.line);
    if (fromNode.key === rootNode.key && e.line > 0) {
      // Check if e.line sits inside a kept block
      for (let i = keptBlocks.length - 1; i >= 0; i--) {
        const b = keptBlocks[i]!;
        if (b.line <= e.line && b.endLine >= e.line) {
          fromNode = nodeByLine.get(b.line) ?? fromNode;
          break;
        }
      }
      if (fromNode.key === rootNode.key) fromNode = enclosingSection(e.line);
    }
    const toNode = resolveEdgeTarget(e, fromNode);
    if (!toNode || toNode.key === fromNode.key) continue;
    const family: VisualEdgeFamily = SEMANTIC_EDGE_TYPES.has(e.type) ? 'semantic' : 'refs';
    const labelType = e.type === 'link' && toNode.category === 'external' ? 'REFERENCES' : e.type;
    addEdge(fromNode.key, toNode.key, labelType, family);
  }

  // 4. Mark cycle edges among semantic/ref edges via DFS coloring
  const adj = new Map<string, VisualGraphEdge[]>();
  for (const e of edges) {
    if (e.family === 'hierarchy' || e.family === 'flow') continue;
    const list = adj.get(e.from) ?? [];
    list.push(e);
    adj.set(e.from, list);
  }
  const color = new Map<string, number>();
  let cycleCount = 0;
  const dfs = (u: string): void => {
    color.set(u, 1);
    for (const e of adj.get(u) ?? []) {
      const c = color.get(e.to) ?? 0;
      if (c === 1) {
        e.cycle = true;
        cycleCount++;
      } else if (c === 0) {
        dfs(e.to);
      }
    }
    color.set(u, 2);
  };
  for (const n of nodes) if ((color.get(n.key) ?? 0) === 0) dfs(n.key);

  const stats: SemanticGraphStats = {
    nodes: nodes.length,
    edges: edges.length,
    sections: nodes.filter((n) => n.category === 'section').length,
    semanticBlocks: nodes.filter((n) => n.category === 'semantic').length,
    externalDocs: nodes.filter((n) => n.category === 'external').length,
    cycles: cycleCount,
  };

  return { title: docTitle, lang, theme, nodes, edges, stats };
}

interface PositionedNode {
  node: VisualGraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

function layoutGraph(model: SemanticGraphModel): { positioned: Map<string, PositionedNode>; width: number; height: number } {
  const nodeW = 204;
  const nodeH = 54;
  const gapX = 56;
  const gapY = 18;
  const bandGap = 28;
  const padX = 24;
  const padY = 24;

  // Group non-root, non-external nodes by top-level section band in document order
  const bandOrder: string[] = [];
  const bandNodes = new Map<string, VisualGraphNode[]>();
  const externals: VisualGraphNode[] = [];

  for (const n of model.nodes) {
    if (n.category === 'root') continue;
    if (n.category === 'external') {
      externals.push(n);
      continue;
    }
    if (!bandNodes.has(n.bandKey)) {
      bandOrder.push(n.bandKey);
      bandNodes.set(n.bandKey, []);
    }
    bandNodes.get(n.bandKey)!.push(n);
  }

  const positioned = new Map<string, PositionedNode>();
  let cursorY = padY;
  let maxCol = 0;

  if (!bandOrder.length) {
    positioned.set('doc:root', { node: model.nodes[0]!, x: padX, y: padY, w: nodeW, h: nodeH });
    cursorY = padY + nodeH + bandGap;
  } else {
    for (const bKey of bandOrder) {
      const list = bandNodes.get(bKey)!;
      // Bucket by depth column (1..4); wrap tall semantic columns (> 5 items) into adjacent sub-columns
      const cols = new Map<number, VisualGraphNode[]>();
      for (const n of list) {
        let col = Math.max(1, Math.min(4, n.depth));
        while ((cols.get(col)?.length ?? 0) >= 5 && col < 6) col++;
        const arr = cols.get(col) ?? [];
        arr.push(n);
        cols.set(col, arr);
        if (col > maxCol) maxCol = col;
      }
      const rowsInBand = Math.max(1, ...[...cols.values()].map((arr) => arr.length));
      const bandH = rowsInBand * nodeH + Math.max(0, rowsInBand - 1) * gapY;

      for (const [col, arr] of cols) {
        const colH = arr.length * nodeH + Math.max(0, arr.length - 1) * gapY;
        const offsetY = cursorY + Math.round((bandH - colH) / 2);
        arr.forEach((n, idx) => {
          positioned.set(n.key, {
            node: n,
            x: padX + col * (nodeW + gapX),
            y: offsetY + idx * (nodeH + gapY),
            w: nodeW,
            h: nodeH,
          });
        });
      }
      cursorY += bandH + bandGap;
    }

    const totalBandsH = Math.max(nodeH, cursorY - bandGap - padY);
    positioned.set('doc:root', {
      node: model.nodes[0]!,
      x: padX,
      y: padY + Math.round((totalBandsH - nodeH) / 2),
      w: nodeW,
      h: nodeH,
    });
  }

  if (externals.length) {
    const extCol = maxCol + 1;
    maxCol = extCol;
    const totalH = Math.max(nodeH, cursorY - bandGap - padY);
    const extH = externals.length * nodeH + Math.max(0, externals.length - 1) * gapY;
    const startY = padY + Math.max(0, Math.round((totalH - extH) / 2));
    externals.forEach((n, idx) => {
      positioned.set(n.key, {
        node: n,
        x: padX + extCol * (nodeW + gapX),
        y: startY + idx * (nodeH + gapY),
        w: nodeW,
        h: nodeH,
      });
    });
    cursorY = Math.max(cursorY, startY + extH + bandGap);
  }

  const width = padX * 2 + (maxCol + 1) * nodeW + maxCol * gapX;
  const height = Math.max(padY * 2 + nodeH, cursorY - bandGap + padY);
  return { positioned, width, height };
}

/** Render the complete interactive Semantic Graph Explorer HTML fragment (`<section class="smd-gview">…</section>`). */
export function renderSemanticGraphView(source: string, options: SemanticGraphViewOptions = {}): SemanticGraphViewResult {
  const model = buildSemanticGraphModel(source, options);
  const { positioned, width, height } = layoutGraph(model);
  const { stats } = model;

  const edgeSvg = model.edges.map((e) => {
    const a = positioned.get(e.from);
    const b = positioned.get(e.to);
    if (!a || !b) return '';
    const strokeW = (1.1 + e.weight * 1.6).toFixed(2);
    const hiddenByDefault = e.family === 'flow' ? ' data-gview-hidden="family"' : '';
    const cls = [
      'smd-gview-edge',
      `smd-gview-edge-${e.family}`,
      e.cycle ? 'smd-gview-edge-cycle' : '',
    ].filter(Boolean).join(' ');

    let d: string;
    let lx: number;
    let ly: number;
    let arrowPts: string;

    if (b.x > a.x + 8) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const dx = Math.max(28, Math.round((x2 - x1) * 0.48));
      d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      lx = Math.round((x1 + x2) / 2);
      ly = Math.round((y1 + y2) / 2) - 6;
      arrowPts = `${x2},${y2} ${x2 - 7},${y2 - 3.5} ${x2 - 7},${y2 + 3.5}`;
    } else if (Math.abs(b.x - a.x) <= 8) {
      // Same-column vertical / curved arc on right side
      const right = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const y2 = b.y + b.h / 2;
      const bulge = 32 + Math.min(48, Math.round(Math.abs(y2 - y1) * 0.15));
      d = `M ${right} ${y1} C ${right + bulge} ${y1}, ${right + bulge} ${y2}, ${right} ${y2}`;
      lx = right + bulge - 4;
      ly = Math.round((y1 + y2) / 2);
      arrowPts = `${right},${y2} ${right + 7},${y2 - 3.5} ${right + 7},${y2 + 3.5}`;
    } else {
      // Backward edge: arc above
      const x1 = a.x + a.w / 2;
      const y1 = a.y;
      const x2 = b.x + b.w / 2;
      const y2 = b.y;
      const topY = Math.max(8, Math.min(y1, y2) - 34);
      d = `M ${x1} ${y1} C ${x1} ${topY}, ${x2} ${topY}, ${x2} ${y2}`;
      lx = Math.round((x1 + x2) / 2);
      ly = topY + 10;
      arrowPts = `${x2},${y2} ${x2 - 3.5},${y2 - 7} ${x2 + 3.5},${y2 - 7}`;
    }

    const showLabel = e.family === 'semantic' || e.family === 'refs';
    const labelText = showLabel ? `${e.type} (${e.weight.toFixed(2)})` : '';
    const labelSvg = labelText
      ? `<text x="${lx}" y="${ly}" text-anchor="middle" class="smd-gview-edge-label">${escapeHtml(labelText)}</text>`
      : '';

    return `<g class="${cls}" data-edge-id="${escapeHtml(e.id)}" data-edge-from="${escapeHtml(e.from)}" data-edge-to="${escapeHtml(e.to)}" data-edge-type="${escapeHtml(e.type)}" data-edge-family="${escapeHtml(e.family)}" data-edge-weight="${e.weight.toFixed(2)}"${hiddenByDefault}>` +
      `<path d="${d}" fill="none" stroke-width="${strokeW}"/>` +
      `<polygon points="${arrowPts}" class="smd-gview-arrow"/>` +
      `${labelSvg}</g>`;
  }).join('');

  const nodeSvg = model.nodes.map((n) => {
    const p = positioned.get(n.key);
    if (!p) return '';
    const headerLeft = n.displayId ? `${n.badge} · #${n.displayId}` : n.badge;
    const headerRight = [
      n.priority,
      n.status,
      n.meta,
      n.line !== undefined ? `L${n.line + 1}` : undefined,
    ].filter(Boolean).join(' · ');
    const searchBlob = [n.badge, n.displayId, n.title, n.type, n.status, n.priority].filter(Boolean).join(' ').toLowerCase();
    const aria = [headerLeft, n.title, headerRight].filter(Boolean).join(' — ');
    const lineAttr = n.line !== undefined ? ` data-node-line="${n.line}"` : '';
    const anchorAttr = n.anchor ? ` data-node-anchor="${escapeHtml(n.anchor)}"` : '';
    const idAttr = n.displayId ? ` data-node-display-id="${escapeHtml(n.displayId)}"` : '';
    const statusAttr = n.status ? ` data-node-status="${escapeHtml(n.status)}"` : '';

    return `<g class="smd-gview-node smd-gview-node-${n.category} smd-gview-kind-${escapeHtml(n.type)}" tabindex="0" role="button"` +
      ` aria-label="${escapeHtml(aria)}"` +
      ` data-node-key="${escapeHtml(n.key)}"` +
      ` data-node-category="${escapeHtml(n.category)}"` +
      ` data-node-kind="${escapeHtml(n.type)}"` +
      ` data-node-badge="${escapeHtml(n.badge)}"` +
      ` data-node-title="${escapeHtml(n.title)}"` +
      ` data-node-search="${escapeHtml(searchBlob)}"` +
      `${idAttr}${statusAttr}${lineAttr}${anchorAttr}>` +
      `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8" ry="8"/>` +
      `<text x="${p.x + 10}" y="${p.y + 18}" class="smd-gview-node-head">${escapeHtml(trunc(headerLeft, 18))}</text>` +
      (headerRight ? `<text x="${p.x + p.w - 10}" y="${p.y + 18}" text-anchor="end" class="smd-gview-node-meta">${escapeHtml(trunc(headerRight, 16))}</text>` : '') +
      `<text x="${p.x + 10}" y="${p.y + 39}" class="smd-gview-node-title">${escapeHtml(trunc(n.title, 26))}</text>` +
      `<title>${escapeHtml(aria)}</title>` +
      `</g>`;
  }).join('');

  const tableRows = model.edges.map((e) => {
    const a = model.nodes.find((n) => n.key === e.from);
    const b = model.nodes.find((n) => n.key === e.to);
    const fromLabel = a ? (a.displayId ? `#${a.displayId} (${a.title})` : a.title) : e.from;
    const toLabel = b ? (b.displayId ? `#${b.displayId} (${b.title})` : b.title) : e.to;
    return `<tr><td>${escapeHtml(fromLabel)}</td><td><code>${escapeHtml(e.type)}</code></td><td>${escapeHtml(e.family)}</td><td>${e.weight.toFixed(2)}</td><td>${escapeHtml(toLabel)}</td></tr>`;
  }).join('');

  const html =
    `<section class="smd-gview" aria-label="Semantic graph explorer" data-gview-total-nodes="${stats.nodes}" data-gview-total-edges="${stats.edges}">` +
      `<header class="smd-gview-header">` +
        `<div class="smd-gview-summary">` +
          `<strong class="smd-gview-doc-title">${escapeHtml(model.title)}</strong>` +
          `<span class="smd-gview-stat"><b>${stats.nodes}</b> nodes</span>` +
          `<span class="smd-gview-stat"><b>${stats.sections}</b> sections</span>` +
          `<span class="smd-gview-stat"><b>${stats.semanticBlocks}</b> semantic blocks</span>` +
          `<span class="smd-gview-stat"><b class="smd-gview-visible-edges">${stats.edges - model.edges.filter((e) => e.family === 'flow').length}</b>/${stats.edges} edges shown</span>` +
          (stats.externalDocs ? `<span class="smd-gview-stat"><b>${stats.externalDocs}</b> linked files</span>` : '') +
          (stats.cycles ? `<span class="smd-gview-stat smd-gview-stat-warn"><b>${stats.cycles}</b> cycle(s)</span>` : '') +
        `</div>` +
        `<div class="smd-gview-toolbar smd-u-no-print" role="toolbar" aria-label="Graph filters and zoom">` +
          `<div class="smd-gview-group" role="group" aria-label="Edge families">` +
            `<span class="smd-gview-group-label">Edges</span>` +
            `<button type="button" class="smd-gview-btn" data-gview-family="hierarchy" aria-pressed="true">Hierarchy</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-family="flow" aria-pressed="false">Flow</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-family="semantic" aria-pressed="true">Semantic &amp; Deps</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-family="refs" aria-pressed="true">Refs &amp; Files</button>` +
          `</div>` +
          `<div class="smd-gview-group" role="group" aria-label="Node scope">` +
            `<span class="smd-gview-group-label">Scope</span>` +
            `<button type="button" class="smd-gview-btn" data-gview-scope="all" aria-pressed="true">All</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-scope="structure" aria-pressed="false">Sections &amp; IDs</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-scope="semantic" aria-pressed="false">Semantic only</button>` +
          `</div>` +
          `<input type="search" class="smd-gview-search" placeholder="Filter nodes (#id, title, kind)…" aria-label="Filter graph nodes"/>` +
          `<div class="smd-gview-group smd-gview-zoom-group" role="group" aria-label="Zoom controls">` +
            `<button type="button" class="smd-gview-btn" data-gview-zoom="out" aria-label="Zoom out">−</button>` +
            `<button type="button" class="smd-gview-btn smd-gview-zoom-readout" data-gview-zoom="reset" aria-label="Reset zoom">100%</button>` +
            `<button type="button" class="smd-gview-btn" data-gview-zoom="in" aria-label="Zoom in">+</button>` +
          `</div>` +
        `</div>` +
      `</header>` +
      `<div class="smd-gview-workspace">` +
        `<div class="smd-gview-canvas" tabindex="0" aria-label="Graph canvas">` +
          `<svg class="smd-gview-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-base-width="${width}" data-base-height="${height}" role="group" aria-label="Semantic graph of ${escapeHtml(model.title)}">` +
            `<g class="smd-gview-edges">${edgeSvg}</g>` +
            `<g class="smd-gview-nodes">${nodeSvg}</g>` +
          `</svg>` +
        `</div>` +
        `<aside class="smd-gview-inspector" aria-live="polite" aria-label="Selected node inspector">` +
          `<p class="smd-gview-inspector-hint">Click any node to inspect its 1-hop incoming and outgoing edges, weights, and source location. Double-click a node to jump directly to its source line.</p>` +
        `</aside>` +
      `</div>` +
      `<details class="smd-gview-legend">` +
        `<summary>Edge List &amp; Weight Reference (${stats.edges} edges)</summary>` +
        `<div class="smd-table-wrap">` +
          `<table class="smd-trace-table"><thead><tr><th scope="col">Source</th><th scope="col">Edge Type</th><th scope="col">Family</th><th scope="col">Weight</th><th scope="col">Target</th></tr></thead>` +
          `<tbody>${tableRows || '<tr><td colspan="5">No edges in document.</td></tr>'}</tbody></table>` +
        `</div>` +
      `</details>` +
    `</section>`;

  return { html, lang: model.lang, theme: model.theme, stats, model };
}

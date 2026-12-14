import type { FlowArrowOp, FlowBlock, FlowBoundary, FlowEdge, FlowNode } from './flowParser';

/**
 * Multi-layer edge roll-up projection (`projectFlowScope`) and deterministic stage-anchored lane SVG layout (`layoutFlowScope`).
 * Zero external dependencies, < 15 ms p95 for 50 visible nodes.
 */

export interface ProjectedNode {
  readonly id: string;
  readonly label: string;
  readonly kind: FlowNode['kind'];
  readonly tech?: string;
  readonly stage?: string;
  readonly lenses: Readonly<Record<string, string>>;
  readonly childCount: number;
  readonly zoomable: boolean;
  readonly drill?: string;
  /** External context stub outside the active zoomed container (`ingress` on left, `egress` on right). */
  readonly stub?: 'ingress' | 'egress';
  /** Target container or ancestor ID to jump to if the user clicks a context stub. */
  readonly stubJumpScope?: string | null;
  readonly sourceNode: FlowNode;
}

export interface ProjectedEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly op: FlowArrowOp;
  readonly label: string;
  readonly mode: string;
  readonly dotted: boolean;
  readonly bidirectional: boolean;
  readonly rolledUpCount: number;
  readonly sourceEdges: readonly FlowEdge[];
  readonly primaryEdge: FlowEdge;
}

export interface ProjectedFlowScope {
  readonly scopeNodeId: string | null;
  readonly scopeNode?: FlowNode;
  readonly breadcrumbs: ReadonlyArray<{ readonly id: string | null; readonly label: string }>;
  readonly visibleDepth: number;
  readonly nodes: readonly ProjectedNode[];
  readonly edges: readonly ProjectedEdge[];
  readonly hiddenByPhaseCount: number;
}

/** Compute effective root visible depth so sub-resource internals (`topic`, `operator`, `endpoint`…) stay tucked inside `⊕ N` containers at overview. */
export function effectiveRootDepth(block: FlowBlock): number {
  if (block.maxDepth <= 1) return 1;
  if (block.explicitZoom === undefined) return block.initialZoomDepth;
  const hasSubresourceAtZoom = block.nodes.some(
    (n) => n.depth === block.explicitZoom && n.semanticClass.subresource,
  );
  if (hasSubresourceAtZoom && block.explicitZoom > 1) {
    return block.explicitZoom - 1;
  }
  return Math.min(Math.max(1, block.explicitZoom), block.maxDepth);
}

/** Check whether a node or edge is visible at a selected lifecycle timeline phase (`null` or `'all'` shows all). */
export function isActiveInPhase(
  lifecycleState: string | undefined,
  itemPhase: string | undefined,
  block: FlowBlock,
  selectedPhaseId: string | null | undefined,
): boolean {
  if (!selectedPhaseId || selectedPhaseId === 'all') return true;
  const phaseIndex = block.phases.findIndex((p) => p.id === selectedPhaseId);
  if (phaseIndex < 0) return true;
  const isFirstPhase = phaseIndex === 0;
  const isLastPhase = phaseIndex === block.phases.length - 1 && block.phases.length > 1;

  if (itemPhase) {
    const itemIdx = block.phases.findIndex((p) => p.id === itemPhase);
    if (itemIdx >= 0 && itemIdx > phaseIndex) return false;
  } else if (lifecycleState === 'planned' && isFirstPhase) {
    return false;
  }

  if (lifecycleState === 'deprecated' && isLastPhase) {
    return false;
  }
  return true;
}

/**
 * Project a `FlowBlock` AST to either:
 * - Root overview (`scopeNodeId === null`), rolling up deeper descendants to `visibleDepth`, or
 * - Inside a specific container (`scopeNodeId === 'kafka'` or `'platform.kafka'`), rendering its direct children
 *   flanked by External Ingress (`◀`) and Egress (`▶`) Context Stubs.
 */
export function projectFlowScope(
  block: FlowBlock,
  scopeNodeId: string | null = null,
  phaseFilter: string | null = null,
): ProjectedFlowScope {
  const nodeById = new Map(block.nodes.map((n) => [n.id, n]));
  const scopeNode = scopeNodeId ? nodeById.get(scopeNodeId) : undefined;
  const activeScopeId = scopeNode ? scopeNode.id : null;

  // Build breadcrumb trail (`L1` -> `platform` -> `platform.kafka`)
  const breadcrumbs: Array<{ id: string | null; label: string }> = [{ id: null, label: 'L1 Overview' }];
  if (scopeNode) {
    for (let d = 1; d <= scopeNode.path.length; d++) {
      const ancId = scopeNode.path.slice(0, d).join('.');
      const anc = nodeById.get(ancId);
      breadcrumbs.push({ id: ancId, label: anc?.label ?? scopeNode.path[d - 1]! });
    }
  }

  const visibleDepth = scopeNode ? scopeNode.depth + 1 : effectiveRootDepth(block);

  // Filter nodes active in the chosen lifecycle phase
  let hiddenByPhaseCount = 0;
  const phaseActiveNodeIds = new Set<string>();
  for (const n of block.nodes) {
    if (isActiveInPhase(n.lifecycle.state, n.lifecycle.phase, block, phaseFilter)) {
      phaseActiveNodeIds.add(n.id);
    } else if (!n.implicit) {
      hiddenByPhaseCount++;
    }
  }

  // Count active descendants per container
  const descendantCount = (id: string): number => {
    const n = nodeById.get(id);
    if (!n) return 0;
    let total = 0;
    for (const cid of n.childIds) {
      if (!phaseActiveNodeIds.has(cid)) continue;
      total += 1 + descendantCount(cid);
    }
    return total;
  };

  const inScopePrimary = new Map<string, FlowNode>();
  if (!scopeNode) {
    // Root overview: show nodes at `depth <= visibleDepth` whose parent is either null or also expanded
    // Wait: if visibleDepth > 1, a container whose children are shown should let its children render, or if a leaf sits at depth < visibleDepth, render the leaf!
    for (const n of block.nodes) {
      if (!phaseActiveNodeIds.has(n.id)) continue;
      const activeChildren = n.childIds.filter((c) => phaseActiveNodeIds.has(c));
      if (n.depth === visibleDepth || (n.depth < visibleDepth && activeChildren.length === 0)) {
        inScopePrimary.set(n.id, n);
      }
    }
  } else {
    // Scoped container drill-down: show direct children (`parentId === scopeNode.id`)
    for (const cid of scopeNode.childIds) {
      const child = nodeById.get(cid);
      if (child && phaseActiveNodeIds.has(child.id)) {
        inScopePrimary.set(child.id, child);
      }
    }
  }

  // Map any arbitrary NodePath endpoint to its visible representative in `inScopePrimary`, or an external stub ID when zoomed in
  const mapEndpoint = (rawId: string): { id: string; external?: FlowNode } | null => {
    if (!phaseActiveNodeIds.has(rawId)) return null;
    if (inScopePrimary.has(rawId)) return { id: rawId };
    const parts = rawId.split('.');
    // Walk ancestors from deepest to shallowest to find an in-scope container representative
    for (let d = parts.length - 1; d >= 1; d--) {
      const ancId = parts.slice(0, d).join('.');
      if (inScopePrimary.has(ancId)) return { id: ancId };
    }
    if (!scopeNode) return null;
    // Endpoint is outside `scopeNode`! Roll external endpoint up to its shallowest peer or top-level container outside `scopeNode`
    if (rawId === scopeNode.id) return null;
    const commonDepth = commonPrefixLength(scopeNode.path, parts);
    const extDepth = Math.min(parts.length, commonDepth + 1);
    const extId = parts.slice(0, Math.max(1, extDepth)).join('.');
    const extNode = nodeById.get(extId) ?? nodeById.get(rawId);
    if (!extNode || !phaseActiveNodeIds.has(extNode.id)) return null;
    return { id: extNode.id, external: extNode };
  };

  const ingressStubs = new Map<string, FlowNode>();
  const egressStubs = new Map<string, FlowNode>();
  const edgeBuckets = new Map<string, {
    from: string;
    to: string;
    edges: FlowEdge[];
  }>();

  for (const e of block.edges) {
    if (!isActiveInPhase(e.lifecycle.state, e.lifecycle.phase, block, phaseFilter)) continue;
    const mFrom = mapEndpoint(e.from);
    const mTo = mapEndpoint(e.to);
    if (!mFrom || !mTo) continue;

    // Ignore edges completely external to the zoomed container
    if (mFrom.external && mTo.external) continue;
    // Ignore intra-container self-edges that rolled up to the exact same collapsed node
    if (mFrom.id === mTo.id && !mFrom.external && !mTo.external) continue;

    let fromId = mFrom.id;
    let toId = mTo.id;
    if (mFrom.external) {
      fromId = `__in__:${mFrom.external.id}`;
      ingressStubs.set(fromId, mFrom.external);
    }
    if (mTo.external) {
      toId = `__out__:${mTo.external.id}`;
      egressStubs.set(toId, mTo.external);
    }

    const key = `${fromId}\0${toId}`;
    const bucket = edgeBuckets.get(key);
    if (bucket) bucket.edges.push(e);
    else edgeBuckets.set(key, { from: fromId, to: toId, edges: [e] });
  }

  const projectedNodes: ProjectedNode[] = [];

  for (const [stubId, extNode] of ingressStubs) {
    projectedNodes.push({
      id: stubId,
      label: extNode.label,
      kind: extNode.kind,
      ...(extNode.tech ? { tech: extNode.tech } : {}),
      lenses: extNode.lenses,
      childCount: 0,
      zoomable: false,
      stub: 'ingress',
      stubJumpScope: extNode.parentId,
      sourceNode: extNode,
    });
  }

  for (const n of inScopePrimary.values()) {
    const activeDirectChildren = n.childIds.filter((c) => phaseActiveNodeIds.has(c)).length;
    const totalDesc = descendantCount(n.id);
    projectedNodes.push({
      id: n.id,
      label: n.label,
      kind: n.kind,
      ...(n.tech ? { tech: n.tech } : {}),
      ...(n.stage ? { stage: n.stage } : {}),
      lenses: n.lenses,
      childCount: activeDirectChildren > 0 ? activeDirectChildren : totalDesc,
      zoomable: activeDirectChildren > 0,
      ...(n.drill ? { drill: n.drill } : {}),
      sourceNode: n,
    });
  }

  for (const [stubId, extNode] of egressStubs) {
    projectedNodes.push({
      id: stubId,
      label: extNode.label,
      kind: extNode.kind,
      ...(extNode.tech ? { tech: extNode.tech } : {}),
      lenses: extNode.lenses,
      childCount: 0,
      zoomable: false,
      stub: 'egress',
      stubJumpScope: extNode.parentId,
      sourceNode: extNode,
    });
  }

  const modePriority = ['sync', 'stream', 'async', 'batch', 'control'];
  const projectedEdges: ProjectedEdge[] = [];
  let edgeIdx = 0;
  for (const bucket of edgeBuckets.values()) {
    edgeIdx++;
    const primary = [...bucket.edges].sort(
      (a, b) => modePriority.indexOf(a.coupling.mode) - modePriority.indexOf(b.coupling.mode),
    )[0]!;
    const label = bucket.edges.length === 1
      ? primary.label
      : (primary.label ? `${primary.label} (+${bucket.edges.length - 1})` : `${bucket.edges.length} flows`);
    projectedEdges.push({
      id: `pe${edgeIdx}`,
      from: bucket.from,
      to: bucket.to,
      op: primary.op,
      label,
      mode: primary.coupling.mode,
      dotted: bucket.edges.every((e) => e.coupling.dotted),
      bidirectional: bucket.edges.some((e) => e.coupling.bidirectional),
      rolledUpCount: bucket.edges.length,
      sourceEdges: bucket.edges,
      primaryEdge: primary,
    });
  }

  return {
    scopeNodeId: activeScopeId,
    ...(scopeNode ? { scopeNode } : {}),
    breadcrumbs,
    visibleDepth,
    nodes: projectedNodes,
    edges: projectedEdges,
    hiddenByPhaseCount,
  };
}

function commonPrefixLength(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) i++;
  return i;
}

// ---------- Deterministic Stage-Lane Layout Engine ----------

export interface LayoutNodeBox {
  readonly id: string;
  readonly node: ProjectedNode;
  readonly col: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LayoutLaneHeader {
  readonly col: number;
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

export interface LayoutBoundaryBox {
  readonly boundaryId: string;
  readonly lens: string;
  readonly label: string;
  readonly trust?: string;
  readonly cidr?: string;
  readonly region?: string;
  readonly egressCost?: string;
  readonly color: string;
  readonly memberIds: readonly string[];
  readonly subBoxes: ReadonlyArray<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }>;
  readonly bridges: ReadonlyArray<{ readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }>;
  readonly boundary?: FlowBoundary;
}

export interface LayoutEdgeRoute {
  readonly id: string;
  readonly edge: ProjectedEdge;
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly arrowAngleDeg: number;
  readonly endX: number;
  readonly endY: number;
  readonly startX: number;
  readonly startY: number;
  readonly isBackEdge: boolean;
}

export interface FlowLayoutResult {
  readonly width: number;
  readonly height: number;
  readonly direction: 'lr' | 'tb';
  readonly activeLens: string;
  readonly lanes: readonly LayoutLaneHeader[];
  readonly scopeFrame?: { readonly label: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly boundaries: readonly LayoutBoundaryBox[];
  readonly nodes: readonly LayoutNodeBox[];
  readonly edges: readonly LayoutEdgeRoute[];
}

const PALETTE_CYCLE = ['blue', 'teal', 'indigo', 'amber', 'purple', 'green', 'cyan', 'orange', 'pink', 'red'] as const;

export function layoutFlowScope(
  block: FlowBlock,
  projected: ProjectedFlowScope,
  requestedLens?: string,
): FlowLayoutResult {
  const activeLens = requestedLens ?? block.defaultLens;
  const dir = block.direction;
  const isZoomed = projected.scopeNodeId !== null;

  const nodeW = 192;
  const nodeH = 66;
  const stubW = 148;
  const stubH = 50;
  const gapX = 76;
  const gapY = 30;
  const padX = 26;
  const padTop = projected.stagesCountHint || block.stages.length > 0 || isZoomed ? 56 : 34;
  const padBottom = 34;

  if (projected.nodes.length === 0) {
    return {
      width: 420,
      height: 120,
      direction: dir,
      activeLens,
      lanes: [],
      boundaries: [],
      nodes: [],
      edges: [],
    };
  }

  // 1. Assign logical column indices
  const stageRank = new Map<string, number>();
  block.stages.forEach((s, idx) => stageRank.set(s.id, idx));

  const primaryNodes = projected.nodes.filter((n) => !n.stub);
  const ingressNodes = projected.nodes.filter((n) => n.stub === 'ingress');
  const egressNodes = projected.nodes.filter((n) => n.stub === 'egress');

  // Longest-path topological rank among primary nodes that lack explicit `stage=`
  const rawCol = new Map<string, number>();
  const primarySet = new Set(primaryNodes.map((n) => n.id));
  const outAdj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of primaryNodes) {
    outAdj.set(n.id, []);
    indeg.set(n.id, 0);
  }
  for (const e of projected.edges) {
    if (!primarySet.has(e.from) || !primarySet.has(e.to) || e.from === e.to) continue;
    if (e.primaryEdge.resilience.fallback) continue; // ignore DLQ replay back-edges for rank assignment
    outAdj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const n of primaryNodes) {
    if (!isZoomed && n.stage && stageRank.has(n.stage)) {
      rawCol.set(n.id, stageRank.get(n.stage)!);
    }
    if ((indeg.get(n.id) ?? 0) === 0) queue.push(n.id);
  }
  for (const id of queue) {
    if (!rawCol.has(id)) rawCol.set(id, 0);
  }
  let qHead = 0;
  while (qHead < queue.length) {
    const u = queue[qHead++]!;
    const cu = rawCol.get(u) ?? 0;
    for (const v of outAdj.get(u) ?? []) {
      if (isZoomed || !(primaryNodes.find((p) => p.id === v)?.stage && stageRank.has(primaryNodes.find((p) => p.id === v)!.stage!))) {
        rawCol.set(v, Math.max(rawCol.get(v) ?? 0, cu + 1));
      }
      indeg.set(v, (indeg.get(v) ?? 1) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  for (const n of primaryNodes) {
    if (!rawCol.has(n.id)) rawCol.set(n.id, 0);
  }

  // Normalize primary columns into contiguous `0..P-1` (shifted by +1 when ingress stubs exist)
  const distinctPrimaryCols = [...new Set(primaryNodes.map((n) => rawCol.get(n.id) ?? 0))].sort((a, b) => a - b);
  const colShift = ingressNodes.length > 0 ? 1 : 0;
  const colIndexMap = new Map(distinctPrimaryCols.map((c, idx) => [c, idx + colShift]));

  const nodeCol = new Map<string, number>();
  for (const n of ingressNodes) nodeCol.set(n.id, 0);
  for (const n of primaryNodes) nodeCol.set(n.id, colIndexMap.get(rawCol.get(n.id) ?? 0) ?? colShift);
  const egressCol = colShift + Math.max(1, distinctPrimaryCols.length);
  for (const n of egressNodes) nodeCol.set(n.id, egressCol);

  const totalCols = egressNodes.length > 0
    ? egressCol + 1
    : colShift + Math.max(1, distinctPrimaryCols.length);

  const columns: ProjectedNode[][] = Array.from({ length: totalCols }, () => []);
  const declIndex = new Map(projected.nodes.map((n, i) => [n.id, i]));
  for (const n of projected.nodes) {
    columns[nodeCol.get(n.id) ?? 0]!.push(n);
  }

  // 2. Barycenter row ordering (2 passes: left->right, right->left) + boundary affinity tie-breaking
  const lensOrder = new Map<string, number>();
  block.boundaries.filter((b) => b.lens === activeLens).forEach((b, i) => lensOrder.set(b.id, i));

  const rowOf = new Map<string, number>();
  const syncRows = () => {
    for (const colList of columns) {
      colList.forEach((n, idx) => rowOf.set(n.id, idx));
    }
  };
  // Initial sort by active boundary lens order so boundary members cluster cleanly
  for (const colList of columns) {
    colList.sort((a, b) => {
      const la = a.lenses[activeLens] ?? '';
      const lb = b.lenses[activeLens] ?? '';
      if (la !== lb && activeLens !== 'none') {
        const oa = lensOrder.get(la) ?? 999;
        const ob = lensOrder.get(lb) ?? 999;
        if (oa !== ob) return oa - ob;
        return la.localeCompare(lb);
      }
      return (declIndex.get(a.id) ?? 0) - (declIndex.get(b.id) ?? 0);
    });
  }
  syncRows();

  const neighborsInDir = (id: string, targetColDelta: -1 | 1): number[] => {
    const myCol = nodeCol.get(id) ?? 0;
    const rows: number[] = [];
    for (const e of projected.edges) {
      const other = e.from === id ? e.to : e.to === id ? e.from : undefined;
      if (!other) continue;
      const oc = nodeCol.get(other) ?? 0;
      if ((targetColDelta < 0 && oc < myCol) || (targetColDelta > 0 && oc > myCol)) {
        const r = rowOf.get(other);
        if (r !== undefined) rows.push(r);
      }
    }
    return rows;
  };

  for (let pass = 0; pass < 2; pass++) {
    for (let c = 1; c < totalCols; c++) {
      sortColumnByBarycenter(columns[c]!, (id) => neighborsInDir(id, -1), rowOf, activeLens, lensOrder, declIndex);
      columns[c]!.forEach((n, idx) => rowOf.set(n.id, idx));
    }
    for (let c = totalCols - 2; c >= 0; c--) {
      sortColumnByBarycenter(columns[c]!, (id) => neighborsInDir(id, 1), rowOf, activeLens, lensOrder, declIndex);
      columns[c]!.forEach((n, idx) => rowOf.set(n.id, idx));
    }
  }

  // 3. Assign pixel coordinates (supporting both `lr` and `tb`)
  const colWidths = columns.map((colList) => (colList.length > 0 && colList.every((n) => Boolean(n.stub)) ? stubW : nodeW));
  const colX: number[] = [];
  let cursorX = padX;
  for (let c = 0; c < totalCols; c++) {
    colX.push(cursorX);
    cursorX += colWidths[c]! + (c < totalCols - 1 ? gapX : 0);
  }
  const maxRows = Math.max(1, ...columns.map((colList) => colList.length));
  const contentHeight = maxRows * nodeH + Math.max(0, maxRows - 1) * gapY;

  const lrWidth = cursorX + padX;
  const lrHeight = padTop + contentHeight + padBottom + (isZoomed ? 22 : 0);

  const nodeBoxes: LayoutNodeBox[] = [];
  const boxById = new Map<string, LayoutNodeBox>();

  for (let c = 0; c < totalCols; c++) {
    const list = columns[c]!;
    if (!list.length) continue;
    const isStubCol = list.every((n) => Boolean(n.stub));
    const itemH = isStubCol ? stubH : nodeH;
    const colStackH = list.length * itemH + Math.max(0, list.length - 1) * gapY;
    const startY = padTop + (isZoomed ? 14 : 0) + Math.round((contentHeight - colStackH) / 2);

    list.forEach((n, r) => {
      const w = n.stub ? stubW : nodeW;
      const h = n.stub ? stubH : nodeH;
      const lx = colX[c]! + Math.round((colWidths[c]! - w) / 2);
      const ly = startY + r * (itemH + gapY);

      const box: LayoutNodeBox = dir === 'lr'
        ? { id: n.id, node: n, col: c, row: r, x: lx, y: ly, width: w, height: h }
        : {
            id: n.id,
            node: n,
            col: c,
            row: r,
            x: padX + r * (nodeW + 28),
            y: padTop + c * (nodeH + 58),
            width: w,
            height: h,
          };
      nodeBoxes.push(box);
      boxById.set(n.id, box);
    });
  }

  const width = dir === 'lr'
    ? lrWidth
    : Math.max(360, padX * 2 + maxRows * nodeW + Math.max(0, maxRows - 1) * 28);
  const height = dir === 'lr'
    ? lrHeight
    : padTop + totalCols * nodeH + Math.max(0, totalCols - 1) * 58 + padBottom;

  // Lane headers (`lr` only or row headers)
  const lanes: LayoutLaneHeader[] = [];
  if (dir === 'lr') {
    if (isZoomed) {
      if (ingressNodes.length > 0) {
        lanes.push({ col: 0, id: '__ingress__', label: 'External Callers', x: colX[0]!, y: 18, width: colWidths[0]! });
      }
      if (egressNodes.length > 0) {
        lanes.push({ col: egressCol, id: '__egress__', label: 'External Consumers', x: colX[egressCol]!, y: 18, width: colWidths[egressCol]! });
      }
    } else if (block.stages.length > 0) {
      const stageByRank = new Map(block.stages.map((s, idx) => [idx, s]));
      distinctPrimaryCols.forEach((rawC, idx) => {
        const st = stageByRank.get(rawC);
        const colIdx = idx + colShift;
        if (st) {
          lanes.push({
            col: colIdx,
            id: st.id,
            label: st.label,
            x: colX[colIdx]!,
            y: 18,
            width: colWidths[colIdx]!,
          });
        }
      });
    }
  }

  // Scope container frame when zoomed inside a parent container
  let scopeFrame: FlowLayoutResult['scopeFrame'];
  if (isZoomed && projected.scopeNode && primaryNodes.length > 0) {
    const pBoxes = primaryNodes.map((n) => boxById.get(n.id)!).filter(Boolean);
    const minX = Math.min(...pBoxes.map((b) => b.x)) - 16;
    const minY = Math.min(...pBoxes.map((b) => b.y)) - 26;
    const maxX = Math.max(...pBoxes.map((b) => b.x + b.width)) + 16;
    const maxY = Math.max(...pBoxes.map((b) => b.y + b.height)) + 14;
    scopeFrame = {
      label: `${projected.scopeNode.label} (${projected.scopeNode.id}.*)`,
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  // 4. Orthogonal Boundary Enclosures (with non-overlapping sub-cluster splitting so foreign nodes are never falsely enclosed)
  const boundaries = computeBoundaryEnclosures(block, primaryNodes, boxById, activeLens);

  // 5. Edge routing with port fan-out offsets & back-edge corridors
  const edges = routeFlowEdges(projected.edges, boxById, dir);

  return {
    width,
    height,
    direction: dir,
    activeLens,
    lanes,
    ...(scopeFrame ? { scopeFrame } : {}),
    boundaries,
    nodes: nodeBoxes,
    edges,
  };
}

declare module './flowLayout' {
  interface ProjectedFlowScope {
    readonly stagesCountHint?: number;
  }
}

function sortColumnByBarycenter(
  list: ProjectedNode[],
  getNeighborRows: (id: string) => number[],
  rowOf: ReadonlyMap<string, number>,
  activeLens: string,
  lensOrder: ReadonlyMap<string, number>,
  declIndex: ReadonlyMap<string, number>,
): void {
  const bary = new Map<string, number>();
  for (const n of list) {
    const rows = getNeighborRows(n.id);
    if (rows.length > 0) {
      bary.set(n.id, rows.reduce((a, b) => a + b, 0) / rows.length);
    } else {
      bary.set(n.id, rowOf.get(n.id) ?? 0);
    }
  }
  list.sort((a, b) => {
    const ba = bary.get(a.id) ?? 0;
    const bb = bary.get(b.id) ?? 0;
    if (Math.abs(ba - bb) > 0.05) return ba - bb;
    const la = a.lenses[activeLens] ?? '';
    const lb = b.lenses[activeLens] ?? '';
    if (la !== lb && activeLens !== 'none') {
      const oa = lensOrder.get(la) ?? 999;
      const ob = lensOrder.get(lb) ?? 999;
      if (oa !== ob) return oa - ob;
    }
    return (declIndex.get(a.id) ?? 0) - (declIndex.get(b.id) ?? 0);
  });
}

function computeBoundaryEnclosures(
  block: FlowBlock,
  primaryNodes: readonly ProjectedNode[],
  boxById: ReadonlyMap<string, LayoutNodeBox>,
  activeLens: string,
): LayoutBoundaryBox[] {
  if (!activeLens || activeLens === 'none') return [];

  const explicitMap = new Map<string, FlowBoundary>();
  for (const b of block.boundaries) {
    if (b.lens === activeLens) explicitMap.set(b.id, b);
  }

  const membersByGroup = new Map<string, LayoutNodeBox[]>();
  for (const n of primaryNodes) {
    const val = n.lenses[activeLens];
    if (!val) continue;
    const box = boxById.get(n.id);
    if (!box) continue;
    const list = membersByGroup.get(val) ?? [];
    list.push(box);
    membersByGroup.set(val, list);
  }

  const allPrimaryBoxes = primaryNodes.map((n) => boxById.get(n.id)!).filter(Boolean);
  const groupKeys = [
    ...[...explicitMap.keys()].filter((k) => membersByGroup.has(k)),
    ...[...membersByGroup.keys()].filter((k) => !explicitMap.has(k)),
  ];

  const out: LayoutBoundaryBox[] = [];
  groupKeys.forEach((gid, idx) => {
    const members = membersByGroup.get(gid)!;
    const decl = explicitMap.get(gid);
    const color = decl?.color ?? PALETTE_CYCLE[idx % PALETTE_CYCLE.length]!;
    const pad = 10;

    // Partition members into clean sub-rectangles that do not capture foreign nodes
    const clusters = partitionCleanClusters(members, allPrimaryBoxes);
    const subBoxes = clusters.map((cluster) => {
      const minX = Math.min(...cluster.map((b) => b.x)) - pad;
      const minY = Math.min(...cluster.map((b) => b.y)) - ( pad + 12 );
      const maxX = Math.max(...cluster.map((b) => b.x + b.width)) + pad;
      const maxY = Math.max(...cluster.map((b) => b.y + b.height)) + pad;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    });

    const bridges: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (let i = 0; i + 1 < subBoxes.length; i++) {
      const a = subBoxes[i]!;
      const b = subBoxes[i + 1]!;
      bridges.push({
        x1: a.x + a.width,
        y1: a.y + 12,
        x2: b.x,
        y2: b.y + 12,
      });
    }

    out.push({
      boundaryId: gid,
      lens: activeLens,
      label: decl?.label ?? gid,
      ...(decl?.trust ? { trust: decl.trust } : {}),
      ...(decl?.cidr ? { cidr: decl.cidr } : {}),
      ...(decl?.region ? { region: decl.region } : {}),
      ...(decl?.egressCost ? { egressCost: decl.egressCost } : {}),
      color,
      memberIds: members.map((m) => m.id),
      subBoxes,
      bridges,
      ...(decl ? { boundary: decl } : {}),
    });
  });

  return out;
}

function partitionCleanClusters(
  members: readonly LayoutNodeBox[],
  allBoxes: readonly LayoutNodeBox[],
): LayoutNodeBox[][] {
  if (members.length <= 1) return [members.slice()];
  const memberSet = new Set(members.map((m) => m.id));
  const foreign = allBoxes.filter((b) => !memberSet.has(b.id));

  const enclosesForeign = (group: readonly LayoutNodeBox[]): boolean => {
    const minX = Math.min(...group.map((b) => b.x));
    const maxX = Math.max(...group.map((b) => b.x + b.width));
    const minY = Math.min(...group.map((b) => b.y));
    const maxY = Math.max(...group.map((b) => b.y + b.height));
    return foreign.some((f) => {
      const cx = f.x + f.width / 2;
      const cy = f.y + f.height / 2;
      return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
    });
  };

  if (!enclosesForeign(members)) return [members.slice()];

  // Greedy merge by column/row proximity whenever union does not enclose a foreign node
  const sorted = [...members].sort((a, b) => a.col - b.col || a.row - b.row);
  const clusters: LayoutNodeBox[][] = [];
  for (const box of sorted) {
    let merged = false;
    for (const cluster of clusters) {
      if (!enclosesForeign([...cluster, box])) {
        cluster.push(box);
        merged = true;
        break;
      }
    }
    if (!merged) clusters.push([box]);
  }
  return clusters;
}

function routeFlowEdges(
  edges: readonly ProjectedEdge[],
  boxById: ReadonlyMap<string, LayoutNodeBox>,
  dir: 'lr' | 'tb',
): LayoutEdgeRoute[] {
  const outByNode = new Map<string, ProjectedEdge[]>();
  const inByNode = new Map<string, ProjectedEdge[]>();
  for (const e of edges) {
    if (!boxById.has(e.from) || !boxById.has(e.to)) continue;
    const outs = outByNode.get(e.from) ?? [];
    outs.push(e);
    outByNode.set(e.from, outs);
    const ins = inByNode.get(e.to) ?? [];
    ins.push(e);
    inByNode.set(e.to, ins);
  }

  // Sort ports by counterpart vertical/horizontal position to avoid unnecessary tangles
  for (const [id, list] of outByNode) {
    const src = boxById.get(id)!;
    list.sort((a, b) => {
      const ba = boxById.get(a.to)!;
      const bb = boxById.get(b.to)!;
      return dir === 'lr' ? (ba.y - src.y) - (bb.y - src.y) : (ba.x - src.x) - (bb.x - src.x);
    });
  }
  for (const [id, list] of inByNode) {
    const dst = boxById.get(id)!;
    list.sort((a, b) => {
      const ba = boxById.get(a.from)!;
      const bb = boxById.get(b.from)!;
      return dir === 'lr' ? (ba.y - dst.y) - (bb.y - dst.y) : (ba.x - dst.x) - (bb.x - dst.x);
    });
  }

  const portOffset = (list: readonly ProjectedEdge[] | undefined, edgeId: string, maxSpan: number): number => {
    if (!list || list.length <= 1) return 0;
    const idx = list.findIndex((e) => e.id === edgeId);
    if (idx < 0) return 0;
    const step = Math.min(8, maxSpan / list.length);
    return Math.round((idx - (list.length - 1) / 2) * step);
  };

  const routes: LayoutEdgeRoute[] = [];
  for (const e of edges) {
    const a = boxById.get(e.from);
    const b = boxById.get(e.to);
    if (!a || !b) continue;

    if (dir === 'tb') {
      const offOut = portOffset(outByNode.get(e.from), e.id, a.width * 0.5);
      const offIn = portOffset(inByNode.get(e.to), e.id, b.width * 0.5);
      const isBack = b.y <= a.y;
      if (!isBack) {
        const x1 = Math.round(a.x + a.width / 2 + offOut);
        const y1 = a.y + a.height;
        const x2 = Math.round(b.x + b.width / 2 + offIn);
        const y2 = b.y;
        const dy = Math.max(22, Math.round((y2 - y1) * 0.5));
        const pathD = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
        routes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: Math.round((x1 + x2) / 2),
          labelY: Math.round((y1 + y2) / 2) - 4,
          arrowAngleDeg: 90,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: false,
        });
      } else {
        const x1 = a.x + a.width;
        const y1 = Math.round(a.y + a.height / 2);
        const x2 = b.x + b.width;
        const y2 = Math.round(b.y + b.height / 2);
        const bulge = Math.max(a.x + a.width, b.x + b.width) + 36;
        const pathD = `M ${x1} ${y1} C ${bulge} ${y1}, ${bulge} ${y2}, ${x2} ${y2}`;
        routes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: bulge - 6,
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: 180,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: true,
        });
      }
      continue;
    }

    // Horizontal `lr` routing
    const offOut = portOffset(outByNode.get(e.from), e.id, a.height * 0.55);
    const offIn = portOffset(inByNode.get(e.to), e.id, b.height * 0.55);

    if (b.col > a.col) {
      // Standard left -> right flow
      const x1 = a.x + a.width;
      const y1 = Math.round(a.y + a.height / 2 + offOut);
      const x2 = b.x;
      const y2 = Math.round(b.y + b.height / 2 + offIn);
      const dx = Math.max(28, Math.round((x2 - x1) * 0.48));
      const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      routes.push({
        id: e.id,
        edge: e,
        pathD,
        labelX: Math.round((x1 + x2) / 2),
        labelY: Math.round((y1 + y2) / 2) - 6,
        arrowAngleDeg: 0,
        startX: x1,
        startY: y1,
        endX: x2,
        endY: y2,
        isBackEdge: false,
      });
    } else if (b.col === a.col) {
      // Same-stage vertical hop (e.g. kafka -> dlq or vault -> flink in same column)
      const goingDown = b.y >= a.y;
      const x1 = Math.round(a.x + a.width / 2 + offOut);
      const y1 = goingDown ? a.y + a.height : a.y;
      const x2 = Math.round(b.x + b.width / 2 + offIn);
      const y2 = goingDown ? b.y : b.y + b.height;
      const dy = Math.max(14, Math.round(Math.abs(y2 - y1) * 0.45));
      const pathD = Math.abs(b.row - a.row) <= 1
        ? `M ${x1} ${y1} C ${x1} ${y1 + (goingDown ? dy : -dy)}, ${x2} ${y2 - (goingDown ? dy : -dy)}, ${x2} ${y2}`
        : `M ${a.x + a.width} ${Math.round(a.y + a.height / 2)} C ${a.x + a.width + 32} ${Math.round(a.y + a.height / 2)}, ${b.x + b.width + 32} ${Math.round(b.y + b.height / 2)}, ${b.x + b.width} ${Math.round(b.y + b.height / 2)}`;
      const sideArc = Math.abs(b.row - a.row) > 1;
      routes.push({
        id: e.id,
        edge: e,
        pathD,
        labelX: sideArc ? a.x + a.width + 26 : Math.round((x1 + x2) / 2) + 8,
        labelY: Math.round((y1 + y2) / 2),
        arrowAngleDeg: sideArc ? 180 : (goingDown ? 90 : -90),
        startX: x1,
        startY: y1,
        endX: sideArc ? b.x + b.width : x2,
        endY: sideArc ? Math.round(b.y + b.height / 2) : y2,
        isBackEdge: !goingDown,
      });
    } else {
      // Cyclic back-edge (`b.col < a.col`, e.g. DLQ backoff replay) — dedicated lower/upper corridor arc
      const goBelow = a.y >= b.y;
      const x1 = Math.round(a.x + a.width / 2 + offOut);
      const y1 = goBelow ? a.y + a.height : a.y;
      const x2 = Math.round(b.x + b.width / 2 + offIn);
      const y2 = goBelow ? b.y + b.height : b.y;
      const corridorY = goBelow ? Math.max(a.y + a.height, b.y + b.height) + 28 : Math.min(a.y, b.y) - 28;
      const pathD = `M ${x1} ${y1} C ${x1} ${corridorY}, ${x2} ${corridorY}, ${x2} ${y2}`;
      routes.push({
        id: e.id,
        edge: e,
        pathD,
        labelX: Math.round((x1 + x2) / 2),
        labelY: corridorY + (goBelow ? 4 : -6),
        arrowAngleDeg: goBelow ? -90 : 90,
        startX: x1,
        startY: y1,
        endX: x2,
        endY: y2,
        isBackEdge: true,
      });
    }
  }

  return routes;
}

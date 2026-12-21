import type { FlowArrowOp, FlowBlock, FlowBoundary, FlowEdge, FlowNode } from './flowParser';

/**
 * Multi-layer edge roll-up projection (`projectFlowScope`) and deterministic, obstacle-avoiding
 * Sugiyama stage-lane SVG layout (`layoutFlowScope`).
 * Zero external dependencies, < 15 ms p95 for 50 visible nodes, publication-clean for static PDF/HTML.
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
  readonly stagesCountHint?: number;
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

  const breadcrumbs: Array<{ id: string | null; label: string }> = [{ id: null, label: 'L1 Overview' }];
  if (scopeNode) {
    for (let d = 1; d <= scopeNode.path.length; d++) {
      const ancId = scopeNode.path.slice(0, d).join('.');
      const anc = nodeById.get(ancId);
      breadcrumbs.push({ id: ancId, label: anc?.label ?? scopeNode.path[d - 1]! });
    }
  }

  const visibleDepth = scopeNode ? scopeNode.depth + 1 : effectiveRootDepth(block);

  let hiddenByPhaseCount = 0;
  const phaseActiveNodeIds = new Set<string>();
  for (const n of block.nodes) {
    if (isActiveInPhase(n.lifecycle.state, n.lifecycle.phase, block, phaseFilter)) {
      phaseActiveNodeIds.add(n.id);
    } else if (!n.implicit) {
      hiddenByPhaseCount++;
    }
  }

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
    for (const n of block.nodes) {
      if (!phaseActiveNodeIds.has(n.id)) continue;
      const activeChildren = n.childIds.filter((c) => phaseActiveNodeIds.has(c));
      if (n.depth === visibleDepth || (n.depth < visibleDepth && activeChildren.length === 0)) {
        inScopePrimary.set(n.id, n);
      }
    }
  } else {
    for (const cid of scopeNode.childIds) {
      const child = nodeById.get(cid);
      if (child && phaseActiveNodeIds.has(child.id)) {
        inScopePrimary.set(child.id, child);
      }
    }
  }

  const mapEndpoint = (rawId: string): { id: string; external?: FlowNode } | null => {
    if (!phaseActiveNodeIds.has(rawId)) return null;
    if (inScopePrimary.has(rawId)) return { id: rawId };
    const parts = rawId.split('.');
    for (let d = parts.length - 1; d >= 1; d--) {
      const ancId = parts.slice(0, d).join('.');
      if (inScopePrimary.has(ancId)) return { id: ancId };
    }
    if (!scopeNode) return null;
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
    if (mFrom.external && mTo.external) continue;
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

// ---------- Deterministic, Obstacle-Avoiding Stage-Lane Layout Engine ----------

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

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PALETTE_CYCLE = ['blue', 'teal', 'indigo', 'amber', 'purple', 'green', 'cyan', 'orange', 'pink', 'red'] as const;
const ORIGIN_KINDS = new Set(['actor', 'client', 'mobile', 'iot']);

export function layoutFlowScope(
  block: FlowBlock,
  projected: ProjectedFlowScope,
  requestedLens?: string,
): FlowLayoutResult {
  const activeLens = requestedLens ?? block.defaultLens;
  const dir = block.direction;
  const isZoomed = projected.scopeNodeId !== null;

  const nodeW = 196;
  const nodeH = 68;
  const stubW = 152;
  const stubH = 52;
  const gapX = 152;
  const gapY = 52;
  const padX = 36;
  const padTop = projected.stagesCountHint || block.stages.length > 0 || isZoomed ? 58 : 38;
  const padBottom = 40;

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

  // 1. Cycle-safe Sugiyama DAG rank assignment
  const stageRank = new Map<string, number>();
  block.stages.forEach((s, idx) => stageRank.set(s.id, idx));

  const primaryNodes = projected.nodes.filter((n) => !n.stub);
  const ingressNodes = projected.nodes.filter((n) => n.stub === 'ingress');
  const egressNodes = projected.nodes.filter((n) => n.stub === 'egress');
  const declIndex = new Map(projected.nodes.map((n, i) => [n.id, i]));

  const rawCol = computeCycleSafeRanks(primaryNodes, projected.edges, stageRank, isZoomed, declIndex);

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
  for (const n of projected.nodes) {
    columns[nodeCol.get(n.id) ?? 0]!.push(n);
  }

  // 2. Boundary-contiguous barycenter row ordering (3 passes) so boundaries stay unified and crossings stay minimal
  const lensOrder = new Map<string, number>();
  block.boundaries.filter((b) => b.lens === activeLens).forEach((b, i) => lensOrder.set(b.id, i));

  const rowOf = new Map<string, number>();
  const syncRows = () => {
    for (const colList of columns) {
      colList.forEach((n, idx) => rowOf.set(n.id, idx));
    }
  };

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

  const adjByNode = new Map<string, string[]>();
  for (const e of projected.edges) {
    let lf = adjByNode.get(e.from);
    if (!lf) { lf = []; adjByNode.set(e.from, lf); }
    lf.push(e.to);
    let lt = adjByNode.get(e.to);
    if (!lt) { lt = []; adjByNode.set(e.to, lt); }
    lt.push(e.from);
  }

  const neighborsInDir = (id: string, targetColDelta: -1 | 1): number[] => {
    const myCol = nodeCol.get(id) ?? 0;
    const rows: number[] = [];
    const neighbors = adjByNode.get(id);
    if (!neighbors) return rows;
    for (let i = 0; i < neighbors.length; i++) {
      const other = neighbors[i]!;
      const oc = nodeCol.get(other) ?? 0;
      if ((targetColDelta < 0 && oc < myCol) || (targetColDelta > 0 && oc > myCol)) {
        const r = rowOf.get(other);
        if (r !== undefined) rows.push(r);
      }
    }
    return rows;
  };

  for (let pass = 0; pass < 3; pass++) {
    for (let c = 1; c < totalCols; c++) {
      sortColumnWithBoundaryClusters(columns[c]!, (id) => neighborsInDir(id, -1), rowOf, activeLens, lensOrder, declIndex);
      columns[c]!.forEach((n, idx) => rowOf.set(n.id, idx));
    }
    for (let c = totalCols - 2; c >= 0; c--) {
      sortColumnWithBoundaryClusters(columns[c]!, (id) => neighborsInDir(id, 1), rowOf, activeLens, lensOrder, declIndex);
      columns[c]!.forEach((n, idx) => rowOf.set(n.id, idx));
    }
  }

  // 3. Assign initial pixel coordinates
  const colWidths = columns.map((colList) => (colList.length > 0 && colList.every((n) => Boolean(n.stub)) ? stubW : nodeW));
  const colX: number[] = [];
  let cursorX = padX;
  for (let c = 0; c < totalCols; c++) {
    colX.push(cursorX);
    cursorX += colWidths[c]! + (c < totalCols - 1 ? gapX : 0);
  }
  const maxRows = Math.max(1, ...columns.map((colList) => colList.length));
  const contentHeight = maxRows * nodeH + Math.max(0, maxRows - 1) * gapY;

  const rawNodes: Array<{
    id: string;
    node: ProjectedNode;
    col: number;
    row: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }> = [];
  const boxById = new Map<string, LayoutNodeBox>();

  for (let c = 0; c < totalCols; c++) {
    const list = columns[c]!;
    if (!list.length) continue;
    const isStubCol = list.every((n) => Boolean(n.stub));
    const itemH = isStubCol ? stubH : nodeH;
    const colStackH = list.length * itemH + Math.max(0, list.length - 1) * gapY;
    const startY = padTop + (isZoomed ? 16 : 0) + Math.round((contentHeight - colStackH) / 2);

    list.forEach((n, r) => {
      const w = n.stub ? stubW : nodeW;
      const h = n.stub ? stubH : nodeH;
      const lx = colX[c]! + Math.round((colWidths[c]! - w) / 2);
      const ly = startY + r * (itemH + gapY);

      const box = dir === 'lr'
        ? { id: n.id, node: n, col: c, row: r, x: lx, y: ly, width: w, height: h }
        : {
            id: n.id,
            node: n,
            col: c,
            row: r,
            x: padX + r * (nodeW + 38),
            y: padTop + c * (nodeH + 76),
            width: w,
            height: h,
          };
      rawNodes.push(box);
      boxById.set(n.id, box);
    });
  }

  const rawLanes: Array<{ col: number; id: string; label: string; x: number; y: number; width: number }> = [];
  if (dir === 'lr') {
    if (isZoomed) {
      if (ingressNodes.length > 0) {
        rawLanes.push({ col: 0, id: '__ingress__', label: 'External Callers', x: colX[0]!, y: 20, width: colWidths[0]! });
      }
      if (egressNodes.length > 0) {
        rawLanes.push({ col: egressCol, id: '__egress__', label: 'External Consumers', x: colX[egressCol]!, y: 20, width: colWidths[egressCol]! });
      }
    } else if (block.stages.length > 0) {
      const stageByRank = new Map(block.stages.map((s, idx) => [idx, s]));
      distinctPrimaryCols.forEach((rawC, idx) => {
        const st = stageByRank.get(rawC);
        const colIdx = idx + colShift;
        if (st) {
          rawLanes.push({
            col: colIdx,
            id: st.id,
            label: st.label,
            x: colX[colIdx]!,
            y: 20,
            width: colWidths[colIdx]!,
          });
        }
      });
    }
  }

  // 4. Orthogonal Boundary Enclosures (non-overlapping clusters, clean spacing, zero diagonal bridge clutter)
  const rawBoundaries = computeBoundaryEnclosures(block, primaryNodes, boxById, activeLens);

  let rawScopeFrame: { label: string; x: number; y: number; width: number; height: number } | undefined;
  if (isZoomed && projected.scopeNode && primaryNodes.length > 0) {
    const pBoxes = primaryNodes.map((n) => boxById.get(n.id)!).filter(Boolean);
    const innerRects: Rect[] = [
      ...pBoxes,
      ...rawBoundaries.flatMap((b) => b.subBoxes),
    ];
    const hasInnerBoundaries = rawBoundaries.some((b) => b.subBoxes.length > 0);
    const framePadX = hasInnerBoundaries ? 16 : 18;
    const framePadTop = 28;
    const framePadBottom = hasInnerBoundaries ? 14 : 16;
    const minX = Math.min(...innerRects.map((b) => b.x)) - framePadX;
    const minY = Math.min(...innerRects.map((b) => b.y)) - framePadTop;
    const maxX = Math.max(...innerRects.map((b) => b.x + b.width)) + framePadX;
    const maxY = Math.max(...innerRects.map((b) => b.y + b.height)) + framePadBottom;
    rawScopeFrame = {
      label: `${projected.scopeNode.label} (${projected.scopeNode.id}.*)`,
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  // 5. Obstacle-avoiding rounded-channel edge router + 2D pill label collision de-overlapping
  const { routes: rawEdges, extraBounds } = routeFlowEdgesClean(
    projected.edges,
    boxById,
    rawNodes,
    rawBoundaries,
    dir,
    rawScopeFrame,
  );

  // Keep top lane headers clear of any top-routed corridors or outer scope frames overlapping their X span
  if (rawLanes.length > 0) {
    const ceilingItems: Rect[] = [
      ...rawNodes,
      ...(rawScopeFrame ? [rawScopeFrame] : []),
      ...rawBoundaries.flatMap((b) => b.subBoxes),
      ...extraBounds,
    ];
    let topOverlapY = Infinity;
    for (const lane of rawLanes) {
      const lx0 = lane.x - 16;
      const lx1 = lane.x + lane.width + 16;
      for (const item of ceilingItems) {
        if (item.x < lx1 && item.x + item.width > lx0 && item.y < topOverlapY) {
          topOverlapY = item.y;
        }
      }
    }
    if (Number.isFinite(topOverlapY)) {
      const targetLaneY = Math.min(20, Math.round(topOverlapY - 14));
      if (targetLaneY < 20) {
        for (const lane of rawLanes) lane.y = targetLaneY;
      }
    }
  }

  // 6. Auto-fit SVG viewBox normalization so outer back-edge tracks & pill labels are never clipped
  let minX = padX;
  let minY = rawLanes.length > 0 ? 4 : 14;
  let maxX = dir === 'lr' ? cursorX : Math.max(360, padX + maxRows * nodeW + Math.max(0, maxRows - 1) * 38);
  let maxY = dir === 'lr'
    ? padTop + contentHeight + (isZoomed ? 20 : 0)
    : padTop + totalCols * nodeH + Math.max(0, totalCols - 1) * 76;

  const includeRect = (r: Rect) => {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  };

  for (const lane of rawLanes) includeRect({ x: lane.x, y: lane.y - 12, width: lane.width, height: 16 });
  for (const nb of rawNodes) includeRect(nb);
  if (rawScopeFrame) includeRect(rawScopeFrame);
  for (const b of rawBoundaries) for (const sb of b.subBoxes) includeRect(sb);
  for (const eb of extraBounds) includeRect(eb);

  const marginX = 22;
  const marginTop = 16;
  const marginBottom = Math.max(24, padBottom - 12);
  const shiftX = minX < marginX ? Math.round(marginX - minX) : 0;
  const shiftY = minY < marginTop ? Math.round(marginTop - minY) : 0;

  const shiftPath = (d: string): string => {
    if (shiftX === 0 && shiftY === 0) return d;
    // Shift alternating X Y numeric tokens after SVG path commands M / L / Q / C
    let coordIdx = 0;
    return d.replace(/-?\d+(?:\.\d+)?/g, (numStr) => {
      const v = Number.parseFloat(numStr);
      const shifted = (coordIdx % 2 === 0) ? v + shiftX : v + shiftY;
      coordIdx++;
      return String(Math.round(shifted * 10) / 10);
    });
  };

  const finalNodes: LayoutNodeBox[] = rawNodes.map((b) => ({
    ...b,
    x: b.x + shiftX,
    y: b.y + shiftY,
  }));

  const finalLanes: LayoutLaneHeader[] = rawLanes.map((l) => ({
    ...l,
    x: l.x + shiftX,
    y: l.y + shiftY,
  }));

  const finalScopeFrame = rawScopeFrame
    ? { ...rawScopeFrame, x: rawScopeFrame.x + shiftX, y: rawScopeFrame.y + shiftY }
    : undefined;

  const finalBoundaries: LayoutBoundaryBox[] = rawBoundaries.map((b) => ({
    ...b,
    subBoxes: b.subBoxes.map((sb) => ({ ...sb, x: sb.x + shiftX, y: sb.y + shiftY })),
    bridges: b.bridges.map((br) => ({
      x1: br.x1 + shiftX,
      y1: br.y1 + shiftY,
      x2: br.x2 + shiftX,
      y2: br.y2 + shiftY,
    })),
  }));

  const finalEdges: LayoutEdgeRoute[] = rawEdges.map((r) => ({
    ...r,
    pathD: shiftPath(r.pathD),
    labelX: r.labelX + shiftX,
    labelY: r.labelY + shiftY,
    startX: r.startX + shiftX,
    startY: r.startY + shiftY,
    endX: r.endX + shiftX,
    endY: r.endY + shiftY,
  }));

  const finalWidth = Math.round(maxX + shiftX + marginX);
  const finalHeight = Math.round(maxY + shiftY + marginBottom);

  return {
    width: finalWidth,
    height: finalHeight,
    direction: dir,
    activeLens,
    lanes: finalLanes,
    ...(finalScopeFrame ? { scopeFrame: finalScopeFrame } : {}),
    boundaries: finalBoundaries,
    nodes: finalNodes,
    edges: finalEdges,
  };
}

/**
 * Eades-Lin-Smyth greedy cycle-breaking + longest-path topological ranker.
 * Treats dotted (`-.>`), `control`, and `fallback` edges as natural feedback candidates first so
 * dual-pipeline loops (`agent_client -.> w_entry`) never collapse the pipeline into Column 0.
 */
function computeCycleSafeRanks(
  primaryNodes: readonly ProjectedNode[],
  edges: readonly ProjectedEdge[],
  stageRank: ReadonlyMap<string, number>,
  isZoomed: boolean,
  declIndex: ReadonlyMap<string, number>,
): Map<string, number> {
  const rawCol = new Map<string, number>();
  const primarySet = new Set(primaryNodes.map((n) => n.id));
  const nodeMap = new Map(primaryNodes.map((n) => [n.id, n]));

  const primaryEdges: ProjectedEdge[] = [];
  const secondaryEdges: ProjectedEdge[] = [];
  for (const e of edges) {
    if (!primarySet.has(e.from) || !primarySet.has(e.to) || e.from === e.to) continue;
    const isFeedbackLike = e.primaryEdge.resilience.fallback || e.dotted || e.mode === 'control';
    if (isFeedbackLike) secondaryEdges.push(e);
    else primaryEdges.push(e);
  }

  // Build greedy linear vertex ordering on `primaryEdges` to break solid-arrow cycles cleanly
  const outSet = new Map<string, Set<string>>();
  const inSet = new Map<string, Set<string>>();
  const remaining = new Set<string>();
  for (const n of primaryNodes) {
    outSet.set(n.id, new Set());
    inSet.set(n.id, new Set());
    remaining.add(n.id);
  }
  for (const e of primaryEdges) {
    outSet.get(e.from)!.add(e.to);
    inSet.get(e.to)!.add(e.from);
  }

  const leftOrder: string[] = [];
  const rightOrder: string[] = [];
  const removeVertex = (id: string) => {
    remaining.delete(id);
    for (const v of outSet.get(id) ?? []) inSet.get(v)?.delete(id);
    for (const u of inSet.get(id) ?? []) outSet.get(u)?.delete(id);
  };

  while (remaining.size > 0) {
    let changed = true;
    while (changed && remaining.size > 0) {
      changed = false;
      // Peel pure sinks (`out === 0` and `in > 0`, keeping isolated/origin nodes for left)
      for (const id of [...remaining]) {
        const od = outSet.get(id)!.size;
        const idg = inSet.get(id)!.size;
        if (od === 0 && idg > 0) {
          rightOrder.push(id);
          removeVertex(id);
          changed = true;
        }
      }
      // Peel pure sources (`in === 0`)
      for (const id of [...remaining]) {
        if (inSet.get(id)!.size === 0) {
          leftOrder.push(id);
          removeVertex(id);
          changed = true;
        }
      }
    }
    if (remaining.size === 0) break;

    // Cycle remains: pick best forward origin (`actor`/`client` priority, then max `out - in`, then declaration order)
    let bestId: string | null = null;
    let bestScore = -Infinity;
    for (const id of remaining) {
      const n = nodeMap.get(id)!;
      const originBonus = ORIGIN_KINDS.has(n.kind) ? 100 : 0;
      const stageBonus = !isZoomed && n.stage && stageRank.has(n.stage) ? (50 - stageRank.get(n.stage)! * 5) : 0;
      const score = (outSet.get(id)!.size - inSet.get(id)!.size) * 10 + originBonus + stageBonus - (declIndex.get(id) ?? 0) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
    if (bestId) {
      leftOrder.push(bestId);
      removeVertex(bestId);
    }
  }

  const linearOrder = [...leftOrder, ...rightOrder.reverse()];
  const orderPos = new Map<string, number>();
  linearOrder.forEach((id, idx) => orderPos.set(id, idx));

  // Forward DAG edges = all primaryEdges with `pos[from] < pos[to]`, plus secondaryEdges with `pos[from] < pos[to]`
  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, number>();
  for (const n of primaryNodes) {
    dagOut.set(n.id, []);
    dagIn.set(n.id, 0);
  }
  const addDagEdge = (u: string, v: string) => {
    if ((orderPos.get(u) ?? 0) >= (orderPos.get(v) ?? 0)) return;
    const list = dagOut.get(u)!;
    if (!list.includes(v)) {
      list.push(v);
      dagIn.set(v, (dagIn.get(v) ?? 0) + 1);
    }
  };
  for (const e of primaryEdges) addDagEdge(e.from, e.to);
  for (const e of secondaryEdges) addDagEdge(e.from, e.to);

  // Pin explicit `stage=` ranks when not zoomed inside a container
  const isPinned = (id: string): boolean => {
    if (isZoomed) return false;
    const st = nodeMap.get(id)?.stage;
    return Boolean(st && stageRank.has(st));
  };

  for (const n of primaryNodes) {
    if (isPinned(n.id)) {
      rawCol.set(n.id, stageRank.get(n.stage!)!);
    }
  }

  // Longest-path topological traversal over `linearOrder` (already topologically sorted for `dagOut`!)
  for (const u of linearOrder) {
    if (!rawCol.has(u)) rawCol.set(u, 0);
    const cu = rawCol.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      if (!isPinned(v)) {
        rawCol.set(v, Math.max(rawCol.get(v) ?? 0, cu + 1));
      }
    }
  }

  return rawCol;
}

/**
 * Group nodes in a column by their active boundary lens first (sorted by average group barycenter),
 * then sort nodes inside each boundary group by their individual neighbor barycenter.
 * Eliminates unnecessary `(cont.)` boundary splits within the same column.
 */
function sortColumnWithBoundaryClusters(
  list: ProjectedNode[],
  getNeighborRows: (id: string) => number[],
  rowOf: ReadonlyMap<string, number>,
  activeLens: string,
  lensOrder: ReadonlyMap<string, number>,
  declIndex: ReadonlyMap<string, number>,
): void {
  if (list.length <= 1) return;
  const bary = new Map<string, number>();
  const hasNeighbor = new Map<string, boolean>();
  for (const n of list) {
    const rows = getNeighborRows(n.id);
    if (rows.length > 0) {
      bary.set(n.id, rows.reduce((a, b) => a + b, 0) / rows.length);
      hasNeighbor.set(n.id, true);
    } else {
      bary.set(n.id, rowOf.get(n.id) ?? 0);
      hasNeighbor.set(n.id, false);
    }
  }

  if (!activeLens || activeLens === 'none') {
    list.sort((a, b) => {
      const diff = (bary.get(a.id) ?? 0) - (bary.get(b.id) ?? 0);
      if (Math.abs(diff) > 0.05) return diff;
      return (declIndex.get(a.id) ?? 0) - (declIndex.get(b.id) ?? 0);
    });
    return;
  }

  // Compute group barycenters so same-boundary nodes in a column stay contiguous
  const groupSum = new Map<string, { sum: number; count: number; fallback: number }>();
  for (const n of list) {
    const g = n.lenses[activeLens] || `__solo_${n.id}`;
    const entry = groupSum.get(g) ?? { sum: 0, count: 0, fallback: rowOf.get(n.id) ?? 0 };
    if (hasNeighbor.get(n.id)) {
      entry.sum += bary.get(n.id) ?? 0;
      entry.count += 1;
    }
    entry.fallback = Math.min(entry.fallback, rowOf.get(n.id) ?? 0);
    groupSum.set(g, entry);
  }
  const groupScore = (g: string): number => {
    const e = groupSum.get(g);
    if (!e) return 0;
    return e.count > 0 ? e.sum / e.count : e.fallback;
  };

  list.sort((a, b) => {
    const ga = a.lenses[activeLens] || `__solo_${a.id}`;
    const gb = b.lenses[activeLens] || `__solo_${b.id}`;
    if (ga !== gb) {
      const diff = groupScore(ga) - groupScore(gb);
      if (Math.abs(diff) > 0.08) return diff;
      const oa = lensOrder.get(a.lenses[activeLens] ?? '') ?? 999;
      const ob = lensOrder.get(b.lenses[activeLens] ?? '') ?? 999;
      if (oa !== ob) return oa - ob;
    }
    const ndiff = (bary.get(a.id) ?? 0) - (bary.get(b.id) ?? 0);
    if (Math.abs(ndiff) > 0.05) return ndiff;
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

  const stageLabelById = activeLens === 'stage'
    ? new Map(block.stages.map((s) => [s.id, s.label]))
    : undefined;
  const out: LayoutBoundaryBox[] = [];
  groupKeys.forEach((gid, idx) => {
    const members = membersByGroup.get(gid)!;
    const decl = explicitMap.get(gid);
    const resolvedLabel = decl?.label ?? stageLabelById?.get(gid) ?? gid;
    const color = decl?.color ?? PALETTE_CYCLE[idx % PALETTE_CYCLE.length]!;
    const padX = 11;
    const padTop = 22;
    const padBottom = 11;

    const clusters = partitionCleanClusters(members, allPrimaryBoxes);
    const subBoxes = clusters.map((cluster) => {
      const minX = Math.min(...cluster.map((b) => b.x)) - padX;
      const minY = Math.min(...cluster.map((b) => b.y)) - padTop;
      const maxX = Math.max(...cluster.map((b) => b.x + b.width)) + padX;
      const maxY = Math.max(...cluster.map((b) => b.y + b.height)) + padBottom;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    });

    out.push({
      boundaryId: gid,
      lens: activeLens,
      label: resolvedLabel,
      ...(decl?.trust ? { trust: decl.trust } : {}),
      ...(decl?.cidr ? { cidr: decl.cidr } : {}),
      ...(decl?.region ? { region: decl.region } : {}),
      ...(decl?.egressCost ? { egressCost: decl.egressCost } : {}),
      color,
      memberIds: members.map((m) => m.id),
      subBoxes,
      bridges: [], // Keep canvas free of diagonal bridge lines cutting behind components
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
  const foreign: LayoutNodeBox[] = [];
  for (let i = 0; i < allBoxes.length; i++) {
    const b = allBoxes[i]!;
    if (!memberSet.has(b.id)) foreign.push(b);
  }

  const hitsForeign = (minX: number, maxX: number, minY: number, maxY: number): boolean => {
    const x0 = minX - 4;
    const x1 = maxX + 4;
    const y0 = minY - 4;
    const y1 = maxY + 4;
    for (let i = 0; i < foreign.length; i++) {
      const f = foreign[i]!;
      if (f.x < x1 && f.x + f.width > x0 && f.y < y1 && f.y + f.height > y0) return true;
    }
    return false;
  };

  let allMinX = Infinity;
  let allMaxX = -Infinity;
  let allMinY = Infinity;
  let allMaxY = -Infinity;
  for (let i = 0; i < members.length; i++) {
    const b = members[i]!;
    if (b.x < allMinX) allMinX = b.x;
    if (b.x + b.width > allMaxX) allMaxX = b.x + b.width;
    if (b.y < allMinY) allMinY = b.y;
    if (b.y + b.height > allMaxY) allMaxY = b.y + b.height;
  }
  if (!hitsForeign(allMinX, allMaxX, allMinY, allMaxY)) return [members.slice()];

  const sorted = [...members].sort((a, b) => a.col - b.col || a.row - b.row);
  const clusters: Array<{ items: LayoutNodeBox[]; minX: number; maxX: number; minY: number; maxY: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const box = sorted[i]!;
    const bx2 = box.x + box.width;
    const by2 = box.y + box.height;
    let merged = false;
    for (let j = 0; j < clusters.length; j++) {
      const cl = clusters[j]!;
      const nMinX = box.x < cl.minX ? box.x : cl.minX;
      const nMaxX = bx2 > cl.maxX ? bx2 : cl.maxX;
      const nMinY = box.y < cl.minY ? box.y : cl.minY;
      const nMaxY = by2 > cl.maxY ? by2 : cl.maxY;
      if (!hitsForeign(nMinX, nMaxX, nMinY, nMaxY)) {
        cl.items.push(box);
        cl.minX = nMinX;
        cl.maxX = nMaxX;
        cl.minY = nMinY;
        cl.maxY = nMaxY;
        merged = true;
        break;
      }
    }
    if (!merged) {
      clusters.push({ items: [box], minX: box.x, maxX: bx2, minY: box.y, maxY: by2 });
    }
  }
  return clusters.map((c) => c.items);
}

/** Build smooth rounded-corner orthogonal polyline SVG path from `(x, y)` waypoints. */
function roundedPolylinePath(pts: ReadonlyArray<readonly [number, number]>, radius = 10): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0]![0]} ${pts[0]![1]}`;
  const parts: string[] = [`M ${Math.round(pts[0]![0])} ${Math.round(pts[0]![1])}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!;
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    const dx1 = curr[0] - prev[0];
    const dy1 = curr[1] - prev[1];
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 2 || len2 < 2) {
      parts.push(`L ${Math.round(curr[0])} ${Math.round(curr[1])}`);
      continue;
    }
    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    const p1x = curr[0] - (dx1 / len1) * r;
    const p1y = curr[1] - (dy1 / len1) * r;
    const p2x = curr[0] + (dx2 / len2) * r;
    const p2y = curr[1] + (dy2 / len2) * r;
    parts.push(
      `L ${Math.round(p1x * 10) / 10} ${Math.round(p1y * 10) / 10}`,
      `Q ${Math.round(curr[0])} ${Math.round(curr[1])}, ${Math.round(p2x * 10) / 10} ${Math.round(p2y * 10) / 10}`,
    );
  }
  const last = pts.at(-1)!;
  parts.push(`L ${Math.round(last[0])} ${Math.round(last[1])}`);
  return parts.join(' ');
}

/**
 * Obstacle-avoiding edge router + 2D bounding-box label pill collision de-overlapping.
 */
function routeFlowEdgesClean(
  edges: readonly ProjectedEdge[],
  boxById: ReadonlyMap<string, LayoutNodeBox>,
  allNodes: readonly LayoutNodeBox[],
  boundaries: readonly LayoutBoundaryBox[],
  dir: 'lr' | 'tb',
  scopeFrame?: { readonly label: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): { routes: LayoutEdgeRoute[]; extraBounds: Rect[] } {
  const outByNode = new Map<string, ProjectedEdge[]>();
  const inByNode = new Map<string, ProjectedEdge[]>();
  for (const e of edges) {
    const a = boxById.get(e.from);
    const b = boxById.get(e.to);
    if (!a || !b) continue;
    // Only fan right/left forward ports on forward edges so back-edges don't skew forward port centers
    if (dir === 'tb' || b.col > a.col) {
      const outs = outByNode.get(e.from) ?? [];
      outs.push(e);
      outByNode.set(e.from, outs);
      const ins = inByNode.get(e.to) ?? [];
      ins.push(e);
      inByNode.set(e.to, ins);
    }
  }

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
    const step = Math.min(12, maxSpan / list.length);
    return Math.round((idx - (list.length - 1) / 2) * step);
  };

  const nodesByCol = new Map<number, LayoutNodeBox[]>();
  for (const nb of allNodes) {
    const list = nodesByCol.get(nb.col) ?? [];
    list.push(nb);
    nodesByCol.set(nb.col, list);
  }
  for (const list of nodesByCol.values()) list.sort((a, b) => a.y - b.y);

  const pairCount = new Map<string, number>();
  let topCorridorTrack = 0;
  let bottomCorridorTrack = 0;
  const colRightTrack = new Map<number, number>();
  const colLeftTrack = new Map<number, number>();

  const nextRightTrack = (col: number): number => {
    const t = colRightTrack.get(col) ?? 0;
    colRightTrack.set(col, t + 1);
    return t;
  };
  const nextLeftTrack = (col: number): number => {
    const t = colLeftTrack.get(col) ?? 0;
    colLeftTrack.set(col, t + 1);
    return t;
  };

  // Global vertical envelope across all nodes, boundaries, and outer scope frame for clean outer back-edge tracks
  let globalMinY = Math.min(...allNodes.map((n) => n.y));
  let globalMaxY = Math.max(...allNodes.map((n) => n.y + n.height));
  if (scopeFrame) {
    if (scopeFrame.y < globalMinY) globalMinY = scopeFrame.y;
    if (scopeFrame.y + scopeFrame.height > globalMaxY) globalMaxY = scopeFrame.y + scopeFrame.height;
  }
  for (const b of boundaries) {
    for (const sb of b.subBoxes) {
      if (sb.y < globalMinY) globalMinY = sb.y;
      if (sb.y + sb.height > globalMaxY) globalMaxY = sb.y + sb.height;
    }
  }
  const midCanvasY = (globalMinY + globalMaxY) / 2;

  const extraBounds: Rect[] = [];
  const draftRoutes: Array<{
    id: string;
    edge: ProjectedEdge;
    pathD: string;
    labelX: number;
    labelY: number;
    arrowAngleDeg: number;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    isBackEdge: boolean;
  }> = [];

  for (const e of edges) {
    const a = boxById.get(e.from);
    const b = boxById.get(e.to);
    if (!a || !b) continue;

    const undirectedKey = a.id < b.id ? `${a.id}\0${b.id}` : `${b.id}\0${a.id}`;
    const pairIdx = pairCount.get(undirectedKey) ?? 0;
    pairCount.set(undirectedKey, pairIdx + 1);

    if (dir === 'tb') {
      const offOut = portOffset(outByNode.get(e.from), e.id, a.width * 0.55);
      const offIn = portOffset(inByNode.get(e.to), e.id, b.width * 0.55);
      const isBack = b.y <= a.y;
      if (!isBack) {
        const x1 = Math.round(a.x + a.width / 2 + offOut);
        const y1 = a.y + a.height;
        const x2 = Math.round(b.x + b.width / 2 + offIn);
        const y2 = b.y;
        const dy = Math.max(24, Math.round((y2 - y1) * 0.5));
        const pathD = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: Math.round((x1 + x2) / 2),
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: 90,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: false,
        });
      } else {
        const track = nextRightTrack(Math.max(a.col, b.col));
        const maxRight = Math.max(...allNodes.map((n) => n.x + n.width));
        const channelX = maxRight + 28 + track * 20;
        const y1 = Math.round(a.y + a.height / 2);
        const y2 = Math.round(b.y + b.height / 2);
        const pathD = roundedPolylinePath([
          [a.x + a.width, y1],
          [channelX, y1],
          [channelX, y2],
          [b.x + b.width, y2],
        ], 12);
        extraBounds.push({ x: channelX - 10, y: Math.min(y1, y2), width: 24, height: Math.abs(y2 - y1) });
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: channelX,
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: 180,
          startX: a.x + a.width,
          startY: y1,
          endX: b.x + b.width,
          endY: y2,
          isBackEdge: true,
        });
      }
      continue;
    }

    // Horizontal `lr` routing
    if (b.col > a.col) {
      const offOut = portOffset(outByNode.get(e.from), e.id, a.height * 0.58);
      const offIn = portOffset(inByNode.get(e.to), e.id, b.height * 0.58);
      const x1 = a.x + a.width;
      const y1 = Math.round(a.y + a.height / 2 + offOut);
      const x2 = b.x;
      const y2 = Math.round(b.y + b.height / 2 + offIn);

      // Check if an intermediate column node blocks the direct S-curve when skipping columns
      let blocked = false;
      if (b.col > a.col + 1) {
        const bandMin = Math.min(y1, y2) - 10;
        const bandMax = Math.max(y1, y2) + 10;
        for (let c = a.col + 1; c < b.col && !blocked; c++) {
          for (const mid of nodesByCol.get(c) ?? []) {
            if (mid.y < bandMax && mid.y + mid.height > bandMin) {
              blocked = true;
              break;
            }
          }
        }
      }

      if (!blocked) {
        const dx = Math.max(32, Math.round((x2 - x1) * 0.46));
        const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: Math.round((x1 + x2) / 2),
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: 0,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: false,
        });
      } else {
        // Find open horizontal corridor across intermediate columns (`a.col+1 .. b.col-1`)
        const midBoxes: LayoutNodeBox[] = [];
        for (let c = a.col + 1; c < b.col; c++) midBoxes.push(...(nodesByCol.get(c) ?? []));
        const corridorY = findOpenHorizontalCorridor(midBoxes, (y1 + y2) / 2, globalMinY, globalMaxY, () => topCorridorTrack++, () => bottomCorridorTrack++);
        const turnX1 = x1 + 22 + nextRightTrack(a.col) * 10;
        const turnX2 = x2 - 22 - nextLeftTrack(b.col) * 10;
        const pathD = roundedPolylinePath([
          [x1, y1],
          [turnX1, y1],
          [turnX1, corridorY],
          [turnX2, corridorY],
          [turnX2, y2],
          [x2, y2],
        ], 11);
        extraBounds.push({ x: Math.min(x1, x2), y: corridorY - 12, width: Math.abs(x2 - x1), height: 24 });
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: Math.round((turnX1 + turnX2) / 2),
          labelY: corridorY,
          arrowAngleDeg: 0,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: false,
        });
      }
    } else if (b.col === a.col) {
      // Same-column hop
      const goingDown = b.y >= a.y;
      if (Math.abs(b.row - a.row) <= 1) {
        // Adjacent vertical cards: direct hop across the 48px inter-row gap (offset sideways for 2-way pairs)
        const pairShift = pairIdx === 0 ? 0 : (goingDown ? 16 : -16);
        const x1 = Math.round(a.x + a.width / 2 + pairShift);
        const y1 = goingDown ? a.y + a.height : a.y;
        const x2 = Math.round(b.x + b.width / 2 + pairShift);
        const y2 = goingDown ? b.y : b.y + b.height;
        const dy = Math.max(14, Math.round(Math.abs(y2 - y1) * 0.45));
        const pathD = `M ${x1} ${y1} C ${x1} ${y1 + (goingDown ? dy : -dy)}, ${x2} ${y2 - (goingDown ? dy : -dy)}, ${x2} ${y2}`;
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: x1 + (pairIdx === 0 ? 0 : (goingDown ? 26 : -26)),
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: goingDown ? 90 : -90,
          startX: x1,
          startY: y1,
          endX: x2,
          endY: y2,
          isBackEdge: !goingDown,
        });
      } else {
        // Non-adjacent same-column jump: route through dedicated staggered right-gutter channel
        const track = nextRightTrack(a.col);
        const channelX = a.x + a.width + 22 + track * 15;
        const y1 = Math.round(a.y + a.height / 2 + (goingDown ? 10 : -10));
        const y2 = Math.round(b.y + b.height / 2 + (goingDown ? -10 : 10));
        const pathD = roundedPolylinePath([
          [a.x + a.width, y1],
          [channelX, y1],
          [channelX, y2],
          [b.x + b.width, y2],
        ], 10);
        extraBounds.push({ x: a.x + a.width, y: Math.min(y1, y2), width: channelX - (a.x + a.width) + 12, height: Math.abs(y2 - y1) });
        draftRoutes.push({
          id: e.id,
          edge: e,
          pathD,
          labelX: channelX,
          labelY: Math.round((y1 + y2) / 2),
          arrowAngleDeg: 180,
          startX: a.x + a.width,
          startY: y1,
          endX: b.x + b.width,
          endY: y2,
          isBackEdge: !goingDown,
        });
      }
    } else {
      // Feedback back-edge (`b.col < a.col`): route cleanly outside all cards in `[b.col .. a.col]`
      const colA = nodesByCol.get(a.col) ?? [a];
      const colB = nodesByCol.get(b.col) ?? [b];
      const aIsTop = colA[0]?.id === a.id;
      const aIsBottom = colA.at(-1)?.id === a.id;
      const bIsTop = colB[0]?.id === b.id;
      const bIsBottom = colB.at(-1)?.id === b.id;

      const avgY = (a.y + b.y + a.height) / 2;
      const useTop = (aIsTop && bIsTop) || (!bIsBottom && bIsTop && avgY <= midCanvasY);
      const corridorY = useTop
        ? globalMinY - 26 - (topCorridorTrack++) * 22
        : globalMaxY + 26 + (bottomCorridorTrack++) * 22;

      const waypoints: Array<[number, number]> = [];
      let startX: number;
      let startY: number;

      // Exit `a` without crossing other cards in `a.col`
      if ((useTop && aIsTop) || (!useTop && aIsBottom)) {
        startX = Math.round(a.x + a.width / 2);
        startY = useTop ? a.y : a.y + a.height;
        waypoints.push([startX, startY], [startX, corridorY]);
      } else {
        const rTrack = nextRightTrack(a.col);
        const exitX = a.x + a.width + 20 + rTrack * 14;
        startX = a.x + a.width;
        startY = Math.round(a.y + a.height / 2 + (useTop ? -12 : 12));
        waypoints.push([startX, startY], [exitX, startY], [exitX, corridorY]);
        extraBounds.push({ x: startX, y: Math.min(startY, corridorY), width: exitX - startX + 12, height: Math.abs(corridorY - startY) });
      }

      let endX: number;
      let endY: number;
      let arrowAngleDeg: number;

      // Enter `b` without crossing other cards in `b.col`
      if ((useTop && bIsTop) || (!useTop && bIsBottom)) {
        endX = Math.round(b.x + b.width / 2);
        endY = useTop ? b.y : b.y + b.height;
        arrowAngleDeg = useTop ? 90 : -90;
        waypoints.push([endX, corridorY], [endX, endY]);
      } else {
        const lTrack = nextLeftTrack(b.col);
        const entryX = b.x - 22 - lTrack * 14;
        endX = b.x;
        endY = Math.round(b.y + b.height / 2 + (useTop ? -12 : 12));
        arrowAngleDeg = 0;
        waypoints.push([entryX, corridorY], [entryX, endY], [endX, endY]);
        extraBounds.push({ x: entryX - 12, y: Math.min(endY, corridorY), width: b.x - entryX + 12, height: Math.abs(corridorY - endY) });
      }

      const pathD = roundedPolylinePath(waypoints, 12);
      const corrX1 = waypoints.length >= 2 ? waypoints[1]![0] : startX;
      const corrX2 = waypoints.length >= 2 ? waypoints.at(-2)![0] : endX;
      extraBounds.push({
        x: Math.min(corrX1, corrX2),
        y: corridorY - 14,
        width: Math.abs(corrX2 - corrX1),
        height: 28,
      });

      draftRoutes.push({
        id: e.id,
        edge: e,
        pathD,
        labelX: Math.round((corrX1 + corrX2) / 2),
        labelY: corridorY,
        arrowAngleDeg,
        startX,
        startY,
        endX,
        endY,
        isBackEdge: true,
      });
    }
  }

  // 2D Bounding-Box De-Overlapping for Edge Label Pills
  const occupied: Rect[] = [];
  for (let i = 0; i < allNodes.length; i++) {
    const n = allNodes[i]!;
    occupied.push({ x: n.x - 4, y: n.y - 4, width: n.width + 8, height: n.height + 8 });
  }
  if (scopeFrame) {
    const titleW = Math.min(scopeFrame.width, Math.max(200, Math.round(scopeFrame.label.length * 7.2 + 24)));
    occupied.push({ x: scopeFrame.x, y: scopeFrame.y, width: titleW, height: 22 });
  }
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i]!;
    const capEstW = Math.max(200, Math.round(b.label.length * 7 + 24));
    const sbs = b.subBoxes;
    for (let j = 0; j < sbs.length; j++) {
      const sb = sbs[j]!;
      occupied.push({ x: sb.x, y: sb.y, width: Math.min(sb.width, capEstW), height: 19 });
    }
  }

  const candidates: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [0, -16],
    [0, 16],
    [0, -32],
    [0, 32],
    [-26, -12],
    [26, -12],
    [-26, 12],
    [26, 12],
    [0, -48],
    [0, 48],
    [-48, -22],
    [48, -22],
    [-48, 22],
    [48, 22],
    [0, -66],
    [0, 66],
  ];

  const finalRoutes: LayoutEdgeRoute[] = [];
  for (let ri = 0; ri < draftRoutes.length; ri++) {
    const r = draftRoutes[ri]!;
    const rawText = r.edge.label || (r.edge.mode !== 'sync' ? r.edge.mode : '');
    if (!rawText) {
      finalRoutes.push(r);
      continue;
    }
    const estChars = Math.min(22, rawText.length + 2);
    const pillW = Math.round(estChars * 5.9 + 14);
    const pillH = 19;
    const halfW = pillW / 2;
    const halfH = pillH / 2;

    let placed = false;
    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci]!;
      const cx = r.labelX + cand[0];
      const cy = r.labelY + cand[1];
      const bx = Math.round(cx - halfW);
      const by = Math.round(cy - halfH);
      const bx2 = bx + pillW;
      const by2 = by + pillH;
      let hit = false;
      for (let oi = 0; oi < occupied.length; oi++) {
        const obs = occupied[oi]!;
        if (bx < obs.x + obs.width && bx2 > obs.x && by < obs.y + obs.height && by2 > obs.y) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        const box: Rect = { x: bx, y: by, width: pillW, height: pillH };
        occupied.push(box);
        extraBounds.push(box);
        finalRoutes.push(cand[0] === 0 && cand[1] === 0 ? r : { ...r, labelX: cx, labelY: cy });
        placed = true;
        break;
      }
    }

    if (!placed) {
      const fallbackBox: Rect = { x: Math.round(r.labelX - halfW), y: Math.round(r.labelY - halfH), width: pillW, height: pillH };
      occupied.push(fallbackBox);
      extraBounds.push(fallbackBox);
      finalRoutes.push(r);
    }
  }

  return { routes: finalRoutes, extraBounds };
}

function findOpenHorizontalCorridor(
  obstacles: readonly LayoutNodeBox[],
  targetY: number,
  globalMinY: number,
  globalMaxY: number,
  nextTop: () => number,
  nextBot: () => number,
): number {
  const sorted = [...obstacles].sort((a, b) => a.y - b.y);
  // Collect open horizontal gaps `>= 22px` between obstacle intervals
  const intervals: Array<[number, number]> = [];
  for (const b of sorted) {
    const top = b.y - 8;
    const bot = b.y + b.height + 8;
    const last = intervals.at(-1);
    if (last && top <= last[1]) last[1] = Math.max(last[1], bot);
    else intervals.push([top, bot]);
  }
  let bestGapY: number | null = null;
  let bestDist = Infinity;
  for (let i = 0; i + 1 < intervals.length; i++) {
    const gapStart = intervals[i]![1];
    const gapEnd = intervals[i + 1]![0];
    if (gapEnd - gapStart >= 18) {
      const mid = Math.round((gapStart + gapEnd) / 2);
      const dist = Math.abs(mid - targetY);
      if (dist < bestDist) {
        bestDist = dist;
        bestGapY = mid;
      }
    }
  }
  if (bestGapY !== null) return bestGapY;
  return targetY <= (globalMinY + globalMaxY) / 2
    ? globalMinY - 24 - nextTop() * 20
    : globalMaxY + 24 + nextBot() * 20;
}

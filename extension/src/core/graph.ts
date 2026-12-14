import { agentViewRanges } from './agentViewTransform';
import { documentBlocks, type DocumentBlock } from './documentBlocks';
import { estimateTokens } from './inlineText';
import { parseFrontMatter } from './frontmatter';
import { findRefs } from './figures';
import { splitIdRef } from './idTarget';
import type { IdResolution } from './ids';
import { includeRequest } from './include';
import { findLinks, splitTarget } from './links';
import { idOwners, parseSmd, withParses, type IdBlock } from './parse';
import { normalizePath, resolvePath } from './paths';
import { findSection, sectionsOf } from './sections';
import { EDGE_KINDS, ID_ATTRIBUTES, idList } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { suggest } from './util';
import { todayOf } from './clock';
import { dependsLists } from './codeSpans';
import { scanFlowBlocks } from './flowParser';

/**
 * The reference graph of .smd documents (filtering G1 to G5, research contract "Edge semantics"). Edges are derived
 * from the source on every call and never stored: links to anchors and .smd files, `:ref[id]`, `related:`, `:::include`,
 * every id attribute (ID_ATTRIBUTES) and a task's `:depends[id]`. Each edge has a type from EDGE_KINDS and a direction,
 * from the block it is written in to what it names. Ids resolve with resolveId, so a duplicate id resolves to nothing,
 * and an id written `other.smd#R1` resolves in that document (semantic tags R19).
 *
 * A DocumentGraph only remembers what it read during one call. Files outside the documents it is given are read
 * through `readDocument`, which says when a file is missing or outside what the host allows (denied).
 */

export type EdgeKind = 'navigation' | 'mandatory' | 'evidence' | 'lifecycle' | 'review';
export type EdgeDirection = 'out' | 'in';

export interface GraphDocument {
  /** The document's path, with `/` between folders. Relative links resolve against its folder. */
  path: string;
  text: string;
}

/** What a host returns for a file the graph was not given. */
export type DocumentRead = { text: string } | { status: 'missing' | 'denied' };

/** A block (heading, container, task), an anchor with no block of its own, or a whole document. */
export interface GraphNode {
  file: string;
  /** `document`, `anchor`, `heading`, `task` or a container name. */
  type: string;
  title: string;
  /** Zero-based first and last line; none for a document. */
  line?: number;
  endLine?: number;
  id?: string;
  /** The nearest heading above it. */
  section: string | null;
}

export type TargetStatus = 'resolved' | 'missing' | 'ambiguous' | 'denied';

export interface GraphEdge {
  /** A key of EDGE_KINDS: `link`, `ref`, `related`, `include`, `depends-on`, `applies-to`, `verifies`… */
  type: string;
  kind: EdgeKind;
  /** The block the edge is written in. */
  from: GraphNode;
  /** Zero-based line where it is written. */
  line: number;
  /** What it names as written: an id, `#anchor`, `file.smd#anchor`, or an include's `file § section`. */
  target: string;
  file: string;
  status: TargetStatus;
  /** The target, when resolved. */
  to?: GraphNode;
  /** With `ambiguous`: the zero-based lines of the blocks that give the id. */
  lines?: number[];
}

export interface GraphOptions {
  /** Reads a file the graph was not given, by its normalized path. Without it such files are denied. */
  readDocument?: (path: string) => DocumentRead;
  today?: string;
  /**
   * Resolves an id written in a document whose ids are those of a larger rendered document, a file and the files it
   * includes (see includedIds.ts). Undefined leaves the id to the document's own ids.
   */
  ids?: (path: string, id: string) => SharedId | undefined;
}

/** What an id names across a document and its includes: a block in one of the files, several blocks, or none. */
export type SharedId =
  | { status: 'resolved'; file: string; line: number }
  | { status: 'ambiguous'; lines: number[] }
  | { status: 'missing' };

/** Edge types that expand automatically: their targets are part of what the source needs (research contract). */
export const MANDATORY_EDGES: readonly string[] = Object.keys(EDGE_KINDS).filter((t) => EDGE_KINDS[t] === 'mandatory');

/** A thrown error for an unknown edge type or kind in a follow list. */
export class EdgeTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EdgeTypeError';
  }
}

/**
 * Edge types named by a follow list: edge types (`supersedes`), kinds (`evidence`) or `*` for all, comma-separated
 * or as a list. Throws an EdgeTypeError naming the unknown entry.
 */
export function edgeTypes(names: string | readonly string[]): string[] {
  const list = (typeof names === 'string' ? names.split(',') : names.flatMap((n) => n.split(','))).map((n) => n.trim().toLowerCase()).filter(Boolean);
  const types = Object.keys(EDGE_KINDS);
  const kinds = [...new Set(Object.values(EDGE_KINDS))];
  const out = new Set<string>();
  for (const name of list) {
    if (name === '*') types.forEach((t) => out.add(t));
    else if (types.includes(name)) out.add(name);
    else if ((kinds as string[]).includes(name)) types.filter((t) => EDGE_KINDS[t] === name).forEach((t) => out.add(t));
    else {
      const hint = suggest(name, [...types, ...kinds]);
      throw new EdgeTypeError(`Unknown edge type "${name}".${hint ? ` Did you mean "${hint}"?` : ''} Types: ${types.join(', ')}; kinds: ${kinds.join(', ')}; or *`);
    }
  }
  if (!out.size) throw new EdgeTypeError('Name the edge types to follow, e.g. "depends-on,supersedes" or "*".');
  return types.filter((t) => out.has(t));
}

export { normalizePath, resolvePath };

/** A node's key: its file and line, or its file for a whole document. */
export const nodeKey = (n: GraphNode): string => (n.line === undefined ? `${n.file}#${n.type}${n.id ? `#${n.id}` : ''}` : `${n.file}:${n.line}`);

/** Whether node `inner` lies within `outer`'s lines (or is in a document `outer` stands for). */
export function contains(outer: GraphNode, inner: GraphNode): boolean {
  if (outer.file !== inner.file) return false;
  if (outer.line === undefined) return outer.type === 'document';
  if (inner.line === undefined) return false;
  return inner.line >= outer.line && inner.line <= (outer.endLine ?? outer.line);
}

/**
 * For each line below `lineCount`, the index in `blocks` of the innermost block that holds it, or -1: of the blocks
 * whose lines include it, the one that starts last, and of those the last in `blocks`. One sweep over the lines, with
 * one number per line however deeply blocks nest.
 */
export function innermostBlocks(blocks: ReadonlyArray<{ line: number; endLine: number }>, lineCount: number): Int32Array {
  const order = blocks.map((_, i) => i).sort((a, b) => blocks[a].line - blocks[b].line || a - b);
  const table = new Int32Array(lineCount).fill(-1);
  const open: number[] = [];
  let next = 0;
  for (let line = 0; line < lineCount; line++) {
    while (next < order.length && blocks[order[next]].line <= line) open.push(order[next++]);
    // Later entries start later, so the last one still open is the innermost. One that ended never holds a later line.
    while (open.length && blocks[open[open.length - 1]].endLine < line) open.pop();
    if (open.length) table[line] = open[open.length - 1];
  }
  return table;
}

interface Loaded {
  path: string;
  text: string;
  lines: string[];
  bodyStartLine: number;
  spec: SpecVersion;
  blocks: DocumentBlock[];
  node: GraphNode;
  view?: (start: number, end: number) => string;
  edges?: GraphEdge[];
  /** Document-level outgoing edges (from front matter), cached on first use. */
  docOutgoing?: GraphEdge[];
  /** Cached id resolution inputs so large graphs never thrash the 3-entry parseSmd cache. */
  owners?: ReadonlyMap<string, readonly IdBlock[]>;
  ids?: ReadonlySet<string>;
  /** The block that starts on each line: the first in `blocks` when several do. */
  starts?: Map<number, DocumentBlock>;
}

/** The edges of the given documents, by what they point at, in the order `allEdges` lists them. */
interface EdgeIndex {
  /** By the target's node key. */
  incoming: Map<string, GraphEdge[]>;
  /** `applies-to` edges to a block or heading, by the target's file. */
  appliesTo: Map<string, GraphEdge[]>;
}

export class DocumentGraph {
  private readonly given: string[];
  private readonly loaded = new Map<string, Loaded | { status: 'missing' | 'denied' }>();
  private readonly today: string;
  /** Built on first use. The given documents and their edges don't change, and documents reached later add no edges here. */
  private edgeIndex?: EdgeIndex;

  constructor(documents: readonly GraphDocument[], private readonly options: GraphOptions = {}) {
    this.today = todayOf(options);
    this.given = [];
    for (const d of documents) {
      const path = normalizePath(d.path);
      if (this.loaded.has(path)) continue;
      this.given.push(path);
      this.loaded.set(path, this.load(path, d.text));
    }
  }

  /** The given documents' paths, normalized, in the order given. */
  get paths(): readonly string[] {
    return this.given;
  }

  /** A document by path: given, or read through `readDocument` (once per graph). */
  document(path: string): Loaded | { status: 'missing' | 'denied' } {
    const key = normalizePath(path);
    let found = this.loaded.get(key);
    if (!found) {
      const read = this.options.readDocument?.(key) ?? { status: 'denied' as const };
      found = 'text' in read ? this.load(key, read.text) : { status: read.status };
      this.loaded.set(key, found);
    }
    return found;
  }

  private load(path: string, text: string): Loaded {
    const fm = parseFrontMatter(text);
    const title = typeof fm.data.title === 'string' ? fm.data.title : path.slice(path.lastIndexOf('/') + 1);
    return {
      path, text, lines: text.split(/\r?\n/), bodyStartLine: fm.bodyStartLine, spec: specVersion(fm.data), blocks: documentBlocks(text, this.today),
      node: { file: path, type: 'document', title, section: null },
    };
  }

  /** The node of the block that starts on `line` of a loaded document. */
  nodeAt(path: string, line: number): GraphNode | undefined {
    const doc = this.document(path);
    if (!('text' in doc)) return undefined;
    const block = blockStartingAt(doc, line);
    return block ? toNode(path, block) : undefined;
  }

  /** The node a document stands for. */
  documentNode(path: string): GraphNode | undefined {
    const doc = this.document(path);
    return 'text' in doc ? doc.node : undefined;
  }

  /** The node an id names in a document, or why there is none. */
  resolve(path: string, id: string): { status: TargetStatus; node?: GraphNode; lines?: number[] } {
    const doc = this.document(path);
    if (!('text' in doc)) return { status: doc.status };
    const shared = this.options.ids?.(path, id);
    if (shared?.status === 'resolved') return this.blockOf(shared.file, shared.line, id);
    const found = shared ?? resolveDocId(doc, id);
    if (found.status === 'ambiguous') return { status: 'ambiguous', lines: found.lines };
    if (found.status === 'missing') return { status: 'missing' };
    if (found.line === undefined) return { status: 'resolved', node: { file: path, type: 'anchor', title: id, id, section: null } };
    return this.blockOf(path, found.line, id);
  }

  /** The block that gives `id` on `line` of a document, or an anchor there when no block starts on it. */
  private blockOf(path: string, line: number, id: string): { status: TargetStatus; node?: GraphNode } {
    const doc = this.document(path);
    if (!('text' in doc)) return { status: doc.status };
    const block = blockStartingAt(doc, line);
    if (block) return { status: 'resolved', node: toNode(path, block) };
    const section = doc.blocks.filter((b) => b.type === 'heading' && b.line < line).at(-1)?.title ?? null;
    return { status: 'resolved', node: { file: path, type: 'anchor', title: id, id, line, endLine: line, section } };
  }

  /** Every edge written in a document, in source order, with targets resolved (other files read as needed). */
  edgesOf(path: string): GraphEdge[] {
    const doc = this.document(path);
    if (!('text' in doc)) return [];
    doc.edges ??= withParses(() => this.derive(doc));
    return doc.edges;
  }

  /** Every edge written in the given documents. */
  allEdges(): GraphEdge[] {
    return withParses(() => this.given.flatMap((p) => this.edgesOf(p)));
  }

  /** Edges written in `node` or a block inside it, or for a document node the edges of its front matter. */
  outgoing(node: GraphNode): GraphEdge[] {
    const doc = this.document(node.file);
    if (!('text' in doc)) return [];
    const edges = this.edgesOf(node.file);
    if (node.line === undefined) {
      doc.docOutgoing ??= edges.filter((e) => e.from.type === 'document');
      return [...doc.docOutgoing];
    }
    return edges.filter((e) => contains(node, e.from));
  }

  /** Edges in the given documents whose target is `node`. */
  incoming(node: GraphNode): GraphEdge[] {
    return [...(this.edges().incoming.get(nodeKey(node)) ?? [])];
  }

  /** `applies-to` edges whose target is `node` or a heading or container that holds it: the constraints that bind it. */
  appliesTo(node: GraphNode): GraphEdge[] {
    return (this.edges().appliesTo.get(node.file) ?? []).filter((e) => contains(e.to!, node));
  }

  private edges(): EdgeIndex {
    if (this.edgeIndex) return this.edgeIndex;
    const index: EdgeIndex = { incoming: new Map(), appliesTo: new Map() };
    const add = (map: Map<string, GraphEdge[]>, key: string, edge: GraphEdge) => {
      const list = map.get(key);
      if (list) list.push(edge);
      else map.set(key, [edge]);
    };
    for (const edge of this.allEdges()) {
      if (!edge.to) continue;
      add(index.incoming, nodeKey(edge.to), edge);
      if (edge.type === 'applies-to' && edge.to.type !== 'document') add(index.appliesTo, edge.to.file, edge);
    }
    this.edgeIndex = index;
    return index;
  }

  /** The agent view of a node: its lines, or a document's body. Empty for a node with no lines. */
  content(node: GraphNode): string {
    const doc = this.document(node.file);
    if (!('text' in doc)) return '';
    doc.view ??= agentViewRanges(doc.text, { today: this.today });
    if (node.line === undefined) return node.type === 'document' ? doc.view(doc.bodyStartLine, doc.lines.length - 1) : '';
    return doc.view(node.line, node.endLine ?? node.line);
  }

  /** ≈ tokens of a node's agent view. */
  tokens(node: GraphNode): number {
    return estimateTokens(this.content(node));
  }

  private derive(doc: Loaded): GraphEdge[] {
    const edges: GraphEdge[] = [];
    let innermost: Int32Array | undefined;
    const sourceAt = (line: number): GraphNode => {
      // The innermost block the line is in, or the document.
      innermost ??= innermostBlocks(doc.blocks, doc.lines.length);
      const best = doc.blocks[innermost[line] ?? -1];
      return best ? toNode(doc.path, best) : doc.node;
    };
    const add = (type: string, from: GraphNode, line: number, target: string, file: string, found: { status: TargetStatus; node?: GraphNode; lines?: number[] }) => {
      edges.push({
        type, kind: EDGE_KINDS[type], from, line, target, file, status: found.status,
        ...(found.node ? { to: found.node } : {}), ...(found.lines ? { lines: found.lines } : {}),
      });
    };
    const inDoc = (id: string) => this.resolve(doc.path, id);
    // An id as an id attribute, `:ref` or `:depends` writes it: in this document, or `other.smd#R1` in another (R19).
    const idEdge = (type: string, from: GraphNode, line: number, written: string) => {
      const target = splitIdRef(written);
      if (!target.path) { add(type, from, line, written, doc.path, inDoc(written)); return; }
      const file = resolvePath(doc.path, target.path);
      add(type, from, line, written, file, this.resolve(file, target.id));
    };

    // Links, related entries and includes (findLinks skips code).
    for (const link of findLinks(doc.text).links) {
      if (link.kind === 'include') continue;
      const parts = splitTarget(link.target);
      if (!parts) continue;
      if (link.kind === 'related') {
        if (!/\.smd$/i.test(parts.path)) continue;
        const file = resolvePath(doc.path, parts.path);
        add('related', doc.node, link.line, link.target, file, this.fileTarget(file));
        continue;
      }
      if (!parts.path) {
        if (parts.anchor) add('link', sourceAt(link.line), link.line, link.target, doc.path, inDoc(parts.anchor));
        continue;
      }
      if (!/\.smd$/i.test(parts.path)) continue;
      const file = resolvePath(doc.path, parts.path);
      add('link', sourceAt(link.line), link.line, link.target, file, parts.anchor ? this.resolve(file, parts.anchor) : this.fileTarget(file));
    }

    for (const ref of refsIn(doc.lines, doc.bodyStartLine, doc.spec)) idEdge('ref', sourceAt(ref.line), ref.line, ref.id);

    // Governance and drill-down edges inside ```flow``` architecture blocks (R2).
    for (const fb of scanFlowBlocks(doc.text)) {
      const section = doc.blocks.filter((b) => b.type === 'heading' && b.line < fb.fenceLine).at(-1)?.title ?? null;
      const entityAtLine = new Map<number, { id: string; title: string }>();
      for (const b of fb.boundaries) entityAtLine.set(b.line, { id: b.id, title: `${b.id} — ${b.label}` });
      for (const n of fb.nodes) if (!n.implicit) entityAtLine.set(n.line, { id: n.id, title: `${n.id} — ${n.label}` });
      for (const e of fb.edges) entityAtLine.set(e.line, { id: `${e.from}->${e.to}`, title: `${e.from} ${e.op} ${e.to}${e.label ? ` (${e.label})` : ''}` });

      for (const item of fb.refItems) {
        const ent = entityAtLine.get(item.line);
        const from: GraphNode = ent
          ? { file: doc.path, type: 'flow', id: ent.id, title: ent.title, line: item.line, endLine: item.line, section }
          : sourceAt(item.line);
        if (!item.path) {
          if (item.id) add('ref', from, item.line, item.id, doc.path, inDoc(item.id));
        } else if (/\.smd$/i.test(item.path)) {
          const file = resolvePath(doc.path, item.path);
          const targetStr = item.id ? `${item.path}#${item.id}` : item.path;
          add(item.id ? 'ref' : 'link', from, item.line, targetStr, file, item.id ? this.resolve(file, item.id) : this.fileTarget(file));
        }
      }
    }

    for (const block of doc.blocks) {
      const from = toNode(doc.path, block);
      if (block.type === 'include') {
        const request = includeRequest(stringAttrs(block.attrs));
        if (!request) continue;
        const file = resolvePath(doc.path, request.file);
        const target = request.section ? `${request.file} § ${request.section}` : request.file;
        add('include', from, block.line, target, file, request.section ? this.sectionTarget(file, request.section) : this.fileTarget(file));
        continue;
      }
      if (block.type === 'task') {
        if (doc.spec < 2) continue;
        for (const { list } of dependsLists(doc.lines[block.line] ?? '')) for (const id of idList(list)) idEdge('depends-on', from, block.line, id);
        continue;
      }
      for (const [key, names] of Object.entries(ID_ATTRIBUTES)) {
        const value = block.attrs[key];
        if (typeof value !== 'string' || !names.includes(block.type)) continue;
        for (const id of idList(value)) idEdge(key, from, block.line, id);
      }
    }
    return edges.sort((a, b) => a.line - b.line);
  }

  private fileTarget(file: string): { status: TargetStatus; node?: GraphNode } {
    const doc = this.document(file);
    return 'text' in doc ? { status: 'resolved', node: doc.node } : { status: doc.status };
  }

  private sectionTarget(file: string, section: string): { status: TargetStatus; node?: GraphNode } {
    const doc = this.document(file);
    if (!('text' in doc)) return { status: doc.status };
    const found = findSection(sectionsOf(parseSmd(doc.text).headings, doc.lines.length), section);
    const node = found && this.nodeAt(file, found.start);
    return node ? { status: 'resolved', node } : { status: 'missing' };
  }
}

/** Resolve an id against cached owner/id tables on `doc` (identical semantics to `resolveId`). */
function resolveDocId(doc: Loaded, id: string): IdResolution {
  const ownersMap = (doc.owners ??= idOwners(doc.text));
  const idsSet = (doc.ids ??= parseSmd(doc.text).ids);
  const owners = ownersMap.get(id);
  if (owners && owners.length > 1) return { status: 'ambiguous', lines: owners.map((o) => o.line) };
  if (owners) return { status: 'resolved', line: owners[0].line, stable: owners[0].stable };
  return idsSet.has(id) ? { status: 'resolved', stable: true } : { status: 'missing' };
}

/** The block that starts on `line`, from an exact map of start lines. */
function blockStartingAt(doc: Loaded, line: number): DocumentBlock | undefined {
  if (!doc.starts) {
    doc.starts = new Map();
    for (const b of doc.blocks) if (!doc.starts.has(b.line)) doc.starts.set(b.line, b);
  }
  return doc.starts.get(line);
}

function toNode(file: string, b: DocumentBlock): GraphNode {
  const id = typeof b.attrs.id === 'string' ? b.attrs.id : undefined;
  return { file, type: b.type, title: b.title, line: b.line, endLine: b.endLine, ...(id ? { id } : {}), section: b.section };
}

function stringAttrs(attrs: Record<string, string | string[]>): Record<string, string> {
  return Object.fromEntries(Object.entries(attrs).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

/** `:ref[id]` outside code, math and HTML comments. */
function refsIn(lines: string[], from: number, spec: SpecVersion): Array<{ id: string; line: number }> {
  return findRefs(lines, from, spec).filter((r) => r.id).map((r) => ({ id: r.id, line: r.line }));
}

/** Whether following an edge in this direction reaches something the start needs (research contract, "Edge semantics"). */
export function needs(edge: GraphEdge, direction: EdgeDirection): boolean {
  if (edge.kind !== 'mandatory') return false;
  return edge.type === 'applies-to' ? direction === 'in' : direction === 'out';
}

export interface FollowOptions {
  /** Edge types to follow (see edgeTypes). */
  types: readonly string[];
  direction?: EdgeDirection | 'both';
  /** 1 to 3 (default 1). */
  depth?: number;
  /** Nodes already shown in full, such as the other matches. Their pointers say so. */
  shown?: ReadonlySet<string>;
  /** At most this many neighbors (default 100). */
  limit?: number;
  /** Edges to leave alone, such as those written in content the caller hides. */
  ignore?: (edge: GraphEdge) => boolean;
}

export interface Neighbor {
  edge: GraphEdge;
  /** `out` when the edge is written in the node it was reached from, `in` when it points at it. */
  direction: EdgeDirection;
  depth: number;
  /** The node it was reached from. */
  via: GraphNode;
  /** The neighbor; undefined when the target is missing, ambiguous or denied. */
  node?: GraphNode;
  /** True when the neighbor is shown in full elsewhere in the result. */
  shown: boolean;
  /** ≈ tokens of its content, not read (0 when shown or unresolved). */
  tokens: number;
}

export const MAX_FOLLOW_DEPTH = 3;

/**
 * The neighbors of `start` along edges of `types`, as pointers, breadth first up to `depth` hops. Edges that reach
 * something the start needs (mandatory edges in their own direction) are left out: mandatoryClosure includes them.
 * `start` can be several nodes, such as the blocks of the sections a read shows: what lies inside any of them is
 * not a neighbor, and each neighbor is listed once.
 */
export function followEdges(graph: DocumentGraph, start: GraphNode | readonly GraphNode[], options: FollowOptions): { neighbors: Neighbor[]; cut: number } {
  const starts: readonly GraphNode[] = Array.isArray(start) ? start : [start as GraphNode];
  const inStart = (node: GraphNode) => starts.some((s) => contains(s, node));
  const depth = Math.min(MAX_FOLLOW_DEPTH, Math.max(1, Math.trunc(options.depth ?? 1)));
  const directions: EdgeDirection[] = options.direction === 'both' ? ['out', 'in'] : [options.direction ?? 'out'];
  const types = new Set(options.types);
  const limit = options.limit ?? 100;
  const seen = new Set(starts.map(nodeKey));
  const listed = new Set<string>();
  // The depth a node was first listed at: deeper paths to it are not listed again.
  const firstDepth = new Map<string, number>();
  const neighbors: Neighbor[] = [];
  let cut = 0;
  let frontier = [...starts];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: GraphNode[] = [];
    for (const via of frontier) {
      for (const direction of directions) {
        const edges = direction === 'out' ? graph.outgoing(via) : graph.incoming(via);
        for (const edge of edges) {
          if (!types.has(edge.type) || (d === 1 && needs(edge, direction)) || options.ignore?.(edge)) continue;
          const node = direction === 'out' ? edge.to : edge.from;
          // An edge between places inside the node, or back into the start, is not a neighbor.
          if (node && (inStart(node) || (direction === 'out' && contains(via, node)))) continue;
          // Each neighbor once per relation, however many paths reach it.
          const what = node ? nodeKey(node) : `${edge.status}|${edge.file}|${edge.file === edge.from.file ? edge.target : edge.target.split('#')[1] ?? ''}`;
          const id = `${direction}|${edge.type}|${what}`;
          if (listed.has(id) || d > (firstDepth.get(what) ?? d)) continue;
          listed.add(id);
          if (!firstDepth.has(what)) firstDepth.set(what, d);
          if (neighbors.length >= limit) { cut++; continue; }
          const shown = !!node && (options.shown?.has(nodeKey(node)) ?? false);
          neighbors.push({ edge, direction, depth: d, via, ...(node ? { node } : {}), shown, tokens: node && !shown ? graph.tokens(node) : 0 });
          if (node && !seen.has(nodeKey(node))) {
            seen.add(nodeKey(node));
            next.push(node);
          }
        }
      }
    }
    frontier = next;
  }
  return { neighbors, cut };
}

export interface ClosureOptions {
  /** Mandatory edge types to follow (default all: include, applies-to, depends-on). */
  types?: readonly string[];
  /** Hops from a start (default 5). A dependency further away is reported as a depth cut. */
  maxDepth?: number;
  /** At most this many blocks are included (default 50); the rest are reported. */
  maxBlocks?: number;
  /** Nodes already shown in full (by key): not included again and not reported. */
  shown?: ReadonlySet<string>;
  /** Edges to leave alone, such as those written in content the caller hides. */
  ignore?: (edge: GraphEdge) => boolean;
  /**
   * Nodes the audience never sees (content for people): one that an edge reaches is not included and not walked
   * further. It is reported as `hidden`, not `missing`, so the closure is incomplete and says why.
   */
  hidden?: (node: GraphNode) => boolean;
}

export interface ClosureBlock {
  node: GraphNode;
  /** The edge that brought it in, and the node it was reached from. */
  edge: GraphEdge;
  via: GraphNode;
  depth: number;
  /** Its agent view. */
  text: string;
  tokens: number;
}

export type UnsatisfiedKind = 'missing' | 'ambiguous' | 'denied' | 'cycle' | 'depth' | 'limit' | 'hidden';

/** A dependency the closure could not include (AF15, AF20). */
export interface Unsatisfied {
  kind: UnsatisfiedKind;
  edge: GraphEdge;
  via: GraphNode;
  depth: number;
  /** For a cycle: the nodes from the start back to where it closes. */
  path?: GraphNode[];
}

export interface Closure {
  blocks: ClosureBlock[];
  unsatisfied: Unsatisfied[];
  /** False when anything is unsatisfied. */
  complete: boolean;
}

export const CLOSURE_LIMITS = { depth: 5, blocks: 50 };

/**
 * What the start nodes need, in full: the targets of their `include` and `depends-on` edges and the constraints that
 * apply to them (`applies-to` pointing at them), then what those need in turn, depth first and bounded. Cycles, depth
 * cuts, the block limit, and missing, ambiguous or denied targets are reported as unsatisfied, and make the closure
 * incomplete. Reusable by any view that shows a block with its dependencies.
 *
 * The depth limit counts the fewest steps from a start, not the steps of the path the walk happens to take, so a
 * dependency within the limit is never cut because a longer path reached it first.
 */
export function mandatoryClosure(graph: DocumentGraph, starts: readonly GraphNode[], options: ClosureOptions = {}): Closure {
  const types = new Set((options.types ?? MANDATORY_EDGES).filter((t) => MANDATORY_EDGES.includes(t)));
  const maxDepth = options.maxDepth ?? CLOSURE_LIMITS.depth;
  const maxBlocks = options.maxBlocks ?? CLOSURE_LIMITS.blocks;
  const shown = new Set(options.shown ?? []);
  const done = new Set([...shown, ...starts.map(nodeKey)]);
  const blocks: ClosureBlock[] = [];
  const unsatisfied: Unsatisfied[] = [];
  const reported = new Set<string>();
  const report = (u: Unsatisfied) => {
    const key = `${u.kind}|${u.edge.from.file}:${u.edge.line}|${u.edge.target}`;
    if (!reported.has(key)) { reported.add(key); unsatisfied.push(u); }
  };
  const wantedOf = (node: GraphNode): Array<{ edge: GraphEdge; target?: GraphNode }> => [
    ...graph.outgoing(node).filter((e) => types.has(e.type) && needs(e, 'out')).map((edge) => ({ edge, target: edge.to })),
    ...(types.has('applies-to') ? graph.appliesTo(node).map((edge) => ({ edge, target: edge.from })) : []),
  ].filter(({ edge }) => !options.ignore?.(edge));

  // The fewest steps from any start to each node within the limit, breadth first over the same edges the walk follows.
  // Nodes already shown are not expanded, as the walk skips them. A node missing from `distance` is further away.
  const distance = new Map<string, number>(starts.map((s) => [nodeKey(s), 0]));
  let frontier = [...starts];
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const next: GraphNode[] = [];
    for (const node of frontier) {
      for (const { edge, target } of wantedOf(node)) {
        if (edge.status !== 'resolved' || !target || contains(node, target)) continue;
        const key = nodeKey(target);
        if (distance.has(key) || shown.has(key)) continue;
        distance.set(key, d);
        next.push(target);
      }
    }
    frontier = next;
  }

  const visit = (node: GraphNode, path: GraphNode[]): void => {
    const depth = distance.get(nodeKey(node)) ?? maxDepth;
    for (const { edge, target } of wantedOf(node)) {
      if (edge.status !== 'resolved' || !target) {
        report({ kind: edge.status === 'resolved' ? 'missing' : edge.status as UnsatisfiedKind, edge, via: node, depth: depth + 1 });
        continue;
      }
      if (contains(node, target)) continue;
      if (options.hidden?.(target)) { report({ kind: 'hidden', edge, via: node, depth: depth + 1 }); continue; }
      const key = nodeKey(target);
      const on = path.findIndex((p) => nodeKey(p) === key);
      if (on >= 0) {
        report({ kind: 'cycle', edge, via: node, depth: depth + 1, path: [...path.slice(on), target] });
        continue;
      }
      if (done.has(key)) continue;
      const steps = distance.get(key);
      if (steps === undefined) { report({ kind: 'depth', edge, via: node, depth: maxDepth + 1 }); continue; }
      if (blocks.length >= maxBlocks) { report({ kind: 'limit', edge, via: node, depth: steps }); continue; }
      done.add(key);
      const text = graph.content(target);
      blocks.push({ node: target, edge, via: node, depth: steps, text, tokens: estimateTokens(text) });
      visit(target, [...path, target]);
    }
  };
  for (const start of starts) visit(start, [start]);
  return { blocks, unsatisfied, complete: unsatisfied.length === 0 };
}

/** A cycle of edges among a set of nodes: the edge that closes it, the node it leaves from, and the nodes in order. */
export interface Cycle { edge: GraphEdge; via: GraphNode; path: GraphNode[] }

/** The same cycle whichever node it is entered from: its nodes' keys, sorted. */
export const cycleKey = (path: readonly GraphNode[]): string => [...new Set(path.map(nodeKey))].sort((a, b) => a.localeCompare(b)).join('|');

/**
 * Each cycle that `types` edges make among `nodes`, once. mandatoryClosure finds a cycle only along a path it walks
 * from a start, so a cycle whose nodes a view already shows needs this (decided 2026-11-12: every view that holds part
 * of a cycle lists it).
 */
export function cyclesAmong(graph: DocumentGraph, nodes: readonly GraphNode[], types: readonly string[]): Cycle[] {
  const byKey = new Map(nodes.map((n) => [nodeKey(n), n]));
  const state = new Map<string, 'open' | 'done'>();
  const found: Cycle[] = [];
  const seen = new Set<string>();
  const visit = (node: GraphNode, path: GraphNode[]): void => {
    state.set(nodeKey(node), 'open');
    for (const edge of graph.outgoing(node)) {
      if (!types.includes(edge.type) || edge.status !== 'resolved' || !edge.to || contains(node, edge.to)) continue;
      const to = byKey.get(nodeKey(edge.to));
      if (!to) continue;
      if (state.get(nodeKey(to)) === 'open') {
        const cycle = [...path.slice(path.findIndex((p) => nodeKey(p) === nodeKey(to))), to];
        const key = cycleKey(cycle);
        if (!seen.has(key)) { seen.add(key); found.push({ edge, via: node, path: cycle }); }
      } else if (!state.has(nodeKey(to))) visit(to, [...path, to]);
    }
    state.set(nodeKey(node), 'done');
  };
  for (const n of nodes) if (!state.has(nodeKey(n))) visit(n, [n]);
  return found;
}

// Validator rules (G7)

export interface DependencyProblem {
  code: 'depends/cycle' | 'decision/depends-superseded';
  /** Zero-based line of the edge to report on. */
  line: number;
  /** The attribute the edge is written in (`depends-on`, `supersedes`), or `:depends`. */
  key: string;
  id: string;
  message: string;
}

/**
 * Problems in a document's `depends-on` and `supersedes` edges: a chain that returns to its start (each cycle once,
 * at its first block), and an accepted decision that depends on a superseded one (by status, or named by a
 * `supersedes`). Other documents are not read.
 */
export function dependencyProblems(text: string, today?: string): DependencyProblem[] {
  const graph = new DocumentGraph([{ path: 'doc.smd', text }], { today });
  // Edges into other documents (`other.smd#R1`) are left out: only this document is read.
  const edges = graph.edgesOf('doc.smd').filter((e) => e.status === 'resolved' && e.to?.line !== undefined && !splitIdRef(e.target).path
    && (e.type === 'depends-on' || e.type === 'supersedes'));
  const problems: DependencyProblem[] = [];
  const name = (n: GraphNode) => n.id ?? n.title;
  const keyOf = (e: GraphEdge) => (e.from.type === 'task' ? ':depends' : e.type);

  for (const type of ['depends-on', 'supersedes']) {
    const typed = edges.filter((e) => e.type === type);
    for (const cycle of cycles(typed)) {
      const first = cycle[0];
      const names = [...cycle.map((e) => name(e.from)), name(first.from)].join(' → ');
      problems.push({ code: 'depends/cycle', line: first.line, key: keyOf(first), id: first.target, message: `This ${type} chain returns to its start (${names}), so none of its blocks can come first.` });
    }
  }

  const blocks = documentBlocks(text, today);
  const status = (line: number) => String(blocks.find((b) => b.line === line)?.attrs.status ?? '').toLowerCase();
  const supersededLines = new Set(edges.filter((e) => e.type === 'supersedes').map((e) => e.to!.line!));
  for (const e of edges) {
    if (e.type !== 'depends-on' || e.from.type !== 'decision' || e.to?.type !== 'decision') continue;
    if (status(e.from.line!) !== 'accepted') continue;
    if (status(e.to.line!) === 'superseded' || supersededLines.has(e.to.line!)) {
      problems.push({
        code: 'decision/depends-superseded', line: e.line, key: keyOf(e), id: e.target,
        message: `This accepted decision depends on "${e.target}", which is superseded. Depend on the decision that replaced it, or review this one.`,
      });
    }
  }
  return problems.sort((a, b) => a.line - b.line);
}

/** Each cycle among the edges once, as its edges from the block that comes first in the document. */
function cycles(edges: GraphEdge[]): GraphEdge[][] {
  const out = new Map<number, GraphEdge[]>();
  for (const e of edges) out.set(e.from.line!, [...(out.get(e.from.line!) ?? []), e]);
  const found: GraphEdge[][] = [];
  const seen = new Set<string>();
  const starts = [...out.keys()].sort((a, b) => a - b);
  for (const start of starts) {
    // Depth-first from `start`, only through blocks after it, so each cycle is found from its first block.
    const stack: Array<{ line: number; path: GraphEdge[] }> = [{ line: start, path: [] }];
    const visited = new Set<number>();
    while (stack.length) {
      const { line, path } = stack.pop()!;
      for (const e of out.get(line) ?? []) {
        const to = e.to!.line!;
        if (to === start) {
          const cycle = [...path, e];
          const key = cycle.map((c) => c.from.line!).sort((a, b) => a - b).join(',');
          if (!seen.has(key)) { seen.add(key); found.push(cycle); }
        } else if (to > start && !visited.has(to)) {
          visited.add(to);
          stack.push({ line: to, path: [...path, e] });
        }
      }
    }
  }
  return found;
}

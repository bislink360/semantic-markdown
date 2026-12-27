import { agentText } from './audience';
import { documentBlocks } from './documentBlocks';
import { parseFrontMatter } from './frontmatter';
import { DocumentGraph } from './graph';
import { normalizePath, resolvePath } from './paths';
import { parseSmd } from './parse';
import { sha256Hex } from './sha256';

/**
 * Pure, browser-safe core domain model for the Adaptive Semantic Markdown Graph Layer (RFC adaptive-semantic-graph.smd).
 * Contains:
 * 1. AST section parser & SHA-256 content chunker (document root H0 + H1–H6 sections, never flattened — FR-4.1)
 * 2. Deterministic node_id & edge_id builders + intra-document/explicit edge extraction (FR-4.2, FR-4.3, NFR-4)
 * 3. Pure 128-D feature-hashed L2-normalized semantic embeddings & cross-document SHARES_CONCEPT / SEMANTIC seeding
 * 4. Bounded asymptotic reinforcement & multiplicative decay math (FR-5.1, FR-5.3, §7.1)
 */

export type AdaptiveEdgeType =
  | 'PARENT_OF'
  | 'CHILD_OF'
  | 'NEXT_SECTION'
  | 'APPLIES_TO'
  | 'DEPENDS_ON'
  | 'INCLUDES'
  | 'VERIFIES'
  | 'SUPPORTS'
  | 'CONTRADICTS'
  | 'SUPERSEDES'
  | 'REFERENCES'
  | 'SHARES_CONCEPT'
  | 'SEMANTIC';

export type ExplicitEdgeType =
  | 'APPLIES_TO'
  | 'DEPENDS_ON'
  | 'INCLUDES'
  | 'VERIFIES'
  | 'SUPPORTS'
  | 'CONTRADICTS'
  | 'SUPERSEDES'
  | 'REFERENCES';

export const EXPLICIT_EDGE_TYPES: ReadonlySet<AdaptiveEdgeType> = new Set<AdaptiveEdgeType>([
  'APPLIES_TO',
  'DEPENDS_ON',
  'INCLUDES',
  'VERIFIES',
  'SUPPORTS',
  'CONTRADICTS',
  'SUPERSEDES',
  'REFERENCES',
]);

export const STRUCTURAL_EDGE_TYPES: ReadonlySet<AdaptiveEdgeType> = new Set<AdaptiveEdgeType>([
  'PARENT_OF',
  'CHILD_OF',
  'NEXT_SECTION',
]);

export function isExplicitEdge(edgeType: string): boolean {
  return EXPLICIT_EDGE_TYPES.has(edgeType as AdaptiveEdgeType);
}

export function isStructuralEdge(edgeType: string): boolean {
  return STRUCTURAL_EDGE_TYPES.has(edgeType as AdaptiveEdgeType);
}

/**
 * Tie-break penalty per edge at equal path score (R4):
 * author-written explicit links (0) precede inferred semantic/concept edges (1), which precede structural edges (2).
 */
export function edgeTypePriorityPenalty(edgeType: string): number {
  if (EXPLICIT_EDGE_TYPES.has(edgeType as AdaptiveEdgeType)) return 0;
  if (STRUCTURAL_EDGE_TYPES.has(edgeType as AdaptiveEdgeType)) return 2;
  return 1;
}

export const GOVERNANCE_EDGE_TYPES: ReadonlySet<AdaptiveEdgeType> = new Set<AdaptiveEdgeType>([
  'APPLIES_TO',
  'DEPENDS_ON',
  'INCLUDES',
]);

export function isGovernanceEdge(edgeType: string): boolean {
  return GOVERNANCE_EDGE_TYPES.has(edgeType as AdaptiveEdgeType);
}

export function mapDocumentGraphEdgeType(rawType: string): ExplicitEdgeType {
  switch (rawType) {
    case 'applies-to': return 'APPLIES_TO';
    case 'depends-on': return 'DEPENDS_ON';
    case 'include': return 'INCLUDES';
    case 'verifies': return 'VERIFIES';
    case 'supports': return 'SUPPORTS';
    case 'contradicts': return 'CONTRADICTS';
    case 'supersedes': return 'SUPERSEDES';
    default: return 'REFERENCES';
  }
}

export const GRAPH_SCHEMA_VERSION = 2;
export const STRUCTURAL_BASE_WEIGHT = 0.85;
export const DEFAULT_SEMANTIC_THRESHOLD = 0.65;
export const DEFAULT_HOP_DECAY = 0.85;
export const WEIGHT_MIN = 0.05;
export const WEIGHT_MAX = 1.0;
export const DEFAULT_ALPHA = 0.15;
export const DEFAULT_BETA = 0.20;
export const DEFAULT_IGNORE_STREAK_THRESHOLD = 3;
export const IMPLICIT_IGNORE_SIGNAL = -0.05;
export const EMBEDDING_DIM = 128;

export type AgentSignalPolicy = 'cap-at-base' | 'full' | 'block';

export interface AdaptiveGraphConfig {
  structuralBaseWeight: number;
  semanticThreshold: number;
  hopDecay: number;
  weightMin: number;
  weightMax: number;
  alpha: number;
  beta: number;
  ignoreStreakThreshold: number;
  implicitIgnoreSignal: number;
  embeddingDim: number;
  maxInferredEdgesPerNode: number;
  conceptMinShared: number;
  conceptMaxWeight: number;
  agentSignalPolicy: AgentSignalPolicy;
}

export const DEFAULT_GRAPH_CONFIG: Readonly<AdaptiveGraphConfig> = Object.freeze({
  structuralBaseWeight: STRUCTURAL_BASE_WEIGHT,
  semanticThreshold: DEFAULT_SEMANTIC_THRESHOLD,
  hopDecay: DEFAULT_HOP_DECAY,
  weightMin: WEIGHT_MIN,
  weightMax: WEIGHT_MAX,
  alpha: DEFAULT_ALPHA,
  beta: DEFAULT_BETA,
  ignoreStreakThreshold: DEFAULT_IGNORE_STREAK_THRESHOLD,
  implicitIgnoreSignal: IMPLICIT_IGNORE_SIGNAL,
  embeddingDim: EMBEDDING_DIM,
  maxInferredEdgesPerNode: 24,
  conceptMinShared: 3,
  conceptMaxWeight: 0.80,
  agentSignalPolicy: 'cap-at-base',
});

/** Parameters that affect indexed nodes, embeddings, edges, or base weights and require `--force` rebuild on change. */
export const INDEX_AFFECTING_CONFIG_KEYS: readonly (keyof AdaptiveGraphConfig)[] = [
  'structuralBaseWeight',
  'semanticThreshold',
  'embeddingDim',
  'maxInferredEdgesPerNode',
  'conceptMinShared',
  'conceptMaxWeight',
];

export function resolveGraphConfig(overrides: Partial<AdaptiveGraphConfig> = {}): AdaptiveGraphConfig {
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  const int = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
  const policy = overrides.agentSignalPolicy === 'cap-at-base' || overrides.agentSignalPolicy === 'full' || overrides.agentSignalPolicy === 'block'
    ? overrides.agentSignalPolicy
    : DEFAULT_GRAPH_CONFIG.agentSignalPolicy;

  return {
    structuralBaseWeight: num(overrides.structuralBaseWeight, DEFAULT_GRAPH_CONFIG.structuralBaseWeight, 0.05, 1.0),
    semanticThreshold: num(overrides.semanticThreshold, DEFAULT_GRAPH_CONFIG.semanticThreshold, 0.05, 1.0),
    hopDecay: num(overrides.hopDecay, DEFAULT_GRAPH_CONFIG.hopDecay, 0.05, 1.0),
    weightMin: num(overrides.weightMin, DEFAULT_GRAPH_CONFIG.weightMin, 0.001, 0.99),
    weightMax: num(overrides.weightMax, DEFAULT_GRAPH_CONFIG.weightMax, 0.1, 1.0),
    alpha: num(overrides.alpha, DEFAULT_GRAPH_CONFIG.alpha, 0.001, 1.0),
    beta: num(overrides.beta, DEFAULT_GRAPH_CONFIG.beta, 0.001, 1.0),
    ignoreStreakThreshold: int(overrides.ignoreStreakThreshold, DEFAULT_GRAPH_CONFIG.ignoreStreakThreshold, 1, 100),
    implicitIgnoreSignal: num(overrides.implicitIgnoreSignal, DEFAULT_GRAPH_CONFIG.implicitIgnoreSignal, -1.0, -0.001),
    embeddingDim: int(overrides.embeddingDim, DEFAULT_GRAPH_CONFIG.embeddingDim, 16, 1024),
    maxInferredEdgesPerNode: int(overrides.maxInferredEdgesPerNode, DEFAULT_GRAPH_CONFIG.maxInferredEdgesPerNode, 0, 10000),
    conceptMinShared: int(overrides.conceptMinShared, DEFAULT_GRAPH_CONFIG.conceptMinShared, 1, 50),
    conceptMaxWeight: num(overrides.conceptMaxWeight, DEFAULT_GRAPH_CONFIG.conceptMaxWeight, 0.1, 1.0),
    agentSignalPolicy: policy,
  };
}

export function diffIndexAffectingConfig(
  stored: Partial<AdaptiveGraphConfig>,
  current: AdaptiveGraphConfig,
): Array<{ key: keyof AdaptiveGraphConfig; stored: unknown; current: unknown }> {
  const diffs: Array<{ key: keyof AdaptiveGraphConfig; stored: unknown; current: unknown }> = [];
  for (const key of INDEX_AFFECTING_CONFIG_KEYS) {
    if (stored[key] !== undefined && stored[key] !== current[key]) {
      diffs.push({ key, stored: stored[key], current: current[key] });
    }
  }
  return diffs;
}

export interface CarriedRuleRecord {
  id: string;
  kind: string;
  file: string;
  line: number;
  reason: string;
  target?: string;
}

export interface AdaptiveNodeRecord {
  nodeId: string;
  filePath: string;
  headingLevel: number;
  headingTitle: string;
  sectionSlug: string;
  contentHash: string;
  contentPreview: string;
  bodyText?: string;
  embedding: Float32Array;
  concepts: string[];
  startLine: number;
  endLine: number;
  updatedAt: number;
}

export interface AdaptiveEdgeRecord {
  edgeId: string;
  sourceId: string;
  targetId: string;
  edgeType: AdaptiveEdgeType;
  baseWeight: number;
  currentWeight: number;
  reinforcementCount: number;
  decayCount: number;
  ignoreStreak?: number;
  lastTraversedAt: number | null;
  updatedAt: number;
}

export type FeedbackSource = 'validation' | 'review' | 'agent' | 'implicit' | 'unknown';

export const VALID_FEEDBACK_SOURCES: ReadonlySet<FeedbackSource> = new Set<FeedbackSource>([
  'validation',
  'review',
  'agent',
  'implicit',
  'unknown',
]);

export function normalizeFeedbackSource(raw?: string): FeedbackSource {
  const k = (raw ?? '').trim().toLowerCase();
  if (k === 'validation' || k === 'ci' || k === 'test' || k === 'tests') return 'validation';
  if (k === 'review' || k === 'reviewer' || k === 'human' || k === 'user') return 'review';
  if (k === 'agent') return 'agent';
  if (k === 'implicit') return 'implicit';
  return 'unknown';
}

export interface FeedbackEventRecord {
  eventId?: number;
  sessionId: string;
  edgeId: string;
  sourceId: string;
  targetId: string;
  signal: number;
  previousWeight: number;
  newWeight: number;
  source: FeedbackSource;
  revoked?: boolean;
  createdAt: number;
}

export interface ReferenceCandidate {
  sourceNodeId: string;
  targetFile: string;
  targetFragment: string;
  edgeType?: ExplicitEdgeType;
}

export interface ParsedAdaptiveDocument {
  filePath: string;
  fileHash: string;
  nodes: AdaptiveNodeRecord[];
  localEdges: AdaptiveEdgeRecord[];
  references: ReferenceCandidate[];
  /** Maps block `{#id}` or heading slug inside this document to its enclosing section `nodeId`. */
  anchorToNodeId: Map<string, string>;
  /** Non-fatal warnings encountered while parsing (e.g., disambiguated duplicate heading ids). */
  warnings: string[];
}

export interface DiffSummary {
  filePath: string;
  upsertedNodes: number;
  deletedNodes: number;
  upsertedEdges: number;
  prunedEdges: number;
  preservedWeightedEdges: number;
  warnings?: string[];
}

export interface TraversalOptions {
  hops?: number;
  topK?: number;
  minWeight?: number;
  gamma?: number;
  bidirectional?: boolean;
  sessionId?: string;
  /** Include `depth = 0` seed nodes in results (defaults to `true` for free-text queries, `false` for explicit node/file seeds). */
  includeSeeds?: boolean;
}

export interface RankedSection {
  nodeId: string;
  filePath: string;
  headingLevel: number;
  headingTitle: string;
  sectionSlug: string;
  contentPreview: string;
  startLine: number;
  endLine: number;
  relevanceScore: number;
  depth: number;
  traversedEdgeIds: string[];
}

export interface ContextRankedSection extends RankedSection {
  delivered: boolean;
  omitted?: 'budget';
}

export interface EdgeSignal {
  edgeId: string;
  signal: number;
  source?: FeedbackSource;
}

export interface WeightUpdateParams {
  alpha?: number;
  beta?: number;
  wMin?: number;
  wMax?: number;
}

export interface WriteCoordinator {
  onFileWrite(filePath: string, newContent: string): Promise<DiffSummary>;
  onFileDelete(filePath: string): Promise<void>;
}

export interface SemanticGraph {
  retrieveContext(
    queryOrSeedNodes: string | string[],
    options?: TraversalOptions,
  ): Promise<RankedSection[]>;
  recordFeedback(
    sessionId: string,
    edgeFeedbackList: EdgeSignal[],
  ): Promise<void>;
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'for', 'from', 'given',
  'has', 'have', 'how', 'if', 'in', 'into', 'is', 'it', 'its', 'may', 'must', 'no', 'not',
  'of', 'on', 'one', 'only', 'or', 'our', 'out', 'see', 'should', 'so', 'such', 'than',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'this', 'to', 'up', 'use',
  'used', 'using', 'via', 'was', 'we', 'when', 'where', 'which', 'while', 'who', 'will',
  'with', 'without', 'all', 'any', 'each', 'every', 'more', 'most', 'other', 'some',
]);

export function roundWeight(w: number): number {
  return Math.round(w * 10000) / 10000;
}

/** Deterministic edge primary key: first 24 hex chars of SHA-256(source_id || target_id || edge_type). */
export function computeEdgeId(sourceId: string, targetId: string, edgeType: AdaptiveEdgeType | string): string {
  return sha256Hex(`${sourceId}||${targetId}||${edgeType}`).slice(0, 24);
}

/** Deterministic section node primary key: `path/to/doc.smd` for root (H0), `path/to/doc.smd#slug` for H1–H6. */
export function computeNodeId(filePath: string, sectionSlug: string, headingLevel: number): string {
  const norm = normalizePath(filePath);
  return headingLevel === 0 || !sectionSlug ? norm : `${norm}#${sectionSlug}`;
}

function normalizeSectionText(lines: readonly string[]): string {
  const trimmed = lines.map((l) => l.replace(/\s+$/, ''));
  let start = 0;
  let end = trimmed.length;
  while (start < end && !trimmed[start]) start++;
  while (end > start && !trimmed[end - 1]) end--;
  return trimmed.slice(start, end).join('\n');
}

function makePreview(raw: string, maxLen = 220): string {
  const cleaned = raw
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/`{3,}[\s\S]*?`{3,}/g, ' ')
    .replace(/^:{3,}[^\n]*$/gm, ' ')
    .replace(/[#*_>`~[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/** Lightweight Porter-style suffix stemmer for deterministic English technical vocabulary matching. */
function stemToken(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('tion') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('es') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) w = w.slice(0, -1);
  return w;
}

export function tokenizeForEmbedding(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z][a-z0-9_-]{1,30}/g) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    for (const part of raw.split(/[_-]+/)) {
      if (part.length >= 2 && !STOPWORDS.has(part)) out.push(stemToken(part));
    }
  }
  return out;
}

/** FNV-1a 32-bit hash for signed feature hashing into EMBEDDING_DIM dimensions. */
function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Compute a pure, deterministic L2-normalized 128-D float32 semantic vector from heading + section body + tags.
 * Depends strictly on the section's own text so incremental single-file updates match full crawls (NFR-4).
 */
export function computeSectionEmbedding(
  headingTitle: string,
  bodyText: string,
  extraTags: readonly string[] = [],
  dim = EMBEDDING_DIM,
): Float32Array {
  const vec = new Float32Array(dim);
  const addWeighted = (feature: string, weight: number) => {
    const h = fnv1a32(feature);
    const idx = h % dim;
    const sign = (h & 0x10000) !== 0 ? -1 : 1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  };

  const headTokens = tokenizeForEmbedding(headingTitle);
  for (const t of headTokens) addWeighted(t, 2.6);
  for (let i = 0; i + 1 < headTokens.length; i++) {
    addWeighted(`${headTokens[i]}_${headTokens[i + 1]}`, 2.0);
  }

  for (const tag of extraTags) {
    for (const t of tokenizeForEmbedding(tag)) addWeighted(t, 2.2);
  }

  const bodyTokens = tokenizeForEmbedding(bodyText);
  const tf = new Map<string, number>();
  for (const t of bodyTokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  for (const [term, count] of tf) {
    // Sublinear TF damping: 1 + ln(count)
    addWeighted(term, 1 + Math.log(count));
  }
  for (let i = 0; i + 1 < Math.min(bodyTokens.length, 240); i++) {
    addWeighted(`${bodyTokens[i]}_${bodyTokens[i + 1]}`, 0.75);
  }

  let normSq = 0;
  for (let i = 0; i < dim; i++) normSq += (vec[i] ?? 0) * (vec[i] ?? 0);
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < dim; i++) vec[i] = (vec[i] ?? 0) * inv;
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let i = 0;
  const end4 = len - 3;
  for (; i < end4; i += 4) {
    dot += a[i]! * b[i]! + a[i + 1]! * b[i + 1]! + a[i + 2]! * b[i + 2]! + a[i + 3]! * b[i + 3]!;
  }
  for (; i < len; i++) dot += a[i]! * b[i]!;
  return dot > 1 ? 1 : dot < -1 ? -1 : dot;
}

export function serializeEmbedding(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer.slice(vec.byteOffset, vec.byteOffset + vec.byteLength));
}

export function deserializeEmbedding(blob: Uint8Array | ArrayBuffer | null | undefined): Float32Array {
  if (!blob) return new Float32Array(EMBEDDING_DIM);
  if (blob instanceof ArrayBuffer) return new Float32Array(blob);
  const copy = blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength);
  return new Float32Array(copy);
}

/** Extract normalized domain concepts (explicit tags, code identifiers, and capitalized acronyms) from a section. */
function extractSectionConcepts(headingTitle: string, bodyText: string, docTags: readonly string[], isRoot: boolean): string[] {
  const concepts = new Set<string>();
  if (isRoot) {
    for (const t of docTags) {
      const clean = t.trim().toLowerCase();
      if (clean.length >= 2) concepts.add(`tag:${clean}`);
    }
  }
  // Inline code identifiers `foo_bar`, `SQLite`, `PRAGMA`, etc.
  for (const m of bodyText.matchAll(/`([A-Za-z][A-Za-z0-9_.-]{2,32})`/g)) {
    const token = (m[1] ?? '').toLowerCase();
    if (!STOPWORDS.has(token)) concepts.add(`code:${token}`);
  }
  // Domain acronyms (WAL, CTE, AST, SQL, RAG, NDCG, etc.)
  for (const m of `${headingTitle} ${bodyText}`.matchAll(/\b([A-Z][A-Z0-9]{2,10})\b/g)) {
    const acr = (m[1] ?? '').toLowerCase();
    if (!STOPWORDS.has(acr) && acr !== 'must' && acr !== 'not' && acr !== 'and' && acr !== 'the') {
      concepts.add(`term:${acr}`);
    }
  }
  // Heading key stems (>= 4 chars)
  for (const t of tokenizeForEmbedding(headingTitle)) {
    if (t.length >= 4) concepts.add(`head:${t}`);
  }
  return [...concepts].sort((a, b) => a.localeCompare(b));
}

function baseFileName(filePath: string): string {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function makeEdge(
  sourceId: string,
  targetId: string,
  edgeType: AdaptiveEdgeType,
  baseWeight: number,
  updatedAt: number,
): AdaptiveEdgeRecord {
  const w = roundWeight(Math.max(WEIGHT_MIN, Math.min(WEIGHT_MAX, baseWeight)));
  return {
    edgeId: computeEdgeId(sourceId, targetId, edgeType),
    sourceId,
    targetId,
    edgeType,
    baseWeight: w,
    currentWeight: w,
    reinforcementCount: 0,
    decayCount: 0,
    lastTraversedAt: null,
    updatedAt,
  };
}

/**
 * Compute the agent-visible SHA-256 hash of a document without running full AST/embedding extraction.
 * Matches `parseAdaptiveDocument(...).fileHash` identically (R9).
 */
export function computeAdaptiveFileHash(content: string): string {
  const rawLf = content.replace(/\r\n/g, '\n');
  return sha256Hex(agentText(rawLf));
}

/**
 * Parse one `.smd` or `.md` file into its root + H1–H6 section nodes, intra-document lineage edges
 * (`PARENT_OF`, `CHILD_OF`, `NEXT_SECTION`), anchor map, and explicit reference candidates.
 */
export function parseAdaptiveDocument(
  rawFilePath: string,
  content: string,
  updatedAt = Date.now(),
  options: { embeddingDim?: number; structuralBaseWeight?: number } = {},
): ParsedAdaptiveDocument {
  const embeddingDim = options.embeddingDim ?? EMBEDDING_DIM;
  const structuralWeight = options.structuralBaseWeight ?? STRUCTURAL_BASE_WEIGHT;
  const filePath = normalizePath(rawFilePath);
  const rawLf = content.replace(/\r\n/g, '\n');
  // R9: Enforce audience-isolation non-interference: blank `{agent=skip}` subtrees and `:::human` blocks
  // line-for-line BEFORE hashing so people-only edits with unchanged line count leave `file_hash` identical.
  const lfContent = agentText(rawLf);
  const fileHash = sha256Hex(lfContent);
  const lines = lfContent.split('\n');
  const totalLines = Math.max(1, lines.length);
  const warnings: string[] = [];

  const fmParsed = parseFrontMatter(lfContent);
  const fm = fmParsed.data;
  const parsed = parseSmd(lfContent);
  const headings = parsed.headings;

  const docTags: string[] = Array.isArray(fm.tags)
    ? fm.tags.filter((t): t is string => typeof t === 'string')
    : [];
  const docTitle = (typeof fm.title === 'string' && fm.title.trim())
    || headings[0]?.text
    || baseFileName(filePath);
  const docSummary = typeof fm.summary === 'string' ? fm.summary.trim() : '';

  const firstHeadingLine = headings[0]?.line ?? lines.length;
  const rootOwnBody = normalizeSectionText(lines.slice(0, firstHeadingLine));
  const rootNodeId = computeNodeId(filePath, '', 0);
  const rootPreview = docSummary || makePreview(lines.slice(fmParsed.bodyStartLine, Math.min(lines.length, firstHeadingLine + 12)).join('\n'));

  const nodes: AdaptiveNodeRecord[] = [
    {
      nodeId: rootNodeId,
      filePath,
      headingLevel: 0,
      headingTitle: docTitle,
      sectionSlug: '',
      contentHash: sha256Hex(rootOwnBody),
      contentPreview: rootPreview,
      bodyText: rootOwnBody,
      embedding: computeSectionEmbedding(docTitle, `${docSummary}\n${lines.slice(fmParsed.bodyStartLine, firstHeadingLine).join('\n')}`, docTags, embeddingDim),
      concepts: extractSectionConcepts(docTitle, `${docSummary}\n${lines.slice(fmParsed.bodyStartLine, firstHeadingLine).join('\n')}`, docTags, true),
      startLine: 1,
      endLine: totalLines,
      updatedAt,
    },
  ];

  const anchorToNodeId = new Map<string, string>();
  anchorToNodeId.set('', rootNodeId);
  const usedNodeIds = new Set<string>([rootNodeId]);
  const headingNodeIds: string[] = [];
  const headingSlugs: string[] = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i]!;
    let slug = h.slug;
    let candidateId = computeNodeId(filePath, slug, h.level);
    if (usedNodeIds.has(candidateId)) {
      let suffix = 2;
      while (usedNodeIds.has(computeNodeId(filePath, `${slug}-${suffix}`, h.level))) suffix++;
      const uniqueSlug = `${slug}-${suffix}`;
      warnings.push(
        `Duplicate heading id "${slug}" in ${filePath} (line ${h.line + 1}); indexed as "${uniqueSlug}".`,
      );
      slug = uniqueSlug;
      candidateId = computeNodeId(filePath, slug, h.level);
    }
    usedNodeIds.add(candidateId);
    headingNodeIds.push(candidateId);
    headingSlugs.push(slug);
  }

  const lineToSectionNodeId = (zeroLine: number): string => {
    let current = rootNodeId;
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i]!;
      if (h.line > zeroLine) break;
      current = headingNodeIds[i]!;
    }
    return current;
  };

  const localEdges: AdaptiveEdgeRecord[] = [];
  const seenLocal = new Set<string>();
  const addLocalEdge = (src: string, dst: string, type: AdaptiveEdgeType, weight = structuralWeight) => {
    if (!src || !dst || src === dst) return;
    const key = `${src}\0${dst}\0${type}`;
    if (seenLocal.has(key)) return;
    seenLocal.add(key);
    localEdges.push(makeEdge(src, dst, type, weight, updatedAt));
  };

  const stack: Array<{ level: number; nodeId: string }> = [];
  const lastSiblingByParent = new Map<string, string>();

  for (let i = 0; i < headings.length; i++) {
    const h = headings[i]!;
    const nextAnyLine = headings[i + 1]?.line ?? lines.length;
    let subtreeEndExclusive = lines.length;
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j]!.level <= h.level) {
        subtreeEndExclusive = headings[j]!.line;
        break;
      }
    }

    const ownLines = lines.slice(h.line + 1, nextAnyLine);
    const ownNormalized = normalizeSectionText(ownLines);
    const ownRawText = ownLines.join('\n');
    const nodeId = headingNodeIds[i]!;
    const uniqueSlug = headingSlugs[i]!;

    nodes.push({
      nodeId,
      filePath,
      headingLevel: h.level,
      headingTitle: h.text,
      sectionSlug: uniqueSlug,
      contentHash: sha256Hex(`${h.level}:${h.text}\n${ownNormalized}`),
      contentPreview: makePreview(ownRawText) || h.text,
      bodyText: ownNormalized,
      embedding: computeSectionEmbedding(h.text, ownRawText, [], embeddingDim),
      concepts: extractSectionConcepts(h.text, ownRawText, docTags, false),
      startLine: h.line + 1,
      endLine: Math.max(h.line + 1, subtreeEndExclusive),
      updatedAt,
    });

    if (!anchorToNodeId.has(h.slug)) anchorToNodeId.set(h.slug, nodeId);
    if (!anchorToNodeId.has(uniqueSlug)) anchorToNodeId.set(uniqueSlug, nodeId);

    while (stack.length && stack[stack.length - 1]!.level >= h.level) stack.pop();
    const parentId = stack.length ? stack[stack.length - 1]!.nodeId : rootNodeId;
    addLocalEdge(parentId, nodeId, 'PARENT_OF', structuralWeight);
    addLocalEdge(nodeId, parentId, 'CHILD_OF', structuralWeight);

    const prevSibling = lastSiblingByParent.get(parentId);
    if (prevSibling) addLocalEdge(prevSibling, nodeId, 'NEXT_SECTION', structuralWeight);
    lastSiblingByParent.set(parentId, nodeId);

    stack.push({ level: h.level, nodeId });
  }

  // Map every block `{#id}` in this document to its enclosing section nodeId
  const blocks = documentBlocks(lfContent);
  for (const b of blocks) {
    const id = typeof b.attrs.id === 'string' ? b.attrs.id.trim() : '';
    if (id && !anchorToNodeId.has(id)) {
      anchorToNodeId.set(id, b.type === 'heading' ? lineToSectionNodeId(b.line) : lineToSectionNodeId(b.line));
    }
  }

  // Extract typed explicit references via DocumentGraph + standard Markdown links (for .md files too)
  const references: ReferenceCandidate[] = [];
  const docGraph = new DocumentGraph([{ path: filePath, text: lfContent }]);
  for (const e of docGraph.edgesOf(filePath)) {
    const sourceNodeId = lineToSectionNodeId(e.line);
    const rawTarget = e.target.trim();
    if (!rawTarget || /^(?:https?|mailto|tel|data|javascript):/i.test(rawTarget)) continue;
    const edgeType = mapDocumentGraphEdgeType(e.type);

    if (e.type === 'include') {
      // `other.smd § Section` or `other.smd`
      const parts = rawTarget.split('§').map((s) => s.trim());
      const targetPath = resolvePath(filePath, parts[0] ?? '');
      const frag = (parts[1] ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      if (targetPath) references.push({ sourceNodeId, targetFile: targetPath, targetFragment: frag, edgeType });
      continue;
    }

    if (rawTarget.startsWith('#')) {
      references.push({ sourceNodeId, targetFile: filePath, targetFragment: rawTarget.slice(1), edgeType });
      continue;
    }

    const hashIdx = rawTarget.indexOf('#');
    if (hashIdx >= 0) {
      const relPart = rawTarget.slice(0, hashIdx);
      const fragPart = rawTarget.slice(hashIdx + 1);
      const targetFile = relPart ? resolvePath(filePath, relPart) : filePath;
      references.push({ sourceNodeId, targetFile, targetFragment: fragPart, edgeType });
    } else if (rawTarget.endsWith('.smd') || rawTarget.endsWith('.md') || rawTarget.includes('/')) {
      references.push({ sourceNodeId, targetFile: resolvePath(filePath, rawTarget), targetFragment: '', edgeType });
    } else {
      // Same-document block ID (`verifies=FR-1.1`, `applies-to=R1`, `:ref[M1]`, etc.)
      references.push({ sourceNodeId, targetFile: filePath, targetFragment: rawTarget, edgeType });
    }
  }

  // Also scan standard Markdown links `[label](other.md#slug)` in case `.md` links point to `.md` files
  // (DocumentGraph focuses on `.smd` cross-file links)
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (/^\s*`{3,}/.test(line)) continue;
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const href = (m[1] ?? '').trim();
      if (!href || /^(?:https?|mailto|tel|data|javascript):/i.test(href)) continue;
      const sourceNodeId = lineToSectionNodeId(lineIdx);
      if (href.startsWith('#')) {
        references.push({ sourceNodeId, targetFile: filePath, targetFragment: href.slice(1), edgeType: 'REFERENCES' });
      } else {
        const hashIdx = href.indexOf('#');
        const relFile = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
        const frag = hashIdx >= 0 ? href.slice(hashIdx + 1) : '';
        if (/\.(?:smd|md)$/i.test(relFile)) {
          references.push({ sourceNodeId, targetFile: resolvePath(filePath, relFile), targetFragment: frag, edgeType: 'REFERENCES' });
        }
      }
    }
  }

  return { filePath, fileHash, nodes, localEdges, references, anchorToNodeId, warnings };
}

/** Resolve explicit `REFERENCES` edges across a set of parsed documents (intra- and cross-document). */
/** Resolve typed explicit edges across a set of parsed documents (intra- and cross-document). */
export function resolveExplicitReferenceEdges(
  docs: readonly ParsedAdaptiveDocument[],
  updatedAt = Date.now(),
  structuralBaseWeight = STRUCTURAL_BASE_WEIGHT,
): AdaptiveEdgeRecord[] {
  const docByPath = new Map<string, ParsedAdaptiveDocument>(docs.map((d) => [d.filePath, d]));
  const edges: AdaptiveEdgeRecord[] = [];
  const seen = new Set<string>();

  for (const doc of docs) {
    for (const ref of doc.references) {
      const targetDoc = docByPath.get(ref.targetFile);
      if (!targetDoc) continue;
      const targetNodeId = targetDoc.anchorToNodeId.get(ref.targetFragment)
        ?? (ref.targetFragment ? undefined : computeNodeId(targetDoc.filePath, '', 0));
      if (!targetNodeId || targetNodeId === ref.sourceNodeId) continue;
      const edgeType: ExplicitEdgeType = ref.edgeType ?? 'REFERENCES';
      const key = `${ref.sourceNodeId}\0${targetNodeId}\0${edgeType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(makeEdge(ref.sourceNodeId, targetNodeId, edgeType, structuralBaseWeight, updatedAt));
    }
  }
  return edges;
}

export interface CrossDocSemanticOptions {
  /** Minimum cosine similarity threshold theta (default 0.65). */
  similarityThreshold?: number;
  /** Minimum shared non-tag concepts for SHARES_CONCEPT (default 3). */
  conceptMinShared?: number;
  /** Maximum base weight for inferred SHARES_CONCEPT / SEMANTIC edges (default 0.80, strictly below written links at 0.85). */
  inferredMaxWeight?: number;
  /** Timestamp for created edges. */
  updatedAt?: number;
}

/**
 * Deterministically compute symmetric cross-document `SHARES_CONCEPT` and `SEMANTIC` edges between two nodes
 * from distinct files. Being a pure pairwise function guarantees exact incremental vs. full-crawl parity (NFR-4).
 */
export function computePairwiseCrossDocEdges(
  nodeA: Pick<AdaptiveNodeRecord, 'nodeId' | 'filePath' | 'headingLevel' | 'embedding' | 'concepts'> & { conceptSet?: ReadonlySet<string> },
  nodeB: Pick<AdaptiveNodeRecord, 'nodeId' | 'filePath' | 'headingLevel' | 'embedding' | 'concepts'> & { conceptSet?: ReadonlySet<string> },
  options: CrossDocSemanticOptions = {},
): AdaptiveEdgeRecord[] {
  if (nodeA.filePath === nodeB.filePath) return [];
  const threshold = options.similarityThreshold ?? DEFAULT_SEMANTIC_THRESHOLD;
  const minShared = options.conceptMinShared ?? DEFAULT_GRAPH_CONFIG.conceptMinShared;
  const maxInferred = options.inferredMaxWeight ?? DEFAULT_GRAPH_CONFIG.conceptMaxWeight;
  const updatedAt = options.updatedAt ?? Date.now();
  const out: AdaptiveEdgeRecord[] = [];

  // 1. SHARES_CONCEPT: shared frontmatter tags (`tag:*`, >= 1) or shared code/term/head concepts (>= minShared)
  // Capped at maxInferred (default 0.80) so inferred edges never outrank author-written links (0.85) at the same hop (R7).
  if (nodeA.concepts.length && nodeB.concepts.length) {
    const setB = nodeB.conceptSet ?? new Set(nodeB.concepts);
    let sharedTags = 0;
    let sharedOther = 0;
    for (const c of nodeA.concepts) {
      if (!setB.has(c)) continue;
      if (c.startsWith('tag:')) sharedTags++;
      else sharedOther++;
    }
    const totalShared = sharedTags + sharedOther;
    if (sharedTags >= 1 || sharedOther >= minShared) {
      const weight = roundWeight(Math.min(maxInferred, 0.58 + 0.04 * totalShared));
      out.push(makeEdge(nodeA.nodeId, nodeB.nodeId, 'SHARES_CONCEPT', weight, updatedAt));
      out.push(makeEdge(nodeB.nodeId, nodeA.nodeId, 'SHARES_CONCEPT', weight, updatedAt));
    }
  }

  // 2. SEMANTIC: cosine similarity over L2-normalized embeddings >= theta, capped at maxInferred (R7)
  const sim = cosineSimilarity(nodeA.embedding, nodeB.embedding);
  if (sim >= threshold) {
    const weight = roundWeight(Math.min(maxInferred, sim));
    out.push(makeEdge(nodeA.nodeId, nodeB.nodeId, 'SEMANTIC', weight, updatedAt));
    out.push(makeEdge(nodeB.nodeId, nodeA.nodeId, 'SEMANTIC', weight, updatedAt));
  }

  return out;
}

export interface PairwiseInferredScore {
  edgeType: 'SHARES_CONCEPT' | 'SEMANTIC';
  baseWeight: number;
}

/**
 * Score symmetric cross-document `SHARES_CONCEPT` and `SEMANTIC` weights between two distinct-file nodes
 * WITHOUT computing SHA-256 `edgeId`s, so callers can filter to Top-M before hashing survivors.
 */
export function scorePairwiseCrossDocInferred(
  nodeA: Pick<AdaptiveNodeRecord, 'filePath' | 'embedding' | 'concepts'> & { conceptSet?: ReadonlySet<string> | null },
  nodeB: Pick<AdaptiveNodeRecord, 'filePath' | 'embedding' | 'concepts'> & { conceptSet?: ReadonlySet<string> | null },
  options: CrossDocSemanticOptions = {},
): PairwiseInferredScore[] {
  if (nodeA.filePath === nodeB.filePath) return [];
  const threshold = options.similarityThreshold ?? DEFAULT_SEMANTIC_THRESHOLD;
  const minShared = options.conceptMinShared ?? DEFAULT_GRAPH_CONFIG.conceptMinShared;
  const maxInferred = options.inferredMaxWeight ?? DEFAULT_GRAPH_CONFIG.conceptMaxWeight;
  const out: PairwiseInferredScore[] = [];

  if (nodeA.concepts.length && nodeB.concepts.length) {
    const [small, bigSet] = nodeA.concepts.length <= nodeB.concepts.length
      ? [nodeA.concepts, nodeB.conceptSet ?? new Set(nodeB.concepts)]
      : [nodeB.concepts, nodeA.conceptSet ?? new Set(nodeA.concepts)];
    let sharedTags = 0;
    let sharedOther = 0;
    for (let i = 0; i < small.length; i++) {
      const c = small[i]!;
      if (!bigSet.has(c)) continue;
      if (c.startsWith('tag:')) sharedTags++;
      else sharedOther++;
    }
    if (sharedTags >= 1 || sharedOther >= minShared) {
      out.push({
        edgeType: 'SHARES_CONCEPT',
        baseWeight: roundWeight(Math.min(maxInferred, 0.58 + 0.04 * (sharedTags + sharedOther))),
      });
    }
  }

  const sim = cosineSimilarity(nodeA.embedding, nodeB.embedding);
  if (sim >= threshold) {
    out.push({
      edgeType: 'SEMANTIC',
      baseWeight: roundWeight(Math.min(maxInferred, sim)),
    });
  }
  return out;
}

export function isInferredEdge(edgeType: string): boolean {
  return edgeType === 'SHARES_CONCEPT' || edgeType === 'SEMANTIC';
}

/** Deterministic total order used by Top-M inferred edge capping. */
export function compareInferredEdgePriority(
  a: Pick<AdaptiveEdgeRecord, 'baseWeight' | 'edgeType' | 'targetId'>,
  b: Pick<AdaptiveEdgeRecord, 'baseWeight' | 'edgeType' | 'targetId'>,
): number {
  if (a.baseWeight !== b.baseWeight) return b.baseWeight - a.baseWeight;
  if (a.edgeType !== b.edgeType) return a.edgeType < b.edgeType ? -1 : 1;
  return a.targetId === b.targetId ? 0 : a.targetId.localeCompare(b.targetId);
}

/**
 * R8 / Q3: Deterministic per-node Top-M cap on outgoing inferred edges (`SHARES_CONCEPT`, `SEMANTIC`).
 * Retains every non-inferred edge untouched and keeps at most `maxPerNode` outgoing inferred edges per
 * `sourceId`, ordered by `(baseWeight DESC, edgeType ASC, targetId ASC)`.
 */
export function boundInferredEdgesPerSource(
  edges: readonly AdaptiveEdgeRecord[],
  maxPerNode: number,
): AdaptiveEdgeRecord[] {
  const kept: AdaptiveEdgeRecord[] = [];
  const inferredBySource = new Map<string, AdaptiveEdgeRecord[]>();

  for (const e of edges) {
    if (!isInferredEdge(e.edgeType)) {
      kept.push(e);
      continue;
    }
    if (maxPerNode <= 0) continue;
    let arr = inferredBySource.get(e.sourceId);
    if (!arr) {
      arr = [];
      inferredBySource.set(e.sourceId, arr);
    }
    arr.push(e);
  }

  for (const arr of inferredBySource.values()) {
    arr.sort(compareInferredEdgePriority);
    const limit = Math.min(maxPerNode, arr.length);
    for (let i = 0; i < limit; i++) kept.push(arr[i]!);
  }

  return kept;
}

/** Compute all cross-document `SHARES_CONCEPT` and `SEMANTIC` edges across a collection of nodes. */
export function buildAllCrossDocumentEdges(
  allNodes: readonly AdaptiveNodeRecord[],
  options: CrossDocSemanticOptions = {},
): AdaptiveEdgeRecord[] {
  const sorted = [...allNodes]
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId))
    .map((n) => ({ ...n, conceptSet: new Set(n.concepts) }));
  const edges: AdaptiveEdgeRecord[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]!;
      if (a.filePath === b.filePath) continue;
      edges.push(...computePairwiseCrossDocEdges(a, b, options));
    }
  }
  return edges;
}

interface RawInferredCandidate {
  targetId: string;
  edgeType: 'SHARES_CONCEPT' | 'SEMANTIC';
  baseWeight: number;
}

/**
 * Compute Top-M bounded cross-document `SHARES_CONCEPT` and `SEMANTIC` edges across `allNodes` without allocating
 * or SHA-256 hashing discarded edges. Produces byte-identical results to
 * `boundInferredEdgesPerSource(buildAllCrossDocumentEdges(allNodes, options), maxPerNode)`.
 */
export function buildBoundedCrossDocumentEdges(
  allNodes: readonly AdaptiveNodeRecord[],
  maxPerNode: number,
  options: CrossDocSemanticOptions = {},
): AdaptiveEdgeRecord[] {
  if (maxPerNode <= 0 || allNodes.length < 2) return [];
  const threshold = options.similarityThreshold ?? DEFAULT_SEMANTIC_THRESHOLD;
  const minShared = options.conceptMinShared ?? DEFAULT_GRAPH_CONFIG.conceptMinShared;
  const maxInferred = options.inferredMaxWeight ?? DEFAULT_GRAPH_CONFIG.conceptMaxWeight;
  const updatedAt = options.updatedAt ?? Date.now();

  const prepared = allNodes.map((n) => ({
    nodeId: n.nodeId,
    filePath: n.filePath,
    embedding: n.embedding,
    concepts: n.concepts,
    conceptSet: n.concepts.length > 0 ? new Set(n.concepts) : null,
  }));

  interface SourceBuffer {
    items: RawInferredCandidate[];
    worstIdx: number;
    worstWeight: number;
  }
  const buffers = new Array<SourceBuffer>(prepared.length);
  for (let i = 0; i < prepared.length; i++) {
    buffers[i] = { items: [], worstIdx: -1, worstWeight: -1 };
  }

  const recomputeWorst = (buf: SourceBuffer) => {
    const arr = buf.items;
    let wIdx = 0;
    let wItem = arr[0]!;
    for (let k = 1; k < arr.length; k++) {
      const cur = arr[k]!;
      if (compareInferredEdgePriority(cur, wItem) > 0) {
        wIdx = k;
        wItem = cur;
      }
    }
    buf.worstIdx = wIdx;
    buf.worstWeight = wItem.baseWeight;
  };

  const offer = (srcIdx: number, targetId: string, edgeType: 'SHARES_CONCEPT' | 'SEMANTIC', baseWeight: number) => {
    const buf = buffers[srcIdx]!;
    if (buf.items.length < maxPerNode) {
      buf.items.push({ targetId, edgeType, baseWeight });
      if (buf.items.length === maxPerNode) recomputeWorst(buf);
      return;
    }
    if (baseWeight < buf.worstWeight) return;
    const cand: RawInferredCandidate = { targetId, edgeType, baseWeight };
    if (baseWeight > buf.worstWeight || compareInferredEdgePriority(cand, buf.items[buf.worstIdx]!) < 0) {
      buf.items[buf.worstIdx] = cand;
      recomputeWorst(buf);
    }
  };

  const n = prepared.length;
  for (let i = 0; i < n; i++) {
    const a = prepared[i]!;
    const aConcepts = a.concepts;
    const aSet = a.conceptSet;
    const aEmb = a.embedding;
    for (let j = i + 1; j < n; j++) {
      const b = prepared[j]!;
      if (a.filePath === b.filePath) continue;

      if (aSet && b.conceptSet) {
        const bConcepts = b.concepts;
        const [small, bigSet] = aConcepts.length <= bConcepts.length ? [aConcepts, b.conceptSet] : [bConcepts, aSet];
        let sharedTags = 0;
        let sharedOther = 0;
        for (let cIdx = 0; cIdx < small.length; cIdx++) {
          const c = small[cIdx]!;
          if (!bigSet.has(c)) continue;
          if (c.startsWith('tag:')) sharedTags++;
          else sharedOther++;
        }
        if (sharedTags >= 1 || sharedOther >= minShared) {
          const w = roundWeight(Math.min(maxInferred, 0.58 + 0.04 * (sharedTags + sharedOther)));
          offer(i, b.nodeId, 'SHARES_CONCEPT', w);
          offer(j, a.nodeId, 'SHARES_CONCEPT', w);
        }
      }

      const sim = cosineSimilarity(aEmb, b.embedding);
      if (sim >= threshold) {
        const w = roundWeight(Math.min(maxInferred, sim));
        offer(i, b.nodeId, 'SEMANTIC', w);
        offer(j, a.nodeId, 'SEMANTIC', w);
      }
    }
  }

  const out: AdaptiveEdgeRecord[] = [];
  for (let i = 0; i < n; i++) {
    const srcId = prepared[i]!.nodeId;
    const items = buffers[i]!.items;
    if (!items.length) continue;
    items.sort(compareInferredEdgePriority);
    for (const item of items) {
      out.push(makeEdge(srcId, item.targetId, item.edgeType, item.baseWeight, updatedAt));
    }
  }
  return out;
}

/**
 * Mathematical Model for Adaptive Edge Weighting (§7.1, FR-5.1, FR-5.3):
 * - Positive reinforcement (r > 0): w_{t+1} = w_t + alpha * r * (1.0 - w_t), clamped to [w_min, w_max]
 * - Negative feedback / decay (r < 0): w_{t+1} = max(w_min, w_t * (1.0 + beta * r))
 */
export function computeUpdatedEdgeWeight(
  currentWeight: number,
  rawSignal: number,
  params: WeightUpdateParams = {},
): number {
  const alpha = params.alpha ?? DEFAULT_ALPHA;
  const beta = params.beta ?? DEFAULT_BETA;
  const wMin = params.wMin ?? WEIGHT_MIN;
  const wMax = params.wMax ?? WEIGHT_MAX;
  const r = Math.max(-1.0, Math.min(1.0, rawSignal));
  const wt = Math.max(wMin, Math.min(wMax, currentWeight));

  if (r > 0) {
    return roundWeight(Math.min(wMax, wt + alpha * r * (wMax - wt)));
  }
  if (r < 0) {
    return roundWeight(Math.max(wMin, wt * (1.0 + beta * r)));
  }
  return roundWeight(wt);
}

const NAMED_FEEDBACK_SIGNALS: Readonly<Record<string, number>> = {
  accepted: 1.0,
  accept: 1.0,
  positive: 1.0,
  edited: 0.4,
  partial: 0.4,
  ignored: IMPLICIT_IGNORE_SIGNAL,
  rejected: -1.0,
  reject: -1.0,
  negative: -1.0,
};

/**
 * R3: Edit-aware learned weight preservation. Keeps 100% of the learned delta when both endpoint content hashes
 * match (`retention = 1.0`), and scales the learned delta by the minimum endpoint cosine similarity when content
 * changes, applied identically by incremental sync and `--force` rebuilds.
 */
export function computeEditAwarePreservedWeight(
  oldBaseWeight: number,
  oldCurrentWeight: number,
  newBaseWeight: number,
  retention: number,
  params: WeightUpdateParams = {},
): number {
  const wMin = params.wMin ?? WEIGHT_MIN;
  const wMax = params.wMax ?? WEIGHT_MAX;
  const r = Math.max(0, Math.min(1, retention));
  const delta = oldCurrentWeight - oldBaseWeight;
  return roundWeight(Math.max(wMin, Math.min(wMax, newBaseWeight + r * delta)));
}

/**
 * R6 / Q1: Compute next edge weight honoring `agentSignalPolicy`.
 * Under default `'cap-at-base'`, a positive signal from an `'agent'` source never raises an edge
 * above its `baseWeight` until a `'validation'` or `'review'` signal has been recorded for that edge.
 */
export function computePolicyEdgeWeight(
  currentWeight: number,
  baseWeight: number,
  rawSignal: number,
  source: FeedbackSource,
  hasTrustedSignal: boolean,
  policy: AgentSignalPolicy = 'cap-at-base',
  params: WeightUpdateParams = {},
): { nextWeight: number; applied: boolean } {
  const r = Math.max(-1.0, Math.min(1.0, rawSignal));
  if (r === 0) return { nextWeight: roundWeight(currentWeight), applied: false };
  if (source === 'agent' && r > 0 && !hasTrustedSignal) {
    if (policy === 'block') return { nextWeight: roundWeight(currentWeight), applied: false };
    if (policy === 'cap-at-base') {
      const candidate = computeUpdatedEdgeWeight(currentWeight, r, params);
      const capped = roundWeight(Math.min(baseWeight, candidate));
      return { nextWeight: capped, applied: capped !== roundWeight(currentWeight) };
    }
  }
  const next = computeUpdatedEdgeWeight(currentWeight, r, params);
  return { nextWeight: next, applied: true };
}

/** Parse a named outcome (`accepted`, `edited`, `rejected`, `ignored`) or a non-zero number in `[-1.0, +1.0]`. */
export function parseFeedbackSignal(raw: string): number | undefined {
  const key = raw.trim().toLowerCase();
  if (!key) return undefined;
  if (Object.hasOwn(NAMED_FEEDBACK_SIGNALS, key)) return NAMED_FEEDBACK_SIGNALS[key];
  const n = Number(key);
  if (Number.isNaN(n) || n < -1 || n > 1 || n === 0) return undefined;
  return n;
}

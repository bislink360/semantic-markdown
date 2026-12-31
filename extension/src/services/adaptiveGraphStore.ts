import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import {
  boundInferredEdgesPerSource,
  buildBoundedCrossDocumentEdges,
  compareInferredEdgePriority,
  computeAdaptiveFileHash,
  computeEditAwarePreservedWeight,
  computeEdgeId,
  computePairwiseCrossDocEdges,
  computePolicyEdgeWeight,
  computeSectionEmbedding,
  cosineSimilarity,
  DEFAULT_GRAPH_CONFIG,
  deserializeEmbedding,
  diffIndexAffectingConfig,
  edgeTypePriorityPenalty,
  GRAPH_SCHEMA_VERSION,
  normalizeFeedbackSource,
  parseAdaptiveDocument,
  resolveExplicitReferenceEdges,
  resolveGraphConfig,
  roundWeight,
  scorePairwiseCrossDocInferred,
  serializeEmbedding,
  tokenizeForEmbedding,
  type AdaptiveEdgeRecord,
  type AdaptiveGraphConfig,
  type AdaptiveNodeRecord,
  type CarriedRuleRecord,
  type ContextRankedSection,
  type DiffSummary,
  type EdgeSignal,
  type ExplicitEdgeType,
  type FeedbackEventRecord,
  type FeedbackSource,
  type ParsedAdaptiveDocument,
  type RankedSection,
  type ReferenceCandidate,
  type SemanticGraph,
  type TraversalOptions,
  type WeightUpdateParams,
  type WriteCoordinator,
} from '../core/adaptiveGraphModel';
import { agentText } from '../core/audience';
import { agentView, estimateTokens } from '../core/agentView';
import { documentBlocks } from '../core/documentBlocks';
import type { DocumentRead } from '../core/graph';
import { normalizePath, resolvePath } from '../core/paths';
import { CONFIG_FILES } from '../config';

declare const __SMD_PKG_VERSION__: string | undefined;

function currentSmdVersion(): string {
  try {
    if (typeof __SMD_PKG_VERSION__ === 'string' && __SMD_PKG_VERSION__) return __SMD_PKG_VERSION__;
  } catch { /* unbundled tsx execution */ }
  try {
    const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch { /* fallback */ }
  return '10.0.0';
}

/** Read optional `"graph"` configuration block from `smd.config.json`, `.smdrc`, or `.smdrc.json` in `workspaceRoot`. */
export function loadWorkspaceGraphConfig(
  workspaceRoot: string,
  overrides: Partial<AdaptiveGraphConfig> = {},
): AdaptiveGraphConfig {
  const root = path.resolve(workspaceRoot);
  let fileOverrides: Partial<AdaptiveGraphConfig> = {};
  for (const name of CONFIG_FILES) {
    const full = path.join(root, name);
    if (!fs.existsSync(full)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as { graph?: Partial<AdaptiveGraphConfig> };
      if (parsed && typeof parsed === 'object' && parsed.graph && typeof parsed.graph === 'object') {
        fileOverrides = parsed.graph;
      }
      break;
    } catch { /* ignore unreadable/malformed config */ }
  }
  return resolveGraphConfig({ ...fileOverrides, ...overrides });
}

/**
 * Embedded SQLite WAL engine for the Adaptive Semantic Markdown Graph Layer (Phases 1–4 of adaptive-semantic-graph.smd).
 * Lives in `services/` (zero `vscode` imports; `node:sqlite` loaded lazily on demand so non-graph CLI commands never
 * load SQLite or emit experimental runtime warnings).
 */

export const GRAPH_DIR_NAME = '.semantic-md';
export const GRAPH_DB_NAME = 'graph.db';

type SqlValue = string | number | bigint | Uint8Array | null;

interface SqliteStatement {
  run(...params: SqlValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqlValue[]): Record<string, unknown> | undefined;
  all(...params: SqlValue[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (location: string) => SqliteDatabase;
}

let cachedSqlite: NodeSqliteModule | null | undefined;

export function isSqliteAvailable(): boolean {
  try {
    return Boolean(loadSqlite());
  } catch {
    return false;
  }
}

function loadSqlite(): NodeSqliteModule {
  if (cachedSqlite !== undefined) {
    if (!cachedSqlite) throw new Error('Built-in node:sqlite is unavailable in this Node.js runtime (requires Node 22.5+).');
    return cachedSqlite;
  }
  try {
    const req = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json'));
    cachedSqlite = req('node:sqlite') as NodeSqliteModule;
    return cachedSqlite;
  } catch {
    cachedSqlite = null;
    throw new Error('Built-in node:sqlite is unavailable in this Node.js runtime (requires Node 22.5+).');
  }
}

const SKIP_DIRS = new Set([
  '.git',
  '.semantic-md',
  '.smd',
  '.scannerwork',
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
]);

export interface DiscoverOptions {
  /** When true and no `.semantic-md` exists yet, fall back to nearest `.git` / `smd.config.json` or `startPath`. */
  initIfMissing?: boolean;
}

/**
 * Upward workspace discovery (FR-1.1, FR-1.2):
 * 1. Nearest ancestor containing `.semantic-md/graph.db` or `.semantic-md/`.
 * 2. When `initIfMissing` is true, nearest ancestor containing `.git`, `smd.config.json`, or `.smdrc`, else `startDir`.
 */
export function discoverGraphWorkspaceRoot(startPath: string, options: DiscoverOptions = {}): string | null {
  const resolved = path.resolve(startPath);
  const startDir = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
    ? path.dirname(resolved)
    : resolved;

  const chain: string[] = [];
  let cur = startDir;
  while (true) {
    chain.push(cur);
    const dbFile = path.join(cur, GRAPH_DIR_NAME, GRAPH_DB_NAME);
    const dbDir = path.join(cur, GRAPH_DIR_NAME);
    if (fs.existsSync(dbFile) || (fs.existsSync(dbDir) && fs.statSync(dbDir).isDirectory())) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  if (!options.initIfMissing) return null;

  for (const dir of chain) {
    if (
      fs.existsSync(path.join(dir, '.git')) ||
      fs.existsSync(path.join(dir, 'smd.config.json')) ||
      fs.existsSync(path.join(dir, '.smdrc'))
    ) {
      return dir;
    }
  }
  return startDir;
}

export function resolveGraphDbPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), GRAPH_DIR_NAME, GRAPH_DB_NAME);
}

/** Crawl workspace for `.smd` and `.md` files relative to `workspaceRoot` using normalized POSIX paths. */
export function crawlMarkdownFiles(workspaceRoot: string): string[] {
  const root = path.resolve(workspaceRoot);
  const found: string[] = [];

  const visit = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.github') {
        if (SKIP_DIRS.has(entry.name) || entry.name === '.claude' || entry.name === '.agents') continue;
      }
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile() && /\.(?:smd|md)$/i.test(entry.name)) {
        const rel = normalizePath(path.relative(root, full));
        found.push(rel);
      }
    }
  };

  visit(root);
  return found.sort((a, b) => a.localeCompare(b));
}

const PRAGMA_INIT_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

function schemaTablesSql(suffix = ''): string {
  const filesT = `files${suffix}`;
  const nodesT = `nodes${suffix}`;
  const edgesT = `edges${suffix}`;
  // Staging tables also declare `REFERENCES files` / `REFERENCES nodes` so after `ALTER TABLE *_new RENAME TO *`
  // live foreign-key cascades point at `files` and `nodes` cleanly.
  return `
CREATE TABLE IF NOT EXISTS ${filesT} (
    file_path       TEXT PRIMARY KEY,
    file_hash       TEXT NOT NULL,
    last_indexed_at INTEGER NOT NULL,
    anchors_json    TEXT NOT NULL DEFAULT '{}',
    refs_json       TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS ${nodesT} (
    node_id         TEXT PRIMARY KEY,
    file_path       TEXT NOT NULL,
    heading_level   INTEGER NOT NULL,
    heading_title   TEXT NOT NULL,
    section_slug    TEXT NOT NULL,
    content_hash    TEXT NOT NULL,
    content_preview TEXT,
    body_text       TEXT NOT NULL DEFAULT '',
    embedding_blob  BLOB,
    concepts_json   TEXT NOT NULL DEFAULT '[]',
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    FOREIGN KEY (file_path) REFERENCES files(file_path) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ${edgesT} (
    edge_id             TEXT PRIMARY KEY,
    source_id           TEXT NOT NULL,
    target_id           TEXT NOT NULL,
    edge_type           TEXT NOT NULL,
    base_weight         REAL NOT NULL DEFAULT 0.5,
    current_weight      REAL NOT NULL DEFAULT 0.5,
    reinforcement_count INTEGER NOT NULL DEFAULT 0,
    decay_count         INTEGER NOT NULL DEFAULT 0,
    ignore_streak       INTEGER NOT NULL DEFAULT 0,
    last_traversed_at   INTEGER,
    updated_at          INTEGER NOT NULL,
    FOREIGN KEY (source_id) REFERENCES nodes(node_id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES nodes(node_id) ON DELETE CASCADE,
    UNIQUE(source_id, target_id, edge_type)
);
`;
}

const LIVE_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_nodes_file_path ON nodes(file_path);
CREATE INDEX IF NOT EXISTS idx_edges_source_weight ON edges(source_id, current_weight DESC);
CREATE INDEX IF NOT EXISTS idx_edges_target_weight ON edges(target_id, current_weight DESC);
CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(edge_type);
`;

const AUDIT_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS feedback_events (
    event_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      TEXT NOT NULL,
    edge_id         TEXT NOT NULL,
    source_id       TEXT NOT NULL,
    target_id       TEXT NOT NULL,
    signal          REAL NOT NULL,
    previous_weight REAL NOT NULL,
    new_weight      REAL NOT NULL,
    source          TEXT NOT NULL DEFAULT 'unknown',
    revoked         INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_events_edge ON feedback_events(edge_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_events_session ON feedback_events(session_id, revoked);

CREATE TABLE IF NOT EXISTS graph_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS retrieval_evaluations (
    eval_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   TEXT NOT NULL,
    query_text   TEXT NOT NULL,
    hops         INTEGER NOT NULL,
    top_k        INTEGER NOT NULL,
    latency_ms   REAL NOT NULL,
    results_json TEXT NOT NULL,
    reconciled   INTEGER NOT NULL DEFAULT 0,
    revoked      INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL
);
`;

export interface ReindexOptions {
  force?: boolean;
  resetWeights?: boolean;
  similarityThreshold?: number;
  now?: number;
}

export interface ReindexSummary {
  workspaceRoot: string;
  dbPath: string;
  mode: 'bootstrap' | 'incremental' | 'atomic-force';
  filesIndexed: number;
  filesSkipped: number;
  filesRemoved: number;
  totalNodes: number;
  totalEdges: number;
  preservedWeights: number;
  durationMs: number;
  warnings?: string[];
}

export interface FileInspectionResult {
  filePath: string;
  tracked: boolean;
  sections: Array<{
    nodeId: string;
    headingLevel: number;
    headingTitle: string;
    sectionSlug: string;
    startLine: number;
    endLine: number;
    contentHash: string;
  }>;
  intraEdges: Array<{
    edgeId: string;
    sourceId: string;
    targetId: string;
    edgeType: string;
    currentWeight: number;
  }>;
  crossDocumentEdges: Array<{
    edgeId: string;
    direction: 'outgoing' | 'incoming';
    sourceId: string;
    targetId: string;
    peerFilePath: string;
    peerHeadingTitle: string;
    edgeType: string;
    baseWeight: number;
    currentWeight: number;
    reinforcementCount: number;
    decayCount: number;
  }>;
}

export interface RankingBenchmarkMetrics {
  k: number;
  recallAtK: number;
  ndcgAtK: number;
}

/** Standard IR Recall@K and binary-relevance NDCG@K evaluation helper (Phase 4 #T4-3). */
export function evaluateRankingMetrics(
  rankedNodeIds: readonly string[],
  relevantNodeIds: ReadonlySet<string> | readonly string[],
  k = 10,
): RankingBenchmarkMetrics {
  const rel = relevantNodeIds instanceof Set ? relevantNodeIds : new Set(relevantNodeIds);
  if (!rel.size || k <= 0) return { k, recallAtK: 0, ndcgAtK: 0 };
  const top = rankedNodeIds.slice(0, k);
  let hits = 0;
  let dcg = 0;
  top.forEach((id, idx) => {
    if (rel.has(id)) {
      hits++;
      dcg += 1 / Math.log2(idx + 2);
    }
  });
  const idealHits = Math.min(k, rel.size);
  let idcg = 0;
  for (let i = 0; i < idealHits; i++) idcg += 1 / Math.log2(i + 2);
  return {
    k,
    recallAtK: roundWeight(hits / rel.size),
    ndcgAtK: idcg > 0 ? roundWeight(dcg / idcg) : 0,
  };
}

interface StoredEdgeWeightState {
  currentWeight: number;
  reinforcementCount: number;
  decayCount: number;
  ignoreStreak: number;
  lastTraversedAt: number | null;
}

/**
 * Main embedded SQLite WAL store implementing both `WriteCoordinator` and `SemanticGraph` SDK interfaces.
 * Multiple instances across processes can safely share the same `.semantic-md/graph.db` file concurrently via WAL.
 */
export class AdaptiveGraphEngine implements WriteCoordinator, SemanticGraph {
  readonly workspaceRoot: string;
  readonly dbPath: string;
  readonly config: AdaptiveGraphConfig;
  private readonly similarityThreshold: number;
  private readonly weightParams: WeightUpdateParams;
  private readonly ignoreDecayStreakThreshold: number;
  private db: SqliteDatabase | null = null;

  constructor(
    workspaceRoot: string,
    options: {
      dbPath?: string;
      similarityThreshold?: number;
      weightParams?: WeightUpdateParams;
      ignoreDecayStreakThreshold?: number;
      config?: Partial<AdaptiveGraphConfig>;
    } = {},
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.dbPath = options.dbPath ? path.resolve(options.dbPath) : resolveGraphDbPath(this.workspaceRoot);
    const explicitOverrides: Partial<AdaptiveGraphConfig> = {
      ...(options.config ?? {}),
      ...(options.similarityThreshold !== undefined ? { semanticThreshold: options.similarityThreshold } : {}),
      ...(options.weightParams?.alpha !== undefined ? { alpha: options.weightParams.alpha } : {}),
      ...(options.weightParams?.beta !== undefined ? { beta: options.weightParams.beta } : {}),
      ...(options.weightParams?.wMin !== undefined ? { weightMin: options.weightParams.wMin } : {}),
      ...(options.weightParams?.wMax !== undefined ? { weightMax: options.weightParams.wMax } : {}),
      ...(options.ignoreDecayStreakThreshold !== undefined ? { ignoreStreakThreshold: options.ignoreDecayStreakThreshold } : {}),
    };
    this.config = loadWorkspaceGraphConfig(this.workspaceRoot, explicitOverrides);
    this.similarityThreshold = this.config.semanticThreshold;
    this.weightParams = {
      alpha: this.config.alpha,
      beta: this.config.beta,
      wMin: this.config.weightMin,
      wMax: this.config.weightMax,
    };
    this.ignoreDecayStreakThreshold = this.config.ignoreStreakThreshold;
  }

  /** Ensure `.semantic-md/graph.db` directory exists, open WAL connection, and initialize schema. */
  open(): SqliteDatabase {
    if (this.db) return this.db;
    const { DatabaseSync } = loadSqlite();
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const gitignore = path.join(path.dirname(this.dbPath), '.gitignore');
    if (!fs.existsSync(gitignore)) {
      try {
        fs.writeFileSync(gitignore, '*\n');
      } catch { /* read-only fs fallback */ }
    }
    const conn = new DatabaseSync(this.dbPath);
    conn.exec(PRAGMA_INIT_SQL);
    conn.exec(schemaTablesSql(''));
    conn.exec(LIVE_INDEXES_SQL);
    conn.exec(AUDIT_TABLES_SQL);
    const nodeCols = new Set(conn.prepare('PRAGMA table_info(nodes)').all().map((r) => String(r.name)));
    if (!nodeCols.has('body_text')) {
      conn.exec("ALTER TABLE nodes ADD COLUMN body_text TEXT NOT NULL DEFAULT '';");
    }
    const fbCols = new Set(conn.prepare('PRAGMA table_info(feedback_events)').all().map((r) => String(r.name)));
    if (!fbCols.has('source')) {
      conn.exec("ALTER TABLE feedback_events ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown';");
    }
    if (!fbCols.has('revoked')) {
      conn.exec('ALTER TABLE feedback_events ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0;');
    }
    conn.exec('CREATE INDEX IF NOT EXISTS idx_feedback_events_session ON feedback_events(session_id, revoked);');
    const evalCols = new Set(conn.prepare('PRAGMA table_info(retrieval_evaluations)').all().map((r) => String(r.name)));
    if (!evalCols.has('reconciled')) {
      conn.exec('ALTER TABLE retrieval_evaluations ADD COLUMN reconciled INTEGER NOT NULL DEFAULT 0;');
    }
    if (!evalCols.has('revoked')) {
      conn.exec('ALTER TABLE retrieval_evaluations ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0;');
    }
    this.db = conn;
    return conn;
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  /** Normalize an absolute or relative path into a workspace-relative POSIX path. */
  normalizeWorkspaceFile(filePath: string): string {
    const abs = path.isAbsolute(filePath) ? filePath : path.resolve(this.workspaceRoot, filePath);
    return normalizePath(path.relative(this.workspaceRoot, abs));
  }

  /** Verify active SQLite journal_mode (returns `'wal'` on disk DBs). */
  journalMode(): string {
    const conn = this.open();
    const row = conn.prepare('PRAGMA journal_mode').get();
    return String(row?.journal_mode ?? '').toLowerCase();
  }

  /** Counts of tracked files, section nodes, weighted edges, and feedback audit events. */
  counts(): { files: number; nodes: number; edges: number; feedbackEvents: number } {
    const conn = this.open();
    const num = (sql: string) => Number(conn.prepare(sql).get()?.c ?? 0);
    return {
      files: num('SELECT COUNT(*) AS c FROM files'),
      nodes: num('SELECT COUNT(*) AS c FROM nodes'),
      edges: num('SELECT COUNT(*) AS c FROM edges'),
      feedbackEvents: num('SELECT COUNT(*) AS c FROM feedback_events'),
    };
  }

  /** Read stored schema version, smd version, config parameters, and counts from `graph.db` (R10). */
  getGraphInfo(): {
    workspaceRoot: string;
    dbPath: string;
    schemaVersion: number;
    smdVersion: string;
    config: AdaptiveGraphConfig;
    counts: { files: number; nodes: number; edges: number; feedbackEvents: number };
  } {
    const conn = this.open();
    const metaRows = conn.prepare('SELECT key, value FROM graph_meta').all();
    const meta = new Map<string, string>(metaRows.map((r) => [String(r.key), String(r.value)]));
    let storedConfig: Partial<AdaptiveGraphConfig> = {};
    if (meta.has('config_json')) {
      try {
        storedConfig = JSON.parse(meta.get('config_json')!) as Partial<AdaptiveGraphConfig>;
      } catch { /* fallback to resolved config */ }
    }
    return {
      workspaceRoot: this.workspaceRoot,
      dbPath: this.dbPath,
      schemaVersion: Number(meta.get('schema_version') ?? GRAPH_SCHEMA_VERSION),
      smdVersion: meta.get('smd_version') ?? currentSmdVersion(),
      config: resolveGraphConfig({ ...DEFAULT_GRAPH_CONFIG, ...storedConfig }),
      counts: this.counts(),
    };
  }

  private writeGraphMeta(conn: SqliteDatabase): void {
    const upsert = conn.prepare(
      'INSERT INTO graph_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    upsert.run('schema_version', String(GRAPH_SCHEMA_VERSION));
    upsert.run('smd_version', currentSmdVersion());
    upsert.run('config_json', JSON.stringify(this.config));
  }

  /**
   * R10 (AC24): Refuse to mix an existing `graph.db` with different index-affecting settings without `--force`.
   */
  assertConfigCompatible(): void {
    const conn = this.open();
    const row = conn.prepare("SELECT value FROM graph_meta WHERE key = 'config_json'").get();
    if (!row?.value) return;
    let stored: Partial<AdaptiveGraphConfig>;
    try {
      stored = JSON.parse(String(row.value)) as Partial<AdaptiveGraphConfig>;
    } catch {
      return;
    }
    const diffs = diffIndexAffectingConfig(stored, this.config);
    if (diffs.length > 0) {
      const desc = diffs.map((d) => `${d.key} (db=${String(d.stored)}, config=${String(d.current)})`).join(', ');
      throw new Error(
        `Graph configuration mismatch for ${desc}. Run "smd graph index --force" to rebuild ${this.dbPath} with the new settings.`,
      );
    }
  }

  /**
   * Bootstrap, incremental sync, or zero-downtime shadow-table atomic full rebuild (`smd index [--force] [--reset-weights]`).
   */
  reindexWorkspace(options: ReindexOptions = {}): ReindexSummary {
    const started = performance.now();
    const now = options.now ?? Date.now();
    const threshold = options.similarityThreshold ?? this.similarityThreshold;
    const conn = this.open();
    const existingFilesCount = Number(conn.prepare('SELECT COUNT(*) AS c FROM files').get()?.c ?? 0);
    const isBootstrap = existingFilesCount === 0;
    const useAtomicShadow = Boolean(options.force || isBootstrap);

    if (!useAtomicShadow) {
      this.assertConfigCompatible();
    }

    const diskRelFiles = crawlMarkdownFiles(this.workspaceRoot);

    if (!useAtomicShadow) {
      // Incremental sync: skip unchanged file hashes, route modified/added through WriteCoordinator, delete missing
      const trackedRows = conn.prepare('SELECT file_path, file_hash FROM files').all();
      const trackedMap = new Map<string, string>(
        trackedRows.map((r) => [String(r.file_path), String(r.file_hash)]),
      );
      const seenOnDisk = new Set<string>();
      let indexed = 0;
      let skipped = 0;
      let preservedWeights = 0;
      const warnings: string[] = [];

      for (const rel of diskRelFiles) {
        seenOnDisk.add(rel);
        const full = path.join(this.workspaceRoot, rel);
        let content: string;
        try {
          content = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const quickHash = computeAdaptiveFileHash(content);
        if (trackedMap.get(rel) === quickHash) {
          skipped++;
          continue;
        }
        const parsed = parseAdaptiveDocument(rel, content, now, {
          embeddingDim: this.config.embeddingDim,
          structuralBaseWeight: this.config.structuralBaseWeight,
        });
        if (parsed.warnings.length) warnings.push(...parsed.warnings);
        const diff = this.applyParsedFileWrite(parsed, now, threshold);
        preservedWeights += diff.preservedWeightedEdges;
        indexed++;
      }

      let removed = 0;
      for (const oldPath of trackedMap.keys()) {
        if (!seenOnDisk.has(oldPath)) {
          this.deleteTrackedFileSync(oldPath);
          removed++;
        }
      }

      if (options.resetWeights) {
        conn.exec('UPDATE edges SET current_weight = base_weight, reinforcement_count = 0, decay_count = 0, ignore_streak = 0');
      }

      const totals = this.counts();
      return {
        workspaceRoot: this.workspaceRoot,
        dbPath: this.dbPath,
        mode: 'incremental',
        filesIndexed: indexed,
        filesSkipped: skipped,
        filesRemoved: removed,
        totalNodes: totals.nodes,
        totalEdges: totals.edges,
        preservedWeights,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
        ...(warnings.length ? { warnings } : {}),
      };
    }

    // ---------- Shadow-table atomic full rebuild (§7.3, FR-3.1, FR-3.2, FR-3.3, D2) ----------
    // Step 1: Parse ASTs and compute embeddings & edges in memory outside any locking transaction (RK1 mitigation)
    const parsedDocs: ParsedAdaptiveDocument[] = [];
    const warnings: string[] = [];
    for (const rel of diskRelFiles) {
      try {
        const content = fs.readFileSync(path.join(this.workspaceRoot, rel), 'utf8');
        const doc = parseAdaptiveDocument(rel, content, now, {
          embeddingDim: this.config.embeddingDim,
          structuralBaseWeight: this.config.structuralBaseWeight,
        });
        if (doc.warnings.length) warnings.push(...doc.warnings);
        parsedDocs.push(doc);
      } catch { /* skip unreadable */ }
    }

    const allNodes: AdaptiveNodeRecord[] = parsedDocs.flatMap((d) => d.nodes);
    const localEdges: AdaptiveEdgeRecord[] = parsedDocs.flatMap((d) => d.localEdges);
    const refEdges = resolveExplicitReferenceEdges(parsedDocs, now, this.config.structuralBaseWeight);

    // R8: Compute deterministic per-node Top-M bounded cross-document SHARES_CONCEPT and SEMANTIC edges
    const boundedCrossEdges = buildBoundedCrossDocumentEdges(allNodes, this.config.maxInferredEdgesPerNode, {
      similarityThreshold: threshold,
      conceptMinShared: this.config.conceptMinShared,
      inferredMaxWeight: Math.min(this.config.conceptMaxWeight, roundWeight(this.config.structuralBaseWeight - 0.01)),
      updatedAt: now,
    });

    // Deduplicate all edges by `(sourceId, targetId, edgeType)` keeping highest baseWeight on collision
    const edgeMap = new Map<string, AdaptiveEdgeRecord>();
    for (const e of [...localEdges, ...refEdges, ...boundedCrossEdges]) {
      const key = `${e.sourceId}\0${e.targetId}\0${e.edgeType}`;
      const prev = edgeMap.get(key);
      if (!prev || e.baseWeight > prev.baseWeight) edgeMap.set(key, e);
    }

    // Step 2 (R3): Consistent edit-aware historical weight & learned-state preservation (matches incremental sync)
    let preservedWeights = 0;
    if (!options.resetWeights && !isBootstrap) {
      const oldNodeRows = conn.prepare('SELECT node_id, content_hash, embedding_blob FROM nodes').all();
      const oldNodeMeta = new Map<string, { hash: string; embedding: Float32Array }>(
        oldNodeRows.map((r) => [
          String(r.node_id),
          { hash: String(r.content_hash), embedding: deserializeEmbedding(r.embedding_blob as Uint8Array | null) },
        ]),
      );
      const newNodeMeta = new Map<string, { hash: string; embedding: Float32Array }>(
        allNodes.map((n) => [n.nodeId, { hash: n.contentHash, embedding: n.embedding }]),
      );
      const oldEdgeRows = conn.prepare(
        'SELECT source_id, target_id, edge_type, base_weight, current_weight, reinforcement_count, decay_count, ignore_streak, last_traversed_at FROM edges',
      ).all();

      for (const row of oldEdgeRows) {
        const src = String(row.source_id);
        const dst = String(row.target_id);
        const type = String(row.edge_type);
        const targetEdge = edgeMap.get(`${src}\0${dst}\0${type}`);
        if (!targetEdge) continue;
        const oldSrc = oldNodeMeta.get(src);
        const newSrc = newNodeMeta.get(src);
        const oldDst = oldNodeMeta.get(dst);
        const newDst = newNodeMeta.get(dst);
        if (!oldSrc || !newSrc || !oldDst || !newDst) continue;

        const srcRet = oldSrc.hash === newSrc.hash ? 1.0 : Math.max(0, cosineSimilarity(oldSrc.embedding, newSrc.embedding));
        const dstRet = oldDst.hash === newDst.hash ? 1.0 : Math.max(0, cosineSimilarity(oldDst.embedding, newDst.embedding));
        const retention = Math.min(srcRet, dstRet);

        const oldBase = Number(row.base_weight);
        const oldCw = Number(row.current_weight);
        const rc = Number(row.reinforcement_count ?? 0);
        const dc = Number(row.decay_count ?? 0);
        const streak = Number(row.ignore_streak ?? 0);
        const hadFeedback = rc > 0 || dc > 0 || Math.abs(oldCw - oldBase) > 1e-6;
        const nextCw = hadFeedback
          ? computeEditAwarePreservedWeight(oldBase, oldCw, targetEdge.baseWeight, retention, this.weightParams)
          : targetEdge.baseWeight;

        targetEdge.currentWeight = nextCw;
        targetEdge.reinforcementCount = rc;
        targetEdge.decayCount = dc;
        targetEdge.ignoreStreak = streak;
        if (hadFeedback && Math.abs(nextCw - targetEdge.baseWeight) > 1e-6) preservedWeights++;
        targetEdge.lastTraversedAt = row.last_traversed_at != null ? Number(row.last_traversed_at) : null;
      }
    }

    // Step 3: Populate shadow tables (`files_new`, `nodes_new`, `edges_new`) and execute IMMEDIATE atomic swap
    conn.exec('PRAGMA foreign_keys = OFF;');
    try {
      conn.exec('DROP TABLE IF EXISTS edges_new; DROP TABLE IF EXISTS nodes_new; DROP TABLE IF EXISTS files_new;');
      conn.exec(schemaTablesSql('_new'));

      conn.exec('BEGIN TRANSACTION;');
      try {
        const insFile = conn.prepare(
          'INSERT INTO files_new (file_path, file_hash, last_indexed_at, anchors_json, refs_json) VALUES (?, ?, ?, ?, ?)',
        );
        for (const doc of parsedDocs) {
          insFile.run(
            doc.filePath,
            doc.fileHash,
            now,
            JSON.stringify(Object.fromEntries(doc.anchorToNodeId)),
            JSON.stringify(doc.references),
          );
        }

        const insNode = conn.prepare(
          `INSERT INTO nodes_new (
            node_id, file_path, heading_level, heading_title, section_slug,
            content_hash, content_preview, body_text, embedding_blob, concepts_json,
            start_line, end_line, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const n of allNodes) {
          insNode.run(
            n.nodeId,
            n.filePath,
            n.headingLevel,
            n.headingTitle,
            n.sectionSlug,
            n.contentHash,
            n.contentPreview,
            n.bodyText ?? '',
            serializeEmbedding(n.embedding),
            JSON.stringify(n.concepts),
            n.startLine,
            n.endLine,
            n.updatedAt,
          );
        }

        const insEdge = conn.prepare(
          `INSERT INTO edges_new (
            edge_id, source_id, target_id, edge_type, base_weight, current_weight,
            reinforcement_count, decay_count, ignore_streak, last_traversed_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const e of edgeMap.values()) {
          insEdge.run(
            e.edgeId,
            e.sourceId,
            e.targetId,
            e.edgeType,
            e.baseWeight,
            e.currentWeight,
            e.reinforcementCount,
            e.decayCount,
            e.ignoreStreak ?? 0,
            e.lastTraversedAt,
            e.updatedAt,
          );
        }
        conn.exec('COMMIT;');
      } catch (err) {
        conn.exec('ROLLBACK;');
        throw err;
      }

      // Atomic swap inside BEGIN IMMEDIATE TRANSACTION so concurrent readers never query partial state
      conn.exec(`
        BEGIN IMMEDIATE TRANSACTION;
        DROP TABLE IF EXISTS edges;
        DROP TABLE IF EXISTS nodes;
        DROP TABLE IF EXISTS files;
        ALTER TABLE files_new RENAME TO files;
        ALTER TABLE nodes_new RENAME TO nodes;
        ALTER TABLE edges_new RENAME TO edges;
        ${LIVE_INDEXES_SQL}
        COMMIT;
      `);
      this.writeGraphMeta(conn);
    } finally {
      conn.exec('PRAGMA foreign_keys = ON;');
    }

    return {
      workspaceRoot: this.workspaceRoot,
      dbPath: this.dbPath,
      mode: isBootstrap ? 'bootstrap' : 'atomic-force',
      filesIndexed: parsedDocs.length,
      filesSkipped: 0,
      filesRemoved: 0,
      totalNodes: allNodes.length,
      totalEdges: edgeMap.size,
      preservedWeights,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /**
   * WriteCoordinator hook (`FR-2.1`, `FR-2.2`, `FR-2.3`, `NFR-4`, `RK3`):
   * Parses the modified Markdown AST outside the write lock, then executes a single ACID transaction that:
   * - Reconciles unchanged `content_hash` sections across heading renames within the file (`RK3`)
   * - Preserves accumulated feedback weights (`current_weight`, `reinforcement_count`, `decay_count`) on surviving edges (`FR-2.3`)
   * - Prunes invalidated nodes and edges while producing byte-identical structural topology to a fresh full index (`NFR-4`)
   */
  async onFileWrite(filePath: string, newContent: string): Promise<DiffSummary> {
    return this.onFileWriteSync(filePath, newContent);
  }

  onFileWriteSync(filePath: string, newContent: string, now = Date.now()): DiffSummary {
    const relPath = this.normalizeWorkspaceFile(filePath);
    const parsed = parseAdaptiveDocument(relPath, newContent, now, {
      embeddingDim: this.config.embeddingDim,
      structuralBaseWeight: this.config.structuralBaseWeight,
    });
    return this.applyParsedFileWrite(parsed, now, this.similarityThreshold);
  }

  private applyParsedFileWrite(parsed: ParsedAdaptiveDocument, now: number, threshold: number): DiffSummary {
    const conn = this.open();
    const relPath = parsed.filePath;

    // R9: Non-interference fast-path — if agent-visible file_hash is unchanged, skip all DB writes.
    const existingFileRow = conn.prepare('SELECT file_hash FROM files WHERE file_path = ?').get(relPath);
    if (existingFileRow && String(existingFileRow.file_hash) === parsed.fileHash) {
      return {
        filePath: relPath,
        upsertedNodes: 0,
        deletedNodes: 0,
        upsertedEdges: 0,
        prunedEdges: 0,
        preservedWeightedEdges: 0,
        ...(parsed.warnings.length ? { warnings: parsed.warnings } : {}),
      };
    }

    // Load other files' nodes & anchors/references so cross-document edges stay 100% identical to full crawl (NFR-4)
    const otherNodeRows = conn.prepare(
      'SELECT node_id, file_path, heading_level, embedding_blob, concepts_json FROM nodes WHERE file_path != ?',
    ).all(relPath);
    const otherNodes = otherNodeRows.map((r) => {
      const concepts = JSON.parse(String(r.concepts_json || '[]')) as string[];
      return {
        nodeId: String(r.node_id),
        filePath: String(r.file_path),
        headingLevel: Number(r.heading_level),
        embedding: deserializeEmbedding(r.embedding_blob as Uint8Array | null),
        concepts,
        conceptSet: new Set(concepts),
      };
    });
    const otherNodeById = new Map(otherNodes.map((n) => [n.nodeId, n]));

    const otherFileRows = conn.prepare(
      'SELECT file_path, anchors_json, refs_json FROM files WHERE file_path != ?',
    ).all(relPath);
    const anchorsByFile = new Map<string, Map<string, string>>();
    anchorsByFile.set(relPath, parsed.anchorToNodeId);
    const incomingRefCandidates: ReferenceCandidate[] = [];

    for (const r of otherFileRows) {
      const fp = String(r.file_path);
      const anchObj = JSON.parse(String(r.anchors_json || '{}')) as Record<string, string>;
      anchorsByFile.set(fp, new Map(Object.entries(anchObj)));
      const refs = JSON.parse(String(r.refs_json || '[]')) as ReferenceCandidate[];
      for (const cand of refs) {
        if (cand.targetFile === relPath) incomingRefCandidates.push(cand);
      }
    }

    // Compute every edge touching `relPath` (local + outgoing/incoming REFERENCES + cross-doc SHARES_CONCEPT & SEMANTIC)
    const desiredEdges = new Map<string, AdaptiveEdgeRecord>();
    const putEdge = (e: AdaptiveEdgeRecord) => {
      const k = `${e.sourceId}\0${e.targetId}\0${e.edgeType}`;
      const prev = desiredEdges.get(k);
      if (!prev || e.baseWeight > prev.baseWeight) desiredEdges.set(k, e);
    };

    for (const e of parsed.localEdges) putEdge(e);

    // Outgoing & intra-file typed explicit edges from `parsed`
    for (const ref of parsed.references) {
      const targetAnchors = anchorsByFile.get(ref.targetFile);
      if (!targetAnchors) continue;
      const targetNodeId = targetAnchors.get(ref.targetFragment)
        ?? (ref.targetFragment ? undefined : ref.targetFile);
      if (!targetNodeId || targetNodeId === ref.sourceNodeId) continue;
      const edgeType: ExplicitEdgeType = ref.edgeType ?? 'REFERENCES';
      putEdge({
        edgeId: computeEdgeId(ref.sourceNodeId, targetNodeId, edgeType),
        sourceId: ref.sourceNodeId,
        targetId: targetNodeId,
        edgeType,
        baseWeight: this.config.structuralBaseWeight,
        currentWeight: this.config.structuralBaseWeight,
        reinforcementCount: 0,
        decayCount: 0,
        lastTraversedAt: null,
        updatedAt: now,
      });
    }

    // Incoming typed explicit edges from other files pointing into `relPath`
    for (const ref of incomingRefCandidates) {
      const targetNodeId = parsed.anchorToNodeId.get(ref.targetFragment)
        ?? (ref.targetFragment ? undefined : relPath);
      if (!targetNodeId || targetNodeId === ref.sourceNodeId) continue;
      // Ensure source node still exists in otherNodes
      if (!otherNodeById.has(ref.sourceNodeId)) continue;
      const edgeType: ExplicitEdgeType = ref.edgeType ?? 'REFERENCES';
      putEdge({
        edgeId: computeEdgeId(ref.sourceNodeId, targetNodeId, edgeType),
        sourceId: ref.sourceNodeId,
        targetId: targetNodeId,
        edgeType,
        baseWeight: this.config.structuralBaseWeight,
        currentWeight: this.config.structuralBaseWeight,
        reinforcementCount: 0,
        decayCount: 0,
        lastTraversedAt: null,
        updatedAt: now,
      });
    }

    // Cross-document SHARES_CONCEPT and SEMANTIC edges between `parsed.nodes` and `otherNodes` (R8 Top-M bounded)
    const inferredMaxWeight = Math.min(this.config.conceptMaxWeight, roundWeight(this.config.structuralBaseWeight - 0.01));
    const maxPerNode = this.config.maxInferredEdgesPerNode;
    const pairwiseOpts = {
      similarityThreshold: threshold,
      conceptMinShared: this.config.conceptMinShared,
      inferredMaxWeight,
      updatedAt: now,
    };

    const parsedNodesWithSet = parsed.nodes.map((n) => ({ ...n, conceptSet: new Set(n.concepts) }));
    const oldNodeRows = conn.prepare('SELECT node_id, content_hash, embedding_blob FROM nodes WHERE file_path = ?').all(relPath);
    const oldNodeHashes = new Map<string, string>(
      oldNodeRows.map((r) => [String(r.node_id), String(r.content_hash)]),
    );
    const oldNodeEmbeddings = new Map<string, Float32Array>(
      oldNodeRows.map((r) => [String(r.node_id), deserializeEmbedding(r.embedding_blob as Uint8Array | null)]),
    );
    const newNodeById = new Map<string, AdaptiveNodeRecord>(parsed.nodes.map((n) => [n.nodeId, n]));
    const newNodeIds = new Set<string>(parsed.nodes.map((n) => n.nodeId));

    // RK3: Map unique unchanged `content_hash` from removed node_id -> renamed new node_id within this file
    const removedByHash = new Map<string, string>();
    const hashFreqOld = new Map<string, number>();
    for (const [oldId, h] of oldNodeHashes) {
      if (!newNodeIds.has(oldId)) {
        hashFreqOld.set(h, (hashFreqOld.get(h) ?? 0) + 1);
        removedByHash.set(h, oldId);
      }
    }
    const renamedOldToNew = new Map<string, string>();
    for (const n of parsed.nodes) {
      if (!oldNodeHashes.has(n.nodeId) && hashFreqOld.get(n.contentHash) === 1) {
        const oldId = removedByHash.get(n.contentHash)!;
        renamedOldToNew.set(oldId, n.nodeId);
      }
    }

    // Partition sections of `relPath` into unchanged (`oldHash === newHash`) vs changed/added/removed.
    // Unchanged sections keep their existing outgoing & incoming inferred edges untouched unless a peer loses a slot.
    const unchangedMyNodeIds = new Set<string>();
    const changedMyNodes: Array<typeof parsedNodesWithSet[number]> = [];
    for (const n of parsedNodesWithSet) {
      if (oldNodeHashes.get(n.nodeId) === n.contentHash) {
        unchangedMyNodeIds.add(n.nodeId);
      } else {
        changedMyNodes.push(n);
      }
    }
    const removedOrModifiedOldIds: string[] = [];
    for (const oldId of oldNodeHashes.keys()) {
      if (!unchangedMyNodeIds.has(oldId)) removedOrModifiedOldIds.push(oldId);
    }

    interface OldPeerInferredRow {
      edgeId: string;
      targetId: string;
      edgeType: 'SHARES_CONCEPT' | 'SEMANTIC';
      baseWeight: number;
      currentWeight: number;
      reinforcementCount: number;
      decayCount: number;
      ignoreStreak: number;
      lastTraversedAt: number | null;
    }
    interface PeerUpsertPlan {
      edgeId: string;
      sourceId: string;
      targetId: string;
      edgeType: 'SHARES_CONCEPT' | 'SEMANTIC';
      baseWeight: number;
      oldRow?: OldPeerInferredRow;
    }
    const peerEdgeIdsToDelete: string[] = [];
    const peerEdgesToUpsert: PeerUpsertPlan[] = [];

    if (maxPerNode > 0) {
      // Hold one read snapshot across all SQLite SELECTs so Windows WAL mode acquires the SHM read lock once, not per peer.
      conn.exec('BEGIN TRANSACTION;');
      try {
        interface RawCand { targetId: string; edgeType: 'SHARES_CONCEPT' | 'SEMANTIC'; baseWeight: number }
        const outgoingByMyNode = new Map<string, RawCand[]>();
        const newIncomingByPeer = new Map<string, RawCand[]>();

        // 1. Score ONLY changed/added sections of `relPath` against `otherNodes` (unchanged sections' outgoing edges stay in DB).
        for (const myNode of changedMyNodes) {
          const myOut: RawCand[] = [];
          for (const peer of otherNodes) {
            const scores = scorePairwiseCrossDocInferred(myNode, peer, pairwiseOpts);
            for (let sIdx = 0; sIdx < scores.length; sIdx++) {
              const sc = scores[sIdx]!;
              myOut.push({ targetId: peer.nodeId, edgeType: sc.edgeType, baseWeight: sc.baseWeight });
              let pArr = newIncomingByPeer.get(peer.nodeId);
              if (!pArr) {
                pArr = [];
                newIncomingByPeer.set(peer.nodeId, pArr);
              }
              pArr.push({ targetId: myNode.nodeId, edgeType: sc.edgeType, baseWeight: sc.baseWeight });
            }
          }
          if (myOut.length) outgoingByMyNode.set(myNode.nodeId, myOut);
        }

        for (const [myNodeId, cands] of outgoingByMyNode) {
          cands.sort(compareInferredEdgePriority);
          const limit = Math.min(maxPerNode, cands.length);
          for (let i = 0; i < limit; i++) {
            const c = cands[i]!;
            putEdge({
              edgeId: computeEdgeId(myNodeId, c.targetId, c.edgeType),
              sourceId: myNodeId,
              targetId: c.targetId,
              edgeType: c.edgeType,
              baseWeight: c.baseWeight,
              currentWeight: c.baseWeight,
              reinforcementCount: 0,
              decayCount: 0,
              lastTraversedAt: null,
              updatedAt: now,
            });
          }
        }

        // 2. Identify peers outside `relPath` whose Top-M outgoing inferred set may have changed:
        //    peers with a new/updated edge to `changedMyNodes`, plus peers that had an edge to `removedOrModifiedOldIds`.
        const peersTouchingModified = new Set<string>();
        const selIncomingInferredByTarget = conn.prepare(
          `SELECT source_id FROM edges WHERE target_id = ? AND +edge_type IN ('SHARES_CONCEPT', 'SEMANTIC')`,
        );
        for (const oldId of removedOrModifiedOldIds) {
          for (const r of selIncomingInferredByTarget.all(oldId)) {
            peersTouchingModified.add(String(r.source_id));
          }
        }
        const affectedPeerIds = new Set<string>([...newIncomingByPeer.keys(), ...peersTouchingModified]);

        const selPeerInferred = conn.prepare(
          `SELECT edge_id, target_id, edge_type, base_weight, current_weight,
                  reinforcement_count, decay_count, ignore_streak, last_traversed_at
           FROM edges
           WHERE source_id = ? AND +edge_type IN ('SHARES_CONCEPT', 'SEMANTIC')`,
        );
        let allCurrentNodes: Array<typeof otherNodes[number]> | undefined;

        for (const peerId of affectedPeerIds) {
          const peerNode = otherNodeById.get(peerId);
          if (!peerNode) continue;

          const oldRows = selPeerInferred.all(peerId);
          const oldPeerCands: OldPeerInferredRow[] = [];
          const oldByTargetType = new Map<string, OldPeerInferredRow>();
          const keptValidCands: Array<RawCand & { edgeId?: string }> = [];
          for (const r of oldRows) {
            const item: OldPeerInferredRow = {
              edgeId: String(r.edge_id),
              targetId: String(r.target_id),
              edgeType: String(r.edge_type) as 'SHARES_CONCEPT' | 'SEMANTIC',
              baseWeight: Number(r.base_weight),
              currentWeight: Number(r.current_weight),
              reinforcementCount: Number(r.reinforcement_count ?? 0),
              decayCount: Number(r.decay_count ?? 0),
              ignoreStreak: Number(r.ignore_streak ?? 0),
              lastTraversedAt: r.last_traversed_at != null ? Number(r.last_traversed_at) : null,
            };
            oldPeerCands.push(item);
            oldByTargetType.set(`${item.targetId}\0${item.edgeType}`, item);
            // Edges to other files AND edges to unchanged sections of `relPath` remain valid at the same baseWeight!
            if (otherNodeById.has(item.targetId) || unchangedMyNodeIds.has(item.targetId)) {
              keptValidCands.push(item);
            }
          }

          const newToFile = newIncomingByPeer.get(peerId) ?? [];

          // O(M) fast-reject when peer lost NO existing edges (`keptValidCands.length === oldPeerCands.length`)
          // and already holds `maxPerNode` edges whose worst edge outranks every new candidate in `newToFile`:
          if (keptValidCands.length === oldPeerCands.length && oldPeerCands.length >= maxPerNode) {
            let worstOld = oldPeerCands[0]!;
            for (let i = 1; i < oldPeerCands.length; i++) {
              const cur = oldPeerCands[i]!;
              if (compareInferredEdgePriority(cur, worstOld) > 0) worstOld = cur;
            }
            let anyBeatsWorst = false;
            for (let i = 0; i < newToFile.length; i++) {
              if (compareInferredEdgePriority(newToFile[i]!, worstOld) < 0) {
                anyBeatsWorst = true;
                break;
              }
            }
            if (!anyBeatsWorst) continue; // Top-M is guaranteed 100% unchanged without sorting!
          }

          oldPeerCands.sort(compareInferredEdgePriority);

          const mergedAll: Array<RawCand & { edgeId?: string }> = [...keptValidCands, ...newToFile];
          mergedAll.sort(compareInferredEdgePriority);
          const merged = mergedAll.slice(0, maxPerNode);

          const needsRefill = oldPeerCands.length >= maxPerNode && (
            merged.length < maxPerNode ||
            compareInferredEdgePriority(merged[maxPerNode - 1]!, oldPeerCands[maxPerNode - 1]!) > 0
          );

          let finalCands: Array<RawCand & { edgeId?: string }>;
          if (needsRefill) {
            if (!allCurrentNodes) allCurrentNodes = [...otherNodes, ...parsedNodesWithSet];
            const peerCandidates: RawCand[] = [];
            for (const other of allCurrentNodes) {
              if (other.filePath === peerNode.filePath) continue;
              const scores = scorePairwiseCrossDocInferred(peerNode, other, pairwiseOpts);
              for (let sIdx = 0; sIdx < scores.length; sIdx++) {
                const sc = scores[sIdx]!;
                peerCandidates.push({ targetId: other.nodeId, edgeType: sc.edgeType, baseWeight: sc.baseWeight });
              }
            }
            peerCandidates.sort(compareInferredEdgePriority);
            finalCands = peerCandidates.slice(0, maxPerNode);
          } else {
            finalCands = merged;
          }

          // Compute exact delta for this peer: only delete evicted edges and only upsert added or modified edges!
          const finalKeys = new Set<string>();
          for (const c of finalCands) {
            const tk = `${c.targetId}\0${c.edgeType}`;
            finalKeys.add(tk);
            const oldRow = oldByTargetType.get(tk);
            if (oldRow) {
              const targetNew = newNodeById.get(c.targetId);
              const targetHashChanged = targetNew ? oldNodeHashes.get(c.targetId) !== targetNew.contentHash : false;
              const hadFeedback = oldRow.reinforcementCount > 0 || oldRow.decayCount > 0 || Math.abs(oldRow.currentWeight - oldRow.baseWeight) > 1e-6;
              if (oldRow.baseWeight === c.baseWeight && !(targetHashChanged && hadFeedback)) {
                continue; // Already stored in DB with identical columns
              }
            }
            peerEdgesToUpsert.push({
              edgeId: oldRow?.edgeId ?? c.edgeId ?? computeEdgeId(peerId, c.targetId, c.edgeType),
              sourceId: peerId,
              targetId: c.targetId,
              edgeType: c.edgeType,
              baseWeight: c.baseWeight,
              oldRow,
            });
          }
          for (const [tk, oldRow] of oldByTargetType) {
            if (!finalKeys.has(tk)) {
              peerEdgeIdsToDelete.push(oldRow.edgeId);
            }
          }
        }
        conn.exec('COMMIT;');
      } catch (err) {
        conn.exec('ROLLBACK;');
        throw err;
      }
    }

    // Single ACID write transaction for node/edge diff, weight preservation, and stale pruning
    let upsertedNodes = 0;
    let deletedNodes = 0;
    let upsertedEdges = 0;
    let prunedEdges = 0;
    let preservedWeightedEdges = 0;

    conn.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      // Snapshot existing incident edges touching `relPath`, skipping unchanged sections' outgoing inferred edges
      // and non-renamed sections' incoming inferred edges (which are managed by `peerEdgeIdsToDelete` / `peerEdgesToUpsert`).
      const selEdgesBySrcAll = conn.prepare(
        `SELECT edge_id, source_id, target_id, edge_type, base_weight, current_weight,
                reinforcement_count, decay_count, ignore_streak, last_traversed_at
         FROM edges WHERE source_id = ?`,
      );
      const selEdgesBySrcExplicit = conn.prepare(
        `SELECT edge_id, source_id, target_id, edge_type, base_weight, current_weight,
                reinforcement_count, decay_count, ignore_streak, last_traversed_at
         FROM edges WHERE source_id = ? AND +edge_type NOT IN ('SHARES_CONCEPT', 'SEMANTIC')`,
      );
      const selEdgesByDstAll = conn.prepare(
        `SELECT edge_id, source_id, target_id, edge_type, base_weight, current_weight,
                reinforcement_count, decay_count, ignore_streak, last_traversed_at
         FROM edges WHERE target_id = ?`,
      );
      const selEdgesByDstExplicit = conn.prepare(
        `SELECT edge_id, source_id, target_id, edge_type, base_weight, current_weight,
                reinforcement_count, decay_count, ignore_streak, last_traversed_at
         FROM edges WHERE target_id = ? AND +edge_type NOT IN ('SHARES_CONCEPT', 'SEMANTIC')`,
      );
      const seenExistingIds = new Set<string>();
      const existingEdgeRows: Array<Record<string, unknown>> = [];
      for (const oldId of oldNodeHashes.keys()) {
        const srcRows = (maxPerNode > 0 && unchangedMyNodeIds.has(oldId))
          ? selEdgesBySrcExplicit.all(oldId)
          : selEdgesBySrcAll.all(oldId);
        for (const r of srcRows) {
          const eid = String(r.edge_id);
          if (!seenExistingIds.has(eid)) {
            seenExistingIds.add(eid);
            existingEdgeRows.push(r);
          }
        }
        const dstRows = (maxPerNode > 0 && !renamedOldToNew.has(oldId))
          ? selEdgesByDstExplicit.all(oldId)
          : selEdgesByDstAll.all(oldId);
        for (const r of dstRows) {
          const eid = String(r.edge_id);
          if (!seenExistingIds.has(eid)) {
            seenExistingIds.add(eid);
            existingEdgeRows.push(r);
          }
        }
      }

      const savedEdgeWeights = new Map<string, StoredEdgeWeightState & { baseWeight: number }>();
      for (const r of existingEdgeRows) {
        const rawSrc = String(r.source_id);
        const rawDst = String(r.target_id);
        const mappedSrc = renamedOldToNew.get(rawSrc) ?? rawSrc;
        const mappedDst = renamedOldToNew.get(rawDst) ?? rawDst;
        const type = String(r.edge_type);
        savedEdgeWeights.set(`${mappedSrc}\0${mappedDst}\0${type}`, {
          baseWeight: Number(r.base_weight),
          currentWeight: Number(r.current_weight),
          reinforcementCount: Number(r.reinforcement_count ?? 0),
          decayCount: Number(r.decay_count ?? 0),
          ignoreStreak: Number(r.ignore_streak ?? 0),
          lastTraversedAt: r.last_traversed_at != null ? Number(r.last_traversed_at) : null,
        });
      }

      // Upsert file row
      conn.prepare(
        `INSERT INTO files (file_path, file_hash, last_indexed_at, anchors_json, refs_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(file_path) DO UPDATE SET
           file_hash = excluded.file_hash,
           last_indexed_at = excluded.last_indexed_at,
           anchors_json = excluded.anchors_json,
           refs_json = excluded.refs_json`,
      ).run(
        relPath,
        parsed.fileHash,
        now,
        JSON.stringify(Object.fromEntries(parsed.anchorToNodeId)),
        JSON.stringify(parsed.references),
      );

      // Delete removed section nodes of this file (cascades obsolete incident edges)
      const delNodeStmt = conn.prepare('DELETE FROM nodes WHERE node_id = ?');
      for (const oldId of oldNodeHashes.keys()) {
        if (!newNodeIds.has(oldId)) {
          delNodeStmt.run(oldId);
          deletedNodes++;
        }
      }

      // Upsert added or changed section nodes
      const upsertNodeStmt = conn.prepare(
        `INSERT INTO nodes (
          node_id, file_path, heading_level, heading_title, section_slug,
          content_hash, content_preview, body_text, embedding_blob, concepts_json,
          start_line, end_line, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(node_id) DO UPDATE SET
          heading_level = excluded.heading_level,
          heading_title = excluded.heading_title,
          section_slug = excluded.section_slug,
          content_hash = excluded.content_hash,
          content_preview = excluded.content_preview,
          body_text = excluded.body_text,
          embedding_blob = excluded.embedding_blob,
          concepts_json = excluded.concepts_json,
          start_line = excluded.start_line,
          end_line = excluded.end_line,
          updated_at = excluded.updated_at`,
      );
      for (const n of parsed.nodes) {
        upsertNodeStmt.run(
          n.nodeId,
          n.filePath,
          n.headingLevel,
          n.headingTitle,
          n.sectionSlug,
          n.contentHash,
          n.contentPreview,
          n.bodyText ?? '',
          serializeEmbedding(n.embedding),
          JSON.stringify(n.concepts),
          n.startLine,
          n.endLine,
          now,
        );
        if (oldNodeHashes.get(n.nodeId) !== n.contentHash) upsertedNodes++;
      }

      // Prune existing edges touching this file that are no longer in `desiredEdges`
      // (incoming inferred edges from `otherNodes` are managed by `peerEdgeIdsToDelete` when `maxPerNode > 0`)
      const delEdgeStmt = conn.prepare('DELETE FROM edges WHERE edge_id = ?');
      for (const r of existingEdgeRows) {
        const src = String(r.source_id);
        const type = String(r.edge_type);
        if (maxPerNode > 0 && (type === 'SHARES_CONCEPT' || type === 'SEMANTIC') && otherNodeById.has(src)) {
          continue;
        }
        const k = `${src}\0${String(r.target_id)}\0${type}`;
        if (!desiredEdges.has(k)) {
          delEdgeStmt.run(String(r.edge_id));
          prunedEdges++;
        }
      }

      // Upsert desired edges while preserving accumulated feedback weights on surviving edges (FR-2.3)
      const upsertEdgeStmt = conn.prepare(
        `INSERT INTO edges (
          edge_id, source_id, target_id, edge_type, base_weight, current_weight,
          reinforcement_count, decay_count, ignore_streak, last_traversed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(edge_id) DO UPDATE SET
          base_weight = excluded.base_weight,
          current_weight = excluded.current_weight,
          reinforcement_count = excluded.reinforcement_count,
          decay_count = excluded.decay_count,
          ignore_streak = excluded.ignore_streak,
          last_traversed_at = excluded.last_traversed_at,
          updated_at = excluded.updated_at`,
      );

      for (const [key, edge] of desiredEdges) {
        const saved = savedEdgeWeights.get(key);
        let cw = edge.baseWeight;
        let rc = 0;
        let dc = 0;
        let streak = 0;
        let lastTrav: number | null = null;

        if (saved) {
          const hadFeedback = saved.reinforcementCount > 0 || saved.decayCount > 0 || Math.abs(saved.currentWeight - saved.baseWeight) > 1e-6;
          if (hadFeedback) {
            const nodeRetention = (nid: string): number => {
              const newN = newNodeById.get(nid);
              if (!newN) return 1.0; // peer node in another file did not change
              const oldHash = oldNodeHashes.get(nid);
              if (!oldHash) return 1.0; // renamed node with identical content_hash
              if (oldHash === newN.contentHash) return 1.0;
              const oldEmb = oldNodeEmbeddings.get(nid);
              return oldEmb ? Math.max(0, cosineSimilarity(oldEmb, newN.embedding)) : 0;
            };
            const retention = Math.min(nodeRetention(edge.sourceId), nodeRetention(edge.targetId));
            cw = computeEditAwarePreservedWeight(saved.baseWeight, saved.currentWeight, edge.baseWeight, retention, this.weightParams);
            if (Math.abs(cw - edge.baseWeight) > 1e-6) preservedWeightedEdges++;
          } else {
            cw = edge.baseWeight;
          }
          rc = saved.reinforcementCount;
          dc = saved.decayCount;
          streak = saved.ignoreStreak;
          lastTrav = saved.lastTraversedAt;
        } else {
          upsertedEdges++;
        }

        upsertEdgeStmt.run(
          edge.edgeId,
          edge.sourceId,
          edge.targetId,
          edge.edgeType,
          edge.baseWeight,
          cw,
          rc,
          dc,
          streak,
          lastTrav,
          now,
        );
      }

      // Apply exact delta to affected peer nodes' outgoing inferred edges (R8 AC21 exact Top-M parity)
      for (const delId of peerEdgeIdsToDelete) {
        delEdgeStmt.run(delId);
        prunedEdges++;
      }
      for (const plan of peerEdgesToUpsert) {
        const k = `${plan.sourceId}\0${plan.targetId}\0${plan.edgeType}`;
        const saved = plan.oldRow ?? savedEdgeWeights.get(k);
        let cw = plan.baseWeight;
        let rc = 0;
        let dc = 0;
        let streak = 0;
        let lastTrav: number | null = null;
        if (saved) {
          const hadFeedback = saved.reinforcementCount > 0 || saved.decayCount > 0 || Math.abs(saved.currentWeight - saved.baseWeight) > 1e-6;
          if (hadFeedback) {
            const targetNew = newNodeById.get(plan.targetId);
            let retention = 1.0;
            if (targetNew) {
              const oldHash = oldNodeHashes.get(plan.targetId);
              if (oldHash && oldHash !== targetNew.contentHash) {
                const oldEmb = oldNodeEmbeddings.get(plan.targetId);
                retention = oldEmb ? Math.max(0, cosineSimilarity(oldEmb, targetNew.embedding)) : 0;
              }
            }
            cw = computeEditAwarePreservedWeight(saved.baseWeight, saved.currentWeight, plan.baseWeight, retention, this.weightParams);
            if (Math.abs(cw - plan.baseWeight) > 1e-6) preservedWeightedEdges++;
          }
          rc = saved.reinforcementCount;
          dc = saved.decayCount;
          streak = saved.ignoreStreak;
          lastTrav = saved.lastTraversedAt;
        } else {
          upsertedEdges++;
        }
        upsertEdgeStmt.run(
          plan.edgeId,
          plan.sourceId,
          plan.targetId,
          plan.edgeType,
          plan.baseWeight,
          cw,
          rc,
          dc,
          streak,
          lastTrav,
          now,
        );
      }

      conn.exec('COMMIT;');
    } catch (err) {
      conn.exec('ROLLBACK;');
      throw err;
    }

    return {
      filePath: relPath,
      upsertedNodes,
      deletedNodes,
      upsertedEdges,
      prunedEdges,
      preservedWeightedEdges,
    };
  }

  async onFileDelete(filePath: string): Promise<void> {
    this.deleteTrackedFileSync(filePath);
  }

  deleteTrackedFileSync(filePath: string): void {
    const conn = this.open();
    const relPath = this.normalizeWorkspaceFile(filePath);
    const affectedPeerRows = conn.prepare(
      `SELECT DISTINCT source_id FROM edges
       WHERE edge_type IN ('SHARES_CONCEPT', 'SEMANTIC')
         AND target_id IN (SELECT node_id FROM nodes WHERE file_path = ?)`,
    ).all(relPath);
    const affectedPeerIds = new Set<string>(affectedPeerRows.map((r) => String(r.source_id)));

    conn.prepare('DELETE FROM files WHERE file_path = ?').run(relPath);

    // R8 AC21: Re-fill Top-M outgoing inferred edges for peers that lost an edge to the deleted file
    if (affectedPeerIds.size > 0 && this.config.maxInferredEdgesPerNode > 0) {
      const now = Date.now();
      const allNodeRows = conn.prepare(
        'SELECT node_id, file_path, heading_level, embedding_blob, concepts_json FROM nodes',
      ).all();
      const allNodes = allNodeRows.map((r) => ({
        nodeId: String(r.node_id),
        filePath: String(r.file_path),
        headingLevel: Number(r.heading_level),
        embedding: deserializeEmbedding(r.embedding_blob as Uint8Array | null),
        concepts: JSON.parse(String(r.concepts_json || '[]')) as string[],
      }));
      const nodeById = new Map(allNodes.map((n) => [n.nodeId, n]));
      const inferredMaxWeight = Math.min(this.config.conceptMaxWeight, roundWeight(this.config.structuralBaseWeight - 0.01));
      const pairwiseOpts = {
        similarityThreshold: this.similarityThreshold,
        conceptMinShared: this.config.conceptMinShared,
        inferredMaxWeight,
        updatedAt: now,
      };
      const upsertEdgeStmt = conn.prepare(
        `INSERT OR IGNORE INTO edges (
          edge_id, source_id, target_id, edge_type, base_weight, current_weight,
          reinforcement_count, decay_count, ignore_streak, last_traversed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, ?)`,
      );
      conn.exec('BEGIN IMMEDIATE TRANSACTION;');
      try {
        for (const peerId of affectedPeerIds) {
          const peer = nodeById.get(peerId);
          if (!peer) continue;
          const cands: AdaptiveEdgeRecord[] = [];
          for (const other of allNodes) {
            if (other.filePath === peer.filePath) continue;
            for (const ce of computePairwiseCrossDocEdges(peer, other, pairwiseOpts)) {
              if (ce.sourceId === peerId) cands.push(ce);
            }
          }
          for (const ce of boundInferredEdgesPerSource(cands, this.config.maxInferredEdgesPerNode)) {
            upsertEdgeStmt.run(ce.edgeId, ce.sourceId, ce.targetId, ce.edgeType, ce.baseWeight, ce.baseWeight, now);
          }
        }
        conn.exec('COMMIT;');
      } catch (err) {
        conn.exec('ROLLBACK;');
        throw err;
      }
    }
  }

  /**
   * Resolve seed `node_id`s from either explicit node IDs (`docs/spec.smd#overview`) or a free-text search query.
   */
  resolveSeedNodes(
    queryOrSeedNodes: string | readonly string[],
    maxSeeds = 4,
  ): Array<{ nodeId: string; seedScore: number; isExplicitSeed?: boolean }> {
    const conn = this.open();
    const inputs = (typeof queryOrSeedNodes === 'string' ? [queryOrSeedNodes] : [...queryOrSeedNodes])
      .map((s) => s.trim())
      .filter(Boolean);
    if (!inputs.length) return [];

    // 1. Check direct node_id or file_path exact matches
    const direct: Array<{ nodeId: string; seedScore: number; isExplicitSeed: boolean }> = [];
    const seen = new Set<string>();
    const byIdStmt = conn.prepare('SELECT node_id FROM nodes WHERE node_id = ?');
    const byFileStmt = conn.prepare('SELECT node_id FROM nodes WHERE file_path = ? ORDER BY heading_level ASC LIMIT 1');

    for (const item of inputs) {
      const norm = normalizePath(item);
      const exact = byIdStmt.get(item) ?? byIdStmt.get(norm);
      if (exact?.node_id) {
        const id = String(exact.node_id);
        if (!seen.has(id)) {
          seen.add(id);
          direct.push({ nodeId: id, seedScore: 1.0, isExplicitSeed: true });
        }
        continue;
      }
      const fileHit = byFileStmt.get(norm);
      if (fileHit?.node_id) {
        const id = String(fileHit.node_id);
        if (!seen.has(id)) {
          seen.add(id);
          direct.push({ nodeId: id, seedScore: 1.0, isExplicitSeed: true });
        }
      }
    }
    if (direct.length) return direct;

    // 2. Free-text hybrid lexical (title + preview + full body_text + concepts + nodeId) + semantic cosine seed resolution (R7 AC17)
    const queryText = inputs.join(' ');
    const queryVec = computeSectionEmbedding(queryText, queryText, [], this.config.embeddingDim);
    const queryTerms = tokenizeForEmbedding(queryText);
    const rawQueryWords = queryText.toLowerCase().match(/[a-z0-9_-]{2,}/g) ?? [];
    const rows = conn.prepare('SELECT node_id, heading_title, content_preview, body_text, concepts_json, embedding_blob FROM nodes').all();

    const scored: Array<{ nodeId: string; seedScore: number; isExplicitSeed: boolean }> = [];
    for (const r of rows) {
      const nodeId = String(r.node_id);
      const title = String(r.heading_title || '');
      const preview = String(r.content_preview || '');
      const body = String(r.body_text || '');
      const concepts = String(r.concepts_json || '');
      const vec = deserializeEmbedding(r.embedding_blob as Uint8Array | null);
      const cos = Math.max(0, cosineSimilarity(queryVec, vec));
      const hay = `${title} ${preview} ${body} ${concepts} ${nodeId}`.toLowerCase();
      let termHits = 0;
      const termsToCheck = queryTerms.length ? queryTerms : rawQueryWords;
      for (const term of termsToCheck) {
        if (hay.includes(term)) termHits++;
      }
      const lex = termsToCheck.length ? termHits / termsToCheck.length : 0;
      const combined = roundWeight(0.6 * cos + 0.4 * lex);
      if (combined >= 0.18 || lex >= 0.5) {
        scored.push({ nodeId, seedScore: Math.min(1.0, Math.max(0.25, combined)), isExplicitSeed: false });
      }
    }

    scored.sort((a, b) => b.seedScore - a.seedScore || a.nodeId.localeCompare(b.nodeId));
    return scored.slice(0, maxSeeds);
  }

  /**
   * Weighted Multi-Hop Best-First Traversal (§7.2, NFR-3: < 25 ms p95 across 10,000 sections).
   */
  async retrieveContext(
    queryOrSeedNodes: string | string[],
    options: TraversalOptions = {},
  ): Promise<RankedSection[]> {
    return this.retrieveContextSync(queryOrSeedNodes, options);
  }

  retrieveContextSync(
    queryOrSeedNodes: string | readonly string[],
    options: TraversalOptions = {},
  ): RankedSection[] {
    const started = performance.now();
    const conn = this.open();
    this.assertConfigCompatible();
    const maxHops = Math.max(1, Math.min(6, options.hops ?? 2));
    const topK = Math.max(1, Math.min(100, options.topK ?? 10));
    const minEdgeWeight = options.minWeight ?? 0.25;
    const gamma = options.gamma ?? this.config.hopDecay;
    const bidirectional = Boolean(options.bidirectional);

    const seeds = this.resolveSeedNodes(queryOrSeedNodes);
    if (!seeds.length) return [];

    // Free-text queries include direct `depth = 0` seed matches by default; explicit node/file seeds expand neighbors (`depth >= 1`)
    const allExplicit = seeds.every((s) => s.isExplicitSeed);
    const includeSeeds = options.includeSeeds ?? !allExplicit;
    const minDepth = includeSeeds ? 0 : 1;

    // For free-text queries, fetch a wider candidate pool so query-similarity tie-breaking (R7 AC18)
    // can break equal path scores before applying topK.
    const freeTextQuery = !allExplicit
      ? (typeof queryOrSeedNodes === 'string' ? queryOrSeedNodes : queryOrSeedNodes.join(' ')).trim()
      : '';
    const fetchLimit = freeTextQuery ? Math.max(topK * 4, 40) : topK;

    // R8 (AC19, AC20): Exact max-heap best-first traversal over indexed edge queries.
    // Because edge weights w <= 1 and gamma <= 1, path scores are monotonically non-increasing, so the first
    // pop of any node at depth >= minDepth is globally optimal and matches v8.0.0's exhaustive simple-path CTE.
    interface FrontierState {
      nodeId: string;
      pathScore: number;
      pathEdgePenalty: number;
      depth: number;
      visited: Set<string>;
      edgePath: string[];
    }
    const heap: FrontierState[] = [];
    const better = (a: FrontierState, b: FrontierState): boolean =>
      a.pathScore > b.pathScore ||
      (a.pathScore === b.pathScore && (
        a.pathEdgePenalty < b.pathEdgePenalty ||
        (a.pathEdgePenalty === b.pathEdgePenalty && (
          a.depth < b.depth ||
          (a.depth === b.depth && a.nodeId.localeCompare(b.nodeId) < 0)
        ))
      ));

    const pushHeap = (item: FrontierState) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!better(item, heap[p]!)) break;
        heap[i] = heap[p]!;
        heap[p] = item;
        i = p;
      }
    };
    const popHeap = (): FrontierState | undefined => {
      if (!heap.length) return undefined;
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        const n = heap.length;
        while (true) {
          let best = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < n && better(heap[l]!, heap[best]!)) best = l;
          if (r < n && better(heap[r]!, heap[best]!)) best = r;
          if (best === i) break;
          const tmp = heap[i]!;
          heap[i] = heap[best]!;
          heap[best] = tmp;
          i = best;
        }
      }
      return top;
    };

    const outEdgeStmt = conn.prepare(
      `SELECT edge_id, target_id AS next_id, edge_type, current_weight
       FROM edges
       WHERE source_id = ? AND current_weight >= ?
       ORDER BY current_weight DESC, edge_id ASC`,
    );
    const inEdgeStmt = bidirectional
      ? conn.prepare(
          `SELECT edge_id, source_id AS next_id, edge_type, current_weight
           FROM edges
           WHERE target_id = ? AND current_weight >= ?
           ORDER BY current_weight DESC, edge_id ASC`,
        )
      : null;

    for (const s of seeds) {
      pushHeap({
        nodeId: s.nodeId,
        pathScore: s.seedScore,
        pathEdgePenalty: 0,
        depth: 0,
        visited: new Set([s.nodeId]),
        edgePath: [],
      });
    }

    const settledOutputs = new Map<string, FrontierState>();
    const bestExpanded = new Map<string, { score: number; penalty: number; depth: number }>();
    let kthScore = -1;

    while (heap.length) {
      const cur = popHeap()!;
      if (settledOutputs.size >= fetchLimit && cur.pathScore < kthScore - 1e-12) {
        break;
      }

      if (cur.depth >= minDepth && !settledOutputs.has(cur.nodeId)) {
        settledOutputs.set(cur.nodeId, cur);
        if (settledOutputs.size === fetchLimit) kthScore = cur.pathScore;
      }

      if (cur.depth >= maxHops) continue;
      const prevExp = bestExpanded.get(cur.nodeId);
      if (prevExp && prevExp.score >= cur.pathScore && prevExp.penalty <= cur.pathEdgePenalty && prevExp.depth <= cur.depth) continue;
      bestExpanded.set(cur.nodeId, { score: cur.pathScore, penalty: cur.pathEdgePenalty, depth: cur.depth });

      const neighbors = outEdgeStmt.all(cur.nodeId, minEdgeWeight);
      if (inEdgeStmt) neighbors.push(...inEdgeStmt.all(cur.nodeId, minEdgeWeight));

      for (const e of neighbors) {
        const nextId = String(e.next_id);
        if (cur.visited.has(nextId)) continue;
        const nextScore = cur.pathScore * Number(e.current_weight) * gamma;
        const nextPenalty = cur.pathEdgePenalty + edgeTypePriorityPenalty(String(e.edge_type));
        const nextDepth = cur.depth + 1;
        if (settledOutputs.size >= fetchLimit && nextScore < kthScore - 1e-12) continue;
        const existingOut = settledOutputs.get(nextId);
        if (
          existingOut &&
          (existingOut.pathScore > nextScore ||
            (existingOut.pathScore === nextScore && existingOut.pathEdgePenalty <= nextPenalty))
        ) continue;
        const nextVisited = new Set(cur.visited);
        nextVisited.add(nextId);
        pushHeap({
          nodeId: nextId,
          pathScore: nextScore,
          pathEdgePenalty: nextPenalty,
          depth: nextDepth,
          visited: nextVisited,
          edgePath: [...cur.edgePath, String(e.edge_id)],
        });
      }
    }

    const getNodeStmt = conn.prepare(
      `SELECT node_id, file_path, heading_level, heading_title, section_slug,
              content_preview, start_line, end_line
       FROM nodes WHERE node_id = ?`,
    );

    const now = Date.now();
    let results: RankedSection[] = [];
    const penaltyMap = new Map<string, number>();
    for (const st of settledOutputs.values()) {
      const r = getNodeStmt.get(st.nodeId);
      if (!r) continue;
      penaltyMap.set(st.nodeId, st.pathEdgePenalty);
      results.push({
        nodeId: String(r.node_id),
        filePath: String(r.file_path),
        headingLevel: Number(r.heading_level),
        headingTitle: String(r.heading_title),
        sectionSlug: String(r.section_slug),
        contentPreview: String(r.content_preview ?? ''),
        startLine: Number(r.start_line),
        endLine: Number(r.end_line),
        relevanceScore: roundWeight(st.pathScore),
        depth: st.depth,
        traversedEdgeIds: st.edgePath,
      });
    }

    // R7 (AC18) & R4: At equal path score, prefer author-written edges over structural neighbors,
    // then query similarity for free-text queries, then depth ASC, node_id ASC.
    if (freeTextQuery && results.length > 1) {
      const qVec = computeSectionEmbedding(freeTextQuery, freeTextQuery, [], this.config.embeddingDim);
      const qTerms = tokenizeForEmbedding(freeTextQuery);
      const nodeMetaStmt = conn.prepare('SELECT body_text, embedding_blob FROM nodes WHERE node_id = ?');
      const simMap = new Map<string, number>();
      for (const item of results) {
        const nr = nodeMetaStmt.get(item.nodeId);
        const vec = deserializeEmbedding(nr?.embedding_blob as Uint8Array | null);
        const cos = Math.max(0, cosineSimilarity(qVec, vec));
        const hay = `${item.headingTitle} ${item.contentPreview} ${String(nr?.body_text ?? '')}`.toLowerCase();
        let hits = 0;
        for (const t of qTerms) if (hay.includes(t)) hits++;
        const lex = qTerms.length ? hits / qTerms.length : 0;
        simMap.set(item.nodeId, roundWeight(0.6 * cos + 0.4 * lex));
      }
      results.sort(
        (a, b) =>
          b.relevanceScore - a.relevanceScore ||
          (penaltyMap.get(a.nodeId) ?? 0) - (penaltyMap.get(b.nodeId) ?? 0) ||
          (simMap.get(b.nodeId) ?? 0) - (simMap.get(a.nodeId) ?? 0) ||
          a.depth - b.depth ||
          a.nodeId.localeCompare(b.nodeId),
      );
      results = results.slice(0, topK);
    } else {
      results.sort(
        (a, b) =>
          b.relevanceScore - a.relevanceScore ||
          (penaltyMap.get(a.nodeId) ?? 0) - (penaltyMap.get(b.nodeId) ?? 0) ||
          a.depth - b.depth ||
          a.nodeId.localeCompare(b.nodeId),
      );
      results = results.slice(0, topK);
    }

    // Stamp last_traversed_at and optionally record evaluation telemetry when sessionId is provided
    const traversedSet = new Set(results.flatMap((r) => r.traversedEdgeIds));
    if (traversedSet.size > 0) {
      const touchStmt = conn.prepare('UPDATE edges SET last_traversed_at = ? WHERE edge_id = ?');
      conn.exec('BEGIN TRANSACTION;');
      try {
        for (const eid of traversedSet) touchStmt.run(now, eid);
        if (options.sessionId) {
          const latencyMs = Math.round((performance.now() - started) * 100) / 100;
          const qLabel = typeof queryOrSeedNodes === 'string' ? queryOrSeedNodes : queryOrSeedNodes.join(',');
          conn.prepare(
            `INSERT INTO retrieval_evaluations (session_id, query_text, hops, top_k, latency_ms, results_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            options.sessionId,
            qLabel,
            maxHops,
            topK,
            latencyMs,
            JSON.stringify(results.map((r) => ({ nodeId: r.nodeId, score: r.relevanceScore, edges: r.traversedEdgeIds }))),
            now,
          );
        }
        conn.exec('COMMIT;');
      } catch {
        conn.exec('ROLLBACK;');
      }
    }

    return results;
  }

  /**
   * Adaptive Feedback Optimizer (`FR-5.1`, `FR-5.2`, `FR-5.3`, `D3`, §7.1):
   * Applies bounded reinforcement (`r > 0`) or multiplicative decay (`r < 0`), leaves `base_weight` untouched,
   * and appends immutable telemetry rows to `feedback_events`.
   */
  async recordFeedback(sessionId: string, edgeFeedbackList: EdgeSignal[]): Promise<void> {
    this.recordFeedbackSync(sessionId, edgeFeedbackList);
  }

  recordFeedbackSync(
    sessionId: string,
    edgeFeedbackList: readonly EdgeSignal[],
    now = Date.now(),
    defaultSource: FeedbackSource = 'unknown',
  ): FeedbackEventRecord[] {
    if (!edgeFeedbackList.length) return [];
    const conn = this.open();
    this.assertConfigCompatible();
    const selEdge = conn.prepare('SELECT edge_id, source_id, target_id, base_weight, current_weight FROM edges WHERE edge_id = ?');
    const hasTrustedStmt = conn.prepare(
      "SELECT 1 AS ok FROM feedback_events WHERE edge_id = ? AND revoked = 0 AND source IN ('validation', 'review') LIMIT 1",
    );
    const updPos = conn.prepare(
      'UPDATE edges SET current_weight = ?, reinforcement_count = reinforcement_count + 1, ignore_streak = 0, updated_at = ? WHERE edge_id = ?',
    );
    const updNeg = conn.prepare(
      'UPDATE edges SET current_weight = ?, decay_count = decay_count + 1, ignore_streak = 0, updated_at = ? WHERE edge_id = ?',
    );
    const resetStreak = conn.prepare('UPDATE edges SET ignore_streak = 0, updated_at = ? WHERE edge_id = ?');
    const insEvent = conn.prepare(
      `INSERT INTO feedback_events (session_id, edge_id, source_id, target_id, signal, previous_weight, new_weight, source, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );

    const recorded: FeedbackEventRecord[] = [];
    conn.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      for (const item of edgeFeedbackList) {
        const row = selEdge.get(item.edgeId);
        if (!row) continue;
        const prevW = Number(row.current_weight);
        const baseW = Number(row.base_weight);
        const signal = Math.max(-1.0, Math.min(1.0, item.signal));
        if (signal === 0) continue;
        const source = item.source ? normalizeFeedbackSource(item.source) : defaultSource;
        const hasTrusted = source === 'validation' || source === 'review' || Boolean(hasTrustedStmt.get(item.edgeId));
        const { nextWeight: nextW, applied } = computePolicyEdgeWeight(
          prevW,
          baseW,
          signal,
          source,
          hasTrusted,
          this.config.agentSignalPolicy,
          this.weightParams,
        );
        if (applied) {
          if (signal > 0) updPos.run(nextW, now, item.edgeId);
          else updNeg.run(nextW, now, item.edgeId);
        } else {
          resetStreak.run(now, item.edgeId);
        }

        const res = insEvent.run(
          sessionId,
          item.edgeId,
          String(row.source_id),
          String(row.target_id),
          signal,
          prevW,
          nextW,
          source,
          now,
        );
        recorded.push({
          eventId: Number(res.lastInsertRowid),
          sessionId,
          edgeId: item.edgeId,
          sourceId: String(row.source_id),
          targetId: String(row.target_id),
          signal,
          previousWeight: prevW,
          newWeight: nextW,
          source,
          revoked: false,
          createdAt: now,
        });
      }
      conn.exec('COMMIT;');
    } catch (err) {
      conn.exec('ROLLBACK;');
      throw err;
    }
    return recorded;
  }

  /**
   * R6 (AC13): Deterministically recompute every edge's `current_weight`, `reinforcement_count`, `decay_count`,
   * and `ignore_streak` from `base_weight`, non-revoked `feedback_events`, and reconciled `retrieval_evaluations`.
   */
  replayFeedbackSync(): { replayedEvents: number; updatedEdges: number } {
    const conn = this.open();
    const edgeRows = conn.prepare('SELECT edge_id, base_weight FROM edges').all();
    const state = new Map<string, { base: number; weight: number; rc: number; dc: number; streak: number; trusted: boolean }>();
    for (const r of edgeRows) {
      const b = Number(r.base_weight);
      state.set(String(r.edge_id), { base: b, weight: b, rc: 0, dc: 0, streak: 0, trusted: false });
    }

    const fbRows = conn.prepare(
      `SELECT event_id, session_id, edge_id, signal, source, created_at
       FROM feedback_events
       WHERE revoked = 0
       ORDER BY event_id ASC`,
    ).all();

    // Track explicit session edge sets and replay chronological feedback_events + session ignore streaks
    const evalRows = conn.prepare(
      `SELECT eval_id, session_id, results_json, created_at
       FROM retrieval_evaluations
       WHERE revoked = 0 AND reconciled = 1
       ORDER BY eval_id ASC`,
    ).all();

    // Build per-session explicit edge sets (non-implicit)
    const explicitBySession = new Map<string, Set<string>>();
    for (const ev of fbRows) {
      if (String(ev.source) === 'implicit') continue;
      const sid = String(ev.session_id);
      let s = explicitBySession.get(sid);
      if (!s) {
        s = new Set<string>();
        explicitBySession.set(sid, s);
      }
      s.add(String(ev.edge_id));
    }

    let replayedEvents = 0;
    const processedEvalSessions = new Set<string>();
    const applyEvalSessionStreak = (sid: string) => {
      if (processedEvalSessions.has(sid)) return;
      processedEvalSessions.add(sid);
      const sessEvals = evalRows.filter((er) => String(er.session_id) === sid);
      if (!sessEvals.length) return;
      const expl = explicitBySession.get(sid) ?? new Set<string>();
      const untouched = new Set<string>();
      for (const er of sessEvals) {
        try {
          const parsed = JSON.parse(String(er.results_json || '[]')) as Array<{ edges?: string[] }>;
          for (const item of parsed) {
            for (const eid of item.edges ?? []) {
              if (eid && !expl.has(eid)) untouched.add(eid);
            }
          }
        } catch { /* ignore */ }
      }
      for (const eid of untouched) {
        const st = state.get(eid);
        if (!st) continue;
        const nextStreak = st.streak + 1;
        if (nextStreak >= this.ignoreDecayStreakThreshold) {
          st.streak = 0;
        } else {
          st.streak = nextStreak;
        }
      }
    };

    for (const ev of fbRows) {
      const eid = String(ev.edge_id);
      const sid = String(ev.session_id);
      const st = state.get(eid);
      if (!st) continue;
      const source = normalizeFeedbackSource(String(ev.source || 'unknown'));
      const signal = Number(ev.signal);
      if (source === 'validation' || source === 'review') st.trusted = true;
      const { nextWeight, applied } = computePolicyEdgeWeight(
        st.weight,
        st.base,
        signal,
        source,
        st.trusted,
        this.config.agentSignalPolicy,
        this.weightParams,
      );
      if (applied) {
        st.weight = nextWeight;
        if (signal > 0) st.rc++;
        else st.dc++;
      }
      st.streak = 0;
      replayedEvents++;
      if (source !== 'implicit') applyEvalSessionStreak(sid);
    }

    // Apply any remaining reconciled eval sessions whose untouched edges didn't trigger implicit decay yet
    for (const er of evalRows) applyEvalSessionStreak(String(er.session_id));

    const upd = conn.prepare(
      'UPDATE edges SET current_weight = ?, reinforcement_count = ?, decay_count = ?, ignore_streak = ? WHERE edge_id = ?',
    );
    let updatedEdges = 0;
    conn.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      for (const [edgeId, st] of state) {
        upd.run(st.weight, st.rc, st.dc, st.streak, edgeId);
        updatedEdges++;
      }
      conn.exec('COMMIT;');
    } catch (err) {
      conn.exec('ROLLBACK;');
      throw err;
    }
    return { replayedEvents, updatedEdges };
  }

  /**
   * R6 (AC14): Revert a session's feedback & ignore-streak effects and replay remaining sessions.
   */
  revertSessionFeedbackSync(sessionId: string): {
    revokedEvents: number;
    replayedEvents: number;
    updatedEdges: number;
  } {
    const conn = this.open();
    const res = conn.prepare('UPDATE feedback_events SET revoked = 1 WHERE session_id = ? AND revoked = 0').run(sessionId);
    conn.prepare('UPDATE retrieval_evaluations SET revoked = 1 WHERE session_id = ? AND revoked = 0').run(sessionId);
    const replayed = this.replayFeedbackSync();
    return {
      revokedEvents: Number(res.changes),
      ...replayed,
    };
  }

  /**
   * Implicit Time / Usage Decay (§7.1 #3):
   * Edges retrieved into a candidate pool (`candidateEdgeIds`) that were NOT used (`citedEdgeIds`) increment
   * `ignore_streak`; once `ignore_streak >= N` (default 3 sessions), a soft implicit decay (`r = -0.05`) fires.
   */
  recordCandidateOutcomeSync(
    sessionId: string,
    candidateEdgeIds: readonly string[],
    citedEdgeIds: readonly string[],
    now = Date.now(),
  ): FeedbackEventRecord[] {
    const conn = this.open();
    const cited = new Set(citedEdgeIds);
    const positiveSignals: EdgeSignal[] = [];
    const implicitDecaySignals: EdgeSignal[] = [];

    const getStreak = conn.prepare('SELECT ignore_streak FROM edges WHERE edge_id = ?');
    const setStreak = conn.prepare('UPDATE edges SET ignore_streak = ? WHERE edge_id = ?');

    conn.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      for (const eid of new Set(candidateEdgeIds)) {
        if (cited.has(eid)) {
          setStreak.run(0, eid);
          positiveSignals.push({ edgeId: eid, signal: 1.0 });
        } else {
          const row = getStreak.get(eid);
          if (!row) continue;
          const nextStreak = Number(row.ignore_streak ?? 0) + 1;
          if (nextStreak >= this.ignoreDecayStreakThreshold) {
            setStreak.run(0, eid);
            implicitDecaySignals.push({ edgeId: eid, signal: this.config.implicitIgnoreSignal });
          } else {
            setStreak.run(nextStreak, eid);
          }
        }
      }
      conn.exec('COMMIT;');
    } catch (err) {
      conn.exec('ROLLBACK;');
      throw err;
    }

    return [
      ...this.recordFeedbackSync(sessionId, positiveSignals, now, 'validation'),
      ...this.recordFeedbackSync(sessionId, implicitDecaySignals, now, 'implicit'),
    ];
  }

  /**
   * Retrieve top-K ranked sections via best-first weighted traversal AND project them through `agentView` so every
   * retrieved document carries its mandatory `:::agent`, `:::non-goals`, `:::danger`, and `:::constraint` safeguards
   * within an optional cross-file `maxTokens` budget (Pass 1: rules per file; Pass 2: per-section in rank order).
   */
  retrieveContextViewSync(
    queryOrSeedNodes: string | readonly string[],
    options: TraversalOptions & { maxTokens?: number; brief?: boolean; lineRefs?: boolean } = {},
  ): { sections: ContextRankedSection[]; text: string; tokens: number; candidateEdgeIds: string[]; carriedRules: CarriedRuleRecord[] } {
    // R1: In context mode, include explicit seed nodes at depth 0 by default so the queried section and its rules are returned.
    const rawSections = this.retrieveContextSync(queryOrSeedNodes, {
      ...options,
      includeSeeds: options.includeSeeds ?? true,
    });
    const candidateEdgeIds = [...new Set(rawSections.flatMap((s) => s.traversedEdgeIds))];
    if (!rawSections.length) return { sections: [], text: '', tokens: 0, candidateEdgeIds, carriedRules: [] };

    // Group sections by file in order of highest relevance score
    const fileOrder: string[] = [];
    const byFile = new Map<string, RankedSection[]>();
    for (const s of rawSections) {
      let arr = byFile.get(s.filePath);
      if (!arr) {
        arr = [];
        byFile.set(s.filePath, arr);
        fileOrder.push(s.filePath);
      }
      arr.push(s);
    }

    const rootReal = (() => {
      try { return fs.realpathSync(this.workspaceRoot); } catch { return this.workspaceRoot; }
    })();

    const readSandboxedDoc = (fromRelFile: string) => (relTarget: string): DocumentRead => {
      const resolvedRel = resolvePath(fromRelFile, relTarget);
      const absTarget = path.resolve(this.workspaceRoot, resolvedRel);
      if (!fs.existsSync(absTarget)) return { status: 'missing' };
      try {
        const real = fs.realpathSync(absTarget);
        const relCheck = path.relative(rootReal, real);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return { status: 'denied' };
        return { text: fs.readFileSync(real, 'utf8') };
      } catch {
        return { status: 'denied' };
      }
    };

    const conn = this.open();
    const incomingAppliesStmt = conn.prepare(
      `SELECT e.source_id, e.target_id, n.file_path AS src_file, n.start_line AS src_start, n.end_line AS src_end
       FROM edges e
       JOIN nodes n ON e.source_id = n.node_id
       WHERE +e.edge_type = 'APPLIES_TO' AND e.target_id = ?`,
    );
    const parentStmt = conn.prepare(
      `SELECT target_id FROM edges WHERE source_id = ? AND +edge_type = 'CHILD_OF'`,
    );
    const descendantsStmt = conn.prepare(
      `SELECT node_id FROM nodes WHERE file_path = ? AND start_line >= ? AND end_line <= ?`,
    );
    const allFileNodesStmt = conn.prepare(
      `SELECT node_id FROM nodes WHERE file_path = ?`,
    );

    const blocks: string[] = [];
    let usedTokens = 0;
    const totalBudget = options.maxTokens;

    interface FilePlan {
      relFile: string;
      rawText: string;
      hits: RankedSection[];
      docReader: (relTarget: string) => DocumentRead;
      crossRulesBlock: string;
      rulesViewText: string;
      rulesTokens: number;
      admittedWhole: boolean;
      admittedQueries: string[];
      admittedSections: RankedSection[];
      admittedCount: number;
      currentViewText: string;
      currentTokens: number;
      omissionReceipts: string[];
    }

    const plans: FilePlan[] = [];
    const planByFile = new Map<string, FilePlan>();
    const carriedRules: CarriedRuleRecord[] = [];
    const seenCarried = new Set<string>();
    const recordCarriedRule = (rule: CarriedRuleRecord) => {
      const key = `${rule.file}:${rule.line}:${rule.id}:${rule.reason}`;
      if (seenCarried.has(key)) return;
      seenCarried.add(key);
      carriedRules.push(rule);
    };
    const BINDING_KINDS = new Set(['agent', 'constraint', 'danger', 'non-goals']);

    for (const relFile of fileOrder) {
      const fullPath = path.resolve(this.workspaceRoot, relFile);
      if (!fs.existsSync(fullPath)) continue;
      try {
        const real = fs.realpathSync(fullPath);
        const relCheck = path.relative(rootReal, real);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
      } catch {
        continue;
      }

      const rawText = fs.readFileSync(fullPath, 'utf8');
      const hits = byFile.get(relFile)!;
      const docReader = readSandboxedDoc(relFile);

      // R5 & R2: Resolve cross-file `APPLIES_TO` rules naming any hit section, any ancestor heading / document root,
      // OR any descendant section rendered inside a returned ancestor or document root.
      const targetCandidates = new Set<string>();
      for (const h of hits) {
        targetCandidates.add(h.nodeId);
        let cur = h.nodeId;
        for (let up = 0; up < 6; up++) {
          const parentRow = parentStmt.get(cur);
          if (!parentRow?.target_id) break;
          const pid = String(parentRow.target_id);
          if (targetCandidates.has(pid)) break;
          targetCandidates.add(pid);
          cur = pid;
        }
        targetCandidates.add(relFile);
        // R2: Include all descendant sections rendered inside `h`
        const descRows = (h.headingLevel === 0 || !h.sectionSlug)
          ? allFileNodesStmt.all(relFile)
          : descendantsStmt.all(relFile, h.startLine, h.endLine);
        for (const dr of descRows) {
          targetCandidates.add(String(dr.node_id));
        }
      }

      const crossFileRuleSnippets: string[] = [];
      const seenCrossRuleKeys = new Set<string>();
      for (const targetNodeId of targetCandidates) {
        const incomingRows = incomingAppliesStmt.all(targetNodeId);
        for (const r of incomingRows) {
          const srcFile = String(r.src_file);
          if (srcFile === relFile) continue;
          const srcStart = Number(r.src_start);
          const srcEnd = Number(r.src_end);
          const srcAbs = path.resolve(this.workspaceRoot, srcFile);
          if (!fs.existsSync(srcAbs)) continue;
          let srcRaw: string;
          try {
            const realSrc = fs.realpathSync(srcAbs);
            const relCheck = path.relative(rootReal, realSrc);
            if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
            srcRaw = fs.readFileSync(realSrc, 'utf8');
          } catch {
            continue;
          }
          const srcVisible = agentText(srcRaw);
          const srcLines = srcVisible.split('\n');
          for (const blk of documentBlocks(srcVisible)) {
            const isConstraint = blk.type === 'constraint';
            const isAcceptedDecision = blk.type === 'decision' && String(blk.attrs.status || '').toLowerCase() === 'accepted';
            if (!isConstraint && !isAcceptedDecision) continue;
            const blkLine1 = blk.line + 1;
            if (blkLine1 < srcStart || blkLine1 > srcEnd) continue;
            const rawApplies = typeof blk.attrs['applies-to'] === 'string' ? blk.attrs['applies-to'].trim() : '';
            if (!rawApplies) continue;
            const appliesTargets = rawApplies.split(',').map((t) => t.trim()).filter(Boolean);
            const matchesTarget = appliesTargets.some((t) => {
              const hashIdx = t.indexOf('#');
              const tf = hashIdx >= 0 ? resolvePath(srcFile, t.slice(0, hashIdx)) : resolvePath(srcFile, t);
              const frag = hashIdx >= 0 ? t.slice(hashIdx + 1) : '';
              if (tf !== relFile) return false;
              if (!frag) return true;
              const resolvedTargetId = `${tf}#${frag}`;
              return targetCandidates.has(resolvedTargetId) || resolvedTargetId === targetNodeId;
            });
            if (!matchesTarget) continue;

            const ruleId = typeof blk.attrs.id === 'string' && blk.attrs.id.trim() ? blk.attrs.id.trim() : blk.type;
            const dedupKey = `${srcFile}:${blkLine1}:${ruleId}`;
            if (seenCrossRuleKeys.has(dedupKey)) continue;
            seenCrossRuleKeys.add(dedupKey);

            // Extract inner body lines of the fenced block from agent-visible lines
            const bodyStart = blk.line + 1;
            const bodyEnd = blk.endLine > blk.line ? blk.endLine : blk.line + 1;
            const bodyText = srcLines.slice(bodyStart, bodyEnd).join('\n').trim();
            crossFileRuleSnippets.push(
              `<constraint id="${ruleId}" file="${srcFile}" line="${blkLine1}" applies-to="${targetNodeId}">\n${bodyText}\n</constraint>`,
            );
            recordCarriedRule({
              id: ruleId,
              kind: blk.type,
              file: srcFile,
              line: blkLine1,
              reason: `applies-to ${targetNodeId}`,
              target: targetNodeId,
            });
          }
        }
      }

      // Collect structured carried-rule metadata (R10 AC25) from agent-visible blocks in this file
      const visibleText = agentText(rawText);
      for (const blk of documentBlocks(visibleText)) {
        const isAcceptedDecision = blk.type === 'decision' && String(blk.attrs.status || '').toLowerCase() === 'accepted';
        if (!BINDING_KINDS.has(blk.type) && !isAcceptedDecision) continue;
        const id = typeof blk.attrs.id === 'string' && blk.attrs.id.trim() ? blk.attrs.id.trim() : blk.type;
        const scope = typeof blk.attrs.scope === 'string' ? blk.attrs.scope.trim().toLowerCase() : '';
        const appliesTo = typeof blk.attrs['applies-to'] === 'string' ? blk.attrs['applies-to'].trim() : '';
        const inHitSection = hits.some((h) => (blk.line + 1) >= h.startLine && (blk.line + 1) <= h.endLine);
        const targetsHit = appliesTo
          ? appliesTo.split(',').map((t) => t.trim()).some((t) => {
              const frag = t.startsWith('#') ? t.slice(1) : (t.includes('#') ? t.slice(t.indexOf('#') + 1) : t);
              return targetCandidates.has(`${relFile}#${frag}`) || targetCandidates.has(t);
            })
          : false;
        if (appliesTo && !inHitSection && !targetsHit) continue;
        if (scope === 'document' || (!appliesTo && !scope && (blk.type === 'agent' || blk.type === 'danger' || blk.type === 'non-goals'))) {
          recordCarriedRule({
            id,
            kind: blk.type,
            file: relFile,
            line: blk.line + 1,
            reason: `document scope in ${relFile}`,
          });
        } else if (inHitSection || targetsHit) {
          recordCarriedRule({
            id,
            kind: blk.type,
            file: relFile,
            line: blk.line + 1,
            reason: appliesTo ? `applies-to ${appliesTo}` : `section scope in ${relFile}`,
            ...(appliesTo ? { target: appliesTo } : {}),
          });
        }
      }

      const crossRulesBlock = crossFileRuleSnippets.join('\n');

      // Extract binding rules only (document-level + cross-file applies-to) for Pass 1 budgeting
      let rulesViewText = crossRulesBlock;
      let rulesTokens = crossRulesBlock ? estimateTokens(crossRulesBlock) : 0;
      if (totalBudget !== undefined) {
        const rulesOnly = agentView(rawText, {
          sections: ['__smd_rules_only_sentinel__'],
          exactSections: true,
          brief: true,
          lineRefs: options.lineRefs ?? true,
          file: relFile,
          readDocument: docReader,
        });
        const cleanedLines = rulesOnly.text
          .split('\n')
          .filter((l) => !/__smd_rules_only_sentinel__/.test(l) && !/^\[missing section/i.test(l.trim()));
        const cleaned = cleanedLines.join('\n').trim();
        const hasBindingBlock = /<(?:agent-instructions|constraint|danger|non-goals|decision)\b/i.test(cleaned);
        if (hasBindingBlock) {
          rulesViewText = crossRulesBlock ? `${crossRulesBlock}\n${cleaned}` : cleaned;
          rulesTokens = estimateTokens(rulesViewText);
        }
      }

      const plan: FilePlan = {
        relFile,
        rawText,
        hits,
        docReader,
        crossRulesBlock,
        rulesViewText,
        rulesTokens,
        admittedWhole: false,
        admittedQueries: [],
        admittedSections: [],
        admittedCount: 0,
        currentViewText: '',
        currentTokens: 0,
        omissionReceipts: [],
      };
      plans.push(plan);
      planByFile.set(relFile, plan);
    }

    // Pass 1: Reserve all binding rules across every retrieved file first.
    const totalRuleTokens = totalBudget !== undefined ? plans.reduce((acc, p) => acc + p.rulesTokens, 0) : 0;
    let bodyBudgetRemaining = totalBudget !== undefined ? Math.max(0, totalBudget - totalRuleTokens) : Infinity;

    // Pass 2 (R3, R5): Admit each returned section individually in rank order.
    const sections: ContextRankedSection[] = [];
    for (const s of rawSections) {
      const plan = planByFile.get(s.filePath);
      if (!plan) {
        sections.push({ ...s, delivered: false });
        continue;
      }

      const alreadyCovered = plan.admittedWhole
        || plan.admittedSections.some((a) => a.startLine <= s.startLine && a.endLine >= s.endLine);
      if (alreadyCovered) {
        sections.push({ ...s, delivered: true });
        continue;
      }

      const isWhole = s.headingLevel === 0 || !s.sectionSlug;
      const sQuery = s.sectionSlug || s.headingTitle;
      const candidateQueries = isWhole
        ? undefined
        : [...new Set([...plan.admittedQueries, sQuery].filter(Boolean))];

      const candidateView = agentView(plan.rawText, {
        ...(candidateQueries ? { sections: candidateQueries, exactSections: true } : {}),
        brief: options.brief,
        lineRefs: options.lineRefs ?? true,
        file: plan.relFile,
        readDocument: plan.docReader,
      });
      const candidateText = plan.crossRulesBlock
        ? `${plan.crossRulesBlock}\n${candidateView.text.trimEnd()}`
        : candidateView.text.trimEnd();
      const candidateTokens = candidateView.tokens + (plan.crossRulesBlock ? estimateTokens(plan.crossRulesBlock) : 0);
      const prevTokens = plan.admittedCount > 0 ? plan.currentTokens : plan.rulesTokens;
      const incrementalCost = Math.max(0, candidateTokens - prevTokens);

      if (totalBudget === undefined || incrementalCost <= bodyBudgetRemaining) {
        if (totalBudget !== undefined) {
          bodyBudgetRemaining = Math.max(0, bodyBudgetRemaining - incrementalCost);
        }
        plan.currentViewText = candidateText;
        plan.currentTokens = candidateTokens;
        plan.admittedCount++;
        plan.admittedSections.push(s);
        if (isWhole) plan.admittedWhole = true;
        else if (sQuery && !plan.admittedQueries.includes(sQuery)) plan.admittedQueries.push(sQuery);
        sections.push({ ...s, delivered: true });
      } else {
        plan.omissionReceipts.push(
          `[graph section omitted (budget): ${s.nodeId} L${s.startLine}-L${s.endLine} (score ${s.relevanceScore.toFixed(4)})]`,
        );
        sections.push({ ...s, delivered: false, omitted: 'budget' });
      }
    }

    for (const p of plans) {
      const topScore = p.hits[0]!.relevanceScore.toFixed(4);
      const edgeMeta = [...new Set(p.hits.flatMap((h) => h.traversedEdgeIds))];
      const edgeSuffix = edgeMeta.length ? ` · edges=${edgeMeta.join(',')}` : '';
      const header = `=== ${p.relFile} (score ${topScore}, min-hop ${Math.min(...p.hits.map((h) => h.depth))}${edgeSuffix}) ===`;

      if (p.admittedCount > 0) {
        const suffix = p.omissionReceipts.length ? `\n${p.omissionReceipts.join('\n')}` : '';
        blocks.push(`${header}\n${p.currentViewText}${suffix}`);
        usedTokens += p.currentTokens + (p.omissionReceipts.length ? estimateTokens(p.omissionReceipts.join('\n')) : 0);
      } else if (p.rulesViewText) {
        const suffix = p.omissionReceipts.length ? `\n${p.omissionReceipts.join('\n')}` : '';
        blocks.push(`${header}\n${p.rulesViewText}${suffix}`);
        usedTokens += p.rulesTokens + (p.omissionReceipts.length ? estimateTokens(p.omissionReceipts.join('\n')) : 0);
      } else if (p.omissionReceipts.length) {
        blocks.push(p.omissionReceipts.join('\n'));
        usedTokens += estimateTokens(p.omissionReceipts.join('\n'));
      }
    }

    if (totalBudget === undefined) {
      const text = blocks.length ? `${blocks.join('\n\n')}\n` : '';
      return { sections, text, tokens: usedTokens, candidateEdgeIds, carriedRules };
    }

    let text = blocks.length ? `${blocks.join('\n\n')}\n` : '';
    const finalTokens = estimateTokens(text);
    // AC6 / Q4: When binding rules alone exceed maxTokens, print all rules and end with the overflow line.
    if (totalRuleTokens > totalBudget || (finalTokens > totalBudget && totalRuleTokens > 0)) {
      let overflowTokens = finalTokens;
      for (let pass = 0; pass < 4; pass++) {
        const candidate = `${text}[budget: ≈${overflowTokens} of ${totalBudget} tokens, required content does not fit]\n`;
        const counted = estimateTokens(candidate);
        if (counted === overflowTokens) break;
        overflowTokens = counted;
      }
      text = `${text}[budget: ≈${overflowTokens} of ${totalBudget} tokens, required content does not fit]\n`;
      usedTokens = overflowTokens;
    } else {
      usedTokens = finalTokens;
    }
    return { sections, text, tokens: usedTokens, candidateEdgeIds, carriedRules };
  }

  /**
   * Record explicit feedback signals AND reconcile against any unreconciled `retrieval_evaluations` candidate edges
   * logged for `sessionId` (R2: each session's ignored candidates are counted at most once, and edges explicitly
   * scored in the session are never counted as ignored).
   */
  recordSessionFeedbackSync(
    sessionId: string,
    edgeFeedbackList: readonly EdgeSignal[],
    now = Date.now(),
    defaultSource: FeedbackSource = 'unknown',
  ): { explicit: FeedbackEventRecord[]; implicitDecay: FeedbackEventRecord[] } {
    const conn = this.open();
    const explicit = this.recordFeedbackSync(sessionId, edgeFeedbackList, now, defaultSource);
    const evalRows = conn
      .prepare('SELECT eval_id, results_json FROM retrieval_evaluations WHERE session_id = ? AND reconciled = 0 AND revoked = 0')
      .all(sessionId);
    if (!evalRows.length) return { explicit, implicitDecay: [] };

    // Exclude all edges explicitly scored in this session (across this and any earlier calls)
    const scoredRows = conn
      .prepare('SELECT DISTINCT edge_id FROM feedback_events WHERE session_id = ? AND revoked = 0')
      .all(sessionId);
    const explicitIds = new Set<string>([
      ...scoredRows.map((r) => String(r.edge_id)),
      ...edgeFeedbackList.map((e) => e.edgeId),
    ]);
    const candidateSet = new Set<string>();
    for (const r of evalRows) {
      try {
        const parsed = JSON.parse(String(r.results_json || '[]')) as Array<{ edges?: string[] }>;
        for (const item of parsed) {
          for (const eid of item.edges ?? []) {
            if (eid && !explicitIds.has(eid)) candidateSet.add(eid);
          }
        }
      } catch { /* ignore malformed historical telemetry */ }
    }

    // Mark these evaluation rows reconciled so repeated feedback calls in the same session never recount them
    conn.prepare('UPDATE retrieval_evaluations SET reconciled = 1 WHERE session_id = ? AND reconciled = 0').run(sessionId);

    if (!candidateSet.size) return { explicit, implicitDecay: [] };

    // Pass empty `citedEdgeIds` for the untouched candidate subset so each untouched edge increments `ignore_streak`
    const implicitDecay = this.recordCandidateOutcomeSync(sessionId, [...candidateSet], [], now);
    return { explicit, implicitDecay };
  }

  /**
   * `smd inspect <file_path>`: returns intra-document hierarchy (`PARENT_OF`, `NEXT_SECTION`) and top weighted
   * cross-document links touching `filePath`.
   */
  inspectFile(filePath: string, topCrossLimit = 15): FileInspectionResult {
    const conn = this.open();
    const relPath = this.normalizeWorkspaceFile(filePath);
    const fileRow = conn.prepare('SELECT file_path FROM files WHERE file_path = ?').get(relPath);

    const sectionRows = conn.prepare(
      `SELECT node_id, heading_level, heading_title, section_slug, start_line, end_line, content_hash
       FROM nodes WHERE file_path = ? ORDER BY start_line ASC, heading_level ASC`,
    ).all(relPath);

    const intraRows = conn.prepare(
      `SELECT e.edge_id, e.source_id, e.target_id, e.edge_type, e.current_weight
       FROM edges e
       JOIN nodes ns ON e.source_id = ns.node_id
       JOIN nodes nt ON e.target_id = nt.node_id
       WHERE ns.file_path = ? AND nt.file_path = ?
       ORDER BY ns.start_line ASC, e.current_weight DESC`,
    ).all(relPath, relPath);

    const crossRows = conn.prepare(
      `SELECT
          e.edge_id, e.source_id, e.target_id, e.edge_type,
          e.base_weight, e.current_weight, e.reinforcement_count, e.decay_count,
          ns.file_path AS src_file, ns.heading_title AS src_title,
          nt.file_path AS dst_file, nt.heading_title AS dst_title
       FROM edges e
       JOIN nodes ns ON e.source_id = ns.node_id
       JOIN nodes nt ON e.target_id = nt.node_id
       WHERE (ns.file_path = ? AND nt.file_path != ?)
          OR (nt.file_path = ? AND ns.file_path != ?)
       ORDER BY e.current_weight DESC, e.edge_id ASC
       LIMIT ?`,
    ).all(relPath, relPath, relPath, relPath, topCrossLimit);

    return {
      filePath: relPath,
      tracked: Boolean(fileRow),
      sections: sectionRows.map((r) => ({
        nodeId: String(r.node_id),
        headingLevel: Number(r.heading_level),
        headingTitle: String(r.heading_title),
        sectionSlug: String(r.section_slug),
        startLine: Number(r.start_line),
        endLine: Number(r.end_line),
        contentHash: String(r.content_hash),
      })),
      intraEdges: intraRows.map((r) => ({
        edgeId: String(r.edge_id),
        sourceId: String(r.source_id),
        targetId: String(r.target_id),
        edgeType: String(r.edge_type),
        currentWeight: roundWeight(Number(r.current_weight)),
      })),
      crossDocumentEdges: crossRows.map((r) => {
        const outgoing = String(r.src_file) === relPath;
        return {
          edgeId: String(r.edge_id),
          direction: outgoing ? 'outgoing' : 'incoming',
          sourceId: String(r.source_id),
          targetId: String(r.target_id),
          peerFilePath: outgoing ? String(r.dst_file) : String(r.src_file),
          peerHeadingTitle: outgoing ? String(r.dst_title) : String(r.src_title),
          edgeType: String(r.edge_type),
          baseWeight: roundWeight(Number(r.base_weight)),
          currentWeight: roundWeight(Number(r.current_weight)),
          reinforcementCount: Number(r.reinforcement_count ?? 0),
          decayCount: Number(r.decay_count ?? 0),
        };
      }),
    };
  }

  /**
   * Build a lookup map of adaptive `current_weight` values for a specific file's sections & external references
   * so the VS Code `Preview | Graph` tab renders live learned weights when `.semantic-md/graph.db` exists.
   */
  visualWeightOverridesForFile(filePath: string, sourceText: string): Map<string, number> {
    const overrides = new Map<string, number>();
    if (!fs.existsSync(this.dbPath) || !isSqliteAvailable()) return overrides;
    const conn = this.open();
    const relPath = this.normalizeWorkspaceFile(filePath);

    // Map `node_id` -> visual key (`doc:root` or `sec:<zeroLine>`)
    const parsed = parseAdaptiveDocument(relPath, sourceText);
    const nodeIdToVisualKey = new Map<string, string>();
    for (const n of parsed.nodes) {
      if (n.headingLevel === 0) nodeIdToVisualKey.set(n.nodeId, 'doc:root');
      else nodeIdToVisualKey.set(n.nodeId, `sec:${n.startLine - 1}`);
    }

    const rows = conn.prepare(
      `SELECT e.source_id, e.target_id, e.edge_type, e.current_weight, nt.file_path AS dst_file
       FROM edges e
       JOIN nodes ns ON e.source_id = ns.node_id
       JOIN nodes nt ON e.target_id = nt.node_id
       WHERE ns.file_path = ?`,
    ).all(relPath);

    for (const r of rows) {
      const fromVis = nodeIdToVisualKey.get(String(r.source_id));
      if (!fromVis) continue;
      const w = roundWeight(Number(r.current_weight));
      const dstId = String(r.target_id);
      const dstFile = String(r.dst_file);
      const type = String(r.edge_type);
      const toVis = nodeIdToVisualKey.get(dstId);
      if (toVis) {
        overrides.set(`${fromVis}\0${toVis}\0${type}`, w);
        overrides.set(`${fromVis}->${toVis}`, w);
      } else if (dstFile !== relPath) {
        const base = path.posix.basename(dstFile);
        overrides.set(`${fromVis}->ext:${base}`, w);
        overrides.set(`${fromVis}->ext:${dstFile}`, w);
      }
    }
    return overrides;
  }
}

/**
 * Safe helper for UI callers (such as VS Code Preview): reads live weights from `.semantic-md/graph.db` if one exists
 * for `filePath` and `node:sqlite` is supported by the host, returning an empty Map otherwise.
 */
export function tryLoadVisualWeights(filePath: string, sourceText: string): Map<string, number> {
  try {
    if (!isSqliteAvailable()) return new Map();
    const root = discoverGraphWorkspaceRoot(filePath, { initIfMissing: false });
    if (!root) return new Map();
    const dbFile = resolveGraphDbPath(root);
    if (!fs.existsSync(dbFile)) return new Map();
    const engine = new AdaptiveGraphEngine(root, { dbPath: dbFile });
    try {
      return engine.visualWeightOverridesForFile(filePath, sourceText);
    } finally {
      engine.close();
    }
  } catch {
    return new Map();
  }
}

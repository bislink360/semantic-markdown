import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Args } from '../cliOptions';
import { normalizeFeedbackSource, parseFeedbackSignal, type FeedbackSource } from '../core/adaptiveGraphModel';
import { normalizePath } from '../core/paths';
import {
  AdaptiveGraphEngine,
  discoverGraphWorkspaceRoot,
  isSqliteAvailable,
  resolveGraphDbPath,
} from '../services/adaptiveGraphStore';

export const GRAPH_HELP = `Adaptive Semantic Graph (SQLite WAL knowledge graph in .semantic-md/graph.db):
  smd graph init [--dir <root>] [--json]
      Initialize .semantic-md/graph.db in the project root and run initial bootstrap crawl.
  smd graph index [--force] [--reset-weights] [--dir <root>] [--json]
      Incremental hash-based sync, or zero-downtime shadow-table atomic rebuild (--force).
  smd graph query "<search_or_node_id>" [--hops 2] [--top-k 8] [--min-weight 0.25] [--bidirectional] [--context] [--max-tokens 2000] [--no-seed] [--brief] [--session <id>] [--json]
      Retrieve top-K ranked sections via best-first weighted traversal (--context projects rule-carrying agent views; pass --max-tokens 0 for unlimited).
  smd graph feedback --edge <id[,id...]> --signal <accepted|edited|rejected|+1|-1> [--source validation|review|agent|unknown] [--session <id>] [--json]
      Record feedback with provenance (default agent-source policy: positive agent signals do not raise an edge above base_weight until a validation or review signal arrives).
  smd graph replay [--dir <root>] [--json]
      Recompute all edge weights deterministically from base_weight and non-revoked feedback_events.
  smd graph revert --session <id> [--dir <root>] [--json]
      Revoke a session's feedback and ignore-streak effects and replay remaining valid sessions.
  smd graph inspect <file_path> [--top-k 15] [--json]
      Output intra-document heading hierarchy and top cross-document weighted links.
  smd graph info [--dir <root>] [--json]
      Print the stored smd version, schema version, graph parameters, and table counts in graph.db.
`;

export interface GraphCommandIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIo: GraphCommandIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => console.error(text),
};

function parsePositiveInt(raw: string | undefined, flag: string, fallback: number, max: number): number | string {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw.trim())) return `${flag} expects a positive integer (got "${raw}").`;
  const val = Number(raw.trim());
  if (val < 1 || val > max) return `${flag} must be between 1 and ${max} (got ${val}).`;
  return val;
}

function parseFloatInRange(raw: string | undefined, flag: string, fallback: number, min: number, max: number): number | string {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed || Number.isNaN(Number(trimmed))) return `${flag} expects a number between ${min} and ${max} (got "${raw}").`;
  const val = Number(trimmed);
  if (val < min || val > max) return `${flag} must be between ${min} and ${max} (got ${val}).`;
  return val;
}

function resolveWorkspaceOrFail(startPath: string, initIfMissing: boolean): { root: string; dbPath: string } | string {
  const root = discoverGraphWorkspaceRoot(startPath, { initIfMissing });
  if (!root) {
    return 'No .semantic-md/graph.db workspace found. Run "smd graph init" (or "smd init --graph") first.';
  }
  const dbPath = resolveGraphDbPath(root);
  if (!initIfMissing && !fs.existsSync(dbPath)) {
    return `No graph database at ${dbPath}. Run "smd graph init" first.`;
  }
  return { root, dbPath };
}

export function runGraphInit(args: Args, io: GraphCommandIo = defaultIo): number {
  const startDir = args.values.get('--dir')?.[0] ?? args.positional[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, true);
  if (typeof resolved === 'string') {
    io.err(resolved);
    return 1;
  }
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const summary = engine.reindexWorkspace({ force: true, resetWeights: false });
    for (const w of summary.warnings ?? []) io.err(`[smd graph] warning: ${w}\n`);
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(summary, null, 2) + '\n');
    } else {
      io.out(`Initialized ${summary.dbPath} (${summary.filesIndexed} files, ${summary.totalNodes} sections, ${summary.totalEdges} edges in ${summary.durationMs} ms).\n`);
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphIndex(args: Args, io: GraphCommandIo = defaultIo): number {
  const startDir = args.values.get('--dir')?.[0] ?? args.positional[0] ?? process.cwd();
  const force = args.flags.has('--force');
  const resetWeights = args.flags.has('--reset-weights');
  const resolved = resolveWorkspaceOrFail(startDir, true);
  if (typeof resolved === 'string') {
    io.err(resolved);
    return 1;
  }
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const summary = engine.reindexWorkspace({ force, resetWeights });
    for (const w of summary.warnings ?? []) io.err(`[smd graph] warning: ${w}\n`);
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(summary, null, 2) + '\n');
    } else {
      io.out(
        `[${summary.mode}] ${summary.dbPath}: ${summary.filesIndexed} indexed, ${summary.filesSkipped} unchanged, ${summary.filesRemoved} removed · ` +
        `${summary.totalNodes} sections, ${summary.totalEdges} edges (${summary.preservedWeights} learned weights preserved) in ${summary.durationMs} ms.\n`,
      );
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphQuery(queryText: string | undefined, args: Args, io: GraphCommandIo = defaultIo): number {
  if (!queryText || !queryText.trim()) {
    io.err('Usage: smd graph query "<search_or_node_id>" [--hops 2] [--top-k 8] [--min-weight 0.25] [--context] [--max-tokens 2000] [--no-seed] [--json]');
    return 1;
  }
  const hops = parsePositiveInt(args.values.get('--hops')?.[0], '--hops', 2, 6);
  if (typeof hops === 'string') { io.err(hops); return 1; }
  const topK = parsePositiveInt(args.values.get('--top-k')?.[0], '--top-k', 8, 100);
  if (typeof topK === 'string') { io.err(topK); return 1; }
  const minWeight = parseFloatInRange(args.values.get('--min-weight')?.[0], '--min-weight', 0.25, 0, 1);
  if (typeof minWeight === 'string') { io.err(minWeight); return 1; }
  const rawMaxTokens = args.values.get('--max-tokens')?.[0];
  let maxTokens: number | undefined;
  if (rawMaxTokens !== undefined) {
    if (rawMaxTokens.trim() === '0') {
      maxTokens = undefined;
    } else {
      const parsed = parsePositiveInt(rawMaxTokens, '--max-tokens', 2000, 200_000);
      if (typeof parsed === 'string') { io.err(parsed); return 1; }
      maxTokens = parsed;
    }
  }

  const startDir = args.values.get('--dir')?.[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }

  const wantContext = args.flags.has('--context') || rawMaxTokens !== undefined;
  const effectiveMaxTokens = wantContext && rawMaxTokens === undefined ? 2000 : maxTokens;
  const includeSeeds = args.flags.has('--no-seed') ? false : undefined;
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    if (wantContext) {
      const projected = engine.retrieveContextViewSync(queryText, {
        hops,
        topK,
        minWeight,
        bidirectional: args.flags.has('--bidirectional'),
        sessionId: args.values.get('--session')?.[0],
        maxTokens: effectiveMaxTokens,
        brief: args.flags.has('--brief'),
        lineRefs: !args.flags.has('--no-lines'),
        ...(includeSeeds !== undefined ? { includeSeeds } : {}),
      });
      if (args.flags.has('--json')) {
        io.out(JSON.stringify(projected, null, 2) + '\n');
        return 0;
      }
      if (!projected.sections.length) {
        io.err(`[smd] No related sections matched "${queryText}" (min-weight ${minWeight}, hops ${hops}).`);
        return 1;
      }
      io.out(projected.text);
      io.err(`[smd] adaptive graph context: ${projected.sections.length} section(s) · ≈${projected.tokens} tokens`);
      return 0;
    }

    const results = engine.retrieveContextSync(queryText, {
      hops,
      topK,
      minWeight,
      bidirectional: args.flags.has('--bidirectional'),
      sessionId: args.values.get('--session')?.[0],
      ...(includeSeeds !== undefined ? { includeSeeds } : {}),
    });
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(results, null, 2) + '\n');
      return 0;
    }
    if (!results.length) {
      io.err(`[smd] No related sections matched "${queryText}" (min-weight ${minWeight}, hops ${hops}).`);
      return 1;
    }
    for (const r of results) {
      const edgesNote = r.traversedEdgeIds.length ? `  edges=[${r.traversedEdgeIds.join(',')}]` : '';
      io.out(`${r.relevanceScore.toFixed(4)}  [hop ${r.depth}]  ${r.nodeId} (L${r.startLine}-L${r.endLine}) — ${r.headingTitle}${edgesNote}\n`);
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphFeedback(args: Args, io: GraphCommandIo = defaultIo): number {
  const rawEdges = (args.values.get('--edge') ?? [])
    .flatMap((e) => e.split(','))
    .map((e) => e.trim())
    .filter(Boolean);
  const rawSignal = args.values.get('--signal')?.[0]?.trim();
  if (!rawEdges.length || !rawSignal) {
    io.err('Usage: smd feedback --edge <edge_id[,edge_id...]> --signal <accepted|edited|rejected|+1|-1> [--session <id>] [--json]');
    return 1;
  }
  const signal = parseFeedbackSignal(rawSignal);
  if (signal === undefined) {
    io.err(`--signal expects accepted, edited, rejected, ignored, or a non-zero number in [-1.0, +1.0] (got "${rawSignal}").`);
    return 1;
  }

  const startDir = args.values.get('--dir')?.[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }

  const explicitSession = args.values.get('--session')?.[0]?.trim();
  const sessionId = explicitSession || `cli-${Date.now()}`;
  const rawSource = args.values.get('--source')?.[0]?.trim();
  const source: FeedbackSource = rawSource ? normalizeFeedbackSource(rawSource) : 'unknown';
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const signals = rawEdges.map((edgeId) => ({ edgeId, signal, source }));
    const outcome = explicitSession
      ? engine.recordSessionFeedbackSync(sessionId, signals, Date.now(), source)
      : { explicit: engine.recordFeedbackSync(sessionId, signals, Date.now(), source), implicitDecay: [] };

    if (!outcome.explicit.length) {
      io.err(`Edge "${rawEdges.join(',')}" not found in ${resolved.dbPath}.`);
      return 1;
    }
    if (args.flags.has('--json')) {
      io.out(
        JSON.stringify(
          rawEdges.length === 1 && !outcome.implicitDecay.length ? outcome.explicit[0] : outcome,
          null,
          2,
        ) + '\n',
      );
    } else {
      for (const ev of outcome.explicit) {
        io.out(`Updated edge ${ev.edgeId} (${ev.sourceId} -> ${ev.targetId}): ${ev.previousWeight.toFixed(4)} -> ${ev.newWeight.toFixed(4)} (signal ${ev.signal >= 0 ? '+' : ''}${ev.signal}).\n`);
      }
      if (outcome.implicitDecay.length) {
        io.out(`Implicit ignore-streak decay applied to ${outcome.implicitDecay.length} untouched session candidate edge(s).\n`);
      }
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphInspect(targetFile: string | undefined, args: Args, io: GraphCommandIo = defaultIo): number {
  if (!targetFile) {
    io.err('Usage: smd inspect <file_path> [--top-k 15] [--json]');
    return 1;
  }
  const topK = parsePositiveInt(args.values.get('--top-k')?.[0], '--top-k', 15, 200);
  if (typeof topK === 'string') { io.err(topK); return 1; }

  const startDir = args.values.get('--dir')?.[0] ?? path.resolve(targetFile);
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }

  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const info = engine.inspectFile(path.resolve(targetFile), topK);
    if (!info.tracked) {
      io.err(`File "${info.filePath}" is not indexed in ${resolved.dbPath}. Run "smd graph index" first.`);
      return 1;
    }
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(info, null, 2) + '\n');
      return 0;
    }
    io.out(`File: ${info.filePath} (${info.sections.length} section nodes)\n\nHierarchy:\n`);
    for (const s of info.sections) {
      const indent = '  '.repeat(Math.max(0, s.headingLevel));
      const tag = s.headingLevel === 0 ? '[ROOT]' : `[H${s.headingLevel}]`;
      io.out(`${indent}${tag} ${s.headingTitle}  (${s.nodeId}, L${s.startLine}-L${s.endLine})\n`);
    }
    io.out(`\nTop Cross-Document Weighted Links (${info.crossDocumentEdges.length}):\n`);
    if (!info.crossDocumentEdges.length) {
      io.out('  (none)\n');
    } else {
      for (const e of info.crossDocumentEdges) {
        const dirArrow = e.direction === 'outgoing' ? '-->' : '<--';
        io.out(`  [${e.edgeId}] w=${e.currentWeight.toFixed(4)} (base=${e.baseWeight.toFixed(2)}, +${e.reinforcementCount}/-${e.decayCount})  ${e.edgeType}  ${dirArrow}  ${e.peerFilePath} ("${e.peerHeadingTitle}")\n`);
      }
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

/**
 * When `.semantic-md/graph.db` exists for `filePath`, returns a compact ranked cross-document neighbor block
 * (`SEMANTIC`, `SHARES_CONCEPT`, and learned `REFERENCES` links) to enrich `smd read --follow` and MCP `read`.
 * Returns `''` whenever `.semantic-md/graph.db` is absent or holds no cross-file neighbors.
 */
export function adaptiveFollowAppendix(
  filePath: string,
  selectedSections?: readonly string[],
  options: {
    hops?: number;
    topK?: number;
    bidirectional?: boolean;
    rootLimit?: string;
    allowFile?: (absPath: string) => boolean;
  } = {},
): string {
  if (!isSqliteAvailable()) return '';
  const absFile = path.resolve(filePath);
  const root = options.rootLimit
    ? (fs.existsSync(resolveGraphDbPath(options.rootLimit)) ? path.resolve(options.rootLimit) : null)
    : discoverGraphWorkspaceRoot(absFile, { initIfMissing: false });
  if (!root || !fs.existsSync(resolveGraphDbPath(root))) return '';

  const relDoc = normalizePath(path.relative(root, absFile));
  if (!relDoc || relDoc.startsWith('..')) return '';

  const engine = new AdaptiveGraphEngine(root);
  try {
    const seeds: string[] = [];
    if (selectedSections?.length) {
      for (const sec of selectedSections) {
        const slug = sec.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
        if (slug) seeds.push(`${relDoc}#${slug}`);
      }
    }
    seeds.push(relDoc);

    const neighbors = engine
      .retrieveContextSync(seeds, {
        hops: options.hops ?? 2,
        topK: options.topK ?? 6,
        minWeight: 0.30,
        bidirectional: options.bidirectional ?? true,
        includeSeeds: false,
      })
      .filter((n) => {
        if (n.filePath === relDoc) return false;
        if (!options.allowFile) return true;
        return options.allowFile(path.resolve(root, n.filePath));
      });

    if (!neighbors.length) return '';
    const lines = neighbors.slice(0, 5).map((n) => {
      const edges = n.traversedEdgeIds.length ? ` [edges: ${n.traversedEdgeIds.join(',')}]` : '';
      const readHint = n.sectionSlug ? ` — smd agent ${n.filePath} --section "${n.headingTitle}"` : ` — smd read ${n.filePath}`;
      return `- ${n.nodeId} (L${n.startLine}-L${n.endLine}, score ${n.relevanceScore.toFixed(3)}, hop ${n.depth})${edges}${readHint}`;
    });
    return `\nAdaptive semantic graph neighbors (.semantic-md/graph.db):\n${lines.join('\n')}\n`;
  } catch {
    return '';
  } finally {
    engine.close();
  }
}

export function runGraphInfo(args: Args, io: GraphCommandIo = defaultIo): number {
  const startDir = args.values.get('--dir')?.[0] ?? args.positional[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const info = engine.getGraphInfo();
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(info, null, 2) + '\n');
    } else {
      io.out(`Graph DB: ${info.dbPath}\n`);
      io.out(`smd version: ${info.smdVersion} · schema version: ${info.schemaVersion}\n`);
      io.out(`Counts: ${info.counts.files} files, ${info.counts.nodes} nodes, ${info.counts.edges} edges, ${info.counts.feedbackEvents} feedback events\n`);
      io.out(`Parameters: ${JSON.stringify(info.config)}\n`);
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphReplay(args: Args, io: GraphCommandIo = defaultIo): number {
  const startDir = args.values.get('--dir')?.[0] ?? args.positional[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const res = engine.replayFeedbackSync();
    if (args.flags.has('--json')) io.out(JSON.stringify(res, null, 2) + '\n');
    else io.out(`Replayed ${res.replayedEvents} feedback event(s) across ${res.updatedEdges} edge(s).\n`);
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphRevert(args: Args, io: GraphCommandIo = defaultIo): number {
  const sessionId = args.values.get('--session')?.[0]?.trim() || args.positional[0]?.trim();
  if (!sessionId) {
    io.err('Usage: smd graph revert --session <id> [--dir <root>] [--json]');
    return 1;
  }
  const startDir = args.values.get('--dir')?.[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const res = engine.revertSessionFeedbackSync(sessionId);
    if (args.flags.has('--json')) io.out(JSON.stringify({ sessionId, ...res }, null, 2) + '\n');
    else io.out(`Reverted session "${sessionId}": revoked ${res.revokedEvents} event(s), replayed ${res.replayedEvents} event(s) across ${res.updatedEdges} edge(s).\n`);
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    engine.close();
  }
}

export function runGraphSubcommand(args: Args, io: GraphCommandIo = defaultIo): number {
  const [sub, ...rest] = args.positional;
  const subArgs: Args = { ...args, positional: rest };
  switch (sub) {
    case 'init':
      return runGraphInit(subArgs, io);
    case 'index':
      return runGraphIndex(subArgs, io);
    case 'query':
      return runGraphQuery(rest[0], subArgs, io);
    case 'feedback':
      return runGraphFeedback(subArgs, io);
    case 'replay':
      return runGraphReplay(subArgs, io);
    case 'revert':
      return runGraphRevert(subArgs, io);
    case 'inspect':
      return runGraphInspect(rest[0], subArgs, io);
    case 'info':
      return runGraphInfo(subArgs, io);
    case undefined:
    case 'help':
      io.out(GRAPH_HELP);
      return 0;
    default:
      io.err(`Unknown graph subcommand "${sub}". Expected: init, index, query, feedback, replay, revert, inspect, info.\n\n${GRAPH_HELP}`);
      return 1;
  }
}

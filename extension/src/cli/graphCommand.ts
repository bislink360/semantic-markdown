import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Args } from '../cliOptions';
import {
  AdaptiveGraphEngine,
  discoverGraphWorkspaceRoot,
  resolveGraphDbPath,
} from '../services/adaptiveGraphStore';

export const GRAPH_HELP = `Adaptive Semantic Graph (SQLite WAL knowledge graph in .semantic-md/graph.db):
  smd graph init [--dir <root>] [--json]
      Initialize .semantic-md/graph.db in the project root and run initial bootstrap crawl.
  smd graph index [--force] [--reset-weights] [--dir <root>] [--json]
      Incremental hash-based sync, or zero-downtime shadow-table atomic rebuild (--force).
  smd graph query "<search_or_node_id>" [--hops 2] [--top-k 10] [--min-weight 0.25] [--bidirectional] [--session <id>] [--json]
      Retrieve top-K ranked related sections across the repository via Recursive CTE weighted traversal.
  smd graph feedback --edge <edge_id> --signal <+1|-1> [--session <id>] [--json]
      Record explicit reinforcement (+1) or decay (-1) feedback on an edge.
  smd graph inspect <file_path> [--top-k 15] [--json]
      Output intra-document heading hierarchy and top cross-document weighted links.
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
    io.err('Usage: smd graph query "<search_or_node_id>" [--hops 2] [--top-k 10] [--min-weight 0.25] [--json]');
    return 1;
  }
  const hops = parsePositiveInt(args.values.get('--hops')?.[0], '--hops', 2, 6);
  if (typeof hops === 'string') { io.err(hops); return 1; }
  const topK = parsePositiveInt(args.values.get('--top-k')?.[0], '--top-k', 10, 100);
  if (typeof topK === 'string') { io.err(topK); return 1; }
  const minWeight = parseFloatInRange(args.values.get('--min-weight')?.[0], '--min-weight', 0.25, 0, 1);
  if (typeof minWeight === 'string') { io.err(minWeight); return 1; }

  const startDir = args.values.get('--dir')?.[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }

  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const results = engine.retrieveContextSync(queryText, {
      hops,
      topK,
      minWeight,
      bidirectional: args.flags.has('--bidirectional'),
      sessionId: args.values.get('--session')?.[0],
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
  const edgeId = args.values.get('--edge')?.[0]?.trim();
  const rawSignal = args.values.get('--signal')?.[0]?.trim();
  if (!edgeId || !rawSignal) {
    io.err('Usage: smd feedback --edge <edge_id> --signal <+1|-1> [--session <id>] [--json]');
    return 1;
  }
  const signal = parseFloatInRange(rawSignal, '--signal', 0, -1, 1);
  if (typeof signal === 'string') { io.err(signal); return 1; }
  if (signal === 0) { io.err('--signal must be non-zero in [-1.0, +1.0].'); return 1; }

  const startDir = args.values.get('--dir')?.[0] ?? process.cwd();
  const resolved = resolveWorkspaceOrFail(startDir, false);
  if (typeof resolved === 'string') { io.err(resolved); return 1; }

  const sessionId = args.values.get('--session')?.[0] || `cli-${Date.now()}`;
  const engine = new AdaptiveGraphEngine(resolved.root, { dbPath: resolved.dbPath });
  try {
    const events = engine.recordFeedbackSync(sessionId, [{ edgeId, signal }]);
    if (!events.length) {
      io.err(`Edge "${edgeId}" not found in ${resolved.dbPath}.`);
      return 1;
    }
    const ev = events[0]!;
    if (args.flags.has('--json')) {
      io.out(JSON.stringify(ev, null, 2) + '\n');
    } else {
      io.out(`Updated edge ${ev.edgeId} (${ev.sourceId} -> ${ev.targetId}): ${ev.previousWeight.toFixed(4)} -> ${ev.newWeight.toFixed(4)} (signal ${ev.signal >= 0 ? '+' : ''}${ev.signal}).\n`);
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
    case 'inspect':
      return runGraphInspect(rest[0], subArgs, io);
    case undefined:
    case 'help':
      io.out(GRAPH_HELP);
      return 0;
    default:
      io.err(`Unknown graph subcommand "${sub}". Expected: init, index, query, feedback, inspect.\n\n${GRAPH_HELP}`);
      return 1;
  }
}

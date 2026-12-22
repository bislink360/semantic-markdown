import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentView, outline, parseSelector, SelectorError, type Diagnostic, type Selector } from './core';
import { normalizeFeedbackSource, parseFeedbackSignal } from './core/adaptiveGraphModel';
import { adaptiveFollowAppendix } from './cli/graphCommand';
import { AdaptiveGraphEngine, isSqliteAvailable, resolveGraphDbPath } from './services/adaptiveGraphStore';
import { loadRuleConfig, type LoadedConfig } from './config';
import { loadMermaidParser } from './mermaidLoader';
import { runContractQuery, runWorkspaceQuery } from './services/query';
import { withStderrConsole } from './jsonrpc';
import { McpServer, serveLines, ToolError, type McpTool, type ToolInputSchema } from './mcpProtocol';
import { revisionOf, suggestTool, writeTools } from './mcpWrite';
import { contractSummary, contractText, withheldNote } from './queryCommand';
import { readDocument, READ_BUDGET, READ_MODES, type ReadMode } from './readView';
import { collect, diagnose, existsFrom, isInside, querySummary, queryText, read, readerFor, taskLine, taskRows, taskSummary } from './workspace';

/**
 * `smd mcp`: the reading tools of the CLI as a Model Context Protocol server, so agents can query .smd
 * documents without shell access. Every path is resolved against the root folder; paths outside it
 * (including through symbolic links) are refused, and only .smd files are read.
 */

export interface McpServerSettings {
  /** Folder that paths are resolved against; nothing outside it is read. */
  root: string;
  /** `off`: every read shows a pointer instead of the :::agent blocks of included files (4.1.0, a host setting). */
  includedInstructions?: 'carry' | 'off';
  version: string;
  /** List the 1.x reading tools (outline, section, agent) too. */
  legacyTools?: boolean;
  /** Add the write tools (check_task, set_status, add_decision). */
  allowWrite?: boolean;
  /** Add the `suggest` tool, which proposes changes as `:::suggestion` blocks. */
  allowSuggest?: boolean;
  /** List the `graph` tool in `tools/list` (it is always callable via `tools/call`). */
  allowGraph?: boolean;
}

/** Paths inside one folder, resolved and checked. */
export class Sandbox {
  readonly root: string;
  private readonly realRoot: string;
  /** View options the host fixed when it started the server, applied to every read. */
  readonly view: { includedInstructions?: 'carry' | 'off' };

  constructor(root: string, view: { includedInstructions?: 'carry' | 'off' } = {}) {
    this.root = path.resolve(root);
    this.realRoot = fs.realpathSync(this.root);
    this.view = view;
  }

  /** An existing file or folder inside the root. Throws a ToolError otherwise. */
  resolve(p: string): string {
    const target = path.resolve(this.root, p);
    if (!isInside(this.root, target)) throw new ToolError(`Path is outside the root folder (${this.root}): ${p}`);
    if (!fs.existsSync(target)) throw new ToolError(`Not found: ${p}`);
    if (!isInside(this.realRoot, fs.realpathSync(target))) throw new ToolError(`Path is outside the root folder (${this.root}): ${p}`);
    return target;
  }

  /** One .smd file inside the root. */
  document(p: string): string {
    const file = this.resolve(p);
    if (!fs.statSync(file).isFile() || !file.endsWith('.smd')) throw new ToolError(`Not a .smd file: ${p}`);
    return file;
  }

  /** The .smd files in these files and folders (default: the whole root). */
  documents(paths: string[] | undefined): string[] {
    const targets = paths?.length ? paths : ['.'];
    const files = targets.flatMap((p) => collect(this.resolve(p))).filter((f) => this.contains(f));
    if (!files.length) throw new ToolError(`No .smd files found in: ${targets.join(', ')}`);
    return [...new Set(files)];
  }

  /** `docs/plan.smd`: a path relative to the root, with forward slashes. */
  name(file: string): string {
    return path.relative(this.root, file).split(path.sep).join('/') || '.';
  }

  /** Reader for code embeds and includes: files inside the root, never dotfiles/dotdirs, also after following links. */
  reader(file: string): (rel: string) => string | undefined {
    const dir = path.dirname(path.resolve(file));
    const base = readerFor(file, [this.root, this.realRoot]);
    return (rel: string): string | undefined => {
      if (hasDotSegment(rel)) return undefined;
      const target = path.resolve(dir, rel);
      if (hasDotSegment(path.relative(this.root, target))) return undefined;
      try {
        const real = fs.realpathSync.native(target);
        if (hasDotSegment(path.relative(this.realRoot, real))) return undefined;
      } catch {
        return undefined;
      }
      return base(rel);
    };
  }

  /** Confined link-target existence check for validation inside the root. */
  fileExists(file: string): (rel: string) => boolean {
    return existsFrom(file, [this.root, this.realRoot]);
  }

  /** Whether an absolute path resolves to a regular `.smd`/`.md` file strictly inside the sandbox root. */
  allows(file: string): boolean {
    try {
      return /\.(?:smd|md)$/i.test(file) && fs.existsSync(file) && isInside(this.realRoot, fs.realpathSync(file));
    } catch {
      return false;
    }
  }

  private contains(file: string): boolean {
    return file.endsWith('.smd') && isInside(this.realRoot, fs.realpathSync(file));
  }
}

function hasDotSegment(p: string): boolean {
  return p.split(/[/\\]+/).some((seg) => seg.length > 1 && seg.startsWith('.') && seg !== '..');
}

const FILE = { type: 'string', description: 'Path of a .smd file, relative to the root folder.' } as const;
const PATHS = { type: 'array', items: { type: 'string' }, description: 'Files/folders; default all.' } as const;
const BRIEF = { type: 'boolean', description: 'Condense diagrams, long code, done tasks.' } as const;
const SHORT_BRIEF = { type: 'boolean', description: 'Condense long blocks.' } as const;
/** The 2.5 tools: short descriptions, since every session pays for tools/list. */
const SHORT_FILE = { type: 'string', description: 'Path under the root.' } as const;

function schema(properties: ToolInputSchema['properties'], required: string[] = []): ToolInputSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const READ_ONLY_SHORT = { readOnlyHint: true };

export interface SmdToolOptions {
  /** List the 1.x tools outline, section and agent too (they can always be called). */
  legacyTools?: boolean;
  /** Add the write tools check_task, set_status and add_decision. */
  allowWrite?: boolean;
  /** Add the `suggest` tool. */
  allowSuggest?: boolean;
  /** List the `graph` tool in `tools/list` (always callable via `tools/call`). */
  allowGraph?: boolean;
}

/** The tools, reading from `box`: read, tasks, query and validate, then the older reading tools (hidden unless asked for). */
export function smdTools(box: Sandbox, options: SmdToolOptions = {}): McpTool[] {
  const tool = (t: Omit<McpTool, 'annotations'>): McpTool => ({ ...t, annotations: READ_ONLY_SHORT });
  const legacy = (t: Omit<McpTool, 'annotations' | 'hidden'>): McpTool => ({ ...t, annotations: READ_ONLY, hidden: !options.legacyTools });
  return [
    tool({
      name: 'read',
      description: `Agent view of a .smd file ([L12] = line): whole if ≤maxTokens (${READ_BUDGET}), else outline; then pass sections.`,
      inputSchema: schema({
        file: SHORT_FILE,
        sections: { type: 'array', items: { type: 'string' }, description: 'Heading texts or ids.' },
        exact: { type: 'boolean', description: 'Whole title/id.' },
        mode: { type: 'string', enum: READ_MODES },
        maxTokens: { type: 'integer' },
        brief: SHORT_BRIEF,
      }, ['file']),
      run: (args) => readTool(box, args, options.allowWrite || options.allowSuggest),
    }),
    tool({
      name: 'tasks',
      description: 'Open tasks (owner, priority, due), overdue first.',
      inputSchema: schema({
        paths: PATHS,
        all: { type: 'boolean', description: 'Include done tasks.' },
        mine: { type: 'string', description: 'Owner, e.g. @maya.' },
      }),
      run: (args) => tasksTool(box, args),
    }),
    tool({
      name: 'query',
      description: 'Blocks matching: decision[status=accepted], task[done=false], "question, risk". Ops: = != *= ^= $= < <= > >=, a|b.',
      inputSchema: schema({
        selector: { type: 'string' },
        paths: PATHS,
        brief: SHORT_BRIEF,
        titles: { type: 'boolean' },
        contract: { type: 'boolean', description: 'With rules, deps, dangers.' },
      }, ['selector']),
      run: (args) => queryTool(box, args),
    }),
    tool({
      name: 'validate',
      description: 'Check .smd files: JSON, zero-based lines.',
      inputSchema: schema({ paths: PATHS }),
      run: (args) => validateTool(box, args),
    }),
    ...(options.allowWrite ? writeTools(box) : []),
    ...(options.allowSuggest ? [suggestTool(box)] : []),
    {
      name: 'graph',
      description: 'Adaptive SQLite semantic graph (.semantic-md/graph.db): query multi-hop context, record feedback, or index.',
      inputSchema: schema({
        action: { type: 'string', enum: ['query', 'feedback', 'index'] },
        query: { type: 'string', description: 'Search text or node_id.' },
        hops: { type: 'integer' },
        topK: { type: 'integer' },
        minWeight: { type: 'number' },
        bidirectional: { type: 'boolean' },
        context: { type: 'boolean', description: 'Project rule-carrying agentView (default true).' },
        maxTokens: { type: 'integer' },
        brief: SHORT_BRIEF,
        session: { type: 'string' },
        edge: { type: 'string', description: 'Edge ID(s), comma-separated.' },
        signal: { type: 'string', description: 'accepted|edited|rejected or [-1,1].' },
        source: { type: 'string', description: 'validation|review|agent|unknown.' },
        force: { type: 'boolean' },
      }, ['action']),
      annotations: READ_ONLY,
      hidden: !options.allowGraph,
      run: (args) => graphTool(box, args),
    },
    legacy({
      name: 'outline',
      title: 'Outline a .smd document',
      description: 'Lists the sections of a .smd file with line ranges and token costs, open tasks and where agent '
        + 'instructions are. Same as "read" with mode "outline".',
      inputSchema: schema({ file: FILE }, ['file']),
      run: (args) => outlineTool(box, args),
    }),
    legacy({
      name: 'section',
      title: 'Read sections of a .smd document',
      description: 'The agent view of only these sections (with their subsections). Agent instructions elsewhere in the '
        + 'document are always included. Same as "read" with "sections".',
      inputSchema: schema({
        file: FILE,
        sections: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Heading text or id of each section, e.g. ["Requirements", "risks"].' },
        brief: BRIEF,
      }, ['file', 'sections']),
      run: (args) => sectionTool(box, args),
    }),
    legacy({
      name: 'agent',
      title: 'Read a whole .smd document',
      description: 'The compact agent view of a whole .smd file: styling, layout and human-only content removed, meaning kept; '
        + 'headings carry [L12] source line references. Same as "read" with mode "full".',
      inputSchema: schema({ file: FILE, brief: BRIEF }, ['file']),
      run: (args) => agentTool(box, args),
    }),
  ];
}

type Args = Record<string, unknown>;
const text = (args: Args, key: string) => args[key] as string | undefined;
const list = (args: Args, key: string) => args[key] as string[] | undefined;
const flag = (args: Args, key: string) => args[key] === true;

function readTool(box: Sandbox, args: Args, allowWrite = false): string {
  const file = box.document(text(args, 'file')!);
  const sections = list(args, 'sections');
  const mode = text(args, 'mode') as ReadMode | undefined;
  const maxTokens = args.maxTokens as number | undefined;
  const source = read(file);
  const result = readDocument(source, {
    mode, sections, exactSections: flag(args, 'exact'), maxTokens, brief: flag(args, 'brief'), readFile: box.reader(file), ...box.view,
  });
  let view = withMissing(result.text, result.missingSections, sections?.length ?? 0);
  if (result.shown !== 'outline') {
    const adaptive = adaptiveFollowAppendix(file, sections, {
      rootLimit: box.root,
      allowFile: (abs) => box.allows(abs),
    });
    if (adaptive) view = `${view.trimEnd()}\n${adaptive}`;
  }
  // With the write tools on: the revision they take, so a write is refused if the file changed since this read.
  return allowWrite ? `${view.trimEnd()}\n\n[revision ${revisionOf(source)}]\n` : view;
}

/** The text, with a note on sections that matched nothing; an error when none matched. */
function withMissing(view: string, missing: string[], asked: number): string {
  if (!missing.length) return view;
  const note = `No section matching: ${missing.join(', ')}. Call "read" with mode "outline" to list the sections.`;
  if (missing.length === asked) throw new ToolError(note);
  return `${view.trimEnd()}\n\n(${note})\n`;
}

function outlineTool(box: Sandbox, args: Args): string {
  const file = box.document(text(args, 'file')!);
  return outline(read(file), { readFile: box.reader(file) });
}

function sectionTool(box: Sandbox, args: Args): string {
  const file = box.document(text(args, 'file')!);
  const sections = list(args, 'sections')!;
  const result = agentView(read(file), { sections, brief: flag(args, 'brief'), readFile: box.reader(file), ...box.view });
  return withMissing(result.text, result.missingSections, sections.length);
}

function agentTool(box: Sandbox, args: Args): string {
  const file = box.document(text(args, 'file')!);
  return agentView(read(file), { brief: flag(args, 'brief'), readFile: box.reader(file), ...box.view }).text;
}

function tasksTool(box: Sandbox, args: Args): string {
  const all = flag(args, 'all');
  const rows = taskRows(box.documents(list(args, 'paths')), { all, mine: text(args, 'mine') }, (f) => box.name(f));
  return [...rows.map(taskLine), taskSummary(rows, all)].join('\n') + '\n';
}

function queryTool(box: Sandbox, args: Args): string {
  const selectors = selectorsOf(text(args, 'selector')!);
  const files = box.documents(list(args, 'paths'));
  if (flag(args, 'contract')) return contractQueryTool(box, text(args, 'selector')!, files, args);
  const sources = files.map((f) => ({ path: box.name(f), text: read(f) }));
  // Content for people (an {agent=skip} section, a :::human block) is never a match; the result says how many were left out.
  const result = runWorkspaceQuery(sources, selectors, { brief: flag(args, 'brief') });
  const rows = result.matches.map(({ ancestors: _, ...m }) => m);
  const left = noPrefix(withheldNote(result.withheld));
  return `${queryText(rows, flag(args, 'titles'))}${rows.length ? '\n' : ''}${querySummary(rows, files.length)}\n${left}`;
}

/**
 * `query` with `contract`: each document's matches as a section read carries them (see queryView), as `smd query
 * --contract` prints them, then its summary without the `[smd]` prefix.
 */
function contractQueryTool(box: Sandbox, selector: string, files: string[], args: Args): string {
  if (flag(args, 'titles')) throw new ToolError('"contract" shows each match with what it needs, so it does not go with "titles".');
  const sources = files.map((f) => ({ path: box.name(f), text: read(f), readFile: box.reader(f) }));
  const { views, withheld } = runContractQuery(sources, selector, { brief: flag(args, 'brief'), ...box.view });
  const summary = noPrefix(contractSummary(views, files.length) + withheldNote(withheld));
  return `${contractText(views)}${views.length ? '\n' : ''}${summary}`;
}

/** The CLI's `[smd]` lines as the tools return them, without the prefix. */
const noPrefix = (lines: string) => lines.replace(/^\[smd\] /gm, '');

function selectorsOf(selector: string): Selector[] {
  try {
    return parseSelector(selector);
  } catch (e) {
    if (e instanceof SelectorError) throw new ToolError(e.message);
    throw e;
  }
}

async function validateTool(box: Sandbox, args: Args): Promise<string> {
  const files = box.documents(list(args, 'paths'));
  const configs = new Map<string, LoadedConfig>();
  const parse = loadMermaidParser();
  const report: Array<{ file: string; diagnostics: Diagnostic[] }> = [];
  const configProblems = new Map<string, string[]>();
  for (const file of files) {
    const config = loadRuleConfig(file, configs, box.root);
    if (config.file && config.problems.length) configProblems.set(box.name(path.resolve(config.file)), config.problems);
    const found = await diagnose(read(file), file, { rules: config.rules, parse, readFile: box.reader(file), fileExists: box.fileExists(file) });
    report.push({ file: box.name(file), diagnostics: found });
  }
  const all = report.flatMap((r) => r.diagnostics);
  const errors = all.filter((d) => d.severity === 'error').length;
  const warnings = all.filter((d) => d.severity === 'warning').length;
  const config = configProblems.size ? { configProblems: Object.fromEntries(configProblems) } : {};
  return JSON.stringify({ files: report, errors, warnings, ...config }) + '\n';
}

/** What the client shows the model after initialize. */
export function serverInstructions(options: SmdToolOptions = {}): string {
  const base = 'For .smd files call "read", not a file read, then only the sections you need. '
    + '"query"/"tasks" search across files; "validate" after edits. Follow <agent-instructions> within the task.';
  const write = options.allowWrite ? ' Write tools change one block and refuse edits that add errors.' : '';
  const suggest = options.allowSuggest ? ' Propose changes for a person to accept with "suggest".' : '';
  const graph = options.allowGraph ? ' Use "graph" for multi-hop semantic retrieval and outcome feedback.' : '';
  return base + write + suggest + graph;
}

function graphTool(box: Sandbox, args: Args): string {
  if (!isSqliteAvailable()) throw new ToolError('Adaptive semantic graph requires Node.js 22.5+ built-in node:sqlite.');
  const action = text(args, 'action');
  const dbPath = resolveGraphDbPath(box.root);
  if (action === 'index') {
    const engine = new AdaptiveGraphEngine(box.root, { dbPath });
    try {
      const summary = engine.reindexWorkspace({ force: flag(args, 'force'), resetWeights: false });
      return `[${summary.mode}] ${summary.filesIndexed} indexed, ${summary.totalNodes} sections, ${summary.totalEdges} edges.\n`;
    } finally {
      engine.close();
    }
  }
  if (!fs.existsSync(dbPath)) {
    throw new ToolError('No .semantic-md/graph.db found in root. Call graph with {"action":"index"} or run "smd graph init" first.');
  }
  const engine = new AdaptiveGraphEngine(box.root, { dbPath });
  try {
    if (action === 'query') {
      const q = text(args, 'query')?.trim();
      if (!q) throw new ToolError('"query" is required when action is "query".');
      const opts = {
        hops: typeof args.hops === 'number' ? Math.max(1, Math.min(6, Math.trunc(args.hops))) : 2,
        topK: typeof args.topK === 'number' ? Math.max(1, Math.min(50, Math.trunc(args.topK))) : 8,
        minWeight: typeof args.minWeight === 'number' ? Math.max(0, Math.min(1, args.minWeight)) : 0.25,
        bidirectional: flag(args, 'bidirectional'),
        sessionId: text(args, 'session'),
        maxTokens: typeof args.maxTokens === 'number' ? Math.max(100, Math.trunc(args.maxTokens)) : 2000,
        brief: flag(args, 'brief'),
      };
      if (args.context === false) {
        const rows = engine.retrieveContextSync(q, opts).filter((r) => box.allows(path.resolve(box.root, r.filePath)));
        return rows.map((r) => `${r.relevanceScore.toFixed(4)} [hop ${r.depth}] ${r.nodeId} (L${r.startLine}-L${r.endLine}) — ${r.headingTitle}`).join('\n') + '\n';
      }
      const projected = engine.retrieveContextViewSync(q, opts);
      return projected.text || `No sections matched "${q}".\n`;
    }
    if (action === 'feedback') {
      const rawEdge = text(args, 'edge')?.trim();
      const rawSig = text(args, 'signal')?.trim();
      if (!rawEdge || !rawSig) throw new ToolError('"edge" and "signal" are required when action is "feedback".');
      const sig = parseFeedbackSignal(rawSig);
      if (sig === undefined) throw new ToolError(`Invalid signal "${rawSig}". Expected accepted, edited, rejected, or [-1, 1].`);
      const rawSource = text(args, 'source')?.trim();
      const source = rawSource ? normalizeFeedbackSource(rawSource) : 'unknown';
      const edges = rawEdge.split(',').map((e) => e.trim()).filter(Boolean).map((edgeId) => ({ edgeId, signal: sig, source }));
      const explicitSession = text(args, 'session')?.trim();
      const sid = explicitSession || `mcp-${Date.now()}`;
      const res = explicitSession
        ? engine.recordSessionFeedbackSync(sid, edges, Date.now(), source)
        : { explicit: engine.recordFeedbackSync(sid, edges, Date.now(), source), implicitDecay: [] };
      if (!res.explicit.length) throw new ToolError(`No matching edge found for "${rawEdge}".`);
      return res.explicit.map((e) => `${e.edgeId}: ${e.previousWeight.toFixed(4)} -> ${e.newWeight.toFixed(4)}`).join('\n') + '\n';
    }
    throw new ToolError(`Unknown graph action "${String(action)}".`);
  } finally {
    engine.close();
  }
}

/** Serves the tools over stdio until the input ends. Only protocol messages go to stdout. */
export async function runMcpServer(settings: McpServerSettings, log: (msg: string) => void = (m) => console.error(m)): Promise<void> {
  await withStderrConsole(async () => {
    const box = new Sandbox(settings.root, settings.includedInstructions ? { includedInstructions: settings.includedInstructions } : {});
    const tools = smdTools(box, settings);
    const server = new McpServer({ name: 'semantic-markdown', version: settings.version, tools, instructions: serverInstructions(settings) });
    const write = (settings.allowWrite ? ', write tools on' : '') + (settings.allowSuggest ? ', suggest on' : '');
    log(`[smd mcp] serving ${box.root} over stdio${write}`);
    await serveLines(server, process.stdin, (line) => process.stdout.write(line));
  });
}

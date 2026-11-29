import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  checkMermaid, extractTasks, orderByPrerequisites, querySmd, validateSmd, type DecisionEntry, type Diagnostic, type DocumentRead, type MermaidParse,
  type QueryMatch, type QueryOptions, type RuleSettings, type Selector, type StatusChanges, type TaskInfo,
} from './core';
import { agentText } from './core/applicability';
import { compareTasks } from './taskGroups';

/** Reading .smd files from disk, shared by the CLI and the MCP server. */

export type TaskRow = TaskInfo & { file: string };
/** A match as `smd query` and MCP `query` print it: without `ancestors`, so their released JSON keeps its shape. */
export type QueryRow = Omit<QueryMatch, 'ancestors'> & { file: string };

/** The .smd files under `target` (itself when it is a file), skipping node_modules and dot folders. */
export function collect(target: string, log: (message: string) => void = (m) => console.error(m)): string[] {
  if (!fs.existsSync(target)) {
    log(`Not found: ${target}`);
    return [];
  }
  if (fs.statSync(target).isFile()) return [target];
  const out: string[] = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...collect(full, log));
    else if (entry.name.endsWith('.smd')) out.push(full);
  }
  return out;
}

/**
 * Link-target existence check confined to `roots` (lexical and real path). External/network paths (`//`, `/\`, `\/`,
 * `\\`) and paths outside `roots` count as unchecked (`true`), so validation neither probes Windows UNC shares nor
 * leaks file existence outside the sandbox.
 */
export function existsFrom(file: string, roots = embedRoots(file)) {
  const dir = path.dirname(path.resolve(file));
  const realRoots = roots.map(realPath);
  return (rel: string): boolean => {
    if (/^[/\\]{2}/.test(rel)) return true;
    const target = path.resolve(dir, rel);
    if (!roots.some((r) => isInside(r, target))) return true;
    let real: string;
    try { real = fs.realpathSync.native(target); } catch { return false; }
    if (!realRoots.some((r) => isInside(r, real))) return true;
    return true;
  };
}

/** Folders a document may embed files from: its own folder, the enclosing Git repository, and cwd when inside cwd. */
export function embedRoots(file: string): string[] {
  const dir = path.dirname(path.resolve(file));
  const roots = [dir];
  const cwd = path.resolve(process.cwd());
  if (isInside(cwd, dir)) roots.push(cwd);
  // Also allow the enclosing Git repository (docs/ commonly embeds ../src/…).
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) { roots.push(d); break; }
    if (path.dirname(d) === d) break;
  }
  return roots;
}

/**
 * Is `target` the folder `root` or inside it? Compared with path.relative, so `/a/bc` is not inside `/a/b`, and on
 * Windows letter case doesn't matter.
 */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel));
}

/**
 * File reader for code embeds and includes. Only files inside `roots` (by default the current working directory, the
 * enclosing Git repository or the document's own folder) can be read, so a document cannot pull in e.g. ~/.ssh keys.
 * The path as written and the real path (links and junctions followed) must both be inside: the CLI and the MCP server
 * read with the same check. A file swapped for a link between the check and the read is not guarded against.
 */
export function readerFor(file: string, roots = embedRoots(file)) {
  const dir = path.dirname(path.resolve(file));
  const realRoots = roots.map(realPath);
  return (rel: string): string | undefined => {
    const target = path.resolve(dir, rel);
    if (!roots.some((r) => isInside(r, target))) return undefined;
    let real: string;
    try { real = fs.realpathSync.native(target); } catch { return undefined; }
    if (!realRoots.some((r) => isInside(r, real))) return undefined;
    try { return fs.readFileSync(real, 'utf8'); } catch { return undefined; }
  };
}

/**
 * Reader for the files `smd query --follow` reaches outside the files it collected: only those inside `targets` (the
 * folders and files the command was given), checked as written and with links followed. Others are denied, so their
 * content and even whether they exist stay unknown.
 */
export function graphReader(targets: string[]) {
  const roots = targets.map((t) => path.resolve(t));
  const realRoots = roots.map(realPath);
  return (p: string): DocumentRead => {
    const target = path.resolve(p);
    if (!roots.some((r) => isInside(r, target))) return { status: 'denied' };
    let real: string;
    try { real = fs.realpathSync.native(target); } catch { return { status: 'missing' }; }
    if (!realRoots.some((r) => isInside(r, real))) return { status: 'denied' };
    try { return { text: fs.readFileSync(real, 'utf8') }; } catch { return { status: 'missing' }; }
  };
}

export function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

export interface DiagnoseOptions {
  rules: RuleSettings;
  today?: string;
  staleAfterDays?: number;
  /** Mermaid's parser, to report diagram syntax errors. */
  parse?: MermaidParse;
  /** Reader for code embeds (default: readerFor(file)). */
  readFile?: (relativePath: string) => string | undefined;
  /** Existence check for relative links (default: existsFrom(file)). */
  fileExists?: (relativePath: string) => boolean;
}

/** Every diagnostic for one document, in source order. */
export async function diagnose(text: string, file: string, options: DiagnoseOptions): Promise<Diagnostic[]> {
  const { rules, today, staleAfterDays, parse } = options;
  const readFile = options.readFile ?? readerFor(file);
  const fileExists = options.fileExists ?? existsFrom(file);
  const found = validateSmd(text, { fileExists, readFile, today, staleAfterDays, rules });
  if (parse) found.push(...await checkMermaid(text, parse, rules));
  return found.sort((a, b) => a.line - b.line || a.column - b.column);
}

export interface TaskFilter {
  all: boolean;
  mine?: string;
  today?: string;
  /** `deps` puts each task after the tasks it depends on, else in the priority order (the default, `priority`). */
  order?: 'priority' | 'deps';
}

/**
 * Tasks in `files` (open ones unless `all`), overdue first, then by priority and due date; with `order: 'deps'`, each
 * after the tasks its `:depends[…]` names. `name` labels each file. Tasks in `{agent=skip}` sections and `:::human`
 * blocks are for people and never listed (6.0.0).
 */
export function taskRows(files: string[], filter: TaskFilter, name = (file: string) => file): TaskRow[] {
  const { all, mine, today } = filter;
  const rows: TaskRow[] = [];
  for (const file of files) {
    for (const t of extractTasks(agentText(read(file)), today)) {
      if (!all && t.done) continue;
      if (mine && !t.assignees.some((a) => a.toLowerCase() === mine.toLowerCase())) continue;
      rows.push({ ...t, file: name(file) });
    }
  }
  rows.sort(compareTasks);
  return filter.order === 'deps' ? orderByPrerequisites(rows) : rows;
}

/** `docs/plan.smd:12  [ ] [P0] Ship it @maya (due 2026-10-01) {#ship}  — Section`: the id as the task's line writes it. */
export function taskLine(r: TaskRow): string {
  const bits = [
    r.done ? '[x]' : '[ ]',
    r.priority ? `[${r.priority}]` : '',
    r.text,
    r.assignees.length ? r.assignees.join(' ') : '',
    r.due ? `(due ${r.due}${r.overdue ? ', OVERDUE' : ''})` : '',
    r.depends ? `(depends on ${r.depends.join(', ')}${isBlocked(r) ? `; BLOCKED by ${r.blocked!.join(', ')}` : ''})` : '',
    r.id ? `{#${r.id}}` : '',
  ].filter(Boolean);
  return `${r.file}:${r.line + 1}  ${bits.join(' ')}${r.section ? `  — ${r.section}` : ''}`;
}

/** An open task waiting for a block it depends on (`:depends[…]`). */
const isBlocked = (r: TaskRow) => !r.done && Boolean(r.blocked?.length);

/** `N task(s) open, M overdue.`, and `, K blocked` when a task waits for another block. */
export function taskSummary(rows: TaskRow[], all: boolean): string {
  const overdue = rows.filter((r) => r.overdue).length;
  const blocked = rows.filter(isBlocked).length;
  const open = all ? '' : ' open';
  return `${rows.length} task(s)${open}${overdue ? `, ${overdue} overdue` : ''}${blocked ? `, ${blocked} blocked` : ''}.`;
}

/** Blocks in `files` that match `selectors`. `name` labels each file. */
export function queryRows(
  files: string[],
  selectors: Selector[],
  options: QueryOptions,
  name = (file: string) => file,
  readText: (file: string) => string = read,
): QueryRow[] {
  return files.flatMap((file) => querySmd(readText(file), selectors, options).map(({ ancestors: _, ...m }) => ({ file: name(file), ...m })));
}

/** Matches as text: each location and its agent view, or (with `titles`) one line per match. Empty when none. */
export function queryText(rows: QueryRow[], titles: boolean): string {
  if (!rows.length) return '';
  const blocks = rows.map((r) => (titles ? titleLine(r) : `${location(r)}\n${r.text}\n`));
  return blocks.join('\n').trimEnd() + '\n';
}

/** `[smd] 3 match(es) in 2 of 5 file(s).` without the prefix. */
export function querySummary(rows: QueryRow[], fileCount: number): string {
  return `${rows.length} match(es) in ${new Set(rows.map((r) => r.file)).size} of ${fileCount} file(s).`;
}

/** `docs/plan.smd:12-20  — Section` */
function location(r: QueryRow): string {
  const end = r.endLine > r.line ? `-${r.endLine + 1}` : '';
  return `${r.file}:${r.line + 1}${end}${r.section ? `  — ${r.section}` : ''}`;
}

/** `docs/plan.smd:12  decision  Title  {status=accepted}` (then the section, as in `location`). */
function titleLine(r: QueryRow): string {
  const end = r.endLine > r.line ? `-${r.endLine + 1}` : '';
  const attrs = Object.entries(r.attrs).map(([k, v]) => `${k}=${[v].flat().join(',')}`).join(' ');
  const parts = [`${r.file}:${r.line + 1}${end}`, r.type, r.title, attrs && `{${attrs}}`, r.section && `— ${r.section}`];
  return parts.filter(Boolean).join('  ');
}

/**
 * `docs/adr-7.smd:12  2026-09-18  [accepted]  Use EventBridge  @platform  — ADR-0007 › Context`, with
 * `(superseded by D7)` after the title when a later decision supersedes it (semantic tags R53).
 */
export function decisionLine(d: DecisionEntry): string {
  const where = d.section && !d.adr ? `${d.document} › ${d.section}` : d.document;
  const successors = d.supersededBy?.length ? `(superseded by ${d.supersededBy.join(', ')})` : '';
  const bits = [(d.date ?? 'undated').padEnd(10), `[${d.status}]`, d.title, successors, d.owner ?? '', `— ${where}`];
  return `${d.path}:${d.line + 1}  ${bits.filter(Boolean).join('  ')}`;
}

/** `8 decision(s) in 3 of 12 file(s): 5 accepted, 1 proposed, 2 superseded.` */
export function decisionSummary(rows: DecisionEntry[], fileCount: number): string {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const byStatus = [...counts].map(([status, n]) => `${n} ${status}`).join(', ');
  const files = new Set(rows.map((r) => r.path)).size;
  const head = `${rows.length} decision(s) in ${files} of ${fileCount} file(s)`;
  return byStatus ? `${head}: ${byStatus}.` : `${head}.`;
}

/** `Status report since HEAD~1 (abc1234) from 3 file(s): 2 done, 1 new, 0 removed; 5 open, 1 overdue, 2 due soon; …` */
export function reportSummary(changes: StatusChanges, fileCount: number, since: string, revision?: string): string {
  const at = revision ? ` (${revision})` : '';
  const head = `Status report since ${since}${at} from ${fileCount} file(s)`;
  const open = `${changes.open.length} open, ${changes.overdue.length} overdue, ${changes.dueSoon.length} due soon`;
  const rest = `${changes.decisions.length} decision change(s), ${changes.risks.length} high-impact risk(s)`;
  if (!changes.compared) return `${head}: no Git history to compare with, current state only; ${open}; ${rest}.`;
  return `${head}: ${changes.done.length} done, ${changes.added.length} new, ${changes.removed.length} removed; ${open}; ${rest}.`;
}

// Git, for --since (smd diff, smd report).

/** .smd files under the targets that exist at the revision but not in the working tree (paths from the top level). */
export function deletedSince(ref: string, targets: string[], top: string): string[] {
  const pathspecs = targets.map((t) => gitPath(top, t) || '.');
  const out = git(['-C', top, 'diff', '--name-only', '--diff-filter=D', '-z', ref, '--', ...pathspecs]) ?? '';
  const hidden = (p: string) => p.split('/').some((seg) => seg === 'node_modules' || seg.startsWith('.'));
  return out.split('\0').filter((p) => p.endsWith('.smd') && !hidden(p));
}

/** A path in the working tree, relative to the working directory, for a path relative to the Git top level. */
export function workingPath(top: string, topPath: string): string {
  return path.relative(realPath(process.cwd()), path.join(realPath(top), topPath));
}

/** A path relative to the Git top level, with forward slashes. */
export function gitPath(top: string, file: string): string {
  return path.relative(realPath(top), realPath(file)).split(path.sep).join('/');
}

/** The canonical path: links resolved and Windows short names (RUNNER~1) expanded, as Git reports them. */
export function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Run git without a shell; undefined when it fails. */
export function git(args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 }); // NOSONAR(typescript:S4036): --since runs the user's own git, found on PATH like any git-aware CLI
  } catch {
    return undefined;
  }
}

import {
  agentText, completenessOf, incompleteLine, keepsTies, mandatoryPlan, PART_OF, peopleOnly, pickTest, type ExtraBlock, type MandatoryContext,
  type MandatoryPlan,
} from './applicability';
import {
  agentViewOfRange, agentViewRanges, reviewCountLine, sectionViews, transform, viewReader, type TransformOptions,
} from './agentViewTransform';
import type { DocumentRead } from './graph';
import {
  omissionOrder, omissionPointer, omittableSections, withOmitted, type BudgetResult, type BudgetSection, type Tokenizer,
} from './budget';
import { constraintBlock, type ConstraintPointer, type ConstraintView } from './constraints';
import { findFootnotes, type FootnoteDefinition } from './footnotes';
import { parseFrontMatter, asStringList, unreadFrontMatter } from './frontmatter';
import { expandedFigures } from './includeText';
import { estimateTokens, inlineText, plainInlineText, type InlineTextOptions } from './inlineText';
import type { Heading } from './markdownItFactory';
import {
  fenceLines, lazyLineSet, literalLines, parseSmd, withParses,
} from './parse';
import {
  provenanceManifest, type Omission, type Provenance, type Trace,
} from './provenance';
import { matchesExactly, matchesHeading, sectionsOf, type Section } from './sections';
import { hasAnswer, isLifecycleQuestion, questionStatus, tagContext } from './semanticTags';
import { specVersion } from './specVersion';
import { openTaskLines } from './taskLines';
import { shownValues, type Variables } from './variables';

export { agentViewOfRange, agentViewRanges, estimateTokens, inlineText, plainInlineText, type InlineTextOptions };

/**
 * Agent view: a compact, meaning-preserving rendering of an .smd document for LLMs.
 *
 * What it removes (never meaning):  styling syntax, colors, layout wrappers, HTML comments,
 *   image URLs, table padding, :::human blocks, sections marked {agent=skip}, front matter noise.
 * What it keeps verbatim:  headings (with source line refs), prose, lists, tables, code,
 *   :::agent instructions, callouts (as tags), decisions, risks, API endpoints, open tasks.
 * What --brief additionally condenses:  diagrams, long code blocks, :::details, completed tasks.
 */
export interface AgentViewOptions {
  /**
   * Only include these sections (heading text or id, case-insensitive; subsections included). Naming a section does
   * not unlock content meant for people: a section marked {agent=skip} and a `:::human` block stay out of the view
   * (it records the exclusion, never the text). Include them only with the explicit options for that, never by selection.
   */
  sections?: string[];
  /**
   * What a view does with `:::agent` blocks inside included files (4.1.0), a host's choice. `carry` (default) shows
   * them as the document's own. `off` shows a one-line pointer in their place and records an omission, so a host that
   * does not trust included files keeps their instructions out of every view.
   */
  includedInstructions?: 'carry' | 'off';
  /**
   * The outline in its compact form (4.1.0): one row per heading as `21-26 ## Why laws ≈203 notes`, with no column
   * padding, no indent and a one-line footer. `smd read` and the MCP `read` tool use it; `smd outline` prints the
   * aligned table unless `--compact` is given. Only the outline reads it.
   */
  compactOutline?: boolean;
  /**
   * Match `sections` exactly: a heading's id, or its whole text in any case (as spec v2's `:::include{section}`). By
   * default a part of the text is enough, so "API" also selects "API details".
   */
  exactSections?: boolean;
  /** Condense diagrams, long code, details blocks and completed tasks. */
  brief?: boolean;
  /**
   * Keep :::human blocks (dropped by default). Library-only option for human-facing renderers such as the site search
   * index; it does not lift {agent=skip}, and no agent-facing command, selection, query or pinned range turns it on.
   */
  includeHuman?: boolean;
  /**
   * Keep resolved, accepted, rejected and withdrawn comments and suggestions (left out by default, with one line
   * that counts them). Open ones and answers are always shown.
   */
  includeReview?: boolean;
  /** Append [L12] source line references to headings (default true) so agents can edit precisely. */
  lineRefs?: boolean;
  /** Inline `file="…"` code embeds instead of referencing the path (default false). */
  embed?: boolean;
  /**
   * Show `:::include` blocks as the included text in an `<included file="…">` block (default true; needs
   * `readFile`). False: a one-line pointer to the file instead, to save tokens.
   */
  includes?: boolean;
  /** Reads code embeds and includes, relative to the document. */
  readFile?: (relativePath: string) => string | undefined;
  /**
   * Reads a document that a dependency names in another file (`depends-on=other.smd#R1`), relative to this one, for
   * the dependencies the view carries (semantic tags R19). Default: through `readFile`, a file it can't read being
   * outside what the host allows.
   */
  readDocument?: (relativePath: string) => DocumentRead;
  today?: string;
  /**
   * Shrink the view to at most this many tokens: condense it as `brief` does, then omit whole sections
   * in priority order, each replaced by a one-line pointer (see budget.ts). Counted with `tokenizer` when given.
   */
  maxTokens?: number;
  /** An exact tokenizer: adds `counted` to the result, counts `maxTokens`, and adds counts to outlines. */
  tokenizer?: Tokenizer;
  /** The document's path, used in pointers to omitted sections (default `<file>`). */
  file?: string;
  /**
   * With `sections`: also list the document's constraints outside them (see constraints.ts). `:::danger` blocks are
   * shown in full; warnings, accepted decisions and open questions as pointers. Off by default (experimental).
   */
  constraints?: boolean;
  /**
   * Add a machine-readable `provenance` manifest to the result: source hashes, settings, resolved sections, a source
   * map and every omission with its reason (see provenance.ts). It never changes `text`. Off by default.
   */
  provenance?: boolean;
  /** How evidence records of the blocks shown appear: one-line pointers (default) or in full. */
  evidence?: 'full' | 'pointers';
  /** Lines an author task view adds to the selection (see taskViews.ts). Internal; leave it out otherwise. */
  pinned?: PinnedSelection;
}

/**
 * What an author task view adds to a view: line ranges shown with the selected sections (never omitted for a budget),
 * the ranges kept whole when the view is condensed (mandatory content), the header's excerpt line, and text that ends
 * the view (pointers, unsatisfied requirements), counted in the budget.
 */
export interface PinnedSelection {
  /** Zero-based first and last lines, inclusive. */
  ranges: ReadonlyArray<readonly [number, number]>;
  whole: ReadonlyArray<readonly [number, number]>;
  /** The view selects content (sections, a query or mandatory ids); false shows the whole document. */
  selects: boolean;
  label: string;
  appendix: string;
  /**
   * The blocks the view selects, without the headings and blank lines pinned around them. Given, each counts as a
   * selected part of the section that holds it when the view works out which constraints apply, so a `scope=section`
   * constraint of that section or of one around it applies (view laws L2). Left out, only `sections` count.
   */
  blocks?: ReadonlyArray<readonly [number, number]>;
}

export interface AgentViewResult {
  text: string;
  /** Approximate token counts (≈ characters / 4). */
  originalTokens: number;
  tokens: number;
  /** Sections requested but not found. */
  missingSections: string[];
  /** When `sections` is given: the headings each query selected (more than one when it is ambiguous). */
  resolvedSections?: ResolvedSection[];
  /** Headings left out because they are marked {agent=skip}, selected or not: the audience exclusion holds either way. */
  skippedSections: string[];
  /** Counts by `tokenizer`, when one is given. */
  counted?: { tokenizer: string; tokens: number; originalTokens: number };
  /** What was done to fit `maxTokens`, when it is given. */
  budget?: BudgetResult;
  /** With `constraints` and `sections`: the constraints outside the sections and how they were shown. */
  constraints?: ConstraintView;
  /** With `provenance`: where each part of `text` came from and what was left out. */
  provenance?: Provenance;
  /**
   * Only for a document with `:::constraint` blocks or dependencies: the constraints from outside the selected
   * sections, the dependencies the view adds, and what it could not satisfy (see applicability.ts).
   */
  mandatory?: MandatoryContext;
}

/** One `sections` query and the headings it selected, each with its id and zero-based line. */
export interface ResolvedSection {
  query: string;
  headings: Array<{ id: string; text: string; line: number }>;
}

/** Front matter keys the agent view's header leaves out of its facts. */
export const AGENT_HEADER_HIDDEN: ReadonlySet<string> = new Set(['smd', 'theme', 'accent', 'toc', 'title', 'summary']);

interface ViewScope {
  data: Record<string, unknown>;
  /** The front matter as the document shows it: spelled as written in spec v2 (shownValues). */
  shown: Variables;
  /** The lines of front matter that could not be read, as written (see unreadFrontMatter). */
  unread?: string[];
  bodyStart: number;
  lines: string[];
  sections: Section[];
  /** Requested sections, or null for the whole document. */
  selected: Section[] | null;
  skipped: Section[];
  missingSections: string[];
  resolved: ResolvedSection[];
  inScope: (line: number) => boolean;
  pinned?: PinnedSelection;
  /** The constraints and dependencies the view must carry, when the document has any (see applicability.ts). */
  mandatory?: MandatoryPlan;
}

/** Which lines of the document are in the view. */
function viewScope(text: string, options: AgentViewOptions): ViewScope {
  const fm = parseFrontMatter(text);
  const lines = text.split(/\r?\n/);
  const sections = sectionsOf(parseSmd(text).headings, lines.length);
  const skipped = sections.filter((s) => s.heading.agent === 'skip');
  const chosen = selectSections(sections, options.sections, options.exactSections);
  const { missingSections, resolved } = chosen;
  const pinned = options.pinned;
  // A task view with no sections still selects: only its pinned lines.
  const selected = chosen.selected ?? (pinned?.selects ? [] : null);
  const isPinned = (line: number) => !!pinned?.ranges.some(([a, b]) => line >= a && line <= b);
  // Audience exclusion comes first: no selection, query match or pinned range puts a line of a section marked
  // {agent=skip} (subsections included) in the view. Naming the section changes what the view says it left out, not
  // what it shows (strict audience filtering).
  const inSkippedSection = (line: number) => skipped.some((s) => line >= s.start && line <= s.end);
  const inScope = (line: number) => !inSkippedSection(line) && (isPinned(line) || !selected || selected.some((s) => line >= s.start && line <= s.end));
  const shown = shownValues(fm.data, text);
  return {
    data: fm.data, shown, unread: unreadFrontMatter(text, fm), bodyStart: fm.bodyStartLine, lines, sections, selected, skipped, missingSections, resolved, inScope,
    pinned,
  };
}

function selectSections(
  sections: Section[], queries: string[] | undefined, exact = false,
): { selected: Section[] | null; missingSections: string[]; resolved: ResolvedSection[] } {
  const missingSections: string[] = [];
  const resolved: ResolvedSection[] = [];
  if (!queries?.length) return { selected: null, missingSections, resolved };
  const matches = exact ? matchesExactly : matchesHeading;
  const selected: Section[] = [];
  for (const q of queries) {
    const hit = sections.filter((s) => matches(s.heading, q));
    if (hit.length) selected.push(...hit); else missingSections.push(q);
    resolved.push({ query: q, headings: hit.map((s) => ({ id: s.heading.slug, text: s.heading.text, line: s.start })) });
  }
  return { selected, missingSections, resolved };
}

interface ViewHead {
  header: string;
  external: string;
  /** "Constraints that apply here" and "Dependencies of the selected content" (see applyingHead, dependencyHead). */
  applying?: string;
  dependencies?: string;
  /** The `:::danger` blocks and CAUTION alerts outside the selected sections (see outsideDangers). */
  dangers: string;
  /** With `constraints`: the constraints outside the selected sections (see constraintsOutside). */
  constraints: string;
  constraintView?: ConstraintView;
  footnotes: string;
  /** The line that counts the closed review blocks left out, last in the view (see reviewCountLine). */
  review?: string;
  /** A task view's closing text (see PinnedSelection). */
  appendix: string;
}

/** Where a view's head comes from, for provenance: the traces of its document-wide parts. */
interface HeadTraces { external?: Trace; applying?: Trace; dependencies?: Trace; dangers?: Trace; constraints?: Trace; footnotes?: Trace }

/**
 * The header, plus what applies to the whole document outside the selected sections: its :::agent blocks and its
 * dangers. Then the constraints pass when asked for, and the footnotes the sections reference but that are defined
 * elsewhere.
 */
function viewHead(scope: ViewScope, options: TransformOptions, traces: HeadTraces = {}): ViewHead {
  const { selected, lines, bodyStart, inScope } = scope;
  let external = '';
  let dangers = '';
  let footnotes = '';
  let constraints = '';
  let constraintView: ConstraintView | undefined;
  if (selected) {
    // Sections marked {agent=skip} stay out here too: an excluded heading hides its :::agent blocks like its dangers.
    const inSkipped = (line: number) => scope.skipped.some((s) => line >= s.start && line <= s.end);
    const outside = transform(lines, bodyStart, (l) => !inScope(l) && !inSkipped(l), { ...options, onlyAgentBlocks: true, trace: traces.external });
    if (outside.trim()) external = `Document-wide agent instructions:\n${outside.trim()}\n\n`;
    footnotes = outsideFootnotes(scope, { ...options, trace: traces.footnotes });
    // The constraints pass shows the dangers itself, with the pointers that go with them.
    if (options.constraints) ({ text: constraints, view: constraintView } = constraintsOutside(scope, { ...options, trace: traces.constraints }));
    else dangers = outsideDangers(scope, { ...options, trace: traces.dangers });
  }
  // A selected section marked {agent=skip}, or inside one, is not shown, so the header doesn't name it (6.0.0).
  const readable = selected && selected.filter((s) => !scope.skipped.some((k) => s.start >= k.start && s.start <= k.end));
  const excerpt = options.pinned ? options.pinned.label
    : readable && `(excerpt — ${readable.length ? `sections: ${readable.map((s) => s.heading.text).join(', ')}` : 'no section shown'})`;
  const head = [header(scope.data, scope.shown, excerpt), unreadBlock(scope.unread)].filter(Boolean).join('\n');
  const mandatory = scope.mandatory
    ? { applying: applyingHead(scope, options, traces.applying), dependencies: dependencyHead(scope, options, traces.dependencies) } : {};
  return { header: head, external, ...mandatory, dangers, constraints, constraintView, footnotes, appendix: options.pinned?.appendix ?? '' };
}

/** A head pass that shows only the picked lines, of the document and its includes, in full (see applicability.ts). */
function pickedText(scope: ViewScope, options: TransformOptions, picks: MandatoryPlan['applying'], trace?: Trace): string {
  if (!picks.ranges.size) return '';
  const hidden = (line: number) => scope.skipped.some((s) => line >= s.start && line <= s.end);
  return transform(scope.lines, scope.bodyStart, (l) => !scope.inScope(l) && !hidden(l), {
    ...options, brief: false, onlyConstraints: false, constraintSink: undefined, pick: pickTest(picks), trace,
  }).trim();
}

/**
 * A block carried from a file no include reaches, wrapped in `<included file="…">`. With a trace, its lines are traced
 * to the block's lines in that file, so the source map names the file and stays in step with the view after it. They
 * hang from no line of the document.
 */
function extraText(extra: ExtraBlock, trace?: Trace): string {
  const body = extra.text.trim();
  if (trace) for (const text of body.split('\n')) trace.entries.push({ file: extra.file, line: extra.line, end: extra.end, root: -1, text });
  return `<included file="${extra.file}">\n${body}\n</included>`;
}

/**
 * The constraints that apply to a section view from outside its sections, in full, after the agent instructions and
 * before the dangers (semantic tags D6). A whole-document view shows them in place.
 */
function applyingHead(scope: ViewScope, options: TransformOptions, trace?: Trace): string {
  const plan = scope.mandatory!;
  const parts = [pickedText(scope, options, plan.applying, trace)];
  // Constraints of a document read for a dependency, on that dependency: shown as the dependency is, by file.
  for (const extra of plan.applyingExtra) parts.push(extraText(extra, trace));
  const text = parts.filter(Boolean).join('\n');
  // Accepted decisions with applies-to are carried with the constraints (4.1.0); the head names them when there are any.
  const head = plan.context.decisions?.length ? 'Constraints and decisions that apply here:' : 'Constraints that apply here:';
  return text ? `${head}\n${text}\n\n` : '';
}

/**
 * The dependencies of what the view shows that it does not show, in full, then what could not be satisfied (feedback
 * loop RFC, "Dependencies"). Empty when there is nothing to add or report.
 */
function dependencyHead(scope: ViewScope, options: TransformOptions, trace?: Trace): string {
  const plan = scope.mandatory!;
  const parts = [pickedText(scope, options, plan.dependencies, trace)];
  for (const extra of plan.extra) parts.push(extraText(extra, trace));
  if (plan.unsatisfied.length) parts.push(['Not satisfied:', ...plan.unsatisfied, incompleteLine(plan.context.unsatisfied)].join('\n'));
  const text = parts.filter(Boolean).join('\n');
  return text ? `Dependencies of the selected content:\n${text}\n\n` : '';
}

/**
 * The dangers outside the selected sections, in full: `:::danger` blocks and CAUTION alerts, from the document and the
 * files it includes. A danger is a hard constraint, so like a :::agent block it applies whichever sections are read
 * (C04, decided 2026-11-06). Left out, as everywhere: sections marked {agent=skip}, `:::human` blocks, and dangers
 * inside :::agent blocks, which are shown with them.
 */
function outsideDangers(scope: ViewScope, options: TransformOptions): string {
  const inSkipped = (line: number) => scope.skipped.some((s) => line >= s.start && line <= s.end);
  const text = transform(scope.lines, scope.bodyStart, (l) => !scope.inScope(l) && !inSkipped(l), { ...options, onlyDangers: true }).trim();
  return text ? `Dangers elsewhere in the document:\n${text}\n\n` : '';
}

/**
 * The constraints outside the selected sections (policy `constraints/1`, or `constraints/2` with constraint blocks, see
 * constraints.ts): `:::danger` blocks in full, then pointers to warnings, accepted decisions, open questions, constraints
 * that apply nowhere in the view, and to includes that were not checked.
 * Sections marked {agent=skip}, `:::human` blocks and what `:::agent` blocks already show are left out.
 */
function constraintsOutside(scope: ViewScope, options: TransformOptions): { text: string; view: ConstraintView } {
  const inSkipped = (line: number) => scope.skipped.some((s) => line >= s.start && line <= s.end);
  const found: ConstraintPointer[] = [];
  // Without brief: a danger block is shown whole, even inside a :::details.
  const dangers = transform(scope.lines, scope.bodyStart, (l) => !scope.inScope(l) && !inSkipped(l), {
    ...options, brief: false, onlyConstraints: true, constraintSink: found,
  }).trim();
  const sectionAt = (line: number) => scope.sections.filter((s) => line >= s.start && line <= s.end).at(-1)?.heading.text ?? null;
  // A constraint that applies is shown in full above; one that applies nowhere in the view is a pointer (constraints/2).
  const applying = scope.mandatory?.applyingLines;
  const pointers = found.filter((p) => (p.type !== 'constraint' && p.type !== 'decision') || !applying?.has(p.line)).map((p) => ({ ...p, section: sectionAt(p.line) }));
  const view: ConstraintView = {
    policy: scope.mandatory?.hasConstraints ? 'constraints/2' : 'constraints/1',
    complete: !pointers.some((p) => p.type === 'include'),
    shown: pointers.filter((p) => p.type === 'danger').length,
    pointers,
  };
  const text = constraintBlock(dangers, view, options.lineRefs ?? true);
  return { text: text ? `${text}\n\n` : '', view };
}

/**
 * Footnotes are kept as written: `[^1]` references in the text and `[^1]: …` definitions where they
 * are. An excerpt lists the definitions its references need once after it, unless a skipped section
 * holds them.
 */
function outsideFootnotes(scope: ViewScope, options: TransformOptions): string {
  const { definitions, references } = findFootnotes(scope.lines.join('\n'));
  const wanted = new Set(references.filter((r) => scope.inScope(r.line)).map((r) => r.label));
  const first = new Map<string, FootnoteDefinition>();
  for (const d of definitions) if (wanted.has(d.label) && !first.has(d.label)) first.set(d.label, d);
  const inSkipped = (line: number) => scope.skipped.some((s) => line >= s.start && line <= s.end);
  const ranges = [...first.values()].filter((d) => !scope.inScope(d.line) && !inSkipped(d.line)).map((d) => [d.line, d.endLine]);
  if (!ranges.length) return '';
  const view = transform(scope.lines, scope.bodyStart, (l) => ranges.some(([a, b]) => l >= a && l <= b), options);
  return view.trim() ? `Footnotes referenced above:\n${view.trim()}` : '';
}

function assemble(head: ViewHead, body: string): string {
  return [head.header, head.external + (head.applying ?? '') + (head.dependencies ?? '') + head.dangers + head.constraints + body, head.footnotes, head.appendix, head.review ?? '']
    .filter((s) => s.trim())
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

export function agentView(text: string, viewOptions: AgentViewOptions = {}): AgentViewResult {
  return oneView(viewOptions, (viewOptions) => {
    // Figures are numbered once, for every pass over the document.
    const options: TransformOptions = { ...viewOptions, figures: expandedFigures(text, viewReader(viewOptions)) };
    const scope = viewScope(text, options);
    scope.mandatory = mandatoryOf(text, scope, options);
    const result = options.maxTokens !== undefined ? budgetedView(text, scope, options) : wholeView(text, scope, options);
    if (options.provenance) result.provenance = provenanceOf(text, scope, options, result);
    return result;
  });
}

/** A document reader from a file reader: a file it can't read is outside what the host allows. */
const documentReader = (readFile: (relativePath: string) => string | undefined) => (path: string): DocumentRead => {
  const text = readFile(path);
  return text === undefined ? { status: 'denied' } : { text };
};

/** The constraints and dependencies a view must carry (see applicability.ts); undefined for a document with none. */
function mandatoryOf(text: string, scope: ViewScope, options: AgentViewOptions): MandatoryPlan | undefined {
  return mandatoryPlan({
    text, lines: scope.lines, bodyStart: scope.bodyStart, sections: scope.sections, selected: selectedWithBlocks(scope), skipped: scope.skipped,
    inScope: scope.inScope, includeHuman: !!options.includeHuman, includes: options.includes !== false, readFile: options.readFile,
    readDocument: options.readDocument ?? (options.readFile && documentReader(options.readFile)), file: options.file ?? '<file>',
  });
}

/** The selected sections, and each pinned block (see PinnedSelection.blocks) as a part of the section that holds it. */
function selectedWithBlocks(scope: ViewScope): Section[] | null {
  const blocks = scope.pinned?.blocks;
  if (!blocks?.length) return scope.selected;
  const holder = (line: number) => scope.sections.filter((s) => line >= s.start && line <= s.end).at(-1);
  const parts = blocks.flatMap(([start, end]) => {
    const s = holder(start);
    return s ? [{ ...s, start, end }] : [];
  });
  return [...(scope.selected ?? []), ...parts];
}

/**
 * Make one view (or one outline) with each file read once and each text parsed once (see withParses). Numbering
 * figures and showing the text both load every `:::include`, and an outline makes several views. Nothing is kept
 * after `make` returns.
 */
function oneView<O extends AgentViewOptions, T>(options: O, make: (options: O) => T): T {
  const { readFile } = options;
  if (!readFile) return withParses(() => make(options));
  const read = new Map<string, string | undefined>();
  const readOnce = (relativePath: string) => {
    if (!read.has(relativePath)) read.set(relativePath, readFile(relativePath));
    return read.get(relativePath);
  };
  return withParses(() => make({ ...options, readFile: readOnce }));
}

function wholeView(text: string, scope: ViewScope, options: TransformOptions): AgentViewResult {
  const closed = { count: 0 };
  const body = transform(scope.lines, scope.bodyStart, scope.inScope, { ...options, closedReview: closed });
  const head = viewHead(scope, options);
  head.review = reviewCountLine(closed.count, options.file);
  return viewResult(text, scope, assemble(head, body), options, undefined, head.constraintView);
}

/**
 * The provenance manifest of a view already made: the view is made again with traces (so `text` never depends on
 * whether provenance was asked for), its lines are matched to the traced source lines, and the omissions are added.
 */
function provenanceOf(text: string, scope: ViewScope, options: TransformOptions, result: AgentViewResult): Provenance {
  const file = options.file ?? '<file>';
  const dependencies = new Map<string, string | undefined>();
  const readFile = options.readFile && ((p: string) => {
    const content = options.readFile!(p);
    if (!dependencies.has(p)) dependencies.set(p, content);
    return content;
  });
  const traced = { ...options, readFile, brief: options.brief || result.budget?.condensed };
  const omissions: Omission[] = [];
  const traces: HeadTraces = {
    // The head's agent pass records nothing else, but an included file's kept-out instructions are named (4.1.0).
    external: { file, entries: [], instructionOmissions: omissions }, applying: { file, entries: [] }, dependencies: { file, entries: [] }, dangers: { file, entries: [] },
    constraints: { file, entries: [] }, footnotes: { file, entries: [] },
  };
  const body: Trace = { file, entries: [], omissions };
  const closed = { count: 0 };
  transform(scope.lines, scope.bodyStart, scope.inScope, { ...traced, trace: body, closedReview: closed });
  const head = viewHead(scope, traced, traces);
  head.review = reviewCountLine(closed.count, options.file);
  // Lines of sections the budget omitted are not in the text: leave them out before matching.
  const cut = result.budget?.omitted ?? [];
  const bodyEntries = body.entries.filter((e) => !cut.some((o) => e.root >= o.line && e.root <= o.endLine));
  for (const u of scope.mandatory?.context.unsatisfied ?? []) {
    const what = u.kind === 'unresolved-target' ? 'a rule target is not resolved' : u.kind === 'include' ? 'an include is not read'
      : `a mandatory dependency is not ${PART_OF[u.kind] === 'coverage' ? 'carried' : 'resolved'}`;
    omissions.push({ kind: 'dependency', file: u.file, lines: [u.line, u.line], reason: `${what}: ${u.reason}` });
  }
  return provenanceManifest({
    text, file, result, omissions, dependencies,
    entries: [
      ...[traces.external!, traces.applying!, traces.dependencies!, traces.dangers!, traces.constraints!].flatMap((t) => t.entries.map((e) => ({ ...e, part: 'head' as const }))),
      ...bodyEntries.map((e) => ({ ...e, part: 'body' as const })), ...traces.footnotes!.entries.map((e) => ({ ...e, part: 'head' as const })),
    ],
    // Counted as assemble prints it: runs of blank lines (in unread front matter) become one.
    headerLines: head.header ? head.header.replace(/\n{3,}/g, '\n\n').trim().split('\n').length : 0,
    frontMatterLines: scope.bodyStart,
    sections: scope.sections, selected: selectedWithPinned(scope), skipped: scope.skipped, resolved: scope.selected ? scope.resolved : null,
    missing: scope.missingSections,
    settings: {
      specVersion: specVersion(scope.data),
      sections: options.sections?.length ? options.sections : null, exactSections: !!options.exactSections, brief: !!options.brief,
      includeHuman: !!options.includeHuman, includes: options.includes !== false, embed: !!options.embed, lineRefs: options.lineRefs ?? true,
      today: options.today ?? null, tokenizer: options.tokenizer?.name ?? 'estimate', maxTokens: options.maxTokens ?? null,
      constraints: !!options.constraints,
      ...(options.includedInstructions === 'off' ? { includedInstructions: 'off' as const } : {}),
    },
  });
}

/** The selected sections, and a task view's pinned lines as sections of their own, so a section they show part of is not "not selected". */
function selectedWithPinned(scope: ViewScope): Section[] | null {
  if (!scope.pinned || !scope.selected) return scope.selected;
  const holder = (line: number) => scope.sections.filter((s) => line >= s.start && line <= s.end).at(-1);
  const pinned = scope.pinned.ranges.flatMap(([start, end]) => {
    const s = holder(start);
    return s ? [{ ...s, start, end }] : [];
  });
  return [...scope.selected, ...pinned];
}

function viewResult(
  text: string, scope: ViewScope, out: string, options: AgentViewOptions, budget?: BudgetResult, constraints?: ConstraintView,
): AgentViewResult {
  const result: AgentViewResult = {
    text: out,
    originalTokens: estimateTokens(text),
    tokens: estimateTokens(out),
    missingSections: scope.missingSections,
    skippedSections: scope.skipped.map((s) => s.heading.text),
  };
  if (scope.selected) result.resolvedSections = scope.resolved;
  const tokenizer = options.tokenizer;
  if (tokenizer) result.counted = { tokenizer: tokenizer.name, tokens: tokenizer.count(out), originalTokens: tokenizer.count(text) };
  if (budget) result.budget = budget;
  if (constraints) result.constraints = constraints;
  if (scope.mandatory) {
    // What the view must carry is never omitted, so a budget it doesn't fit is a budget the required content is over.
    const { context } = scope.mandatory;
    const completeness = completenessOf(context.unsatisfied, budget?.fits ?? true);
    result.mandatory = { ...context, completeness, complete: completeness.coverage && completeness.resolution && completeness.budget };
  }
  return result;
}

// Token budget (maxTokens): condense, then omit sections in priority order.

/**
 * A view before assembly: its head and every emitted body line with the source line it came from. Fitting a budget
 * tries one set of omitted sections after another, so what does not depend on the set is worked out once here.
 */
interface Draft {
  head: ViewHead;
  lines: Array<[at: number, line: string]>;
  /** What each line is, for ViewLength (see pieceKind). */
  kinds: Uint8Array;
  /** The indexes of `lines` by source line, then by index, to find a section's lines (see draftSection). */
  byLine: number[];
  /** How many lines the document has. */
  sourceLines: number;
  file?: string;
  count: (text: string) => number;
  /** `count` is estimateTokens, so a view's count follows from its length (see draftCount). */
  estimated: boolean;
  /** Source lines that emitted `:::agent` text, an include's line for its file's blocks (see onAgentLine). */
  agentLines: Set<number>;
  /** Each section's tokens and pointer, worked out once. */
  costs: Map<BudgetSection, number>;
  pointers: Map<BudgetSection, Pointer>;
  /** Where the document's constraints sit, so a pointer says `holds constraint` (see applicability.ts). */
  constraintAt: readonly number[];
}

/** A section's pointer, and the cues its view text holds (see keyCues). */
interface Pointer { text: string; kind: number; cues: string[] }

function draftOf(scope: ViewScope, options: AgentViewOptions): Draft {
  const lines: Array<[number, string]> = [];
  const agentLines = new Set<number>();
  const closed = { count: 0 };
  transform(scope.lines, scope.bodyStart, scope.inScope, { ...options, collect: lines, onAgentLine: (l) => agentLines.add(l), closedReview: closed });
  const byLine = lines.map((_, k) => k).sort((a, b) => lines[a][0] - lines[b][0] || a - b);
  return {
    head: { ...viewHead(scope, options), review: reviewCountLine(closed.count, options.file) }, lines, kinds: Uint8Array.from(lines, ([, line]) => pieceKind(line)), byLine, sourceLines: scope.lines.length,
    file: options.file, count: options.tokenizer?.count ?? estimateTokens, estimated: !options.tokenizer, agentLines, costs: new Map(), pointers: new Map(),
    constraintAt: scope.mandatory?.constraintAt ?? [],
  };
}

const joinLines = (lines: string[]) => lines.join('\n').replace(/\n{3,}/g, '\n\n');

/** The view text of the lines emitted for one section, in the order they were emitted. */
function draftSection(draft: Draft, s: BudgetSection): string {
  const { lines, byLine } = draft;
  const first = (line: number) => {
    let lo = 0;
    let hi = byLine.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lines[byLine[mid]][0] < line) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const inSection = byLine.slice(first(s.start), first(s.end + 1)).sort((a, b) => a - b);
  return joinLines(inSection.map((k) => lines[k][1]));
}

/** What a section costs in the view. */
function sectionTokens(draft: Draft, s: BudgetSection): number {
  let tokens = draft.costs.get(s);
  if (tokens === undefined) draft.costs.set(s, (tokens = draft.count(draftSection(draft, s))));
  return tokens;
}

function pointerOf(draft: Draft, s: BudgetSection): Pointer {
  let pointer = draft.pointers.get(s);
  if (!pointer) {
    const cues = keyCues(draftSection(draft, s));
    if (draft.constraintAt.some((l) => l >= s.start && l <= s.end)) cues.splice(cues[0] === 'danger' ? 1 : 0, 0, 'constraint');
    const text = omissionPointer(s, sectionTokens(draft, s), draft.file, cues);
    draft.pointers.set(s, (pointer = { text, kind: pieceKind(text), cues }));
  }
  return pointer;
}

/**
 * The body of the view with the omitted sections (in document order) replaced by pointers, piece by piece: each line
 * or pointer, and the blank line that goes with a pointer, with its kind (see pieceKind).
 */
function draftBody(draft: Draft, omitted: BudgetSection[], piece: (text: string, kind: number) => void): void {
  const cut = new Uint8Array(draft.sourceLines);
  for (const s of omitted) cut.fill(1, s.start, s.end + 1);
  let next = 0;
  draft.lines.forEach(([at, line], k) => {
    while (next < omitted.length && at > omitted[next].end) {
      const pointer = pointerOf(draft, omitted[next++]);
      piece(pointer.text, pointer.kind);
      piece('', 0);
    }
    if (!cut[at]) piece(line, draft.kinds[k]);
  });
  for (const s of omitted.slice(next)) {
    const pointer = pointerOf(draft, s);
    piece('', 0);
    piece(pointer.text, pointer.kind);
  }
}

/** The assembled view with the omitted sections replaced by pointers. */
function draftText(draft: Draft, omitted: BudgetSection[]): string {
  const body: string[] = [];
  draftBody(draft, omitted, (text) => body.push(text));
  return assemble(draft.head, joinLines(body));
}

/**
 * The tokens of `draftText(draft, omitted)`. With the estimate they follow from its length, which ViewLength works
 * out without building the text; a tokenizer counts the text.
 */
function draftCount(draft: Draft, omitted: BudgetSection[]): number {
  if (draft.estimated) {
    const length = new ViewLength();
    draftBody(draft, omitted, (text, kind) => length.add(text, kind));
    const total = length.of(draft.head);
    if (total !== undefined) return Math.ceil(total / 4); // estimateTokens
  }
  return draft.count(draftText(draft, omitted));
}

/** Kinds of body piece, as bits: not empty, with a character that isn't whitespace, with a line break. */
const NOT_EMPTY = 1;
const PRINTED = 2;
const BREAK = 4;

function pieceKind(text: string): number {
  return (text ? NOT_EMPTY : 0) | (/\S/.test(text) ? PRINTED : 0) | (text.includes('\n') ? BREAK : 0);
}

/**
 * The length of `assemble(head, joinLines(pieces))`, from the pieces one at a time. Joined with line breaks, a run of
 * n empty pieces between two others makes n + 1 breaks, which joinLines cuts to at most 2. assemble only changes the
 * body where it meets the head and the footnotes, so the body's whitespace at both ends is all it needs: the rest of
 * the body (from its first character that isn't whitespace to its last) goes through unchanged.
 */
class ViewLength {
  /** Pieces so far, and whether one was not empty. */
  private pieces = 0;
  private seen = false;
  /** Empty pieces before the first piece that isn't, and after the last. */
  private lead = 0;
  private trail = 0;
  /** The joined length from the first piece that isn't empty to the last. */
  private inner = 0;
  /** The pieces up to the first with a character that isn't whitespace, and from the last such piece on. */
  private start: string[] = [];
  private end: string[] = [];
  private printed = false;
  /** A piece holds a line break, which this does not count: the caller builds the text instead. */
  private broken = false;

  add(text: string, kind: number): void {
    this.pieces++;
    if (kind & BREAK) this.broken = true;
    if (!(kind & NOT_EMPTY)) {
      if (this.seen) this.trail++; else this.lead++;
    } else {
      this.inner += this.seen ? Math.min(this.trail + 1, 2) + text.length : text.length;
      this.seen = true;
      this.trail = 0;
    }
    if (!this.printed) this.start.push(text);
    if (kind & PRINTED) {
      this.printed = true;
      this.end = [text];
    } else if (this.printed) {
      this.end.push(text);
    }
  }

  /** The assembled view's length, or undefined when the body has a line break in a piece or nothing but whitespace. */
  of(head: ViewHead): number | undefined {
    if (this.broken || !this.printed) return undefined;
    const body = Math.min(this.lead, 2) + this.inner + Math.min(this.trail, 2);
    const before = /^\s*/.exec(joinLines(this.start))![0];
    const after = /\s*$/.exec(joinLines(this.end))![0];
    // A one-character stand-in for the middle of the body, which assemble leaves as it is.
    return assemble(head, `${before}x${after}`).length - 1 + (body - before.length - after.length);
  }
}

function budgetedView(text: string, scope: ViewScope, options: AgentViewOptions): AgentViewResult {
  const maxTokens = options.maxTokens ?? Infinity;
  let draft = draftOf(scope, options);
  const condensed = !options.brief && draftCount(draft, []) > maxTokens;
  if (condensed) draft = draftOf(scope, { ...options, brief: true });
  const omitted = omitToFit(draft, scope, maxTokens);
  const { text: out, tokens } = withOverflowLine(draftText(draft, omitted), maxTokens, draft.count, options.tokenizer?.name);
  const omittedSections = omitted.map((s) => ({
    heading: s.heading.text, level: s.heading.level, line: s.start, endLine: s.end, tokens: sectionTokens(draft, s),
  }));
  return viewResult(text, scope, out, options, { maxTokens, tokens, fits: tokens <= maxTokens, condensed, omitted: omittedSections }, draft.head.constraintView);
}

/**
 * A view over its budget ends with one line that says so, `[budget: ≈437 of 300 tokens, required content does not
 * fit]`, so an agent that never sees stderr or the manifest still knows (research contract, "Overflow is reported in
 * the view"). The count includes the line itself. A view that fits is returned as it is.
 */
function withOverflowLine(view: string, maxTokens: number, count: (text: string) => number, tokenizer?: string): { text: string; tokens: number } {
  let tokens = count(view);
  if (tokens <= maxTokens) return { text: view, tokens };
  const unit = tokenizer ? `${tokenizer} tokens` : 'tokens';
  const withLine = (n: number) => `${view}\n[budget: ${tokenizer ? '' : '≈'}${n} of ${maxTokens} ${unit}, required content does not fit]\n`;
  // The line's own tokens change the count; a few passes settle it (the number's digits are all that can change).
  for (let pass = 0; pass < 4; pass++) {
    const counted = count(withLine(tokens));
    if (counted === tokens) break;
    tokens = counted;
  }
  const text = withLine(tokens);
  return { text, tokens: count(text) };
}

/**
 * The cues a section's view text holds that its pointer names, so a hidden danger or question is never silent. A
 * question the lifecycle settled (answered, incorporated, withdrawn) is ordinary content.
 */
function keyCues(view: string): string[] {
  const cues: string[] = [];
  for (const cue of ['danger', 'warning']) if (new RegExp(`^<${cue}[ >]`, 'm').test(view)) cues.push(cue);
  if (/^<question[ >]/m.test(view)) {
    const open = !SETTLED_QUESTION_HEAD.test(view) || view.split('\n').some((l) => /^<question[ >]/.test(l) && !SETTLED_QUESTION_HEAD.test(l));
    if (open) cues.push('question');
  }
  return cues;
}

const SETTLED_QUESTION_HEAD = /^<question(?: id="[^"]*")? status="(?:answered|incorporated|withdrawn)"/m;

/** The lines of the questions the lifecycle settled: ordinary content under a budget, not key content. */
function settledQuestions(text: string): Set<number> {
  const tags = tagContext(text);
  const out = new Set<number>();
  for (const b of tags?.blocks ?? []) {
    if (b.name !== 'question') continue;
    const answer = hasAnswer(b, tags!.blocks, tags!.answered);
    if (isLifecycleQuestion(b, answer) && questionStatus(b, answer) !== 'open') out.add(b.line);
  }
  return out;
}

/** Omit sections, least important first, until the view fits or nothing more may be omitted. */
function omitToFit(draft: Draft, scope: ViewScope, maxTokens: number): BudgetSection[] {
  const cost = (s: BudgetSection) => sectionTokens(draft, s);
  // Omitting a section only helps when its content costs more than its pointer.
  // A section that shows `:::agent` text from an included file is kept, as one with its own `:::agent` block is.
  // A section that shows a danger (its own, a CAUTION alert or one from an include) is mandatory content too
  // (research contract, "Mandatory content is never a budget candidate").
  const holdsAgentText = (s: BudgetSection) => [...draft.agentLines].some((l) => l >= s.start && l <= s.end);
  // A task view's pinned lines are selected content, as requested sections are.
  const holdsPinned = (s: BudgetSection) => !!scope.pinned?.ranges.some(([a, b]) => a <= s.end && s.start <= b);
  const candidates = omittableSections(scope.sections, scope.lines, scope.selected).filter((s) => {
    if (holdsAgentText(s) || holdsPinned(s)) return false;
    const pointer = pointerOf(draft, s);
    return !pointer.cues.includes('danger') && cost(s) > draft.count(pointer.text);
  });
  let omitted: BudgetSection[] = [];
  const order = omissionOrder(candidates, scope.lines, cost, settledQuestions(scope.lines.join('\n')));
  const ties = scope.mandatory?.ties ?? [];
  if (!ties.length) {
    for (const s of order) {
      if (draftCount(draft, omitted) <= maxTokens) break;
      omitted = withOmitted(omitted, s);
    }
    return omitted;
  }
  // What applies or is depended on keeps its section while what needs it is kept (semantic tags R29, AF15). A section
  // refused once may go later, after what needs it went.
  for (let more = true; more;) {
    more = false;
    for (const s of order) {
      if (draftCount(draft, omitted) <= maxTokens) return omitted;
      if (omitted.some((o) => s.start >= o.start && s.end <= o.end)) continue;
      const next = withOmitted(omitted, s);
      if (!keepsTies(ties, next)) continue;
      omitted = next;
      more = true;
    }
  }
  return omitted;
}

/**
 * Front matter that could not be read: a `[front matter could not be read]` line and its lines as written, in a
 * fence longer than any backtick run in them, as the rendered document shows them in an error block.
 */
function unreadBlock(unread: string[] | undefined): string {
  if (!unread) return '';
  const longest = Math.max(2, ...unread.map((l) => Math.max(0, ...[...l.matchAll(/`+/g)].map((m) => m[0].length))));
  const fence = '`'.repeat(longest + 1);
  return ['[front matter could not be read]', `${fence}yaml`, ...unread, fence].join('\n');
}

/** The view's header. `data` decides which facts are shown, `shown` how they are spelled (as written in spec v2). */
function header(data: Record<string, unknown>, shown: Variables, excerpt: string | null): string {
  const out: string[] = [];
  if (typeof data.title === 'string') out.push(`# ${data.title}`);
  const facts: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (AGENT_HEADER_HIDDEN.has(key) || value === null || value === undefined || value === '') continue;
    // Task views: their names, not their policy as JSON.
    const v = key === 'views' && isMapping(value) ? Object.keys(value).join(', ') : factText(Object.hasOwn(shown, key) ? shown[key] : value);
    if (v) facts.push(`${key}: ${v}`);
  }
  if (facts.length) out.push(facts.join(' · '));
  if (typeof data.summary === 'string') out.push(`summary: ${data.summary}`);
  if (excerpt) out.push(excerpt);
  return out.join('\n');
}

const isMapping = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A front matter value as one header fact: a list joined with ", ", a mapping as JSON. */
function factText(value: unknown): string {
  if (Array.isArray(value)) return asStringList(value).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** A section (its heading up to the next heading of the same or a higher level) and the cost of reading it. */
export interface SectionCost {
  heading: Heading;
  /** Zero-based first and last line. */
  start: number;
  end: number;
  /** Approximate tokens of the section, subsections included, in the agent view (without line references). */
  tokens: number;
  /** The same text counted with `options.tokenizer`, when one is given. */
  counted?: number;
}

/** Every section of a document with its agent-view token cost, as `outline` lists them. */
export function sectionCosts(text: string, viewOptions: AgentViewOptions = {}): SectionCost[] {
  return oneView(viewOptions, (options) => sectionCostsOf(text, options));
}

function sectionCostsOf(text: string, options: AgentViewOptions): SectionCost[] {
  const fm = parseFrontMatter(text);
  const lines = text.split(/\r?\n/);
  const sectionView = sectionViews(lines, fm.bodyStartLine, { ...options, lineRefs: false });
  return sectionsOf(parseSmd(text).headings, lines.length).map((s) => {
    const view = sectionView(s.start, s.end);
    return { ...s, tokens: estimateTokens(view), ...(options.tokenizer ? { counted: options.tokenizer.count(view) } : {}) };
  });
}

/** An outline note and the line that earns it: a fence that opens a diagram, or a container's opening line. */
interface SectionMark { note: string; line: RegExp; fence?: true }

const SECTION_MARKS: SectionMark[] = [
  { note: 'diagram', line: /^\s*```\s*mermaid/, fence: true },
  { note: 'AGENT INSTRUCTIONS', line: /^\s*:{3,}\s*agent\b/ },
  { note: 'API', line: /^\s*:{3,}\s*api\b/ },
  { note: 'decision', line: /^\s*:{3,}\s*decision\b/ },
  { note: 'risk', line: /^\s*:{3,}\s*risk(?![\w-])/ },
  { note: 'requirement', line: /^\s*:{3,}\s*requirement(?![\w-])/ },
  { note: 'constraint', line: /^\s*:{3,}\s*constraint(?![\w-])/ },
  { note: 'assumption', line: /^\s*:{3,}\s*assumption(?![\w-])/ },
  { note: 'non-goals', line: /^\s*:{3,}\s*non-goals(?![\w-])/ },
  { note: 'limitation', line: /^\s*:{3,}\s*limitation(?![\w-])/ },
  { note: 'deprecated', line: /^\s*:{3,}\s*deprecated(?![\w-])/ },
  { note: 'open question', line: /^\s*:{3,}\s*question\b/ },
];

/**
 * Whether lines [start, end] of a document have a line that earns a note, as rendering reads them: code and
 * display math are shown as written, so a `:::decision` line there is text, and a ```` ```mermaid ```` line is a
 * diagram only where it opens a fence. The document is parsed only when a line has the shape of a mark.
 */
function sectionMarks(text: string, lines: string[], settled?: ReadonlySet<number>): (mark: SectionMark, start: number, end: number) => boolean {
  const opensFence = lazyLineSet(() => fenceLines(text));
  const isLiteral = lazyLineSet(() => literalLines(text));
  const counts = (mark: SectionMark, i: number) => (mark.fence ? opensFence(i) : !isLiteral(i) && !(mark.note === 'open question' && settled?.has(i)));
  return (mark, start, end) => lines.slice(start, end + 1).some((l, k) => mark.line.test(l) && counts(mark, start + k));
}

export function outline(text: string, viewOptions: AgentViewOptions = {}): string {
  return oneView(viewOptions, (options) => outlineOf(text, options));
}

function outlineOf(text: string, options: AgentViewOptions): string {
  const fm = parseFrontMatter(text);
  const headings = parseSmd(text).headings;
  const full = agentView(text, { ...options, sections: undefined, maxTokens: undefined, provenance: false, constraints: false });
  const title = typeof fm.data.title === 'string' ? fm.data.title : headings.find((h) => h.level === 1)?.text ?? '(untitled)';
  const status = typeof fm.data.status === 'string' ? ` · ${fm.data.status}` : '';
  const out: string[] = [
    `${title}${status} · ${outlineCosts(full)}`,
  ];
  if (typeof fm.data.summary === 'string') out.push(`summary: ${fm.data.summary}`);
  out.push('');

  // Counted as `smd tasks` counts them: a task-shaped line in code is code. Content for people ({agent=skip}
  // sections, :::human blocks) is neither listed nor counted: an agent never learns what it holds (6.0.0).
  const shown = agentText(text);
  const people = peopleOnly(text);
  const openTaskAt = openTaskLines(shown);
  const marked = sectionMarks(shown, shown.split(/\r?\n/), settledQuestions(shown));
  const rows = sectionCosts(text, options).filter((s) => !people.some(([a, b]) => s.start >= a && s.start <= b)).map((s) => {
    const openTasks = openTaskAt.filter((l) => l >= s.start && l <= s.end).length;
    const notes = [
      openTasks ? `${openTasks} open task${openTasks > 1 ? 's' : ''}` : '',
      ...SECTION_MARKS.map((mark) => (marked(mark, s.start, s.end) ? mark.note : '')),
    ].filter(Boolean).join(', ');
    if (options.compactOutline) {
      return { range: `${s.start + 1}-${s.end + 1}`, head: `${'#'.repeat(s.heading.level)} ${s.heading.text}`, tokens: sectionCost(s), notes };
    }
    const range = `L${s.start + 1}-${s.end + 1}`;
    const indent = '  '.repeat(Math.max(0, s.heading.level - 2));
    return { range, head: `${indent}${'#'.repeat(s.heading.level)} ${s.heading.text}`, tokens: sectionCost(s), notes };
  });
  if (options.compactOutline) {
    for (const r of rows) out.push(`${r.range} ${r.head} ${r.tokens.trim()}${r.notes ? ` ${r.notes}` : ''}`);
    out.push('', 'Read: smd agent <file> --section "<heading>"');
    return out.join('\n') + '\n';
  }
  const w1 = Math.max(...rows.map((r) => r.range.length), 5);
  const w2 = Math.max(...rows.map((r) => r.head.length), 10);
  const w3 = costWidth(rows.map((r) => r.tokens), options.tokenizer);
  for (const r of rows) {
    out.push(`${r.range.padEnd(w1)}  ${r.head.padEnd(w2)}  ${r.tokens.padStart(w3)}${r.notes ? `  ${r.notes}` : ''}`);
  }
  out.push('', 'Read a section: smd agent <file> --section "<heading or id>"   (repeatable; add --brief to condense)');
  return out.join('\n') + '\n';
}

/** `file ≈2430 tokens · full agent view ≈1531 tokens`, with a tokenizer `file ≈2430 est · 2210 o200k_base tokens · …` */
function outlineCosts(full: AgentViewResult): string {
  const counted = full.counted;
  if (!counted) return `file ≈${full.originalTokens} tokens · full agent view ≈${full.tokens} tokens`;
  const pair = (estimate: number, exact: number) => `≈${estimate} est · ${exact} ${counted.tokenizer} tokens`;
  return `file ${pair(full.originalTokens, counted.originalTokens)} · full agent view ${pair(full.tokens, counted.tokens)}`;
}

/** A section's cost column: `≈420`, with a tokenizer `≈420 · 402`. */
function sectionCost(s: SectionCost): string {
  return s.counted === undefined ? `≈${s.tokens}` : `≈${s.tokens} · ${s.counted}`;
}

function costWidth(costs: string[], tokenizer?: Tokenizer): number {
  return tokenizer ? Math.max(...costs.map((c) => c.length), 6) : 6;
}

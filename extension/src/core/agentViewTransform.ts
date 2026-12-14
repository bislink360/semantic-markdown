import type { AgentViewOptions } from './agentView';
import { peopleOnly } from './audience';
import { changelogEntries, versionLabel, type ChangelogEntry } from './changelog';
import type { ConstraintPointer } from './constraints';
import { closedBy, closerColons, CONTAINER_CLOSE, CONTAINER_OPEN, isKnownContainer, parseContainerInfo, type ContainerInfo } from './containers';
import { documentBlocks, type DocumentBlock } from './documentBlocks';
import { evidenceRecords, type EvidenceRecord } from './evidence';
import { parseFenceInfo, sliceLines } from './fence';
import { parseFlowBlock, type FlowBlock } from './flowParser';
import type { Figure } from './figures';
import { parseFrontMatter } from './frontmatter';
import { idUses } from './idRefs';
import {
  includeLabel, includePath, includeProblemText, includeRequest, innerScope, loadInclude, rootScope, type IncludeScope,
} from './include';
import {
  expandedFigures, figuresOf, includedAlerts, includedInlineItems, includedInlineMath, includedLines, includedLiteralLines, includedTaskLines, includeKey,
  includeSource, type ExpandedFigures,
} from './includeText';
import { inlineText, styledText, type TextContext } from './inlineText';
import {
  alertLines, convertedParts, inlineItemLines, inlineMathLines, literalLines, parseSmd, renderedTaskLines,
  type AlertLines, type InlineItemLines, type InlineMathLines, type InlinePart,
} from './parse';
import type { TaskCount } from './progress';
import { sectionTaskCounts } from './progressCounts';
import { addOmission, type Omission, type Trace } from './provenance';
import { quoteCite } from './quote';
import { hasReviewBlocks, reviewItems, type ReviewItem } from './review';
import { REVIEW_CONTAINERS } from './reviewKinds';
import { headingAttrList, sectionsOf, withoutHeadingAttrs } from './sections';
import { hasAnswer, isLifecycleQuestion, questionStatus, tagContext, type TagBlock, type TagContext } from './semanticTags';
import { CALLOUT_TYPES, CONTAINERS, ID_ATTRIBUTES, idList } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { closesFenceLine, own, stripTrailingHashes } from './util';
import { documentVariables, type Variables } from './variables';

const ROOT_DOC = '';

/** `:::risk-matrix` in the agent view: a pointer, since every risk it shows is already a `<risk>` block. */
function riskMatrixPointer(title: string): string {
  const label = title ? `risk matrix: ${title}` : 'risk matrix';
  return `[${label} — impact × likelihood of this document's risks except closed ones; each is a <risk> block]`;
}

function computedPointer(kind: string, detail: string) {
  return ({ title }: HeadSource): ContainerHead => ({
    line: `[${title ? `${kind}: ${title}` : kind} — ${detail}]`,
  });
}

/** What a container's opening line becomes: a line to emit, and a line that closes it. */
interface ContainerHead { line?: string; close?: string }

interface HeadSource {
  title: string;
  values: Record<string, string>;
  id?: string;
  /** The `:::figure` that opens on this line. */
  figure?: Figure;
  /** The id of the requirement this container sits in (a nested acceptance verifies it). */
  requirement?: string;
  /** What the document's other blocks say about this one: its answer, what supersedes it. */
  tags?: { block?: TagBlock; context: TagContext };
}

const titleAttr = (title: string) => (title ? ` title="${title}"` : '');
const titleAfter = (title: string, sep = ' ') => (title ? `${sep}${title}` : '');
const attrList = (values: Record<string, string>, keys: string[]) => keys.filter((k) => values[k]).map((k) => ` ${k}="${values[k]}"`).join('');

const tagged = (tag: string) => ({ title }: HeadSource): ContainerHead => ({ line: `<${tag}${titleAttr(title)}>`, close: `</${tag}>` });

const semanticTag = (tag: string, keys: string[]) => ({ title, values }: HeadSource): ContainerHead => ({
  line: `<${tag}${attrList(values, keys)}>${titleAfter(title)}`, close: `</${tag}>`,
});

function evidenceHead(source: HeadSource): ContainerHead {
  const { source: url, ...rest } = source.values;
  const values = url !== undefined && quoteCite(url) ? source.values : rest;
  return semanticTag('evidence', ['supports', 'contradicts', 'method', 'result', 'commit', 'date', 'by', 'source', 'rev'])({ ...source, values });
}

function acceptanceHead(source: HeadSource): ContainerHead {
  const verifies = [...new Set([...(source.requirement ? [source.requirement] : []), ...idList(source.values.verifies ?? '')])].join(',');
  return semanticTag('acceptance', ['verifies', 'test'])({ ...source, values: { ...source.values, ...(verifies ? { verifies } : {}) } });
}

function questionHead(source: HeadSource): ContainerHead {
  const plain = tagged('question')(source);
  const block = source.tags?.block;
  if (!block || block.name !== 'question') return plain;
  const { blocks, answered } = source.tags!.context;
  const answer = hasAnswer(block, blocks, answered);
  if (!isLifecycleQuestion(block, answer)) return plain;
  const values = block.values.status !== undefined || answer ? { ...source.values, status: questionStatus(block, answer) } : source.values;
  return { line: `<question${attrList(values, ['status', 'owner', 'due', 'between', 'reason'])}${titleAttr(source.title)}>`, close: '</question>' };
}

function decisionHead({ title, values, id, tags }: HeadSource): ContainerHead {
  const by = id ? tags?.context.supersededBy.get(id) : undefined;
  const shown = by ? { ...values, 'superseded-by': by.join(',') } : values;
  return { line: `<decision${attrList(shown, ['status', 'date', 'owner', 'applies-to', 'supersedes', 'superseded-by', 'depends-on'])}>${titleAfter(title)}`, close: '</decision>' };
}

function apiHead({ title, values: v }: HeadSource): ContainerHead {
  const method = v.method ? `${v.method.toUpperCase()} ` : '';
  return { line: `API ${method}${v.path ?? ''}${titleAfter(title, ' — ')}${v.auth ? ` (auth: ${v.auth})` : ''}` };
}

function figureHead({ title, figure }: HeadSource): ContainerHead {
  const label = (figure?.label ?? 'Figure') + titleAfter(title, ': ');
  return { line: `<figure> ${label}`, close: '</figure>' };
}

function quoteHead({ values }: HeadSource): ContainerHead {
  const plainValues = { author: inlineText(values.author ?? '').trim(), source: inlineText(values.source ?? '').trim(), cite: quoteCite(values.cite) ?? '' };
  return { line: `<quote${attrList(plainValues, ['author', 'source', 'cite'])}>`, close: '</quote>' };
}

const titleLine = ({ title }: HeadSource): ContainerHead => (title ? { line: `${title}:` } : {});

const TAG_HEADS: ReadonlySet<string> = new Set(['question', 'decision']);

const CONTAINER_HEADS = new Map<string, (c: HeadSource) => ContainerHead>([
  ['agent', tagged('agent-instructions')],
  ...CALLOUT_TYPES.map((c) => [c, tagged(c)] as const),
  ['question', questionHead],
  ['decision', decisionHead],
  ['risk', semanticTag('risk', ['impact', 'likelihood', 'owner', 'status', 'depends-on'])],
  ['requirement', semanticTag('requirement', ['priority', 'status', 'owner', 'depends-on'])],
  ['constraint', semanticTag('constraint', ['scope', 'applies-to', 'level', 'owner', 'depends-on'])],
  ['acceptance', acceptanceHead],
  ['assumption', semanticTag('assumption', ['status', 'owner', 'review-by', 'depends-on'])],
  ['evidence', evidenceHead],
  ['non-goals', semanticTag('non-goals', [])],
  ['example', semanticTag('example', ['kind'])],
  ['limitation', semanticTag('limitation', ['status', 'affects', 'owner'])],
  ['deprecated', semanticTag('deprecated', ['since', 'use'])],
  ['risk-matrix', ({ title }) => ({ line: riskMatrixPointer(title) })],
  ['trace-matrix', computedPointer('trace matrix', 'requirement coverage and evidence summary; each item is a <requirement>/<acceptance>/<evidence> block')],
  ['dependency-graph', computedPointer('dependency graph', 'block dependency graph; edges are declared on each block')],
  ['doc-health', computedPointer('doc health', 'counts of open tasks, questions, assumptions, risks and reviews in this document')],
  ['alternatives', semanticTag('alternatives', ['decides'])],
  ['option', semanticTag('option', ['status', 'effort', 'owner'])],
  ['compare', semanticTag('compare', ['mode'])],
  ['before', ({ title, values }) => ({ line: `<before${titleAttr(values.label || title)}>`, close: '</before>' })],
  ['after', ({ title, values }) => ({ line: `<after${titleAttr(values.label || title)}>`, close: '</after>' })],
  ['metrics', titleLine],
  ['schema', semanticTag('schema', ['format', 'version'])],
  ['milestone', semanticTag('milestone', ['status', 'target', 'owner', 'depends-on'])],
  ['gate', semanticTag('gate', ['kind', 'status', 'owner', 'depends-on'])],
  ['incident', semanticTag('incident', ['severity', 'status', 'detected', 'mitigated', 'resolved', 'commander'])],
  ['api', apiHead],
  ['details', tagged('details')],
  ['human', tagged('human')],
  ['tab', ({ title }) => ({ line: `Tab "${title || 'Tab'}":` })],
  ['card', titleLine],
  ['figure', figureHead],
  ['glossary', tagged('glossary')],
  ['changelog', tagged('changelog')],
  ['quote', quoteHead],
]);

function containerHead(name: string, source: HeadSource): ContainerHead {
  const head = CONTAINER_HEADS.get(name);
  if (head) return head(source);
  if (!isKnownContainer(name)) return titleLine(source);
  const enumerated = Object.keys(CONTAINERS[name].values ?? {});
  return enumerated.length ? semanticTag(name, enumerated)(source) : {};
}

function isIdShown(name: string, values: Readonly<Record<string, string>>, isNamed: () => boolean): boolean {
  if (own(CONTAINERS, name)?.showsId) return true;
  const namesOthers = Object.entries(ID_ATTRIBUTES).some(([key, owners]) => owners.includes(name) && values[key] !== undefined);
  return namesOthers || isNamed();
}

function shownIdOf(info: ContainerInfo, isNamed: (id: string) => boolean): string | undefined {
  const id = info.attrs.id;
  return id && isIdShown(info.name, info.attrs.values, () => isNamed(id)) ? id : undefined;
}

function namedIds(lines: readonly string[], inScope: (line: number) => boolean): ReadonlySet<string> {
  return new Set(idUses(lines.join('\n')).filter((u) => u.kind !== 'definition' && !u.path && inScope(u.line)).map((u) => u.id));
}

function withId(head: ContainerHead, id: string | undefined): ContainerHead {
  if (!id) return head;
  const line = head.line ?? '';
  const tag = /^<[a-z][\w-]*/.exec(line);
  if (tag) return { ...head, line: `${tag[0]} id="${id}"${line.slice(tag[0].length)}` };
  return { ...head, line: line ? `${line} {#${id}}` : `{#${id}}` };
}

/** What the view reads included files with: nothing when includes are only pointers. */
export const viewReader = (options: AgentViewOptions) => (options.includes === false ? undefined : options.readFile);

/** Blocks a section view unconditionally carries into its head from elsewhere, which say where they are. */
const CARRIED_HEADS: ReadonlySet<string> = new Set(
  Object.entries(CONTAINERS).filter(([, def]) => def.carriedIntoSections && !def.attrs?.includes('applies-to')).map(([name]) => name),
);

export interface TransformOptions extends AgentViewOptions {
  onlyAgentBlocks?: boolean;
  /** Only the lines inside `:::danger` blocks and CAUTION alerts, not inside `:::agent` (see outsideDangers). */
  onlyDangers?: boolean;
  /** Only what every view keeps: `:::agent` and danger lines (an include hidden by condensing or a head pass). */
  onlyMandatory?: boolean;
  /** The figures of the document and of what it includes, numbered together; found from `lines` when left out. */
  figures?: ExpandedFigures;
  /** Which document of `figures` the lines are: an included one's key (see includeKey), `''` for the root document. */
  figureKey?: string;
  /** The document's changelog entry headings by line, when `lines` are not the whole document. */
  changelogs?: ReadonlyMap<number, ChangelogEntry>;
  /** The document's front matter, for `{{name}}`; read from `lines` when left out. */
  variables?: Variables;
  /** The lines of `lines` that are code or display math, kept as written; found in `lines` when left out. */
  literalLines?: ReadonlySet<number>;
  /** The inline math of the lines of `lines` whose inline text runs over several lines (see inlineMathLines); found in `lines` when left out. */
  inlineMath?: InlineMathLines;
  /** The GitHub alerts of `lines` (see alertLines); found in `lines` when left out. */
  alerts?: readonly AlertLines[];
  /** The inline items of `lines` that run over several lines (see inlineItemLines); found in `lines` when left out. */
  inlineItems?: InlineItemLines;
  /** The lines of `lines` where rendering shows a task's checkbox (see renderedTaskLines); found in `lines` when left out. */
  taskLines?: ReadonlySet<number>;
  /** Receives every emitted line with the source line it came from. */
  collect?: Array<[at: number, line: string]>;
  /** Inside an included document: where its own includes resolve. */
  includeScope?: IncludeScope;
  /** Only the lines inside `:::danger` blocks (and not inside `:::agent`), for the constraints pass. */
  onlyConstraints?: boolean;
  /** Receives the constraints the lines in scope hold (see constraintsOutside). */
  constraintSink?: ConstraintPointer[];
  /** Receives every emitted line with the file and line it came from, and what was left out (see provenance.ts). */
  trace?: Trace;
  /** Called with the line of every emitted line of an `:::agent` block; inside an include, with the include's line. */
  onAgentLine?: (line: number) => void;
  /** The review blocks of the whole document by opening line; found from `lines` when left out. */
  review?: ReadonlyMap<number, ReviewItem>;
  /** Counts the closed review blocks in scope that are left out. */
  closedReview?: { count: number };
  /** Which document `lines` are: an included file's path, the root's when left out (see applicability.ts). */
  docPath?: string;
  /** Only the picked lines of each document, with `[L12]` on the picked opening lines (see pickedText). */
  pick?: { lines: (doc: string, line: number) => boolean; refs: (doc: string, line: number) => boolean };
}

/** The review blocks of a document by opening line, found once per array of lines. */
const reviewCache = new WeakMap<string[], ReadonlyMap<number, ReviewItem>>();
const NO_REVIEW: ReadonlyMap<number, ReviewItem> = new Map();

export function reviewOf(lines: string[]): ReadonlyMap<number, ReviewItem> {
  let found = reviewCache.get(lines);
  if (!found) {
    const text = lines.join('\n');
    found = hasReviewBlocks(text) ? new Map(reviewItems(text).map((r) => [r.line, r])) : NO_REVIEW;
    reviewCache.set(lines, found);
  }
  return found;
}

function reviewHead(name: string, item: ReviewItem | undefined, values: Record<string, string>, title: string, includeClosed: boolean): ContainerHead | null {
  const open = item?.open ?? true;
  if (!open && !item?.answer && !includeClosed) return null;
  const shown: Record<string, string> = {
    for: values.for ?? '', author: values.author ?? '', kind: name === 'comment' && values.kind !== undefined ? (item?.kind ?? values.kind) : '',
    status: open ? values.status ?? '' : item?.status ?? '', by: open ? '' : values.by ?? '', on: open ? '' : values.on ?? '',
    stale: open && item?.stale ? 'true' : '', 'current-rev': open && item?.stale ? item.currentRev ?? '' : '',
  };
  return { line: `<${name}${attrList(shown, Object.keys(shown))}>${titleAfter(title)}`, close: `</${name}>` };
}

/** One line for the closed review blocks a view leaves out, pointing at the query that lists them; empty for none. */
export function reviewCountLine(count: number, file = '<file>'): string {
  if (!count) return '';
  const items = count === 1 ? '1 closed review item' : `${count} closed review items`;
  return `[${items} (resolved, accepted, rejected or withdrawn) left out: smd query "comment[status=resolved], suggestion[status!=open]" ${file} lists them]`;
}

function popFrames<T>(stack: T[], at: number, close: (frame: T) => unknown): void {
  while (stack.length > Math.max(at, 0)) {
    close(stack.at(-1)!);
    stack.pop();
  }
}

/** Discriminated selection mode replacing parallel mutually-exclusive boolean flags in `transform()` (`CE3`). */
export type TransformMode =
  | { kind: 'all' }
  | { kind: 'agent-blocks' }
  | { kind: 'dangers' }
  | { kind: 'mandatory' }
  | { kind: 'constraints' }
  | { kind: 'pick'; pick: NonNullable<TransformOptions['pick']> };

export function resolveTransformMode(options: TransformOptions): TransformMode {
  if (options.pick) return { kind: 'pick', pick: options.pick };
  if (options.onlyAgentBlocks) return { kind: 'agent-blocks' };
  if (options.onlyDangers) return { kind: 'dangers' };
  if (options.onlyMandatory) return { kind: 'mandatory' };
  if (options.onlyConstraints) return { kind: 'constraints' };
  return { kind: 'all' };
}

export function transform(lines: string[], from: number, inScope: (line: number) => boolean, options: TransformOptions): string {
  const mode = resolveTransformMode(options);
  const out: string[] = [];
  const lineRefs = options.lineRefs ?? true;
  const { figures, ownFigures, literal, inlineMath, alerts, inlineItems, taskLines } = documentContext(lines, options);
  const variables = options.variables ?? documentVariables(lines);
  const spec = specVersion(variables);
  const briefAt = (at: number) => !!options.brief && !options.pinned?.whole.some(([a, b]) => at >= a && at <= b);
  let current = from;
  let sectionCounts: ((line: number) => TaskCount) | undefined;
  const counts = () => (sectionCounts ??= sectionTaskCounts(lines.join('\n'), from, spec))(current);
  const text = (s: string, openTask = false, math?: ReadonlyArray<[number, number]>, parts?: ReadonlyArray<InlinePart>) => {
    const read: TextContext = { today: options.today, openTask, figures: figures.byId, blocks: figures.blocks, variables, spec, counts };
    return neutralWrapper(styledText(s, read, math, convertedParts(parts, (whole) => styledText(whole, read))));
  };
  const changelogs = options.changelogs ?? changelogEntries(lines, 0, spec);
  interface Frame {
    name: string; colons: number; close?: string; drop: boolean; condensed?: 'details' | 'deprecated'; start: number; visible?: boolean; id?: string;
    instructionsOff?: boolean;
  }
  const stack: Frame[] = [];
  let tags: TagContext | undefined | null = null;
  const tagsHere = () => (tags === null ? (tags = tagContext(lines.join('\n'), options.file)) : tags);
  let named: ReadonlySet<string> | undefined;
  const namedInView = (id: string) => (named ??= namedIds(lines, inScope)).has(id);
  const inKept = () => stack.some((f) => (f.name === 'agent' && !f.instructionsOff) || f.name === 'non-goals');
  const inHeadCarry = () => inKept() || stack.some((f) => f.instructionsOff);
  const inDanger = () => stack.some((f) => f.name === 'danger') || alertView.callout() === 'danger';
  const condensedHere = () => {
    if (alertView.callout() === 'danger') return false;
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].name === 'agent' || stack[k].name === 'non-goals' || stack[k].name === 'danger') return false;
      if (stack[k].condensed) return true;
    }
    return false;
  };
  const dropping = () => stack.some((f) => f.drop) || condensedHere();
  const modeAllows = (at: number): boolean => {
    switch (mode.kind) {
      case 'all': return true;
      case 'agent-blocks': return inHeadCarry();
      case 'dangers': return inDanger() && !inKept();
      case 'mandatory': return inHeadCarry() || inDanger();
      case 'constraints': return inDanger() && !inKept();
      case 'pick': return mode.pick.lines(options.docPath ?? ROOT_DOC, at);
    }
  };
  const visibleAt = (at: number) => inScope(at) && !dropping() && modeAllows(at);
  const trace = options.trace;
  const referenced = new Set<number>();
  const emit = (shownLine: string, at: number, traced = true, end = at) => {
    if (!visibleAt(at)) return;
    let line = shownLine;
    if (mode.kind === 'pick' && lineRefs && !referenced.has(at) && mode.pick.refs(options.docPath ?? ROOT_DOC, at)) {
      referenced.add(at);
      if (!/\[L\d+\]$/.test(line)) line = `${line} [L${at + 1}]`;
    }
    out.push(line);
    options.collect?.push([at, line]);
    if (inKept()) options.onAgentLine?.(at);
    if (traced) trace?.entries.push({ file: trace.file, line: at, end, root: trace.root ?? at, text: line });
  };
  const carriedRef = lineRefs && (mode.kind === 'agent-blocks' || mode.kind === 'dangers' || mode.kind === 'constraints');
  const withRef = (line: string, at: number) => (carriedRef && !/\[L\d+\]$/.test(line) ? `${line} [L${at + 1}]` : line);
  const omit = (o: Omit<Omission, 'file' | 'lines'>, start: number, end: number) => {
    if (trace?.omissions) addOmission(trace.omissions, { ...o, file: trace.file, lines: [start + 1, end + 1] });
  };
  const evidenceAfter = options.evidence === 'full' ? evidenceFollower(lines, options) : undefined;
  const closeFrame = (frame: Frame, at: number) => {
    if (frame.close) emit(frame.close, at);
    if (evidenceAfter && frame.visible && visibleAt(at)) {
      for (const item of evidenceAfter(frame.name, frame.start, at)) {
        out.push(item.line);
        options.collect?.push([at, item.line]);
        if (item.sourceLine !== undefined) {
          trace?.entries.push({ file: trace.file, line: item.sourceLine, end: item.sourceLine, root: trace.root ?? item.sourceLine, text: item.line });
        }
      }
    }
    const hides = (frame.drop && frame.name === 'human') || !!frame.condensed;
    const reachesView = hides && !frame.visible && Array.from({ length: at - frame.start }, (_, k) => frame.start + 1 + k).some(inScope);
    if (!frame.visible && !reachesView) return;
    if (frame.drop && frame.name === 'human') omit({ kind: 'human', reason: 'a :::human block is for people' }, frame.start, at);
    if (frame.instructionsOff) {
      const sink = trace?.omissions ?? trace?.instructionOmissions;
      if (sink && trace) addOmission(sink, { kind: 'included-instructions', file: trace.file, lines: [frame.start + 1, at + 1], reason: 'agent instructions in an included file, which this host keeps out', noRetrieve: 'the host turned instructions from included files off' });
    }
    if (frame.condensed === 'details') omit({ kind: 'details', reason: 'a :::details block is condensed in brief views' }, frame.start, at);
    if (frame.condensed === 'deprecated') omit({ kind: 'deprecated', reason: 'a deprecated requirement is condensed in brief views' }, frame.start, at);
  };

  let fence: { marker: string; start: number; body: string[]; info: string } | null = null;
  let starts: Set<number> | undefined;
  const codeStarts = () => (starts ??= new Set(parseSmd(lines.join('\n')).code.map(([a]) => a)));
  let inComment = false;
  let commentStart = 0;
  let doneTasks = 0;
  let doneFrom = 0;
  let doneTo = 0;
  const flushDone = (_at: number) => {
    if (doneTasks) {
      if (visibleAt(doneTo)) omit({ kind: 'completed-tasks', reason: 'completed tasks are counted, not listed, in brief views', count: doneTasks }, doneFrom, doneTo);
      emit(`- (${doneTasks} completed task${doneTasks > 1 ? 's' : ''} omitted)`, doneTo);
    }
    doneTasks = 0;
  };
  const sink = options.constraintSink;
  const alertView = alertTags(alerts, lines, emit, flushDone, (callout, at) => {
    if (sink && inScope(at) && !dropping() && !inKept() && !inDanger()) recordConstraint(sink, callout, '', at);
  }, withRef);

  for (let i = from; i < lines.length; i++) {
    current = i;
    const raw = alertView.line(i, lines[i]);
    if (raw === undefined) continue;

    if (fence) {
      if (closesFenceLine(raw, fence.marker[0], fence.marker.length)) {
        const rendered = renderFence(fence, i, { ...options, brief: briefAt(fence.start) });
        if (rendered.omission && visibleAt(fence.start)) omit(rendered.omission, fence.start, i);
        for (const l of rendered.lines) emit(l, fence.start, true, i);
        fence = null;
      } else {
        fence.body.push(raw);
      }
      continue;
    }
    const f = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (f && codeStarts().has(i) && !(f[1][0] === '`' && f[2].includes('`'))) {
      flushDone(i);
      fence = { marker: f[1], start: i, body: [], info: f[2] };
      continue;
    }

    if (literal.has(i)) {
      flushDone(i);
      emit(raw, i);
      continue;
    }

    let line = raw;
    if (inComment) {
      const end = line.indexOf('-->');
      const containerEnds = end < 0 && stack.length > 0 && commentStart > stack.at(-1)!.start && CONTAINER_CLOSE.test(line);
      if (containerEnds) {
        inComment = false;
        if (visibleAt(commentStart)) omit(COMMENT, commentStart, i - 1);
      } else {
        if (end < 0) continue;
        line = line.slice(end + 3);
        inComment = false;
        if (visibleAt(i)) omit(COMMENT, commentStart, i);
      }
    }
    const uncommented = line.replace(/<!--[\s\S]*?-->/g, '');
    if (uncommented !== line && visibleAt(i)) omit(COMMENT, i, i);
    line = uncommented;
    const startComment = line.indexOf('<!--');
    if (startComment >= 0) { line = line.slice(0, startComment); inComment = true; commentStart = i; }
    if (raw.trim() && !line.trim()) continue;

    if (CONTAINER_CLOSE.test(line)) {
      const at = closedBy(stack.map((f) => f.colons), closerColons(line), spec);
      if (at >= 0) flushDone(i);
      popFrames(stack, at, (frame) => closeFrame(frame, i));
      continue;
    }
    const open = CONTAINER_OPEN.exec(line);
    const info = open ? parseContainerInfo(open[3] + open[4]) : null;
    if (open && info) {
      flushDone(i);
      const title = info.title ? text(info.title) : '';
      if (sink && inScope(i) && !dropping() && !inKept() && !inDanger()) {
        recordConstraint(sink, info.name, info.name === 'include' ? info.attrs.values.file ?? '' : title, i, info.attrs.values.status, info.attrs.id);
      }
      const frame: Frame = { name: info.name, colons: open[2].length, drop: false, start: i, visible: inScope(i) && !dropping() };
      if (info.name === 'agent' && options.includedInstructions === 'off' && options.docPath !== undefined) {
        frame.instructionsOff = true;
        stack.push(frame);
        emit(`[agent instructions in ${options.docPath} L${i + 1} not shown: this host keeps instructions from included files out]`, i);
        frame.drop = true;
        continue;
      }
      stack.push(frame);
      if (info.name === 'human' && !options.includeHuman) { frame.drop = true; continue; }
      if (REVIEW_CONTAINERS.includes(info.name)) {
        const review = reviewHead(info.name, (options.review ?? reviewOf(lines)).get(i), info.attrs.values, title, !!options.includeReview);
        if (!review) {
          if (frame.visible) options.closedReview && options.closedReview.count++;
          frame.drop = true;
          continue;
        }
        emit(withId(review, shownIdOf(info, namedInView)).line!, i);
        frame.close = review.close;
        continue;
      }
      if (info.name === 'details' && briefAt(i) && !inKept() && !inDanger()) {
        emit(`[details: ${title || 'Details'} — omitted, see L${i + 1}]`, i);
        frame.condensed = 'details';
        continue;
      }
      if (info.name === 'include') {
        const shown = visibleAt(i);
        if (shown) {
          includeView(info, lines, i, { ...options, brief: briefAt(i), figures, trace, pick: undefined }).forEach((l) => emit(l, i, false));
        } else if (options.pick) {
          if (inScope(i) && !stack.some((f) => f.drop) && options.includes !== false) {
            const picked = includeView(info, lines, i, { ...options, figures, trace: trace && { ...trace, omissions: undefined } });
            if (picked.length > 2) out.push(...picked);
          }
        } else if (inScope(i) && !stack.some((f) => f.drop) && !options.onlyConstraints && options.includes !== false) {
          const rules = includeView(info, lines, i, { ...options, figures, trace: trace && { ...trace, omissions: undefined, instructionOmissions: trace.omissions ?? trace.instructionOmissions }, onlyMandatory: true });
          if (rules.length > 2) {
            for (const l of rules) {
              out.push(l);
              options.collect?.push([i, l]);
            }
          }
        }
        frame.drop = true;
        continue;
      }
      frame.id = info.attrs.id;
      if (info.name === 'requirement' && options.brief && !inKept() && !inDanger() && info.attrs.values.status?.toLowerCase() === 'deprecated') {
        emit(`[requirement${info.attrs.id ? ` ${info.attrs.id}` : ''} (deprecated): ${title || 'Requirement'} — omitted, see L${i + 1}]`, i);
        frame.condensed = 'deprecated';
        continue;
      }
      const requirement = info.name === 'acceptance' ? [...stack].reverse().find((f) => f !== frame && f.name === 'requirement')?.id : undefined;
      const tags = TAG_HEADS.has(info.name) ? tagsHere() : undefined;
      const head = withId(containerHead(info.name, {
        title, values: info.attrs.values, id: info.attrs.id, figure: ownFigures.get(i), requirement,
        ...(tags ? { tags: { block: tags.byLine.get(i), context: tags } } : {}),
      }), shownIdOf(info, namedInView));
      if (head.line !== undefined) emit(CARRIED_HEADS.has(info.name) ? withRef(head.line, i) : head.line, i);
      frame.close = head.close;
      continue;
    }

    const h = /^(\s{0,3}#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushDone(i);
      const headingBody = stripTrailingHashes(h[2]);
      const id = headingAttrList(headingBody)?.attrs.id;
      const shownId = id && namedInView(id) ? ` {#${id}}` : '';
      emit(`${h[1].trim()} ${headingText(headingBody, changelogs.get(i), text, spec)}${shownId}${lineRefs ? `  [L${i + 1}]` : ''}`, i);
      continue;
    }

    const shape = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s+(.*)$/.exec(line);
    const task = shape && taskLines.has(i) ? shape : null;
    if (task && task[2] !== ' ' && briefAt(i)) {
      if (inScope(i) && !dropping()) {
        if (!doneTasks) doneFrom = i;
        doneTasks++;
        doneTo = i;
      }
      continue;
    }
    if (!task) {
      if (line.trim()) flushDone(i);
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
      const isDelimiter = cells.every((c) => /^:?-{1,}:?$/.test(c));
      emit(isDelimiter ? `|${cells.map(() => '-').join('|')}|` : `|${cells.map((c) => text(c)).join('|')}|`, i);
      continue;
    }

    const asWritten = line === lines[i];
    const converted = text(line, task ? task[2] === ' ' : false, asWritten ? inlineMath.get(i) : undefined, asWritten ? inlineItems.get(i) : undefined);
    emit(converted.trimEnd(), i);
  }
  if (fence) {
    const last = lines.length - 1;
    while (fence.body.length && !fence.body.at(-1)!.trim()) fence.body.pop();
    const rendered = renderFence(fence, last, { ...options, brief: briefAt(fence.start) });
    if (rendered.omission && visibleAt(fence.start)) omit(rendered.omission, fence.start, last);
    for (const l of rendered.lines) emit(l, fence.start, true, last);
    fence = null;
  }
  if (inComment && visibleAt(commentStart)) omit(COMMENT, commentStart, lines.length - 1);
  alertView.end();
  flushDone(lines.length - 1);
  if (trace?.omissions) for (const frame of stack) closeFrame({ ...frame, close: undefined }, lines.length - 1);
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

const COMMENT = { kind: 'comment', reason: 'HTML comments are not part of the view' } as const;

function recordConstraint(sink: ConstraintPointer[], name: string, title: string, line: number, status?: string, id?: string): void {
  if (name === 'decision' && status?.trim().toLowerCase() !== 'accepted') return;
  if (!['danger', 'warning', 'question', 'decision', 'include', 'constraint'].includes(name)) return;
  sink.push({ type: name as ConstraintPointer['type'], title, line, section: null, ...(name === 'constraint' && id ? { id } : {}) });
}

interface DocumentContext {
  figures: ExpandedFigures; ownFigures: ReadonlyMap<number, Figure>; literal: ReadonlySet<number>; inlineMath: InlineMathLines; alerts: readonly AlertLines[];
  inlineItems: InlineItemLines; taskLines: ReadonlySet<number>;
}

function documentContext(lines: string[], options: TransformOptions): DocumentContext {
  const text = lines.join('\n');
  const figures = options.figures ?? expandedFigures(text, viewReader(options));
  return {
    figures, ownFigures: figuresOf(figures, options.figureKey ?? ''), literal: options.literalLines ?? literalLines(text), inlineMath: options.inlineMath ?? inlineMathLines(text),
    alerts: options.alerts ?? alertLines(text), inlineItems: options.inlineItems ?? inlineItemLines(text), taskLines: options.taskLines ?? renderedTaskLines(text),
  };
}

const QUOTE_MARKER = /^ {0,3}> ?/;

function alertTags(
  alerts: readonly AlertLines[], lines: string[], emit: (line: string, at: number) => void, flush: (at: number) => void,
  opened?: (callout: string, at: number) => void, opening: (line: string, at: number) => string = (line) => line,
) {
  const byStart = new Map(alerts.map((a) => [a.start, a]));
  let open: { alert: AlertLines; last: number } | undefined;
  const close = () => {
    if (!open) return;
    flush(open.last);
    emit(`</${open.alert.callout}>`, open.last);
    open = undefined;
  };
  return {
    line(i: number, raw: string): string | undefined {
      if (open && i > open.last) close();
      const alert = byStart.get(i);
      if (alert) {
        close();
        let last = alert.end - 1;
        while (last > alert.start && !lines[last]?.trim()) last--;
        flush(i);
        opened?.(alert.callout, i);
        open = { alert, last };
        emit(opening(`<${alert.callout}>`, i), i);
      }
      if (!open) return raw;
      return i === open.alert.marker ? undefined : raw.replace(QUOTE_MARKER, '');
    },
    end: close,
    callout: (): string | undefined => open?.alert.callout,
  };
}

/**
 * The agent view of lines [start, end] (zero-based, inclusive) on their own, e.g. one block. `except` are line ranges the
 * view leaves out even inside the range (sections marked {agent=skip}, for a match that holds one).
 */
export function agentViewOfRange(
  lines: string[], start: number, end: number, options: AgentViewOptions = {}, except: ReadonlyArray<readonly [number, number]> = [],
): string {
  const text = lines.join('\n');
  const variables = documentVariables(lines);
  const whole = { figures: expandedFigures(text, viewReader(options)), changelogs: changelogEntries(lines, 0, specVersion(variables)), variables, literalLines: literalLines(text), inlineMath: inlineMathLines(text),
    alerts: alertLines(text), inlineItems: inlineItemLines(text), taskLines: renderedTaskLines(text), review: reviewOf(lines) };
  const inScope = except.length ? (line: number) => !except.some(([a, b]) => line >= a && line <= b) : () => true;
  return transform(lines.slice(0, end + 1), start, inScope, { ...options, ...whole }).trim();
}

function headingText(raw: string, entry: ChangelogEntry | undefined, text: (s: string) => string, _spec: SpecVersion): string {
  if (!entry) return text(withoutHeadingAttrs(raw));
  const version = text(versionLabel(entry.version));
  return entry.date ? `${version} (${text(entry.date)})` : version;
}

function includeView(info: ContainerInfo, lines: string[], line: number, options: TransformOptions): string[] {
  const request = includeRequest(info.attrs.values);
  if (!request) return ['[include: no file given]'];
  const scope = options.includeScope ?? rootScope(lines.join('\n'));
  const label = includeLabel(includePath(scope.dir, request.file), request.section);
  const trace = options.trace;
  const omitInclude = (reason: string) => {
    if (trace?.omissions) addOmission(trace.omissions, { kind: 'include', file: trace.file, lines: [line + 1, line + 1], reason });
  };
  if (options.includes === false) {
    omitInclude(`the included file ${label} is a pointer (includes are off)`);
    return [`[include: ${label} — read that file for the content]`];
  }
  const result = loadInclude(request, scope, includeSource(options.readFile));
  if (!result.ok) {
    const problem = includeProblemText(result);
    const reason = result.problem === 'unavailable' ? 'read that file for the content' : problem[0].toLowerCase() + problem.slice(1);
    omitInclude(`the included file ${label} was not shown: ${reason}`);
    return [`[include: ${label} — ${reason}]`];
  }
  const inc = result.include;
  const inner = {
    ...options, collect: undefined, pinned: undefined, docPath: inc.path, includeScope: innerScope(scope, inc), variables: options.variables ?? documentVariables(lines), literalLines: includedLiteralLines(inc),
    inlineMath: includedInlineMath(inc), alerts: includedAlerts(inc), inlineItems: includedInlineItems(inc), taskLines: includedTaskLines(inc),
    figureKey: includeKey(options.figureKey ?? '', line),
    trace: trace && { ...trace, file: inc.path, root: trace.root ?? line },
    onAgentLine: options.onAgentLine && (() => options.onAgentLine!(line)),
  };
  const all = includedLines(inc);
  const skipped = sectionsOf(parseSmd(all.join('\n')).headings, all.length)
    .filter((s) => s.heading.agent === 'skip' && s.end >= inc.start && s.start <= inc.end);
  if (trace?.omissions) {
    for (const s of skipped) {
      addOmission(trace.omissions, {
        kind: 'skipped-section', file: inc.path, lines: [Math.max(s.start, inc.start) + 1, Math.min(s.end, inc.end) + 1], heading: s.heading.text,
        reason: 'the included file marks this section {agent=skip}',
      });
    }
  }
  const inScope = (l: number) => !skipped.some((s) => l >= s.start && l <= s.end);
  const body = transform(all.slice(0, inc.end + 1), inc.start, inScope, inner);
  const section = request.section ? ` section="${request.section}"` : '';
  return [`<included file="${inc.path}"${section}>`, ...withoutBlankEnds(body.split('\n')), '</included>'];
}

function withoutBlankEnds(lines: string[]): string[] {
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return [];
  let last = lines.length - 1;
  while (!lines[last].trim()) last--;
  return lines.slice(first, last + 1);
}

function formatFlowAgentTopology(fb: FlowBlock): string[] {
  const headAttrs = [
    fb.title ? ` title="${fb.title.replace(/"/g, '&quot;')}"` : '',
    ` lens="${fb.defaultLens}"`,
    fb.direction !== 'lr' ? ` direction="${fb.direction}"` : '',
    fb.maxDepth > 1 ? ` zoom="${fb.initialZoomDepth}" depth="${fb.maxDepth}"` : '',
  ].join('');
  const out = [`<flow${headAttrs}>`];
  const fmtAttrs = (attrs: Readonly<Record<string, string>>) => {
    const entries = Object.entries(attrs).filter(([k]) => k !== 'color');
    if (!entries.length) return '';
    return ` {${entries.map(([k, v]) => (/[\s"{}=]/.test(v) ? `${k}="${v}"` : `${k}=${v}`)).join(' ')}}`;
  };
  for (const s of fb.stages) {
    if (s.explicit) out.push(`  stage ${s.id} "${s.label}"`);
  }
  for (const p of fb.phases) {
    out.push(`  phase ${p.id} "${p.label}"`);
  }
  for (const b of fb.boundaries) {
    out.push(`  boundary ${b.id} "${b.label}"${fmtAttrs(b.attrs)}`);
  }
  for (const n of fb.nodes) {
    if (n.implicit) continue;
    out.push(`  ${n.id} "${n.label}"${fmtAttrs(n.attrs)}`);
  }
  for (const e of fb.edges) {
    const lbl = e.label ? ` "${e.label}"` : '';
    out.push(`  ${e.from} ${e.op} ${e.to}${lbl}${fmtAttrs(e.attrs)}`);
  }
  out.push('</flow>');
  return out;
}

interface RenderedFence { lines: string[]; omission?: Omit<Omission, 'file' | 'lines'> }

function renderFence(fence: { start: number; body: string[]; info: string }, endLine: number, options: TransformOptions): RenderedFence {
  const info = parseFenceInfo(fence.info);
  const lang = info.lang.toLowerCase();
  const ref = `L${fence.start + 1}-L${endLine + 1}`;
  if (lang === 'flow') {
    const fb = parseFlowBlock(fence.body, { fenceLine: fence.start, endLine, title: info.title });
    const explicitNodes = fb.nodes.filter((n) => !n.implicit).length;
    if (options.brief) {
      const shortTitle = fb.title
        ? ` "${fb.title.replace(/"/g, '').slice(0, 34)}${fb.title.length > 34 ? '…' : ''}"`
        : '';
      return {
        lines: [`[flow${shortTitle}: ${explicitNodes} nodes (depth ${fb.maxDepth}), ${fb.edges.length} edges, ${fb.boundaries.length} boundaries — see ${ref}]`],
        omission: { kind: 'diagram', reason: 'a flow diagram is condensed to one line in brief views' },
      };
    }
    return { lines: formatFlowAgentTopology(fb) };
  }
  if (lang === 'mermaid') {
    if (!options.brief) return { lines: ['```mermaid', ...fence.body, '```'] };
    const kind = fence.body.find((l) => l.trim() && !l.trim().startsWith('%%'))?.trim().split(/[\s;:]/)[0] ?? 'diagram';
    const title = fence.body.map((l) => /^\s*title\s+(.+)$/.exec(l)?.[1] ?? /^\s*\w+\s+title\s+(.+)$/.exec(l)?.[1]).find(Boolean);
    return {
      lines: [`[diagram: ${kind}${title ? ` "${title.replace(/"/g, '')}"` : ''}, ${fence.body.length} lines — see ${ref}]`],
      omission: { kind: 'diagram', reason: 'a Mermaid diagram is condensed to one line in brief views' },
    };
  }
  const label = info.title ? `${info.title}:` : null;
  if (info.file) {
    const range = info.lines ? ` lines ${info.lines[0]}-${info.lines[1]}` : '';
    if (options.embed && options.readFile) {
      const content = options.readFile(info.file);
      if (content !== undefined) {
        const body = sliceLines(content, info.lines).text.replace(/\n$/, '').split('\n');
        return { lines: [`${info.file}${range}:`, '```' + info.lang, ...body, '```'] };
      }
    }
    const reason = options.embed ? `the embedded file ${info.file} could not be read` : `the embedded file ${info.file} is a pointer (embed shows it)`;
    return { lines: [`[code: ${info.file}${range} — read that file for the content]`], omission: { kind: 'embed', reason } };
  }
  let body = fence.body;
  if (options.brief && body.length > 15) {
    body = [...body.slice(0, 10), `… (${body.length - 10} more lines, see ${ref})`];
    const omission = { kind: 'code', reason: `long code is cut to its first 10 lines in brief views (${fence.body.length - 10} left out)` } as const;
    return { lines: [...(label ? [label] : []), '```' + info.lang, ...body, '```'], omission };
  }
  return { lines: [...(label ? [label] : []), '```' + info.lang, ...body, '```'] };
}

/**
 * The agent view of any line range, as `transform` would produce it for that scope. The document is
 * transformed once and each range is cut from the result, so an outline stays linear in document
 * size. Brief views count completed tasks per scope, so they are transformed per range.
 */
export function sectionViews(lines: string[], from: number, documentOptions: TransformOptions): (start: number, end: number) => string {
  const text = lines.join('\n');
  const variables = documentVariables(lines);
  const skipped = sectionsOf(parseSmd(text).headings, lines.length).filter((s) => s.heading.agent === 'skip');
  const inSkipped = (line: number) => skipped.some((s) => line >= s.start && line <= s.end);
  const options = {
    ...documentOptions, figures: expandedFigures(text, viewReader(documentOptions)), changelogs: changelogEntries(lines, 0, specVersion(variables)), variables, literalLines: literalLines(text),
    inlineMath: inlineMathLines(text),
  };
  if (options.brief) return (start, end) => transform(lines, from, (l) => l >= start && l <= end && !inSkipped(l), options);
  const emitted: Array<[number, string]> = [];
  transform(lines, from, (l) => !inSkipped(l), { ...options, collect: emitted });
  const bound = (line: number) => {
    let lo = 0;
    let hi = emitted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (emitted[mid][0] < line) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const ordered = emitted.every((e, i) => i === 0 || emitted[i - 1][0] <= e[0]);
  return (start, end) => {
    const inRange = ordered
      ? emitted.slice(bound(start), bound(end + 1))
      : emitted.filter(([at]) => at >= start && at <= end);
    return inRange.map(([, line]) => line).join('\n').replace(/\n{3,}/g, '\n\n');
  };
}

/** The agent view of any line range of a document (zero-based, inclusive), with the context of the whole document. */
export function agentViewRanges(text: string, options: AgentViewOptions = {}): (start: number, end: number) => string {
  const view = sectionViews(text.split(/\r?\n/), parseFrontMatter(text).bodyStartLine, options);
  return (start, end) => view(start, end).replace(/\n{3,}/g, '\n\n').trim();
}

export function neutralWrapper(line: string): string {
  return line.replace(/^(\s*)<(\/?(?:included|agent-instructions)\b)/i, '$1&lt;$2');
}

interface EmittedEvidenceLine {
  line: string;
  sourceLine?: number;
}

function evidenceFollower(lines: string[], options: TransformOptions): (name: string, start: number, end: number) => EmittedEvidenceLine[] {
  let known: { blocks: DocumentBlock[]; records: EvidenceRecord[]; emitted: Array<[number, string]> } | undefined;
  const read = () => {
    if (!known) {
      const text = lines.join('\n');
      const hidden = peopleOnly(text, !!options.includeHuman);
      const inHidden = (line: number) => hidden.some(([a, b]) => line >= a && line <= b);
      const blocks = documentBlocks(text, options.today);
      const records = evidenceRecords(text, blocks).filter((r) => !inHidden(r.line));
      const emitted: Array<[number, string]> = [];
      const bodyStart = parseFrontMatter(text).bodyStartLine;
      transform(lines, bodyStart, (l) => !inHidden(l), {
        today: options.today, lineRefs: options.lineRefs, includeHuman: options.includeHuman, collect: emitted,
      });
      known = { blocks, records, emitted };
    }
    return known;
  };
  return (name, start, end) => {
    if (name !== 'requirement' && name !== 'acceptance') return [];
    const { blocks, records, emitted } = read();
    const block = blocks.find((b) => b.line === start && b.type === name);
    const id = typeof block?.attrs.id === 'string' ? block.attrs.id : undefined;
    if (!id) return name === 'requirement' ? [{ line: '[evidence: none for this requirement, which has no id]' }] : [];
    const mine = records.filter((r) => r.supports.some((t) => t.id === id) || r.contradicts.some((t) => t.id === id));
    if (!mine.length) return name === 'requirement' ? [{ line: `[evidence: none for ${id}]` }] : [];
    return mine.flatMap((r) => {
      const inside = r.line > start && r.line <= end;
      const view = inside
        ? []
        : emitted.filter(([at]) => at >= r.line && at <= r.endLine).map(([at, line]) => ({ line, sourceLine: at }));
      return [{ line: evidenceLine(r, id, inside) }, ...view];
    });
  };
}

function evidenceLine(r: EvidenceRecord, id: string, above: boolean): string {
  const support = r.supports.find((t) => t.id === id);
  const how = support ? 'supports it' : 'contradicts it';
  const facts = [r.method ?? 'method not stated', r.result ?? 'no result', ...(r.by ? [`by ${r.by}`] : []), ...(r.date ? [r.date] : [])];
  const target = support ?? r.contradicts.find((t) => t.id === id);
  const outdated = target?.freshness === 'outdated'
    ? [`OUTDATED: ${id} changed after revision ${target.recorded}, recheck before treating it as current`]
    : [];
  return `[evidence for ${id}: ${r.id ?? 'a record'} ${how} · ${[...facts, ...outdated].join(' · ')} · L${r.line + 1}${above ? ', shown above' : ''}]`;
}

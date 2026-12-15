import { todayOf } from './clock';
import {
  closeContainers, closerColons, CONTAINER_CLOSE, CONTAINER_OPEN, displayMath, openerColons, parseContainerInfo, type ContainerInfo,
} from './containers';
import { parseFrontMatter } from './frontmatter';
import { inlineText } from './inlineText';
import type { Heading } from './markdownItFactory';
import { htmlCommentLines, parseSmd } from './parse';
import { hasAnswer, isLifecycleQuestion, questionStatus, tagContext } from './semanticTags';
import { CONTAINERS, idList } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { extractTasks } from './tasks';
import { closesFenceLine, codeFenceOpen, own } from './util';
import { documentVariables } from './variables';
import { scanFlowBlocks, type FlowBlock } from './flowParser';
import { FLOW_REF_ATTRS } from './flowSpec';

/** A heading or container that holds a block. */
export interface QueryAncestor {
  type: string;
  /** Zero-based line of the heading or the opening fence. */
  line: number;
  title: string;
  id?: string;
}

/** A block of a document as `query` sees it, without its agent view text. */
export interface DocumentBlock {
  /** Container name (`decision`, `risk`, `api`, `warning`…), `task` or `heading`. */
  type: string;
  /** Zero-based first line. */
  line: number;
  /** Zero-based last line: the closing fence, the task line itself, or the last line of a heading's section. */
  endLine: number;
  title: string;
  /**
   * Attributes as written plus the registry's defaults (a decision is `proposed`, a risk's impact `medium`).
   * Tasks have `done`, `overdue`, and `owner` (a list), `priority`, `due` and `id` when given; headings `level` and `id`.
   */
  attrs: Record<string, string | string[]>;
  /** The nearest heading above the block; for a heading, its parent heading. */
  section: string | null;
  /** The headings and containers that hold the block, outermost first (T4). */
  ancestors: QueryAncestor[];
}

/** The state a question's `status` selector tests, when it differs from what is written (see questionStates). */
export const questionState = new WeakMap<DocumentBlock, string>();

/**
 * Every block `query` can select (headings, tasks, containers), in document order, with lines, attributes as
 * written plus defaults, and the nearest section. Cheaper than `querySmd(text, '*')`: no agent view is built.
 */
export function documentBlocks(text: string, today = todayOf()): DocumentBlock[] {
  return blocksOf(text, text.split(/\r?\n/), today);
}

export function blocksOf(text: string, lines: string[], today: string): DocumentBlock[] {
  const headings = parseSmd(text).headings;
  const sectionAt = (line: number) => {
    let section: string | null = null;
    for (const h of headings) {
      if (h.line >= line) break;
      section = h.text;
    }
    return section;
  };
  const containers = containerBlocks(lines, parseFrontMatter(text).bodyStartLine, sectionAt, htmlCommentLines(text));
  questionStates(text, containers);
  const blocks = [
    ...headingBlocks(headings, lines.length),
    ...taskBlocks(text, today, sectionAt),
    ...flowDocumentBlocks(text, sectionAt),
    ...containers,
  ].sort((a, b) => a.line - b.line);
  for (const [block, held] of ancestorBlocks(blocks)) {
    block.ancestors = held.map((a) => ({ type: a.type, line: a.line, title: a.title, ...(typeof a.attrs.id === 'string' ? { id: a.attrs.id } : {}) }));
  }
  return blocks;
}

/** The headings and containers that hold each block, outermost first: those that start above it and end at or after it. */
export function ancestorBlocks(blocks: DocumentBlock[]): Map<DocumentBlock, DocumentBlock[]> {
  const holders = blocks.filter((b) => b.type !== 'task' && b.type !== 'flow');
  return new Map(blocks.map((b) => [b, holders.filter((h) => h.line < b.line && h.endLine >= b.line)]));
}

function flowDocumentBlocks(text: string, sectionAt: (line: number) => string | null): DocumentBlock[] {
  const flows = scanFlowBlocks(text);
  if (!flows.length) return [];
  return flows.map((fb) => ({
    type: 'flow',
    line: fb.fenceLine,
    endLine: fb.endLine,
    title: fb.title ?? fb.figureCaption ?? 'flow',
    attrs: collectFlowQueryAttrs(fb),
    section: sectionAt(fb.fenceLine),
    ancestors: [],
  }));
}

function collectFlowQueryAttrs(fb: FlowBlock): Record<string, string | string[]> {
  const buckets = new Map<string, Set<string>>();
  const add = (k: string, v: string | undefined) => {
    if (!v) return;
    let set = buckets.get(k);
    if (!set) { set = new Set(); buckets.set(k, set); }
    set.add(v);
  };
  for (const b of fb.boundaries) {
    for (const [k, v] of Object.entries(b.attrs)) {
      if (k !== 'color') add(k, FLOW_REF_ATTRS.includes(k) ? v.replace(/^#/, '') : v);
    }
  }
  for (const n of fb.nodes) {
    if (n.implicit) continue;
    add('kind', n.kind);
    add('node', n.id);
    for (const [k, v] of Object.entries(n.attrs)) {
      if (k === 'color') continue;
      if (k === 'transforms') for (const t of v.split(',')) add('transforms', t.trim());
      else if (FLOW_REF_ATTRS.includes(k)) for (const id of v.split(',')) add(k, id.trim().replace(/^#/, ''));
      else add(k, v);
    }
  }
  for (const e of fb.edges) {
    add('mode', e.coupling.mode);
    for (const [k, v] of Object.entries(e.attrs)) {
      if (k === 'color') continue;
      if (k === 'transforms') for (const t of v.split(',')) add('transforms', t.trim());
      else if (FLOW_REF_ATTRS.includes(k)) for (const id of v.split(',')) add(k, id.trim().replace(/^#/, ''));
      else add(k, v);
    }
  }
  const attrs: Record<string, string | string[]> = {
    lens: fb.defaultLens,
    direction: fb.direction,
    zoom: String(fb.initialZoomDepth),
    depth: String(fb.maxDepth),
    nodes: String(fb.nodes.filter((n) => !n.implicit).length),
    edges: String(fb.edges.length),
  };
  if (fb.figureId) attrs.id = fb.figureId;
  for (const [k, set] of buckets) {
    const vals = [...set];
    if (vals.length === 1 && !(k in attrs)) attrs[k] = vals[0]!;
    else if (vals.length > 0) attrs[k] = vals;
  }
  return attrs;
}

function questionStates(text: string, containers: DocumentBlock[]): void {
  if (!containers.some((b) => b.type === 'question')) return;
  const context = tagContext(text);
  if (!context) return;
  for (const b of containers) {
    const tag = b.type === 'question' ? context.byLine.get(b.line) : undefined;
    if (!tag) continue;
    const answer = hasAnswer(tag, context.blocks, context.answered);
    if (isLifecycleQuestion(tag, answer)) questionState.set(b, questionStatus(tag, answer));
  }
}

function headingBlocks(headings: Heading[], lineCount: number): DocumentBlock[] {
  return headings.map((h, i) => {
    const next = headings.slice(i + 1).find((n) => n.level <= h.level);
    const parent = headings.slice(0, i).reverse().find((p) => p.level < h.level);
    return {
      type: 'heading', line: h.line, endLine: (next?.line ?? lineCount) - 1, title: h.text,
      attrs: { level: String(h.level), id: h.slug, ...(h.agent ? { agent: h.agent } : {}) },
      section: parent?.text ?? null,
      ancestors: [],
    };
  });
}

function taskBlocks(text: string, today: string, sectionAt: (line: number) => string | null): DocumentBlock[] {
  return extractTasks(text, today).map((t) => ({
    type: 'task', line: t.line, endLine: t.line, title: t.text,
    attrs: {
      done: String(t.done),
      overdue: String(t.overdue ?? false),
      ...(t.assignees.length ? { owner: t.assignees } : {}),
      ...(t.priority ? { priority: t.priority } : {}),
      ...(t.due ? { due: t.due } : {}),
      ...(t.id ? { id: t.id } : {}),
      ...(t.depends ? { depends: t.depends, blocked: String(Boolean(t.blocked?.length)) } : {}),
    },
    section: sectionAt(t.line),
    ancestors: [],
  }));
}

function containerBlocks(
  lines: string[],
  from: number,
  sectionAt: (line: number) => string | null,
  comments: ReadonlyArray<readonly [number, number]>,
): DocumentBlock[] {
  const variables = documentVariables(lines);
  const spec = specVersion(variables);
  const blocks: DocumentBlock[] = [];
  const open: Array<{ block: DocumentBlock; colons: number }> = [];
  let fence: Fence = null;
  const inMath = displayMath(lines);
  const inComment = (line: number) => comments.some(([a, b]) => line >= a && line < b);
  for (let i = from; i < lines.length; i++) {
    const step = fenceStep(lines[i], fence);
    fence = step.fence;
    if (step.code || inMath(i) || inComment(i)) continue;
    if (CONTAINER_CLOSE.test(lines[i])) {
      // The fence's own container ends on it; one closed with it (spec v2) ends on the line before.
      const done = closeContainers(open, closerColons(lines[i]), spec, (o) => o.colons);
      done.forEach((o, k) => { o.block.endLine = k === done.length - 1 ? i : i - 1; });
      continue;
    }
    const info = openingOf(lines[i], spec);
    if (!info) continue;
    const block: DocumentBlock = { type: info.name, line: i, endLine: lines.length - 1, title: inlineText(info.title, { variables }), attrs: containerAttrs(info), section: sectionAt(i), ancestors: [] };
    // A nested acceptance verifies the requirement it sits in (semantic tags R33).
    const parent = info.name === 'acceptance' ? [...open].reverse().find((o) => o.block.type === 'requirement')?.block.attrs.id : undefined;
    if (typeof parent === 'string') block.attrs.verifies = [...new Set([parent, ...idList(String(block.attrs.verifies ?? ''))])].join(',');
    blocks.push(block);
    open.push({ block, colons: openerColons(lines[i]) });
  }
  return blocks;
}

type Fence = { char: string; len: number } | null;

function fenceStep(line: string, fence: Fence): { fence: Fence; code: boolean } {
  if (!fence) {
    const open = codeFenceOpen(line);
    return { fence: open ? { char: open.char, len: open.len } : null, code: Boolean(open) };
  }
  return { fence: closesFenceLine(line, fence.char, fence.len) ? null : fence, code: true };
}

function openingOf(line: string, _spec: SpecVersion): ContainerInfo | null {
  const open = CONTAINER_OPEN.exec(line);
  return open ? parseContainerInfo(open[3] + open[4]) : null;
}

function containerAttrs(info: ContainerInfo): Record<string, string | string[]> {
  const attrs: Record<string, string | string[]> = { ...own(CONTAINERS, info.name)?.defaults, ...info.attrs.values };
  delete attrs.title;
  if (info.name === 'api') attrs.method = String(attrs.method).toUpperCase();
  if (info.attrs.id) attrs.id = info.attrs.id;
  if (info.attrs.classes.length) attrs.class = info.attrs.classes;
  return attrs;
}

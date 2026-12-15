import { escapeHtml, parseAttrs } from './attrs';
import { mapOutsideCodeSpans } from './codeSpans';
import { closedBy, CONTAINER_CLOSE, CONTAINER_OPEN, parseContainerInfo, unknownContainerTitle, type ContainerInfo } from './containers';
import { parseFenceInfo, sliceLines } from './fence';
import { flowToMermaid } from './flowMermaid';
import { refDirective, type Figure, type FigureNumber } from './figures';
import { idHref, splitIdRef } from './idTarget';
import {
  containerEnd, hasIncludes, includeHref, includeLabel, includePath, includeRequest, innerScope, loadInclude, rootScope, type IncludeScope,
} from './include';
import { githubIds, markdownHeadings, type MarkdownHeading } from './githubSlug';
import { expandedFigures, figuresOf, includedLines, includeKey, includeSource, type ExpandedFigures } from './includeText';
import { aroundInlineMath, convertedParts, inlineItemLines, inlineMathLines, literalLines, parseSmd, renderedTaskLines, type InlinePart } from './parse';
import { splitTaskId } from './taskId';
import { countsTasks, progressState, progressWords, type TaskCount } from './progress';
import { sectionTaskCounts } from './progressCounts';
import { quoteCite } from './quote';
import { renderSmd } from './render';
import { riskMatrixMarkdown } from './risks';
import { dependencyGraphMarkdown, docHealthMarkdown, effectiveSource, traceMatrixMarkdown } from './computedHtml';
import type { ComputedSourceOptions } from './markdownItSetup';
import { REVIEW_CONTAINERS } from './revision';
import { withoutHeadingAttrs } from './sections';
import { idList, INLINE_DIRECTIVES, isKnownDirective } from './spec';
import { hasAnswer, isLifecycleQuestion, questionStatus, tagContext, type TagContext } from './semanticTags';
import { specVersion, type SpecVersion } from './specVersion';
import { closesFenceLine, codeFenceOpen, own, splitKbdKeys } from './util';
import { documentVariables, substituteLine, type Variables } from './variables';

export interface ToMarkdownOptions {
  /**
   * Read files for file="…" code embeds and `:::include` blocks; without it an embed becomes a link only,
   * and an include its fallback body (or a link when it has none).
   */
  readFile?: (relativePath: string) => string | undefined;
  /** Keep `:::comment` and `:::suggestion` blocks (as quotes). Left out by default, as every export leaves them out. */
  comments?: boolean;
  /** The document's path, so that `supersedes=this.smd#D1` counts like `supersedes=D1` (semantic tags R19, R53). */
  file?: string;
  /** "Today" as YYYY-MM-DD for overdue checks in computed blocks (default: the current date). */
  today?: string;
}

const TICK = '`';

/** Internal conversion state passed explicitly across nested includes instead of module-level WeakMaps (`CE5`). */
interface ConvertState {
  readonly scope?: IncludeScope;
  readonly variables?: Variables;
  readonly numbering?: FigureNumbering;
}

/**
 * Convert .smd to plain GitHub-flavored Markdown. Styling is dropped but the
 * meaning is kept: callouts become GitHub alerts, tabs become labelled
 * sections, badges become code spans, and so on. Mermaid and math are left
 * untouched because GitHub renders both natively.
 */
export function smdToMarkdown(text: string, options: ToMarkdownOptions = {}): string {
  return new MarkdownConverter(options).convert(text).markdown;
}

/**
 * Stateful converter encapsulating document/include conversion context without `WeakMap` side-channels (`CE5`).
 */
class MarkdownConverter {
  constructor(private readonly options: ToMarkdownOptions, private readonly state: ConvertState = {}) {}

  convert(text: string): { markdown: string; headingIds?: HeadingIds[] } {
    const options = this.options;
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    const numbering = this.state.numbering ?? { figures: expandedFigures(text, options.readFile), key: '', offset: 0 };
    const figures = { byId: numbering.figures.byId, blocks: numbering.figures.blocks, own: figuresOf(numbering.figures, numbering.key) };
    const variables = this.state.variables ?? documentVariables(lines);
    const spec = specVersion(variables);
    const literal = literalLines(text);
    const inlineMath = inlineMathLines(text);
    const inlineItems = inlineItemLines(text);
    const tasks = renderedTaskLines(text);
    const stack: Frame[] = [];
    let tags: TagContext | undefined | null = null;
    const tagsHere = () => (tags === null ? (tags = tagContext(text, options.file)) : tags);
    const prefix = () => stack.map((f) => f.prefix).join('');
    const emit = (line: string) => {
      const p = prefix();
      out.push(line.trim() === '' ? p.trimEnd() : p + line);
    };

    let fence: string | null = null;
    let flowFence: { char: string; len: number; indent: string; marker: string; title?: string; inFigure: boolean; body: string[] } | null = null;
    const flushFlowFence = () => {
      if (!flowFence) return;
      if (flowFence.title && !flowFence.inFigure) { emit(`**${TICK}${flowFence.title}${TICK}**`); emit(''); }
      emit(`${flowFence.indent}${flowFence.marker}mermaid`);
      for (const ml of flowToMermaid(flowFence.body, flowFence.inFigure ? undefined : flowFence.title).split('\n')) emit(flowFence.indent + ml);
      emit(flowFence.indent + flowFence.marker);
      flowFence = null;
    };
    let i = 0;
    let current = 0;
    let sectionCounts: ((line: number) => TaskCount) | undefined;
    const counts = () => (sectionCounts ??= sectionTaskCounts(text, undefined, spec))(current);

    if (lines[0]?.trimEnd() === '---') {
      const end = lines.findIndex((l, idx) => idx > 0 && /^(---|\.\.\.)\s*$/.test(l));
      if (end > 0) {
        out.push(...lines.slice(0, end + 1));
        i = end + 1;
      }
    }
    const bodyStart = i;

    for (; i < lines.length; i++) {
      const line = lines[i];
      if (flowFence) {
        if (closesFenceLine(line, flowFence.char, flowFence.len)) flushFlowFence();
        else flowFence.body.push(line);
        continue;
      }
      if (fence) {
        emit(line);
        if (closesFenceLine(line, fence[0], fence.length)) fence = null;
        continue;
      }
      const fenceOpen = codeFenceOpen(line);
      if (fenceOpen) {
        const info = parseFenceInfo(fenceOpen.info);
        const marker = fenceOpen.marker;
        if (info.file) {
          let j = i + 1;
          while (j < lines.length && !closesFenceLine(lines[j], fenceOpen.char, fenceOpen.len)) j++;
          const range = info.lines ? `#L${info.lines[0]}-L${info.lines[1]}` : '';
          emit(`[${TICK}${info.title ?? info.file}${TICK}](${info.file}${range})`);
          const content = options.readFile?.(info.file);
          if (content !== undefined) {
            emit('');
            emit(marker + info.lang);
            for (const l of sliceLines(content, info.lines).text.replace(/\n$/, '').split('\n')) emit(l);
            emit(marker);
          }
          i = j;
          continue;
        }
        if (info.lang.toLowerCase() === 'flow') {
          flowFence = {
            char: fenceOpen.char,
            len: fenceOpen.len,
            indent: fenceOpen.indent,
            marker,
            title: info.title,
            inFigure: stack.some((f) => f.name === 'figure'),
            body: [],
          };
          continue;
        }
        fence = marker;
        if (info.title) { emit(`**${TICK}${info.title}${TICK}**`); emit(''); }
        emit(fenceOpen.indent + marker + info.lang);
        continue;
      }

      const notLiteral = !literal.has(i);
      const close = notLiteral && CONTAINER_CLOSE.exec(line);
      if (close && stack.length) {
        closeFrames(stack, closedBy(stack.map((f) => f.len), close[2].length, spec), emit);
        continue;
      }
      const open = notLiteral && CONTAINER_OPEN.exec(line);
      const info = open ? parseContainerInfo(open[3] + open[4]) : null;
      if (open && info) {
        if (REVIEW_CONTAINERS.includes(info.name) && !options.comments) {
          i = containerEnd(lines, i, spec, bodyStart);
          continue;
        }
        if (info.name === 'include') {
          const len = open[2].length;
          i = this.includeMarkdown(info, {
            lines, open: i, from: bodyStart, spec, options, numbering, variables, emit, keepBody: () => stack.push({ len, prefix: '' }),
          });
          continue;
        }
        current = i;
        const rawTitle = info.title ? substituteLine(info.title, variables) : '';
        const safeRawTitle = info.name === 'details' ? escapeOutsideCode(rawTitle) : rawTitle;
        const title = safeRawTitle ? convertInline(safeRawTitle, figures.byId, spec, figures.blocks, counts) : '';
        const requirement = info.name === 'acceptance' ? [...stack].reverse().find((f) => f.name === 'requirement')?.id : undefined;
        const head = containerMarkdown({
          name: info.name, title, values: info.attrs.values, id: info.attrs.id, figure: figures.own.get(i + numbering.offset), text, spec,
          line: i, requirement, tags: tagsHere,
          computed: { today: options.today, readFile: options.readFile, reviewBlocks: options.comments ? 'shown' : 'hidden' },
        });
        for (const l of head.before ?? []) emit(l);
        stack.push({
          len: open[2].length, prefix: head.prefix, ...(head.close === undefined ? {} : { close: head.close }), ...(head.end ? { end: head.end } : {}),
          name: info.name, ...(info.attrs.id ? { id: info.attrs.id } : {}),
        });
        for (const l of head.inside ?? []) emit(l);
        continue;
      }
      current = i;
      const converted = lineMarkdown(line, literal.has(i), { variables, figures: figures.byId, blocks: figures.blocks, spec, counts }, inlineMath.get(i), inlineItems.get(i));
      emit(tasks.has(i) ? taskAnchor(converted) : converted);
    }
    flushFlowFence();
    return headingAnchors(text, out.join('\n').replace(/\n{3,}/g, '\n\n'), options, !!this.state.scope);
  }

  private includeMarkdown(info: ContainerInfo, at: IncludeAt & { variables: Variables }): number {
    const { lines, open, options } = at;
    const request = includeRequest(info.attrs.values);
    const scope = this.state.scope ?? rootScope(lines.join('\n'));
    const end = containerEnd(lines, open, at.spec, at.from);
    const result = request && loadInclude(request, scope, includeSource(options.readFile));
    if (result?.ok) {
      const inc = result.include;
      const { numbering } = at;
      const childConverter = new MarkdownConverter(
        { readFile: options.readFile, comments: options.comments, today: options.today },
        {
          scope: innerScope(scope, inc),
          variables: at.variables,
          numbering: { figures: numbering.figures, key: includeKey(numbering.key, open + numbering.offset), offset: inc.start - 1 },
        },
      );
      const text = ['', ...includedLines(inc).slice(inc.start, inc.end + 1)].join('\n');
      at.emit(`<!-- included from ${includeLabel(inc.path, request?.section)} -->`);
      childConverter.convert(text).markdown.split('\n').slice(1).forEach(at.emit);
      return end;
    }
    if (request && !lines.slice(open + 1, end).some((l) => l.trim())) {
      const path = includePath(scope.dir, request.file);
      at.emit(`[${includeLabel(path, request.section)}](${includeHref(path, request.section) ?? path})`);
    }
    at.keepBody();
    return open;
  }
}

/** A heading of the converted text with the id Semantic Markdown gives it and the one GitHub gives it. */
interface HeadingIds extends MarkdownHeading { smd: string; github: string }

/**
 * `<a id="smd-id"></a>` before each heading whose GitHub id differs from its own, so that links written with
 * either id work on GitHub. Added once, to the whole document, after its includes are converted into it.
 */
function headingAnchors(
  text: string,
  markdown: string,
  options: ToMarkdownOptions,
  isIncluded: boolean,
): { markdown: string; headingIds?: HeadingIds[] } {
  if (isIncluded) return { markdown };
  const pairs = headingIdPairs(text, markdown, options.readFile);
  // markdown-it also ends lines at a lone `\r`, so its line numbers only match these lines when there is none.
  if (/\r(?!\n)/.test(markdown)) return { markdown, headingIds: pairs };
  const lines = markdown.split('\n');
  const differ = (pairs ?? []).filter((p) => p.github !== p.smd && p.line < lines.length);
  if (!differ.length) return { markdown, headingIds: pairs };
  // From the last heading up, so the lines of those above stay where they are.
  for (let k = differ.length - 1; k >= 0; k--) lines.splice(differ[k].line, 0, ...anchorLines(lines, differ[k]));
  return { markdown: lines.join('\n'), headingIds: pairs };
}

/**
 * The document's headings paired with the headings of its plain Markdown, which come in the same order.
 * Undefined when they don't pair up (the converted text has more or fewer headings).
 */
function headingIdPairs(text: string, markdown: string, readFile: ToMarkdownOptions['readFile']): HeadingIds[] | undefined {
  const own = readFile && hasIncludes(text) ? renderSmd(text, { readFile }).headings : parseSmd(text).headings;
  const plain = markdownHeadings(withoutFrontMatter(markdown));
  if (plain.length !== own.length) return undefined;
  const github = githubIds(plain.map((h) => h.text));
  return plain.map((h, i) => ({ ...h, smd: own[i].slug, github: github[i] }));
}

/** Front matter as blank lines: GitHub shows it as a table, so its lines are never headings. */
function withoutFrontMatter(markdown: string): string {
  const lines = markdown.split('\n');
  if (lines[0]?.trimEnd() !== '---') return markdown;
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  return end < 0 ? markdown : [...lines.slice(0, end + 1).map(() => ''), ...lines.slice(end + 1)].join('\n');
}

/**
 * The lines that go before a heading for its Semantic Markdown id: the anchor, inside the same blockquotes as the
 * heading. A blank line keeps it out of a paragraph or table just above, and out of a setext heading's text.
 */
function anchorLines(lines: string[], heading: HeadingIds): string[] {
  const line = lines[heading.line];
  const prefix = line.slice(0, line.length - line.replace(/^[>\s]+/, '').length);
  const blank = prefix.trimEnd();
  const above = heading.line > 0 ? lines[heading.line - 1].replace(/^[>\s]+/, '') : '';
  const anchor = `${prefix}<a id="${heading.smd.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></a>`;
  return [...(above ? [blank] : []), anchor, ...(heading.atx ? [] : [blank])];
}

/**
 * The id GitHub gives each of the document's own headings (as `parseSmd` lists them) in its `to-md` output.
 * When that output's headings don't pair up with the document's, each heading's text stands in for its output.
 */
export function githubHeadingIds(text: string): string[] {
  const pairs = new MarkdownConverter({}).convert(text).headingIds;
  return pairs ? pairs.map((p) => p.github) : githubIds(parseSmd(text).headings.map((h) => h.text));
}

/**
 * How the converted text's figures are numbered: together with the whole document's, as rendered output numbers
 * them. `key` is the document's in `figures`, and `offset` turns a line of the text into a line of that document.
 */
interface FigureNumbering { figures: ExpandedFigures; key: string; offset: number }
/**
 * A line of text in plain Markdown: a heading without its attributes, `{{name}}` replaced and inline syntax
 * converted. A line of code or display math (`literal`) stays as written, since nothing on it is inline syntax.
 * `math` is the line's inline math when it is read with the lines around it (see mathOnLine), and `parts` its parts of
 * inline items that run over several lines (see inlineItemLines): each item converts as a whole.
 */
function lineMarkdown(
  line: string, literal: boolean,
  document: { variables: Variables; figures: ReadonlyMap<string, FigureNumber>; blocks?: ReadonlySet<string>; spec: SpecVersion; counts?: () => TaskCount },
  math?: ReadonlyArray<[number, number]>,
  parts?: ReadonlyArray<InlinePart>,
): string {
  if (literal) return line;
  // In spec v2 a trailing `{}` or `{word}` is heading text, which GitHub shows too.
  const content = /^\s{0,3}#{1,6}\s/.test(line) ? withoutHeadingAttrs(line) : line;
  // Math is set aside before `{{name}}` is replaced, as rendering reads it.
  const convert = (text: string) => convertInline(substituteLine(text, document.variables), document.figures, document.spec, document.blocks, document.counts);
  const asWritten = content === line;
  return aroundInlineMath(content, convert, asWritten ? math : undefined, asWritten ? convertedParts(parts, (whole) => aroundInlineMath(whole, convert)) : []);
}

/** A task's `{#id}` as an anchor, as a container's id is written, so `#id` links still lead to it on GitHub. */
function taskAnchor(line: string): string {
  const { text, id } = splitTaskId(line);
  return id ? `${text} <a id="${id}"></a>` : line;
}

/** A container being converted: its colon count, the prefix of its lines, and what closes it. */
interface Frame { len: number; prefix: string; close?: string; end?: string[]; name?: string; id?: string }

/** A closing fence closes the frames from index `at` on (see closedBy), innermost first. */
function closeFrames(stack: Frame[], at: number, emit: (line: string) => void): void {
  while (stack.length > Math.max(at, 0)) {
    stack.at(-1)!.end?.forEach((l) => emit(l));
    const frame = stack.pop()!;
    if (frame.close !== undefined) {
      for (const l of frame.close.split('\n')) emit(l);
    }
    if (frame.prefix) emit(''); // end the blockquote so the next one doesn't merge into it
  }
}

interface IncludeAt {
  lines: string[];
  /** The line of the `:::include`. */
  open: number;
  /** The first body line, and the version: spec v2 pairs closing fences by colon count. */
  from: number;
  spec: SpecVersion;
  options: ToMarkdownOptions;
  numbering: FigureNumbering;
  emit: (line: string) => void;
  /** Convert the block's body as content, as for a box. */
  keepBody: () => void;
}

/**
 * `:::include` in plain Markdown, which GitHub can't include: the included text, converted, in place of the block.
 * When it can't be read, the fallback body is kept, after a link to the file when the body is empty. Returns the
 * line to go on after: the closing `:::` when the body is skipped.
 */
/** A container's opening line in plain Markdown. */
interface ContainerSource {
  name: string;
  title: string;
  values: Record<string, string>;
  id?: string;
  /** The `:::figure` that opens on this line. */
  figure?: Figure;
  /** The whole document (`:::risk-matrix` summarizes its risks). */
  text: string;
  /** The document's spec version, for inline text in attribute values. */
  spec: SpecVersion;
  /** The zero-based line it opens on. */
  line?: number;
  /** The id of the requirement it sits in (a nested acceptance verifies it). */
  requirement?: string;
  /** What the document's blocks say about each other, read on the first ask. */
  tags?: () => TagContext | undefined;
  /** Options forwarded to computed block synthesizers (`today`, `readFile`, `reviewBlocks`). */
  computed?: ComputedSourceOptions;
}

/**
 * What a container becomes: lines before its content (outside it), the prefix of its content lines
 * (`> ` for blockquotes), lines that start its content, lines that end it (inside it) and a line that closes it.
 */
interface ContainerMarkdown { before?: string[]; prefix: string; inside?: string[]; end?: string[]; close?: string }

const withTitle = (label: string, title: string) => `**${label}${title ? `: ${title}` : ''}**`;

/** The content as it is, after a `**Title**` paragraph when there is a title. */
const titledContent = (title: string): ContainerMarkdown => ({ before: title ? [`**${title}**`, ''] : [], prefix: '' });

/** A GitHub alert (`> [!NOTE]`) with a bold first line. */
const alert = (kind: string, first: string): ContainerMarkdown => ({ before: [`> [!${kind}]`], prefix: '> ', inside: first ? [first, ''] : [] });

/** What supersedes a decision (by id), from the document's other decisions. */
const supersededBy = (c: ContainerSource) => (c.id ? c.tags?.()?.supersededBy.get(c.id) : undefined);

function decisionMarkdown(c: ContainerSource): ContainerMarkdown {
  const { title, values: v } = c;
  const by = supersededBy(c);
  const links = [v.supersedes ? `supersedes ${idList(v.supersedes).join(', ')}` : '', by ? `superseded by ${by.join(', ')}` : '',
    v['depends-on'] ? `depends on ${idList(v['depends-on']).join(', ')}` : ''];
  const facts = [v.status ?? 'proposed', v.date, v.owner, ...links].filter(Boolean).join(' · ');
  // Its id only with a link, so decisions without one convert as before.
  const name = c.id && links.some(Boolean) ? `Decision ${c.id}` : 'Decision';
  return alert('NOTE', withTitle(`${name} (${facts})`, title));
}

/**
 * A semantic tag as a GitHub alert: a facts line (`**Requirement R1** · P0 · accepted`), the title, then the body
 * (semantic tags R5). The tag's name never appears as `:::` syntax.
 */
function tagAlert(kind: string, label: string, c: ContainerSource, facts: Array<string | undefined>): ContainerMarkdown {
  const first = [`**${label}${c.id ? ` ${c.id}` : ''}**`, ...facts.filter(Boolean)].join(' · ');
  return { before: [`> [!${kind}]`], prefix: '> ', inside: [first, '', ...(c.title ? [c.title, ''] : [])] };
}

const ids = (value: string | undefined) => (value ? idList(value).join(', ') : '');
const dependsOn = (v: Record<string, string>) => (v['depends-on'] ? `depends on ${ids(v['depends-on'])}` : '');

function requirementMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  return tagAlert('IMPORTANT', 'Requirement', c, [v.priority, v.status ?? 'proposed', v.owner, dependsOn(v)]);
}

function constraintMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  const level = v.level ?? 'must';
  let scope = '';
  if (v['applies-to']) scope = `applies to ${ids(v['applies-to'])}`;
  else if (v.scope?.toLowerCase() === 'document') scope = 'whole document';
  return tagAlert(level.toLowerCase() === 'should' ? 'WARNING' : 'CAUTION', 'Constraint', c, [level, scope, v.owner, dependsOn(v)]);
}

function acceptanceMarkdown(c: ContainerSource): ContainerMarkdown {
  const verifies = [...new Set([...(c.requirement ? [c.requirement] : []), ...idList(c.values.verifies ?? '')])];
  return tagAlert('NOTE', 'Acceptance', c, [verifies.length ? `verifies ${verifies.join(', ')}` : '', c.values.test ? `test ${c.values.test}` : '']);
}

/** An unvalidated or invalid assumption is a WARNING, a validated one a NOTE. */
function assumptionMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  const status = v.status ?? 'unvalidated';
  return tagAlert(status.toLowerCase() === 'validated' ? 'NOTE' : 'WARNING', 'Assumption', c,
    [status, v.owner, v['review-by'] ? `review by ${v['review-by']}` : '', dependsOn(v)]);
}

/** Passing evidence is a TIP, failing evidence a CAUTION, any other a NOTE. */
function evidenceMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  const result = v.result?.toLowerCase();
  let kind = 'NOTE';
  if (result === 'pass') kind = 'TIP';
  else if (result === 'fail') kind = 'CAUTION';
  return tagAlert(kind, 'Evidence', c, [
    v.supports ? `supports ${ids(v.supports)}` : '', v.contradicts ? `contradicts ${ids(v.contradicts)}` : '', v.method, v.result, v.commit, v.date, v.by,
    // A source the URL check refuses is left out (R42, evidence/source).
    quoteCite(v.source) ? v.source : '',
  ]);
}

/** Non-goals are an IMPORTANT alert: what the work leaves out matters as much as what it does (R57). */
function nonGoalsMarkdown(c: ContainerSource): ContainerMarkdown {
  return tagAlert('IMPORTANT', 'Non-goals', c, []);
}

/** A good example is a TIP, a bad one a CAUTION that says "Don't", any other a NOTE (R58). */
function exampleMarkdown(c: ContainerSource): ContainerMarkdown {
  const kind = c.values.kind?.toLowerCase();
  if (kind === 'do') return tagAlert('TIP', 'Example', c, ['do']);
  if (kind === 'dont') return tagAlert('CAUTION', 'Example', c, ["don't"]);
  return tagAlert('NOTE', 'Example', c, []);
}

/** A limitation is a WARNING until it is resolved, then a NOTE (R70). */
function limitationMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  const status = v.status ?? 'open';
  return tagAlert(status.toLowerCase() === 'resolved' ? 'NOTE' : 'WARNING', 'Limitation', c,
    [status, v.affects ? `affects ${ids(v.affects)}` : '', v.owner]);
}

function deprecatedMarkdown(c: ContainerSource): ContainerMarkdown {
  const v = c.values;
  return tagAlert('WARNING', 'Deprecated', c, [v.since ? `since ${v.since}` : '', v.use ? `use ${v.use}` : '']);
}

/** A question as before, unless it uses the lifecycle: then a facts line with its id and state comes first. */
function questionMarkdown(c: ContainerSource): ContainerMarkdown {
  const plain = alert('IMPORTANT', c.title ? `**${c.title}**` : '');
  const context = c.tags?.();
  const block = c.line === undefined ? undefined : context?.byLine.get(c.line);
  if (!context || block?.name !== 'question') return plain;
  const answer = hasAnswer(block, context.blocks, context.answered);
  if (!isLifecycleQuestion(block, answer)) return plain;
  const v = c.values;
  const between = idList(v.between ?? '');
  const facts = [questionStatus(block, answer), v.owner, v.due ? `due ${v.due}` : '',
    between.length ? `conflict between ${between.join(' and ')}` : '', v.reason ? `reason: ${v.reason}` : ''];
  const first = [`**Question${c.id ? ` ${c.id}` : ''}**`, ...facts.filter(Boolean)].join(' · ');
  return { ...plain, inside: [first, '', ...(c.title ? [`**${c.title}**`, ''] : [])] };
}

/** A review block, kept with `comments`: a quote with who wrote it, when and for what. */
function reviewMarkdown(label: string) {
  return ({ title, values: v }: ContainerSource): ContainerMarkdown => {
    const facts = [v.for ? `for ${v.for}` : '', v.author, v.date, v.status && v.status !== 'open' ? v.status : ''].filter(Boolean).join(' · ');
    const name = label === 'Comment' && v.kind === 'answer' ? 'Answer' : label;
    return { prefix: '> ', inside: [withTitle(`${name}${facts ? ` (${facts})` : ''}`, title), ''] };
  };
}

function riskMarkdown({ title, values: v }: ContainerSource): ContainerMarkdown {
  const facts = [`impact ${v.impact ?? 'medium'}`, v.likelihood ? `likelihood ${v.likelihood}` : '', v.owner ? `owner ${v.owner}` : '', v.status ?? '', dependsOn(v)]
    .filter(Boolean).join(', ');
  return alert(v.impact === 'high' || v.impact === 'critical' ? 'CAUTION' : 'WARNING', withTitle(`Risk (${facts})`, title));
}

function apiMarkdown({ title, values: v }: ContainerSource): ContainerMarkdown {
  const head = `**${TICK}${(v.method ?? 'GET').toUpperCase()} ${v.path ?? ''}${TICK}**${title ? ` — ${title}` : ''}${v.auth ? ` (auth: ${v.auth})` : ''}`;
  return { before: [head, ''], prefix: '' };
}

/** An anchor for `[Figure 2](#id)` links, the content, then the number and caption. */
function figureMarkdown({ title, id, figure }: ContainerSource): ContainerMarkdown {
  const label = figure?.label ?? 'Figure';
  return { before: id ? [`<a id="${id}"></a>`, ''] : [], prefix: '', close: `\n${title ? `**${label}:** ${title}` : `**${label}**`}` };
}

/** A blockquote of the body, then `— Author, *Source*` (the source linked to `cite` when that is http(s) or relative). */
function quoteMarkdown({ values, spec }: ContainerSource): ContainerMarkdown {
  const author = values.author?.trim() ? convertInline(values.author.trim(), undefined, spec) : '';
  const cite = quoteCite(values.cite);
  const source = values.source?.trim() ? convertInline(values.source.trim(), undefined, spec) : '';
  const linked = cite && source && !source.includes('](') ? `[${source}](${cite})` : source;
  const cited = linked && !/^[*_]/.test(linked) ? `*${linked}*` : linked;
  const by = [author, cited].filter(Boolean).join(', ');
  return { prefix: '> ', end: by ? ['', `— ${by}`] : [] };
}

const CONTAINER_MARKDOWN = new Map<string, (c: ContainerSource) => ContainerMarkdown>([
  ['agent', ({ title }) => alert('NOTE', withTitle('For agents', title))],
  ['human', ({ title }) => alert('NOTE', withTitle('For humans', title))],
  ['decision', decisionMarkdown],
  ['comment', reviewMarkdown('Comment')],
  ['suggestion', reviewMarkdown('Suggestion')],
  ['requirement', requirementMarkdown],
  ['constraint', constraintMarkdown],
  ['acceptance', acceptanceMarkdown],
  ['assumption', assumptionMarkdown],
  ['evidence', evidenceMarkdown],
  ['non-goals', nonGoalsMarkdown],
  ['example', exampleMarkdown],
  ['limitation', limitationMarkdown],
  ['deprecated', deprecatedMarkdown],
  ['risk', riskMarkdown],
  ['api', apiMarkdown],
  ['details', ({ title, values }) => ({
    before: [`<details${values.open === undefined ? '' : ' open'}><summary>${title || 'Details'}</summary>`, ''], prefix: '', close: '\n</details>',
  })],
  ['card', ({ title }) => ({ prefix: '> ', inside: title ? [`**${title}**`, ''] : [] })],
  ['risk-matrix', ({ title, text, computed }) => ({ before: riskMatrixMarkdown(effectiveSource(text, computed), title), prefix: '' })],
  ['trace-matrix', ({ title, text, computed }) => ({ before: [...(title ? [`**${title}**`, ''] : []), ...traceMatrixMarkdown(text, computed?.today, computed), ''], prefix: '' })],
  ['dependency-graph', ({ title, text, values, computed }) => ({ before: [...(title ? [`**${title}**`, ''] : []), ...dependencyGraphMarkdown(text, values.root, computed?.today, computed), ''], prefix: '' })],
  ['doc-health', ({ title, text, computed }) => ({ before: [...(title ? [`**${title}**`, ''] : []), ...docHealthMarkdown(text, computed?.today, computed), ''], prefix: '' })],
  ['alternatives', ({ title, values }) => ({ before: [withTitle(`Alternatives${values.decides ? ` (for ${values.decides})` : ''}`, title), ''], prefix: '' })],
  ['option', ({ title, values, id }) => {
    const status = (values.status ?? 'considered').toLowerCase();
    const kind = status === 'chosen' ? 'TIP' : status === 'rejected' ? 'WARNING' : 'NOTE';
    const facts = [`**Option${id ? ` ${id}` : ''}**`, status, values.effort ? `effort ${values.effort}` : '', values.owner ?? ''].filter(Boolean).join(' · ');
    return { ...alert(kind, ''), inside: [facts, '', ...(title ? [`**${title}**`, ''] : [])] };
  }],
  ['compare', ({ title }) => titledContent(title)],
  ['before', ({ title, values }) => ({ prefix: '> ', inside: [`**Before${values.label || title ? `: ${values.label || title}` : ''}**`, ''] })],
  ['after', ({ title, values }) => ({ prefix: '> ', inside: [`**After${values.label || title ? `: ${values.label || title}` : ''}**`, ''] })],
  ['metrics', ({ title }) => titledContent(title)],
  ['schema', ({ title, values, id }) => {
    const facts = [`**Schema${id ? ` ${id}` : ''}**`, (values.format ?? 'json').toUpperCase(), values.version ? `v${values.version}` : ''].filter(Boolean).join(' · ');
    return { ...alert('NOTE', ''), inside: [facts, '', ...(title ? [`**${title}**`, ''] : [])] };
  }],
  ['milestone', ({ title, values, id }) => {
    const facts = [`**Milestone${id ? ` ${id}` : ''}**`, values.status ?? 'planned', values.target ? `target ${values.target}` : '', values.owner ?? '', dependsOn(values)].filter(Boolean).join(' · ');
    return { ...alert('IMPORTANT', ''), inside: [facts, '', ...(title ? [`**${title}**`, ''] : [])] };
  }],
  ['gate', ({ title, values, id }) => {
    const status = (values.status ?? 'open').toLowerCase();
    const kind = status === 'blocked' ? 'CAUTION' : status === 'ready' ? 'TIP' : 'IMPORTANT';
    const facts = [`**Gate${id ? ` ${id}` : ''}**`, values.kind ?? '', status, values.owner ?? '', dependsOn(values)].filter(Boolean).join(' · ');
    return { ...alert(kind, ''), inside: [facts, '', ...(title ? [`**${title}**`, ''] : [])] };
  }],
  ['incident', ({ title, values, id }) => {
    const sev = values.severity?.toUpperCase();
    const facts = [`**Incident${id ? ` ${id}` : ''}**`, sev ?? '', values.status ?? 'active', values.commander ? `commander ${values.commander}` : '', values.detected ? `detected ${values.detected}` : ''].filter(Boolean).join(' · ');
    return { ...alert(sev === 'SEV1' || sev === 'SEV2' ? 'CAUTION' : 'WARNING', ''), inside: [facts, '', ...(title ? [`**${title}**`, ''] : [])] };
  }],
  ['tab', ({ title }) => ({ before: [`**${title || 'Tab'}**`, ''], prefix: '', close: '' })],
  ['figure', figureMarkdown],
  // The `- **Term**: definition` list reads well as it is.
  ['glossary', ({ title }) => titledContent(title)],
  // Its `## 1.2.0 — 2026-03-01` headings and lists are plain Markdown already.
  ['changelog', ({ title }) => titledContent(title)],
  ['quote', quoteMarkdown],
]);

/**
 * Callouts become alerts; box, tabs, columns, column, steps and timeline keep the content only, and unknown
 * containers keep their title as a `**Title**` paragraph before it (spec §3).
 */
function containerMarkdown(c: ContainerSource): ContainerMarkdown {
  if (c.name === 'question') return questionMarkdown(c);
  const kind = own(ALERTS, c.name);
  if (kind) return alert(kind, c.title ? `**${c.title}**` : '');
  return CONTAINER_MARKDOWN.get(c.name)?.(c) ?? titledContent(unknownContainerTitle(c.name, c.title));
}

const ALERTS: Record<string, string> = {
  note: 'NOTE', info: 'NOTE', tip: 'TIP', success: 'TIP', question: 'IMPORTANT', warning: 'WARNING', danger: 'CAUTION',
};

const STATUS_EMOJI: Record<string, string> = {
  green: '🟢', teal: '🟢', red: '🔴', pink: '🔴', orange: '🟠', amber: '🟡', yellow: '🟡',
  blue: '🔵', cyan: '🔵', indigo: '🔵', purple: '🟣', gray: '⚪', muted: '⚪',
};

/** Convert inline SMD syntax on one line, leaving code spans and `$inline math$` untouched. */
export function convertInline(
  line: string, figures?: ReadonlyMap<string, FigureNumber>, spec: SpecVersion = 2, blocks?: ReadonlySet<string>, counts?: () => TaskCount,
): string {
  return aroundInlineMath(line, (text) => mapOutsideCodeSpans(text, (part) => convertText(part, figures, spec, blocks, counts)));
}

/**
 * `:ref[id]` → `[Figure 2](#id)`, or `[id](#id)` for another block that gives the id (D4), and `:ref[other.smd#id]` →
 * `[other.smd#id](other.smd#id)` (R19); references to unknown or ambiguous ids stay as written.
 */
function refLinks(s: string, figures: ReadonlyMap<string, FigureNumber> | undefined, spec: SpecVersion, blocks?: ReadonlySet<string>): string {
  if (!figures?.size && !blocks?.size && !s.includes('#')) return s;
  return s.replace(refDirective(spec), (m, pre: string, raw: string) => {
    const id = raw.trim();
    const figure = figures?.get(id);
    if (figure) return `${pre}[${figure.label}](#${id})`;
    const other = splitIdRef(id);
    if (other.path) return `${pre}[${id}](${idHref(other)})`;
    return blocks?.has(id) ? `${pre}[${id}](#${id})` : m;
  });
}

/**
 * `:name[content]{attrs}` in text: a lower-case name in spec v1, any case in spec v2 (RFC proposal 11). A name with
 * neither `[content]` nor `{attributes}` is text, as in rendering. Content may run over a line break when an item is
 * read whole (see convertedParts).
 */
const DIRECTIVE_TEXT_V1 = /(^|[\s([{>*_~"'-]):([a-z][a-z0-9-]*)(?:\[([^\]]*)\])?(?:\{([^{}\n]*)\})?/g;
const DIRECTIVE_TEXT_V2 = /(^|[\s([{>*_~"'-]):([A-Za-z][A-Za-z0-9-]*)(?:\[([^\]]*)\])?(?:\{([^{}\n]*)\})?/g;

function convertText(
  s: string, figures: ReadonlyMap<string, FigureNumber> | undefined, spec: SpecVersion, blocks?: ReadonlySet<string>, counts?: () => TaskCount,
): string {
  return refLinks(s, figures, spec, blocks)
    .replace(spec >= 2 ? DIRECTIVE_TEXT_V2 : DIRECTIVE_TEXT_V1, (m, pre: string, name: string, content?: string, rawAttrs?: string) =>
      (content === undefined && rawAttrs === undefined ? m : directiveText(m, { pre, name, content: content ?? '', rawAttrs: rawAttrs ?? '' }, spec, counts)))
    .replace(/(!?)\[([^\]]*)\]\{([^{}\n]*)\}/g, (m, bang, content, rawAttrs) => {
      if (bang) return m;
      const attrs = parseAttrs(rawAttrs);
      return attrs ? spanMarkdown(content, attrs.values) : m;
    })
    .replace(/==(?=\S)([^=]+?)(?<=\S)==/g, '**$1**');
}

/**
 * A styled span's text, bold, italic or struck through as its `weight` and `style` say. Markdown has no colors, so a
 * span with a `color` or `bg` and no emphasis of its own is italic, which keeps it set apart: bold is taken by
 * `==highlights==` and priorities. Text with spaces at either end stays plain, since `* x *` is not emphasis.
 */
function spanMarkdown(content: string, values: Record<string, string>): string {
  let t = content;
  const style = values.style ?? '';
  const bold = values.weight === 'bold';
  const italic = style.includes('italic');
  const strike = style.includes('strike');
  const colored = values.color !== undefined || values.bg !== undefined;
  if (bold) t = `**${t}**`;
  if (italic || (colored && !bold && !strike && t !== '' && t.trim() === t)) t = `*${t}*`;
  if (strike) t = `~~${t}~~`;
  return t;
}

/**
 * One `:name[content]{attrs}` (`m` as written). In spec v2 a name outside the vocabulary is a directive (RFC proposal
 * 7b): its content converts as a styled span's does, unless its attribute list can't be read, when rendering shows it
 * as text too. In spec v1 it is text.
 */
function directiveText(m: string, d: { pre: string; name: string; content: string; rawAttrs: string }, spec: SpecVersion, counts?: () => TaskCount): string {
  const name = spec >= 2 ? d.name.toLowerCase() : d.name;
  const attrs = parseAttrs(d.rawAttrs);
  if (spec >= 2) {
    // A list that can't be read leaves the whole item as text, as rendering does.
    if (!attrs) return m;
    if (!Object.hasOwn(INLINE_DIRECTIVES, name)) return `${d.pre}${spanMarkdown(d.content, attrs.values)}`;
  }
  // Spec v1 reads only its own frozen names (D5): a directive added later is text there.
  if (!isKnownDirective(name, spec)) return m;
  return directiveMarkdown(m, d.pre, name, d.content, attrs?.values ?? {}, counts);
}

/** Escape raw `<`, `>` and `&` outside inline code spans before putting text in an HTML `<summary>`. */
function escapeOutsideCode(text: string): string {
  return mapOutsideCodeSpans(text, (part) => part.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
}

/** One `:name[content]{attrs}` in plain Markdown (`m` as written), or `m` for a name kept as written. */
function directiveMarkdown(m: string, pre: string, name: string, content: string, v: Record<string, string>, counts?: () => TaskCount): string {
  switch (name) {
    case 'badge': return `${pre}\`${content}\``;
    case 'kbd': return `${pre}${splitKbdKeys(content).map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('+')}`;
    case 'mention': return `${pre}${content}`;
    case 'depends': return `${pre}(depends on ${idList(content).join(', ')})`;
    case 'since': return `${pre}(since ${content.trim()})`;
    case 'priority': return `${pre}**${content}**`;
    case 'due': return `${pre}📅 ${content}`;
    case 'metric': return `${pre}**${content}**${v.label ? ` ${v.label}` : ''}${v.delta ? ` (${v.delta})` : ''}${v.target ? ` · target ${v.target}` : ''}`;
    case 'file': {
      const raw = content.trim();
      const fm = /^(.*?):(\d+(?:-\d+)?)$/.exec(raw);
      const path = fm ? fm[1] : raw;
      const line = fm ? `#L${fm[2].replace('-', '-L')}` : '';
      const safe = quoteCite(path);
      return safe ? `${pre}[\`${raw}\`](${safe}${line})` : `${pre}\`${raw}\``;
    }
    case 'http': return `${pre}\`${content.trim()}\``;
    case 'sparkline': {
      const nums = content.split(/[,\s]+/).map((s) => Number.parseFloat(s.trim())).filter((n) => Number.isFinite(n));
      return `${pre}${nums.length >= 2 ? `${nums[0]} → ${nums.at(-1)}` : content.trim()}`;
    }
    case 'flag': return `${pre}\`${content.trim()}\`${v.state ? ` (${v.state})` : ''}`;
    case 'role': return `${pre}*(${content.trim()})*`;
    case 'status': return `${pre}${own(STATUS_EMOJI, v.color ?? '') ?? '⚪'} ${content}`;
    case 'progress': {
      const based = progressMarkdown(v, content, counts);
      if (based !== undefined) return `${pre}${based}`;
      const n = Math.max(0, Math.min(100, Number(v.value ?? content) || 0));
      const filled = Math.round(n / 10);
      return `${pre}${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${v.label ?? `${Math.round(n)}%`}`;
    }
    default: return m;
  }
}

/**
 * A bar with a basis: `▰▰▰▰▰▰▰▰▱▱ 8 of 10 tasks checked`, `▰▰▰▰▱▱▱▱▱▱ 40% (estimated)`, or `progress unknown` with no
 * bar, after its label when it has one. Undefined for a bar without one, which converts as before.
 */
function progressMarkdown(v: Record<string, string>, content: string, counts?: () => TaskCount): string | undefined {
  const state = progressState(v, content, countsTasks(v) ? counts?.() : undefined);
  if (state.kind === 'plain') return undefined;
  const label = v.label ? `${v.label}: ` : '';
  if (state.kind === 'unknown') return `${label}progress unknown`;
  const filled = Math.round((state.percent ?? 0) / 10);
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${label}${progressWords(state)}`;
}

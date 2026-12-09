import { parseAttrs } from './attrs';
import { mapOutsideCodeSpans } from './codeSpans';
import { refDirective, type FigureNumber } from './figures';
import { splitIdRef } from './idTarget';
import { dueState } from './markdownItHtml';
import { aroundInlineMath } from './parse';
import { countsTasks, progressState, progressTag, type TaskCount } from './progress';
import { idList, INLINE_DIRECTIVES, isKnownDirective } from './spec';
import { specVersion, type SpecVersion } from './specVersion';
import { own } from './util';
import { substituteVariables, type Variables } from './variables';

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const STATUS_WORDS: Record<string, string> = { green: 'ok', teal: 'ok', red: 'bad', pink: 'bad', orange: 'warn', amber: 'warn', yellow: 'warn' };

/** How {@link inlineText} reads a line. Every field is optional. */
export interface InlineTextOptions {
  /** "Today" as YYYY-MM-DD: a `:due[…]` before it, on an open task, reads `(due …, OVERDUE)`. */
  today?: string;
  /** The line is an open task's (`- [ ] …`), so a past `:due[…]` is overdue. Default false. */
  openTask?: boolean;
  /** The document's figures by id: `:ref[id]` becomes `Figure 2 (id)`. Without them it stays as written. */
  figures?: ReadonlyMap<string, FigureNumber>;
  /** The document's front matter: `{{name}}` becomes the value of `name`. Without it, `{{name}}` stays as written. */
  variables?: Variables;
  /**
   * The line's inline math as `[start, end)` offsets, when it is read with the lines around it (see mathOnLine);
   * by default it is read from the line.
   */
  math?: ReadonlyArray<[number, number]>;
}

/**
 * Strip styling syntax from one line, keeping the words. Code spans and `$inline math$` are left
 * untouched. With the document's figures by id, `:ref[id]` becomes `Figure 2 (id)`; with its front matter,
 * `{{name}}` becomes the value of `name` (see {@link InlineTextOptions}).
 *
 * Since 2.0 the options are one object: 1.x's `inlineText(line, today, true)` is `inlineText(line, { today, openTask: true })`.
 */
export function inlineText(line: string, options: InlineTextOptions = {}): string {
  // JavaScript callers of the 1.x signature get an error, not a line read without their arguments.
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('inlineText(line, options): since 2.0 the options are one object, e.g. inlineText(line, { today, openTask: true })');
  }
  const { today, openTask = false, figures, variables, math } = options;
  // The front matter decides the rules: a spec v2 document's directives read in any case, and unknown ones show their content.
  return styledText(line, { today, openTask, figures, variables, spec: specVersion(variables) }, math);
}

/** inlineText read with the rules of `spec`, its `{{name}}` replaced from `variables` when given. Internal. */
export function plainInlineText(line: string, spec: SpecVersion, variables?: Variables): string {
  return styledText(line, { openTask: false, spec, variables });
}

/** How inlineText reads a line: the date for overdue tasks, whether it is an open task's, the figures and front matter. */
export interface TextContext {
  today?: string; openTask: boolean; figures?: ReadonlyMap<string, FigureNumber>;
  /** The ids exactly one block gives, which `:ref[id]` shows as written when no figure has them (D4). */
  blocks?: ReadonlySet<string>;
  variables?: Variables; spec: SpecVersion;
  /** The tasks of the line's section, for `:progress{basis=tasks}`; unknown without it. */
  counts?: () => TaskCount;
}

/**
 * inlineText, with parts of the line already converted (see convertedParts): they are put back as converted, and the
 * rest of the line is read around them.
 */
export function styledText(
  line: string,
  read: TextContext,
  math?: ReadonlyArray<[number, number]>,
  replaced?: ReadonlyArray<[number, number, string]>,
): string {
  return aroundInlineMath(
    line,
    (text) => mapOutsideCodeSpans(text, (part) => plain(substituteVariables(part, read.variables), read)),
    math,
    replaced,
  );
}

/**
 * `:ref[id]` → `Figure 2 (id)`, or the id for another block that gives it (D4), and `:ref[other.smd#id]` →
 * `other.smd#id` (R19); references to unknown or ambiguous ids stay as written.
 */
function refText(s: string, figures: ReadonlyMap<string, FigureNumber> | undefined, spec: SpecVersion, blocks?: ReadonlySet<string>): string {
  if (!figures?.size && !blocks?.size && !s.includes('#')) return s;
  return s.replace(refDirective(spec), (m, pre: string, raw: string) => {
    const id = raw.trim();
    const figure = figures?.get(id);
    if (figure) return `${pre}${figure.label} (${id})`;
    if (splitIdRef(id).path) return `${pre}${id}`;
    return blocks?.has(id) ? `${pre}${id}` : m;
  });
}

const DIRECTIVE_TEXT_V1 = /(^|[\s([{>*_~"'-]):([a-z][a-z0-9-]*)(?:\[([^\]]*)\])?(?:\{([^{}\n]*)\})?/g;
const DIRECTIVE_TEXT_V2 = /(^|[\s([{>*_~"'-]):([A-Za-z][A-Za-z0-9-]*)(?:\[([^\]]*)\])?(?:\{([^{}\n]*)\})?/g;

function plain(s: string, { today, openTask, figures, blocks, spec, counts }: TextContext): string {
  return refText(s, figures, spec, blocks)
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, (_m, alt) => (alt ? `[image: ${alt}]` : ''))
    .replace(spec >= 2 ? DIRECTIVE_TEXT_V2 : DIRECTIVE_TEXT_V1, (m, pre: string, name: string, content?: string, rawAttrs?: string) =>
      (content === undefined && rawAttrs === undefined
        ? m
        : directiveText(m, { pre, name: spec >= 2 ? name.toLowerCase() : name, content: content ?? '', rawAttrs: rawAttrs ?? '' }, { today, openTask, spec, counts })))
    .replace(/(!?)\[([^\]]*)\]\{([^{}\n]*)\}/g, (m, bang, content, rawAttrs) => (bang || !parseAttrs(rawAttrs) ? m : content))
    .replace(/==(?=\S)([^=]+?)(?<=\S)==/g, '$1');
}

function progressBasisText(v: Record<string, string>, content: string, counts?: () => TaskCount): string | undefined {
  if (countsTasks(v) && !counts) return `${v.label ? `${v.label} ` : ''}[progress: the checked tasks of its section]`;
  const state = progressState(v, content, countsTasks(v) ? counts?.() : undefined);
  return state.kind === 'plain' ? undefined : `${v.label ? `${v.label} ` : ''}${progressTag(state)}`;
}

const METRIC_TRENDS = new Set(['up', 'down', 'flat']);

function metricMeaning(v: Record<string, string>): string[] {
  const written = v.trend?.toLowerCase();
  const trend = written ?? (v.delta ? (v.delta.trim().startsWith('-') ? 'down' : 'up') : undefined);
  const good = v.good?.toLowerCase();
  const out: string[] = [];
  if (written && METRIC_TRENDS.has(written)) out.push(written);
  if ((good === 'up' || good === 'down') && (trend === 'up' || trend === 'down')) out.push(trend === good ? 'good' : 'bad');
  return out;
}

function directiveText(
  m: string, { pre, name, content, rawAttrs }: { pre: string; name: string; content: string; rawAttrs: string },
  { today, openTask, spec, counts }: { today: string | undefined; openTask: boolean; spec: SpecVersion; counts?: () => TaskCount },
): string {
  const attrs = parseAttrs(rawAttrs);
  if (spec >= 2 && !attrs) return m;
  if (spec >= 2 && !Object.hasOwn(INLINE_DIRECTIVES, name)) return `${pre}${content}`;
  if (!isKnownDirective(name, spec)) return m;
  const v = attrs?.values ?? {};
  const status = own(STATUS_WORDS, v.color ?? '');
  switch (name) {
    case 'badge': return `${pre}[${content}]`;
    case 'priority': return `${pre}[${content}]`;
    case 'kbd': return `${pre}${content}`;
    case 'depends': return `${pre}(depends on ${idList(content).join(', ')})`;
    case 'since': return `${pre}(since ${content.trim()})`;
    case 'mention': return `${pre}${content}`;
    case 'status': return `${pre}[status: ${content}${status ? ` (${status})` : ''}]`;
    case 'progress': return `${pre}${progressBasisText(v, content, counts) ?? v.label ?? `${Math.round(Number(v.value ?? content) || 0)}%`}`;
    case 'due': {
      const late = openTask && dueState(content.trim(), today) === 'overdue';
      return `${pre}(due ${content}${late ? ', OVERDUE' : ''})`;
    }
    case 'metric': {
      const notes = [v.delta, v.target ? `target ${v.target}` : '', ...metricMeaning(v)].filter(Boolean);
      return `${pre}${v.label ? `${v.label}: ` : ''}${content}${notes.length ? ` (${notes.join(', ')})` : ''}`;
    }
    case 'file': return `${pre}\`${content.trim()}\``;
    case 'http': return `${pre}HTTP ${content.trim()}`;
    case 'sparkline': {
      const nums = content.split(/[,\s]+/).map((s) => Number.parseFloat(s.trim())).filter((n) => Number.isFinite(n));
      const summary = nums.length >= 2 ? `${nums[0]} → ${nums.at(-1)} (${nums.length} pts)` : content.trim();
      return `${pre}[${v.label ? `${v.label}: ` : 'sparkline: '}${summary}]`;
    }
    case 'flag': return `${pre}[flag: ${content.trim()}${v.state ? ` (${v.state})` : ''}]`;
    case 'role': return `${pre}(${content.trim()})`;
    default: return m;
  }
}

import type MarkdownIt from 'markdown-it';
import type { Options, Renderer, Token } from 'markdown-it';
import katex from 'katex';
import { attrsToStyle, escapeHtml, htmlAttrs, resolveColor, type Attrs } from './attrs';
import { dueState } from './clock';
export { dueState } from './clock';
import { FigureCounter, type FigureNumber } from './figures';
import { idHref, ownSupersededId, splitIdRef } from './idTarget';
import { unknownContainerTitle } from './containers';
import { asStringList } from './frontmatter';
import { langFromPath, parseFenceInfo, sliceLines, type FenceInfo } from './fence';
import { EN, label, term, type MessageKey, type Messages } from './i18n';
import {
  includeHref, includeLabel, includeProblemText, includeRequest, type IncludeRequest, type IncludeResult,
} from './include';
import { progressState, type ProgressState, type TaskCount } from './progress';
import { quoteCite } from './quote';
import { CALLOUT_TYPES, idList, STATUS_VALUES } from './spec';
import type { ReviewItem } from './review';
import { CLOSED_STATES, hasReviewBlocks, type ReviewType } from './reviewKinds';
import type { SpecEnv } from './specVersion';
import type { ComputedSourceOptions, SmdContext } from './markdownItSetup';
import type { ContainerMeta, FootnoteMeta } from './markdownItRules';
import type { Env } from './render';
import { splitFileRef, splitKbdKeys } from './util';
import { renderFlowHtml } from './flowSvg';

/** HTML for .smd blocks and inline directives, shared by renderSmd and the markdown-it plugin. */

export type RenderRule = (tokens: Token[], idx: number, options: Options, env: unknown, self: Renderer) => string;

const CALLOUT_ICONS: Record<string, string> = {
  note: '✎', info: 'ℹ', tip: '💡', success: '✔', warning: '⚠', danger: '⛔', question: '?',
};

/**
 * The header card for front matter: status, version, title, summary, owners and tags. Empty without any of them.
 * `m` gives the labels in the document's language (English by default). `shown` is the front matter as the document
 * shows it (shownValues: spelled as written in spec v2); `data` decides what is shown, and `shown` how it is spelled.
 */
export function renderHeader(inline: (text: string) => string, data: Record<string, unknown>, m: Messages = EN, shown: Record<string, unknown> = data): string {
  const title = typeof data.title === 'string' ? data.title : '';
  const summary = typeof data.summary === 'string' ? data.summary : '';
  const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
  const owners = asStringList(Array.isArray(data.owners) ? shown.owners : data.owners);
  const tags = asStringList(Array.isArray(data.tags) ? shown.tags : data.tags);
  if (!title && !summary && !status && !owners.length && !tags.length) return '';

  const top = headerFacts(data, shown, status, m);
  const meta = [metaRow(m['header.owners'], owners, 'smd-mention'), metaRow(m['header.tags'], tags, 'smd-tag')].filter(Boolean);
  return `<header class="smd-doc-header" data-line="0">
${top.length ? `<div class="smd-doc-top">${top.join('<span class="smd-dot">·</span>')}</div>` : ''}
${title ? `<h1 class="smd-doc-title">${inline(title)}</h1>` : ''}
${summary ? `<p class="smd-doc-summary">${inline(summary)}</p>` : ''}
${meta.length ? `<div class="smd-doc-meta">${meta.map((m) => `<div>${m}</div>`).join('')}</div>` : ''}
</header>`;
}

/**
 * Front matter that is closed but could not be read (its YAML does not parse, or is not a mapping): its lines as
 * written, in a visible error block where the header goes, so nothing above the closing line is hidden.
 */
export function renderFrontMatterError(lines: readonly string[], m: Messages = EN): string {
  const title = escapeHtml(m['frontMatter.error']);
  return `<div class="smd-frontmatter-error" role="note" aria-label="${title}" data-line="0"><div class="smd-frontmatter-error-title">${title}</div><pre class="smd-frontmatter-error-yaml"><code>${escapeHtml(lines.join('\n'))}</code></pre></div>\n`;
}

function headerFacts(data: Record<string, unknown>, shown: Record<string, unknown>, status: string, m: Messages): string[] {
  const top: string[] = [];
  if (status) {
    const known = STATUS_VALUES.includes(status) ? status : 'unknown';
    top.push(`<span class="smd-doc-status smd-doc-status-${known}">${escapeHtml(term(m, 'docStatus', status))}</span>`);
  }
  if (data.version !== undefined) top.push(`<span>${label(m, 'header.version', { version: escapeHtml(String(shown.version)) })}</span>`);
  if (data.updated !== undefined) top.push(`<span>${label(m, 'header.updated', { date: escapeHtml(String(shown.updated)) })}</span>`);
  if (typeof data.audience === 'string') {
    top.push(`<span>${label(m, 'header.audience', { audience: escapeHtml(term(m, 'audience', data.audience)) })}</span>`);
  }
  return top;
}

function metaRow(label: string, items: string[], cls: string): string {
  if (!items.length) return '';
  return `<span class="smd-doc-meta-label">${label}</span>${items.map((i) => `<span class="${cls}">${escapeHtml(i)}</span>`).join(' ')}`;
}

/** What a container's opening HTML is built from. */
interface ContainerView {
  name: string;
  meta: ContainerMeta;
  attrs: Attrs;
  style: string;
  dataLine: string;
  /** Inline Markdown for titles. */
  inline: (text: string) => string;
  env: Env | undefined;
  ctx: SmdContext;
  /** The instance rendering, for its link checks (`:::quote{cite}`). */
  md?: MarkdownIt;
  /** The labels in the document's language. */
  m: Messages;
  /** The document's tokens and this container's index in them, for what its tags say about other blocks. */
  tokens: Token[];
  idx: number;
}

/** Opening HTML of a container; sets meta.close to the matching closing tags. */
type ContainerOpen = (c: ContainerView) => string;

export function renderContainer(tokens: Token[], idx: number, env: unknown, ctx: SmdContext, md?: MarkdownIt): string {
  const token = tokens[idx];
  const meta = token.meta as ContainerMeta;
  if (token.nesting === -1) return `${meta.close}\n`;

  const smdEnv = env as Env | undefined;
  const line = token.map ? token.map[0] + (smdEnv?.lineOffset ?? 0) : '';
  const view: ContainerView = {
    name: meta.name,
    meta,
    attrs: meta.attrs,
    style: attrsToStyle(meta.attrs, true).style,
    dataLine: ` data-line="${line}"`,
    inline: (s) => ctx.title(s, env),
    env: smdEnv,
    ctx,
    md,
    m: ctx.messages(env),
    tokens,
    idx,
  };
  if ((CALLOUT_TYPES as readonly string[]).includes(meta.name)) return calloutOpen(view);
  return (CONTAINERS.get(meta.name) ?? boxOpen)(view);
}

function calloutOpen(c: ContainerView): string {
  const { name, meta, attrs } = c;
  const type = c.m[`callout.${name}` as MessageKey];
  // With its own title, the type shows only as icon and colour; screen readers get it as text.
  const typeText = meta.title ? `<span class="smd-sr-only">${type}: </span>` : '';
  const head = `<span class="smd-callout-icon" aria-hidden="true">${CALLOUT_ICONS[name]}</span><span>${typeText}${c.inline(meta.title || type)}</span>`;
  const cls = htmlAttrs(attrs, ['smd-callout', `smd-callout-${name}`], c.style);
  // A question with lifecycle attributes shows its state and facts first; any other callout is as before.
  const facts = name === 'question' ? questionFacts(c) : '';
  if (attrs.values.collapsible !== undefined) {
    meta.close = '</div></details>';
    const open = attrs.values.collapsible === 'open' ? ' open' : '';
    return `<details${cls}${c.dataLine}${open}><summary class="smd-callout-title">${head}</summary><div class="smd-callout-body">${facts}\n`;
  }
  meta.close = '</div></div>';
  return `<div${cls}${c.dataLine}><div class="smd-callout-title">${head}</div><div class="smd-callout-body">${facts}\n`;
}

/** A plain `<div class="…">` container (tabs, columns, steps, timeline). */
const divOpen = (cls: string): ContainerOpen => (c) => {
  c.meta.close = '</div>';
  return `<div${htmlAttrs(c.attrs, [cls], c.style)}${c.dataLine}>\n`;
};

/**
 * `box` and unknown names render as a styled block; the validator flags unknown names. An unknown container keeps
 * its title, styled as a card's (spec §3); `box` takes none.
 */
function boxOpen(c: ContainerView): string {
  c.meta.close = '</div>';
  const title = unknownContainerTitle(c.name, c.meta.title);
  const head = title ? `<div class="smd-box-title">${c.inline(title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-box', `smd-box-${c.name}`], c.style)}${c.dataLine}>${head}\n`;
}

function detailsOpen(c: ContainerView): string {
  c.meta.close = '</div></details>';
  const open = c.attrs.values.open === undefined ? '' : ' open';
  return `<details${htmlAttrs(c.attrs, ['smd-details'], c.style)}${c.dataLine}${open}><summary>${c.inline(c.meta.title || c.m['details.title'])}</summary><div class="smd-details-body">\n`;
}

function cardOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const accent = c.attrs.values.accent ? resolveColor(c.attrs.values.accent) : null;
  const cardStyle = [c.style, accent ? `--smd-card-accent:${accent}` : ''].filter(Boolean).join(';');
  const title = c.meta.title ? `<div class="smd-card-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-card'], cardStyle)}${c.dataLine}>${title}<div class="smd-card-body">\n`;
}

/**
 * A pane under its title, so it reads well without scripts and in print. The runtime adds the tab bar and the
 * WAI-ARIA tabs roles; it gives the panes ids then, so generated ids never mix with the document's anchors.
 */
function tabOpen(c: ContainerView): string {
  c.meta.close = '</section>';
  const title = c.meta.title || c.m['tab.title'];
  return `<section${htmlAttrs(c.attrs, ['smd-tab'], c.style)}${c.dataLine} data-title="${escapeHtml(title)}"><div class="smd-tab-label">${c.inline(title)}</div>\n`;
}

function columnOpen(c: ContainerView): string {
  c.meta.close = '</div>';
  const width = c.attrs.values.width;
  let flex = '';
  if (width && /^\d+(\.\d+)?%$/.test(width)) flex = `flex:0 0 ${width}`;
  else if (width && /^\d+(\.\d+)?$/.test(width)) flex = `flex:${width} 1 0`;
  return `<div${htmlAttrs(c.attrs, ['smd-column'], [c.style, flex].filter(Boolean).join(';'))}${c.dataLine}>\n`;
}

function agentOpen(c: ContainerView): string {
  const mode = c.ctx.options(c.env).agentBlocks;
  const label = `<span class="smd-agent-icon" aria-hidden="true">🤖</span><span>${c.m['agent.label']}${c.meta.title ? `: ${c.inline(c.meta.title)}` : ''}</span>`;
  const cls = htmlAttrs(c.attrs, ['smd-agent'], c.style);
  if (mode === 'hidden') {
    c.meta.close = '</div>';
    return `<div${cls}${c.dataLine} hidden>\n`;
  }
  c.meta.close = '</div></details>';
  return `<details${cls}${c.dataLine}${mode === 'expanded' ? ' open' : ''}><summary class="smd-agent-title">${label}</summary><div class="smd-agent-body">\n`;
}

function humanOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const label = `<span aria-hidden="true">👤</span><span>${c.m['human.label']}${c.meta.title ? `: ${c.inline(c.meta.title)}` : ''}</span>`;
  return `<div${htmlAttrs(c.attrs, ['smd-human'], c.style)}${c.dataLine}><div class="smd-human-title">${label}</div><div class="smd-human-body">\n`;
}

function decisionOpen(c: ContainerView): string {
  const backlinks = backlinksHtml(c);
  c.meta.close = `</div>${backlinks}</div>`;
  const values = c.attrs.values;
  const status = (values.status ?? 'proposed').toLowerCase();
  const links = decisionLinks(c).map((f) => `<span>${f}</span>`);
  const facts = [...[values.date, values.owner].filter(Boolean).map((f) => `<span>${escapeHtml(f!)}</span>`), ...links].join('<span class="smd-dot">·</span>');
  return `<div${htmlAttrs(c.attrs, ['smd-decision', `smd-decision-${status}`], c.style)}${c.dataLine}>` +
    `<div class="smd-decision-head"><span class="smd-decision-label">${c.m['decision.label']}</span><span class="smd-decision-status">${escapeHtml(term(c.m, 'decisionStatus', status))}</span>${facts ? `<span class="smd-decision-facts">${facts}</span>` : ''}</div>` +
    `${c.meta.title ? `<div class="smd-decision-title">${c.inline(c.meta.title)}</div>` : ''}<div class="smd-decision-body">\n`;
}

/** The review items of the last document rendered, by opening line (the env's source is the whole document). */
let reviewCache: { source: string; reader: (source: string) => ReviewItem[]; items: ReadonlyMap<number, ReviewItem> } | undefined;

function reviewItemAt(source: string | undefined, line: number, reader: ((source: string) => ReviewItem[]) | undefined): ReviewItem | undefined {
  if (!source || !reader || !hasReviewBlocks(source)) return undefined;
  if (reviewCache?.source !== source || reviewCache.reader !== reader) {
    reviewCache = { source, reader, items: new Map(reader(source).map((r) => [r.line, r])) };
  }
  return reviewCache.items.get(line);
}

/**
 * `:::comment` and `:::suggestion` (feedback loop RFC): an open one is a review box with its author, date, kind and a
 * "stale" pill when its target changed; a closed one is a one-line record that opens to show its body.
 */
function reviewOpen(c: ContainerView): string {
  const type = c.name as ReviewType;
  const { values } = c.attrs;
  const { m } = c;
  const line = Number(/\d+/.exec(c.dataLine)?.[0] ?? -1);
  const item = reviewItemAt(c.env?.source, line, c.ctx.reviewItems);
  const status = (item?.status ?? values.status ?? 'open').toLowerCase();
  const closed = CLOSED_STATES[type].includes(status);
  const kind = (values.kind ?? 'remark').toLowerCase();
  const answer = type === 'comment' && kind === 'answer';
  const name = answer ? m['review.answer'] : m[`review.${type}`];
  const stale = !closed && item?.stale === true;
  const cls = ['smd-review', `smd-review-${type}`, ...(closed ? ['smd-review-closed', `smd-review-${status}`] : ['smd-review-open']), ...(answer ? ['smd-review-answer'] : []), ...(stale ? ['smd-review-stale'] : [])];
  const data = ` data-review="${type}" data-review-status="${escapeHtml(status)}"${values.for ? ` data-review-for="${escapeHtml(values.for)}"` : ''}${stale ? ' data-review-stale="true"' : ''}`;
  const title = c.meta.title ? c.inline(c.meta.title) : '';
  if (closed) {
    c.meta.close = '</div></details>';
    const facts = [
      escapeHtml(m[`review.${status}` as MessageKey] ?? status),
      values.by ? escapeHtml(label(m, 'review.by', { name: values.by })) : '',
      values.on ? escapeHtml(label(m, 'review.on', { date: values.on })) : '',
    ].filter(Boolean).join(' ');
    return `<details${htmlAttrs(c.attrs, cls, c.style)}${c.dataLine}${data}><summary class="smd-review-record"><span class="smd-review-label">${name}</span> <span class="smd-review-status">${facts}</span>${title ? `<span class="smd-review-title">${title}</span>` : ''}</summary><div class="smd-review-body">\n`;
  }
  c.meta.close = '</div></aside>';
  const facts = [
    values.for ? label(m, 'review.for', { id: values.for }) : '', values.author ?? '', values.date ?? '',
  ].filter(Boolean).map((f) => `<span>${escapeHtml(f)}</span>`).join('<span class="smd-dot">·</span>');
  const kindLabel = type === 'comment' && !answer ? `<span class="smd-review-kind">${escapeHtml(m[`review.${kind}` as MessageKey] ?? kind)}</span>` : '';
  const pill = stale ? `<span class="smd-review-stale-pill" title="${escapeHtml(m['review.staleTitle'])}">${escapeHtml(m['review.stale'])}</span>` : '';
  return `<aside${htmlAttrs(c.attrs, cls, c.style)}${c.dataLine}${data} aria-label="${escapeHtml(name)}">` +
    `<div class="smd-review-head"><span class="smd-review-label">${name}</span>${kindLabel}${facts ? `<span class="smd-review-facts">${facts}</span>` : ''}${pill}</div>` +
    `${title ? `<div class="smd-review-title">${title}</div>` : ''}<div class="smd-review-body">\n`;
}

function riskOpen(c: ContainerView): string {
  const backlinks = backlinksHtml(c);
  c.meta.close = `</div>${backlinks}</div>`;
  const { values } = c.attrs;
  const { m } = c;
  const impact = (values.impact ?? 'medium').toLowerCase();
  const likelihood = values.likelihood?.toLowerCase();
  const facts = [
    `${m['label.impact']} <b>${escapeHtml(term(m, 'impact', impact))}</b>`,
    likelihood ? `${m['label.likelihood']} <b>${escapeHtml(term(m, 'likelihood', likelihood))}</b>` : '',
    values.owner ? `${m['label.owner']} ${escapeHtml(values.owner)}` : '',
    values.status ? `<span class="smd-risk-status">${escapeHtml(term(m, 'riskStatus', values.status))}</span>` : '',
    values['depends-on'] ? htmlLabel(m, 'tag.dependsOn', { ids: idLinks(c, values['depends-on']) }) : '',
  ].filter(Boolean).join('<span class="smd-dot">·</span>');
  return `<div${htmlAttrs(c.attrs, ['smd-risk', `smd-risk-${impact}`], c.style)}${c.dataLine}>` +
    `<div class="smd-risk-head"><span class="smd-risk-icon" aria-hidden="true">⚑</span><span class="smd-risk-title">${c.inline(c.meta.title || m['risk.title'])}</span></div>` +
    `<div class="smd-risk-facts">${facts}</div><div class="smd-risk-body">\n`;
}

// Semantic tags (requirement, constraint, acceptance, assumption, evidence) and the question lifecycle

/** What the containers of a document's tokens say about each other: parents, answers, superseded decisions, backlinks. */
interface Backlinks {
  verifiedBy: string[];
  supportedBy: string[];
  contradictedBy: string[];
  limitedBy: string[];
  openReviews: number;
}

interface TokenTags {
  parent: Map<Token, Token | undefined>;
  /** Question ids with an answer, and the question tokens an answer sits in. */
  answered: Set<string>;
  answeredTokens: Set<Token>;
  /** Each decision's `supersedes` values as written, in document order, with the decision's id. */
  supersedes: Array<{ written: string; by: string }>;
  /** Incoming semantic references keyed by local target id. */
  backlinks: Map<string, Backlinks>;
}

const tokenTags = new WeakMap<Token[], TokenTags>();
/** For a part of a document's tokens rendered on its own (the Block Editor's blocks): the whole document's tokens. */
const documentTokens = new WeakMap<Token[], Token[]>();

/** Say that `part` comes from `all`, so the links between tags (answers, superseded decisions) are read from the whole document. */
export function partOfDocument(part: Token[], all: Token[]): void {
  if (part !== all) documentTokens.set(part, all);
}

function backlinkEntry(map: Map<string, Backlinks>, id: string): Backlinks {
  let entry = map.get(id);
  if (!entry) {
    entry = { verifiedBy: [], supportedBy: [], contradictedBy: [], limitedBy: [], openReviews: 0 };
    map.set(id, entry);
  }
  return entry;
}

function pushUnique(list: string[], id: string): void {
  if (id && !list.includes(id)) list.push(id);
}

function localTargetId(written: string): string | undefined {
  const { path, id } = splitIdRef(written);
  return path ? undefined : id;
}

function tagsOf(part: Token[]): TokenTags {
  const tokens = documentTokens.get(part) ?? part;
  let tags = tokenTags.get(tokens);
  if (tags) return tags;
  tags = { parent: new Map(), answered: new Set(), answeredTokens: new Set(), supersedes: [], backlinks: new Map() };
  const stack: Token[] = [];
  for (const t of tokens) {
    if (t.type === 'container_smd_close') { stack.pop(); continue; }
    if (t.type !== 'container_smd_open') continue;
    const meta = t.meta as ContainerMeta;
    tags.parent.set(t, stack.at(-1));
    const v = meta.attrs.values;
    const ownId = meta.attrs.id;
    if (meta.name === 'comment' && v.kind?.toLowerCase() === 'answer') {
      for (const id of idList(v.for ?? '')) tags.answered.add(id);
      for (const open of stack) if ((open.meta as ContainerMeta).name === 'question') tags.answeredTokens.add(open);
    }
    if (meta.name === 'decision' && ownId) {
      for (const written of idList(v.supersedes ?? '')) tags.supersedes.push({ written, by: ownId });
    }
    if (meta.name === 'acceptance' && ownId) {
      for (const written of idList(v.verifies ?? '')) {
        const target = localTargetId(written);
        if (target) pushUnique(backlinkEntry(tags.backlinks, target).verifiedBy, ownId);
      }
      for (let i = stack.length - 1; i >= 0; i--) {
        const parentMeta = stack[i].meta as ContainerMeta;
        if (parentMeta.name === 'requirement' && parentMeta.attrs.id) {
          pushUnique(backlinkEntry(tags.backlinks, parentMeta.attrs.id).verifiedBy, ownId);
          break;
        }
      }
    }
    if (meta.name === 'evidence' && ownId) {
      for (const written of idList(v.supports ?? '')) {
        const target = localTargetId(written);
        if (target) pushUnique(backlinkEntry(tags.backlinks, target).supportedBy, ownId);
      }
      for (const written of idList(v.contradicts ?? '')) {
        const target = localTargetId(written);
        if (target) pushUnique(backlinkEntry(tags.backlinks, target).contradictedBy, ownId);
      }
    }
    if (meta.name === 'limitation' && ownId && (v.status ?? 'open').toLowerCase() !== 'resolved') {
      for (const written of idList(v.affects ?? '')) {
        const target = localTargetId(written);
        if (target) pushUnique(backlinkEntry(tags.backlinks, target).limitedBy, ownId);
      }
    }
    const isAnswerComment = meta.name === 'comment' && (v.kind ?? '').toLowerCase() === 'answer';
    if (!isAnswerComment && (meta.name === 'comment' || meta.name === 'suggestion') && (v.status ?? 'open').toLowerCase() === 'open') {
      for (const written of idList(v.for ?? '')) {
        const target = localTargetId(written);
        if (target) backlinkEntry(tags.backlinks, target).openReviews++;
      }
    }
    stack.push(t);
  }
  tokenTags.set(tokens, tags);
  return tags;
}

/** Incoming semantic backlinks footer for blocks that have an id and at least one referencing block. */
function backlinksHtml(c: ContainerView): string {
  const id = c.attrs.id;
  if (!id) return '';
  const entry = tagsOf(c.tokens).backlinks.get(id);
  if (!entry) return '';
  const parts: string[] = [];
  if (entry.verifiedBy.length) parts.push(`<span class="smd-backlink-chip">${htmlLabel(c.m, 'tag.verifiedBy', { ids: idLinks(c, entry.verifiedBy) })}</span>`);
  if (entry.supportedBy.length) parts.push(`<span class="smd-backlink-chip smd-backlink-support">${htmlLabel(c.m, 'tag.supportedBy', { ids: idLinks(c, entry.supportedBy) })}</span>`);
  if (entry.contradictedBy.length) parts.push(`<span class="smd-backlink-chip smd-backlink-conflict">${htmlLabel(c.m, 'tag.contradictedBy', { ids: idLinks(c, entry.contradictedBy, 'smd-conflict') })}</span>`);
  if (entry.limitedBy.length) parts.push(`<span class="smd-backlink-chip smd-backlink-limit">${htmlLabel(c.m, 'tag.limitedBy', { ids: idLinks(c, entry.limitedBy) })}</span>`);
  if (entry.openReviews > 0) parts.push(`<span class="smd-backlink-chip smd-backlink-review">${escapeHtml(label(c.m, 'tag.openReviews', { count: entry.openReviews }))}</span>`);
  if (!parts.length) return '';
  return `<div class="smd-block-backlinks" aria-label="${escapeHtml(c.m['backlinks.label'])}">${parts.join('<span class="smd-dot">·</span>')}</div>`;
}


/** A label whose placeholders are HTML: the label's own words are escaped, the values go in as they are. */
function htmlLabel(m: Messages, key: MessageKey, values: Record<string, string>): string {
  return m[key].split(/(\{\w+\})/).map((part) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return name && Object.hasOwn(values, name) ? values[name] : escapeHtml(part);
  }).join('');
}

/** Ids as links to their blocks, as `:ref[id]` shows them: unknown ids as written, ambiguous ones linked to neither. */
function idLinks(c: ContainerView, value: string | readonly string[], cls = ''): string {
  const ids = typeof value === 'string' ? idList(value) : value;
  const blocks = (c.env as { smdBlockIds?: ReadonlyMap<string, { count: number; title?: string }> } | undefined)?.smdBlockIds;
  const links = ids.map((id) => {
    const html = renderRef(id, undefined, c.m, blocks?.get(id));
    return cls ? html.replace('class="smd-ref', `class="smd-ref ${cls}`) : html;
  });
  return links.join(', ');
}

/** A coloured pill with its value as text, so colour never carries the meaning alone. */
function pill(kind: string, value: string, text: string): string {
  const css = value.toLowerCase().replace(/[^a-z0-9-]/g, '');
  return `<span class="smd-pill smd-pill-${kind}${css ? ` smd-pill-${kind}-${css}` : ''}">${escapeHtml(text)}</span>`;
}

/** The priority pill, coloured as `:priority` is. */
function priorityPill(m: Messages, value: string): string {
  const color = PRIORITY_COLORS.get(value.toLowerCase()) ?? 'gray';
  return `<span class="smd-priority" style="--smd-badge:var(--smd-${color})">${escapeHtml(term(m, 'priority', value))}</span>`;
}

/** `<div class="smd-block smd-<tag>" id="…">`: the kind and id, pills, facts, then the title and the body. */
function tagOpen(c: ContainerView, kind: string, pills: string[], facts: string[], classes: string[] = []): string {
  const backlinks = backlinksHtml(c);
  c.meta.close = `</div>${backlinks}</div>`;
  const id = c.attrs.id ? `<span class="smd-block-id">${escapeHtml(c.attrs.id)}</span>` : '';
  const shown = facts.filter(Boolean);
  const head = `<div class="smd-block-head"><span class="smd-block-kind">${escapeHtml(kind)}</span>${id}${pills.filter(Boolean).join('')}`
    + `${shown.length ? `<span class="smd-block-facts">${shown.join('<span class="smd-dot">·</span>')}</span>` : ''}</div>`;
  const title = c.meta.title ? `<div class="smd-block-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-block', `smd-${c.name}`, ...classes], c.style)}${c.dataLine}>${head}${title}<div class="smd-block-body">\n`;
}

/** ` · overdue` after a date that has passed, in words as well as colour (as `:due` shows it). */
const overdueNote = (c: ContainerView, date: string) => (dueState(date, c.ctx.options(c.env).today) === 'overdue' ? dueNote('overdue', c.m) : '');
const ownerFact = (c: ContainerView) => (c.attrs.values.owner ? escapeHtml(c.attrs.values.owner) : '');
const dependsFact = (c: ContainerView) => {
  const ids = c.attrs.values['depends-on'];
  return ids ? htmlLabel(c.m, 'tag.dependsOn', { ids: idLinks(c, ids) }) : '';
};

function requirementOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'proposed').toLowerCase();
  return tagOpen(c, c.m['requirement.label'],
    [values.priority ? priorityPill(c.m, values.priority) : '', pill('status', status, term(c.m, 'requirementStatus', status))],
    [ownerFact(c), dependsFact(c)], [`smd-requirement-${status.replace(/[^a-z0-9-]/g, '')}`]);
}

function constraintOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const level = (values.level ?? 'must').toLowerCase();
  const scope = values['applies-to']
    ? htmlLabel(c.m, 'tag.appliesTo', { ids: idLinks(c, values['applies-to']) })
    : (values.scope ?? '').toLowerCase() === 'document' ? escapeHtml(c.m['tag.wholeDocument']) : '';
  return tagOpen(c, c.m['constraint.label'], [pill('level', level, term(c.m, 'constraintLevel', level))], [scope, ownerFact(c), dependsFact(c)],
    [`smd-constraint-${level.replace(/[^a-z0-9-]/g, '')}`]);
}

function acceptanceOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const parent = parentRequirementOf(c.tokens, c.idx);
  const ids = [...new Set([...(parent ? [parent] : []), ...idList(values.verifies ?? '')])];
  const href = quoteCite(values.test);
  const test = values.test
    ? htmlLabel(c.m, 'tag.test', { file: href ? `<a href="${escapeHtml(href)}"><code>${escapeHtml(values.test)}</code></a>` : `<code>${escapeHtml(values.test)}</code>` })
    : '';
  return tagOpen(c, c.m['acceptance.label'], [], [ids.length ? htmlLabel(c.m, 'tag.verifies', { ids: idLinks(c, ids) }) : '', test]);
}

function assumptionOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'unvalidated').toLowerCase();
  const late = status === 'unvalidated' && values['review-by'] ? overdueNote(c, values['review-by']) : '';
  const review = values['review-by'] ? `${escapeHtml(label(c.m, 'tag.reviewBy', { date: values['review-by'] }))}${late}` : '';
  return tagOpen(c, c.m['assumption.label'], [pill('status', status, term(c.m, 'assumptionStatus', status))], [ownerFact(c), review, dependsFact(c)],
    [`smd-assumption-${status.replace(/[^a-z0-9-]/g, '')}`]);
}

function evidenceOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const result = values.result?.toLowerCase();
  const source = values.source ? quoteCite(values.source) : undefined;
  const facts = [
    values.supports ? htmlLabel(c.m, 'tag.supports', { ids: idLinks(c, values.supports) }) : '',
    values.contradicts ? htmlLabel(c.m, 'tag.contradicts', { ids: idLinks(c, values.contradicts, 'smd-conflict') }) : '',
    values.method ? escapeHtml(values.method) : '',
    values.commit ? `<code>${escapeHtml(values.commit)}</code>` : '',
    values.date ? escapeHtml(values.date) : '',
    values.by ? escapeHtml(values.by) : '',
    // A source the URL check refuses (javascript:, data:…) is left out, as a quote's cite is (R42, evidence/source).
    source ? `<a href="${escapeHtml(source)}">${escapeHtml(values.source)}</a>` : '',
  ];
  return tagOpen(c, c.m['evidence.label'], [result ? pill('result', result, term(c.m, 'evidenceResult', result)) : ''], facts,
    result ? [`smd-evidence-${result.replace(/[^a-z0-9-]/g, '')}`] : []);
}

// Phase 3 (RFC D10, D11): non-goals, examples, limitations and deprecated content.

function nonGoalsOpen(c: ContainerView): string {
  return tagOpen(c, c.m['nonGoals.label'], [], []);
}

/** `kind=do` and `kind=dont` show as a pill with the word, so colour never carries the meaning alone (R58). */
function exampleOpen(c: ContainerView): string {
  const kind = (c.attrs.values.kind ?? '').toLowerCase();
  const known = kind === 'do' || kind === 'dont';
  return tagOpen(c, c.m['example.label'], [known ? pill('kind', kind, term(c.m, 'exampleKind', kind)) : ''], [],
    known ? [`smd-example-${kind}`] : []);
}

function limitationOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'open').toLowerCase();
  const affects = values.affects ? htmlLabel(c.m, 'tag.affects', { ids: idLinks(c, values.affects) }) : '';
  return tagOpen(c, c.m['limitation.label'], [pill('status', status, term(c.m, 'limitationStatus', status))], [affects, ownerFact(c)],
    [`smd-limitation-${status.replace(/[^a-z0-9-]/g, '')}`]);
}

/** `since 2.0 · use smd export`: the replacement as inline Markdown, so it may hold code spans and links. */
function deprecatedOpen(c: ContainerView): string {
  const { values } = c.attrs;
  return tagOpen(c, c.m['deprecated.label'], [], [
    values.since ? escapeHtml(label(c.m, 'tag.since', { version: values.since })) : '',
    values.use ? htmlLabel(c.m, 'tag.use', { replacement: c.inline(values.use) }) : '',
  ]);
}

/** A decision's links to others: what it supersedes, what supersedes it, what it depends on. Empty without any. */
function decisionLinks(c: ContainerView): string[] {
  const { values, id } = c.attrs;
  const by = supersedersOf(c.tokens, id, c.ctx.options(c.env).file);
  return [
    values.supersedes ? htmlLabel(c.m, 'tag.supersedes', { ids: idLinks(c, values.supersedes) }) : '',
    by ? htmlLabel(c.m, 'tag.supersededBy', { ids: idLinks(c, by) }) : '',
    dependsFact(c),
  ].filter(Boolean);
}

const QUESTION_LIFECYCLE = ['status', 'owner', 'due', 'between', 'reason'];

/**
 * The state of the question opened at `idx` when it uses the lifecycle, else undefined. `answered` and `incorporated`
 * hold only with an answer (research contract, "Questions"); with an answer and no status, it is answered.
 */
export function questionStateOf(tokens: Token[], idx: number): string | undefined {
  const meta = tokens[idx].meta as ContainerMeta;
  const { values, id } = meta.attrs;
  const tags = tagsOf(tokens);
  const answer = (id !== undefined && tags.answered.has(id)) || tags.answeredTokens.has(tokens[idx]);
  if (!answer && !QUESTION_LIFECYCLE.some((k) => values[k] !== undefined)) return undefined;
  const written = values.status?.toLowerCase();
  if ((written === 'answered' || written === 'incorporated') && !answer) return 'open';
  return written || (answer ? 'answered' : 'open');
}

/**
 * The ids of the decisions in `tokens` that supersede the decision with this id, in document order. With `file`, the
 * document's path, `supersedes=this.smd#D1` counts like `supersedes=D1`.
 */
export function supersedersOf(tokens: Token[], id: string | undefined, file?: string): string[] | undefined {
  if (!id) return undefined;
  const by = tagsOf(tokens).supersedes.filter((s) => ownSupersededId(s.written, file) === id).map((s) => s.by);
  return by.length ? by : undefined;
}

/** The id of the requirement the container opened at `idx` sits in. */
export function parentRequirementOf(tokens: Token[], idx: number): string | undefined {
  const { parent } = tagsOf(tokens);
  for (let p = parent.get(tokens[idx]); p; p = parent.get(p)) if ((p.meta as ContainerMeta).name === 'requirement') return (p.meta as ContainerMeta).attrs.id;
  return undefined;
}

/**
 * A question's state and facts, when it uses the lifecycle: `answered` and `incorporated` only with an answer
 * (research contract, "Questions"), `between=` as two conflicting links. Empty for any other question.
 */
function questionFacts(c: ContainerView): string {
  const { values } = c.attrs;
  const status = questionStateOf(c.tokens, c.idx);
  if (!status) return '';
  const between = idList(values.between ?? '');
  const facts = [
    values.owner ? escapeHtml(values.owner) : '',
    values.due ? `${escapeHtml(label(c.m, 'due.title', { date: values.due }))}${status === 'open' ? overdueNote(c, values.due) : ''}` : '',
    between.length >= 2 ? htmlLabel(c.m, 'question.between', { a: idLinks(c, [between[0]], 'smd-conflict'), b: idLinks(c, between.slice(1), 'smd-conflict') }) : '',
    between.length === 1 ? idLinks(c, between, 'smd-conflict') : '',
    values.reason ? escapeHtml(label(c.m, 'question.reason', { reason: values.reason })) : '',
  ].filter(Boolean);
  return `<div class="smd-question-facts">${pill('status', status, term(c.m, 'questionStatus', status))}`
    + `${facts.length ? `<span class="smd-block-facts">${facts.join('<span class="smd-dot">·</span>')}</span>` : ''}</div>`;
}

function apiOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const values = c.attrs.values;
  const method = (values.method ?? 'GET').toUpperCase();
  const methodClass = method.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const auth = values.auth ? `<span class="smd-api-auth">🔒 ${escapeHtml(values.auth)}</span>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-api'], c.style)}${c.dataLine}>` +
    `<div class="smd-api-head"><span class="smd-api-method${methodClass ? ` smd-api-${methodClass}` : ''}">${escapeHtml(method)}</span>` +
    `<code class="smd-api-path">${escapeHtml(values.path ?? '/')}</code>${c.meta.title ? `<span class="smd-api-title">${c.inline(c.meta.title)}</span>` : ''}${auth}</div>` +
    `<div class="smd-api-body">\n`;
}

function computedOptions(c: ContainerView): ComputedSourceOptions {
  const opts = c.ctx.options(c.env);
  const readFile = opts.readFile;
  return {
    today: opts.today,
    readFile: readFile ? (p) => readFile(p, c.env) : undefined,
    reviewBlocks: opts.reviewBlocks,
  };
}

function riskMatrixOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const title = c.meta.title ? `<div class="smd-risk-matrix-title">${c.inline(c.meta.title)}</div>` : '';
  const source = c.env?.source ?? c.meta.source ?? '';
  const grid = c.ctx.riskMatrix?.(source, c.m, computedOptions(c)) ?? '';
  return `<div${htmlAttrs(c.attrs, ['smd-risk-matrix'], c.style)}${c.dataLine}>${title}${grid}<div class="smd-risk-matrix-body">\n`;
}

// ---------- Computed visual blocks (preview-ux-tags phase 2) ----------

function traceMatrixOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const title = `<div class="smd-computed-title">${c.meta.title ? c.inline(c.meta.title) : escapeHtml(c.m['traceMatrix.label'])}</div>`;
  const source = c.env?.source ?? c.meta.source ?? '';
  const opts = computedOptions(c);
  const body = c.ctx.traceMatrix?.(source, c.m, opts.today, opts) ?? '';
  return `<div${htmlAttrs(c.attrs, ['smd-computed', 'smd-trace-matrix'], c.style)}${c.dataLine}>${title}${body}<div class="smd-computed-body">\n`;
}

function dependencyGraphOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const title = `<div class="smd-computed-title">${c.meta.title ? c.inline(c.meta.title) : escapeHtml(c.m['depGraph.label'])}</div>`;
  const source = c.env?.source ?? c.meta.source ?? '';
  const opts = computedOptions(c);
  const body = c.ctx.dependencyGraph?.(source, c.m, c.attrs.values.root, opts.today, opts) ?? '';
  return `<div${htmlAttrs(c.attrs, ['smd-computed', 'smd-dependency-graph'], c.style)}${c.dataLine}>${title}${body}<div class="smd-computed-body">\n`;
}

function docHealthOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const title = `<div class="smd-computed-title">${c.meta.title ? c.inline(c.meta.title) : escapeHtml(c.m['docHealth.label'])}</div>`;
  const source = c.env?.source ?? c.meta.source ?? '';
  const opts = computedOptions(c);
  const body = c.ctx.docHealth?.(source, c.m, opts.today, opts) ?? '';
  return `<div${htmlAttrs(c.attrs, ['smd-computed', 'smd-doc-health'], c.style)}${c.dataLine}>${title}${body}<div class="smd-computed-body">\n`;
}

// ---------- Comparison & KPI structural blocks (preview-ux-tags phase 3) ----------

function alternativesOpen(c: ContainerView): string {
  const backlinks = backlinksHtml(c);
  c.meta.close = `</div>${backlinks}</div>`;
  const decides = c.attrs.values.decides ? htmlLabel(c.m, 'alternatives.decides', { ids: idLinks(c, c.attrs.values.decides) }) : '';
  const id = c.attrs.id ? `<span class="smd-block-id">${escapeHtml(c.attrs.id)}</span>` : '';
  const title = c.meta.title ? `<span class="smd-alternatives-title">${c.inline(c.meta.title)}</span>` : '';
  const head = `<div class="smd-alternatives-head"><span class="smd-block-kind">${escapeHtml(c.m['alternatives.label'])}</span>${id}${title}` +
    `${decides ? `<span class="smd-block-facts">${decides}</span>` : ''}</div>`;
  return `<div${htmlAttrs(c.attrs, ['smd-alternatives'], c.style)}${c.dataLine}>${head}<div class="smd-alternatives-grid">\n`;
}

function optionOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'considered').toLowerCase();
  const effort = values.effort?.toLowerCase();
  const pills = [
    pill('status', status, term(c.m, 'optionStatus', status)),
    effort ? pill('effort', effort, label(c.m, 'option.effort', { effort: term(c.m, 'effort', effort) })) : '',
  ];
  return tagOpen(c, c.m['option.label'], pills, [ownerFact(c)], ['smd-option', `smd-option-${status.replace(/[^a-z0-9-]/g, '')}`]);
}

function compareOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const mode = (c.attrs.values.mode ?? 'split').toLowerCase() === 'toggle' ? 'toggle' : 'split';
  const title = c.meta.title ? `<div class="smd-compare-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-compare', `smd-compare-${mode}`], c.style)}${c.dataLine} data-compare-mode="${mode}">${title}<div class="smd-compare-panes">\n`;
}

function comparePaneOpen(side: 'before' | 'after'): ContainerOpen {
  return (c) => {
    c.meta.close = '</div></section>';
    const fallback = side === 'before' ? c.m['compare.before'] : c.m['compare.after'];
    const heading = c.attrs.values.label || c.meta.title || fallback;
    return `<section${htmlAttrs(c.attrs, ['smd-compare-pane', `smd-compare-${side}`], c.style)}${c.dataLine} data-compare-side="${side}" data-title="${escapeHtml(heading)}">` +
      `<div class="smd-compare-pane-head"><span class="smd-compare-badge smd-compare-badge-${side}">${escapeHtml(fallback)}</span>` +
      `${heading !== fallback ? `<span class="smd-compare-pane-title">${c.inline(heading)}</span>` : ''}</div><div class="smd-compare-pane-body">\n`;
  };
}

function metricsOpen(c: ContainerView): string {
  c.meta.close = '</div></div>';
  const cols = Number.parseInt(c.attrs.values.columns ?? '', 10);
  const colStyle = Number.isFinite(cols) && cols >= 1 && cols <= 6 ? `--smd-metrics-cols:${cols}` : '';
  const style = [c.style, colStyle].filter(Boolean).join(';');
  const title = c.meta.title ? `<div class="smd-metrics-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-metrics'], style)}${c.dataLine}>${title}<div class="smd-metrics-grid">\n`;
}

// ---------- Engineering & ops blocks (preview-ux-tags phase 4) ----------

/** Count task checkboxes inside the container starting at `idx`. */
function nestedTaskCounts(tokens: Token[], idx: number): { checked: number; total: number } {
  let depth = 0;
  let checked = 0;
  let total = 0;
  for (let i = idx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'container_smd_open') depth++;
    else if (t.type === 'container_smd_close') {
      depth--;
      if (depth <= 0) break;
    } else if (t.type === 'list_item_open' && t.attrGet('class')?.includes('smd-task')) {
      total++;
      if (t.attrGet('class')?.includes('smd-task-done')) checked++;
    }
  }
  return { checked, total };
}

function schemaOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const format = (values.format ?? 'json').toLowerCase();
  const pills = [pill('format', format, format.toUpperCase())];
  const facts = [values.version ? escapeHtml(`v${values.version}`) : ''];
  return tagOpen(c, c.m['schema.label'], pills, facts, [`smd-schema-${format.replace(/[^a-z0-9-]/g, '')}`]);
}

function milestoneOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'planned').toLowerCase();
  const late = status !== 'completed' && values.target ? overdueNote(c, values.target) : '';
  const target = values.target ? `${escapeHtml(label(c.m, 'milestone.target', { date: values.target }))}${late}` : '';
  const counts = nestedTaskCounts(c.tokens, c.idx);
  const progressBar = counts.total > 0
    ? progressWithBasis({ kind: 'tasks', checked: counts.checked, total: counts.total, percent: Math.round((counts.checked / counts.total) * 100) }, {}, null, c.m)
    : '';
  const out = tagOpen(c, c.m['milestone.label'], [pill('status', status, term(c.m, 'milestoneStatus', status))],
    [target, ownerFact(c), dependsFact(c)], [`smd-milestone-${status.replace(/[^a-z0-9-]/g, '')}`]);
  return progressBar ? `${out}<div class="smd-milestone-progress">${progressBar}</div>\n` : out;
}

function gateOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const status = (values.status ?? 'open').toLowerCase();
  const kind = values.kind?.toLowerCase();
  const counts = nestedTaskCounts(c.tokens, c.idx);
  const counter = counts.total > 0
    ? `<span class="smd-gate-counter" data-gate-checked="${counts.checked}" data-gate-total="${counts.total}">${counts.checked}/${counts.total}</span>`
    : '';
  const pills = [
    kind ? pill('kind', kind, kind) : '',
    pill('status', status, term(c.m, 'gateStatus', status)),
    counter,
  ];
  return tagOpen(c, c.m['gate.label'], pills, [ownerFact(c), dependsFact(c)], [`smd-gate-${status.replace(/[^a-z0-9-]/g, '')}`]);
}

function parseTimestamp(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? undefined : ms;
}

function formatDurationMs(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

function incidentOpen(c: ContainerView): string {
  const { values } = c.attrs;
  const severity = values.severity?.toLowerCase();
  const status = (values.status ?? 'active').toLowerCase();
  const pills = [
    severity ? pill('severity', severity, severity.toUpperCase()) : '',
    pill('status', status, term(c.m, 'incidentStatus', status)),
  ];
  const tDet = parseTimestamp(values.detected);
  const tMit = parseTimestamp(values.mitigated);
  const tRes = parseTimestamp(values.resolved);
  const ttm = tDet !== undefined && tMit !== undefined && tMit >= tDet ? formatDurationMs(tMit - tDet) : undefined;
  const ttr = tDet !== undefined && tRes !== undefined && tRes >= tDet ? formatDurationMs(tRes - tDet) : undefined;
  const facts = [
    values.commander ? escapeHtml(label(c.m, 'incident.commander', { name: values.commander })) : '',
    values.detected ? escapeHtml(label(c.m, 'incident.detected', { time: values.detected })) : '',
    ttm ? `<span class="smd-incident-metric">${escapeHtml(label(c.m, 'incident.ttm', { duration: ttm }))}</span>` : (values.mitigated ? escapeHtml(label(c.m, 'incident.mitigated', { time: values.mitigated })) : ''),
    ttr ? `<span class="smd-incident-metric">${escapeHtml(label(c.m, 'incident.ttr', { duration: ttr }))}</span>` : (values.resolved ? escapeHtml(label(c.m, 'incident.resolved', { time: values.resolved })) : ''),
  ];
  const out = tagOpen(c, c.m['incident.label'], pills, facts, [
    ...(severity ? [`smd-incident-${severity.replace(/[^a-z0-9-]/g, '')}`] : []),
    `smd-incident-status-${status.replace(/[^a-z0-9-]/g, '')}`,
  ]);
  if (tDet !== undefined && (tMit !== undefined || tRes !== undefined)) {
    const end = tRes ?? tMit!;
    const span = Math.max(1, end - tDet);
    const mitPct = tMit !== undefined ? Math.max(8, Math.min(92, Math.round(((tMit - tDet) / span) * 100))) : 100;
    const bar = '<div class="smd-incident-bar" aria-hidden="true">' +
      `<span class="smd-incident-seg smd-incident-seg-mitigate" style="width:${mitPct}%"></span>` +
      (tRes !== undefined && tMit !== undefined ? `<span class="smd-incident-seg smd-incident-seg-resolve" style="width:${100 - mitPct}%"></span>` : '') +
      '</div>\n';
    return `${out}${bar}`;
  }
  return out;
}

/** `:::include`: the included content (spliced in by markdownItInclude.ts), or a note with a link, then the fallback body. */
function includeOpen(c: ContainerView): string {
  c.meta.close = '</div>';
  const result = c.meta.include;
  const request = includeRequest(c.attrs.values);
  if (result?.ok) {
    const from = includeLabel(result.include.path, request?.section);
    return `<div${htmlAttrs(c.attrs, ['smd-include'], c.style)}${c.dataLine} data-include="${escapeHtml(from)}">\n`;
  }
  return `<div${htmlAttrs(c.attrs, ['smd-include', 'smd-include-missing'], c.style)}${c.dataLine}>${includeNote(result, request, c.m)}\n`;
}

function includeNote(result: IncludeResult | undefined, request: IncludeRequest | undefined, m: Messages): string {
  if (!request) return `<div class="smd-include-note">${m['include.needsFile']}</div>`;
  const failure = result && !result.ok ? result : undefined;
  const path = failure?.path ?? request.file;
  const text = failure ? includeProblemText(failure, m) : m['include.unavailable'];
  const label = escapeHtml(includeLabel(path, request.section));
  const href = includeHref(path, request.section);
  const target = href === undefined ? `<code>${label}</code>` : `<a href="${escapeHtml(href)}">${label}</a>`;
  return `<div class="smd-include-note">${escapeHtml(text)}: ${target}</div>`;
}

/** A figure's label in the document's language: `Figure 2`, `Table 1`. */
export const figureLabel = (figure: FigureNumber, m: Messages): string =>
  label(m, `figure.${figure.kind}` as MessageKey, { n: figure.number });

/** `:::figure`: the content, then a caption with the figure's number (see numberFigures). */
function figureOpen(c: ContainerView): string {
  const figure = c.meta.figure ?? new FigureCounter().next(c.attrs.values.kind);
  const caption = c.meta.title ? ` ${c.inline(c.meta.title)}` : '';
  const head = `<span class="smd-figure-label">${figureLabel(figure, c.m)}${caption ? ':' : ''}</span>`;
  c.meta.close = `<figcaption class="smd-figure-caption">${head}${caption}</figcaption></figure>`;
  return `<figure${htmlAttrs(c.attrs, ['smd-figure', `smd-figure-${figure.kind}`], c.style)}${c.dataLine}>\n`;
}

/** `:::glossary`: an optional title above the definition list (see markdownItGlossary.ts). */
function glossaryOpen(c: ContainerView): string {
  c.meta.close = '</div>';
  const title = c.meta.title ? `<div class="smd-glossary-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-glossary'], c.style)}${c.dataLine}>${title}\n`;
}

/** `:::changelog`: an optional title, then the entries (wrapped in a list by markdownItChangelog.ts). */
function changelogOpen(c: ContainerView): string {
  c.meta.close = '</div>';
  const title = c.meta.title ? `<div class="smd-changelog-title">${c.inline(c.meta.title)}</div>` : '';
  return `<div${htmlAttrs(c.attrs, ['smd-changelog'], c.style)}${c.dataLine}>${title}
`;
}

/**
 * `:::quote`: `<figure class="smd-quote"><blockquote cite="…">` the body `</blockquote>`, then `— Author, <cite>Source</cite>`.
 * The `cite` URL goes through the same checks as links (only http, https and relative URLs); the source links to it.
 * Not a numbered figure.
 */
function quoteOpen(c: ContainerView): string {
  const href = quoteHref(c.attrs.values.cite, c.md);
  c.meta.close = `</blockquote>${quoteCaption(c, href)}</figure>`;
  const cite = href ? ` cite="${escapeHtml(href)}"` : '';
  return `<figure${htmlAttrs(c.attrs, ['smd-quote'], c.style)}${c.dataLine}><blockquote${cite}>
`;
}

/** A `cite` URL that is http(s) or relative and that markdown-it would link to, normalized as it normalizes links. */
function quoteHref(value: string | undefined, md: MarkdownIt | undefined): string | undefined {
  const url = quoteCite(value);
  if (!url || !md) return url;
  return md.validateLink(url) ? md.normalizeLink(url) : undefined;
}

function quoteCaption(c: ContainerView, href: string | undefined): string {
  const { author, source } = c.attrs.values;
  const parts: string[] = [];
  if (author?.trim()) parts.push(`<span class="smd-quote-author">${c.inline(author.trim())}</span>`);
  if (source?.trim()) {
    const text = c.inline(source.trim());
    parts.push(`<cite>${href && !text.includes('<a ') ? `<a href="${escapeHtml(href)}">${text}</a>` : text}</cite>`);
  }
  if (!parts.length) return '';
  return `<figcaption class="smd-quote-caption">${label(c.m, 'quote.caption', { by: parts.join(c.m['quote.separator']) })}</figcaption>`;
}

/**
 * `:ref[id]`: the number of the figure with that id, linked to it. Any other block with the id (semantic tags RFC,
 * D4) shows the id as written, linked, with the block's title as its tooltip and accessible name; an id two blocks
 * give links to neither (R17). An id in another document (`other.smd#R1`, R19) is shown as written, linked to that
 * document. An unknown id is shown as written.
 */
export function renderRef(id: string, figure: FigureNumber | undefined, m: Messages = EN, block?: { count: number; title?: string }): string {
  const safe = escapeHtml(id);
  if (figure) return `<a class="smd-ref" href="#${safe}">${figureLabel(figure, m)}</a>`;
  const other = block ? undefined : splitIdRef(id);
  if (other?.path) return `<a class="smd-ref smd-ref-document" href="${escapeHtml(idHref(other))}">${safe}</a>`;
  if (block && block.count > 1) return `<span class="smd-ref smd-ref-ambiguous" title="${escapeHtml(m['ref.ambiguous'])}">${safe}</span>`;
  if (block) {
    const title = block.title ? ` title="${escapeHtml(block.title)}" aria-label="${escapeHtml(`${id}, ${block.title}`)}"` : '';
    return `<a class="smd-ref" href="#${safe}"${title}>${safe}</a>`;
  }
  return `<span class="smd-ref smd-ref-missing" title="${escapeHtml(m['figure.missingRef'])}">${safe}</span>`;
}

const CONTAINERS = new Map<string, ContainerOpen>([
  ['include', includeOpen],
  ['details', detailsOpen],
  ['card', cardOpen],
  ['tabs', divOpen('smd-tabs')],
  ['tab', tabOpen],
  ['columns', divOpen('smd-columns')],
  ['column', columnOpen],
  ['steps', divOpen('smd-steps')],
  ['agent', agentOpen],
  ['human', humanOpen],
  ['decision', decisionOpen],
  ['comment', reviewOpen],
  ['suggestion', reviewOpen],
  ['risk', riskOpen],
  ['api', apiOpen],
  ['risk-matrix', riskMatrixOpen],
  ['timeline', divOpen('smd-timeline')],
  ['figure', figureOpen],
  ['changelog', changelogOpen],
  ['quote', quoteOpen],
  ['glossary', glossaryOpen],
  ['requirement', requirementOpen],
  ['constraint', constraintOpen],
  ['acceptance', acceptanceOpen],
  ['assumption', assumptionOpen],
  ['evidence', evidenceOpen],
  ['non-goals', nonGoalsOpen],
  ['example', exampleOpen],
  ['limitation', limitationOpen],
  ['deprecated', deprecatedOpen],
  ['trace-matrix', traceMatrixOpen],
  ['dependency-graph', dependencyGraphOpen],
  ['doc-health', docHealthOpen],
  ['alternatives', alternativesOpen],
  ['option', optionOpen],
  ['compare', compareOpen],
  ['before', comparePaneOpen('before')],
  ['after', comparePaneOpen('after')],
  ['metrics', metricsOpen],
  ['schema', schemaOpen],
  ['milestone', milestoneOpen],
  ['gate', gateOpen],
  ['incident', incidentOpen],
]);

interface Directive {
  md: MarkdownIt;
  content: string;
  values: Record<string, string>;
  color: string | null;
  today?: string;
  m: Messages;
  /** The document's rules, for the inline Markdown in the content: its spec version and typography (specEnv). */
  spec: SpecEnv;
  /** For `:progress{basis=tasks}`: the tasks of its section. */
  counts?: TaskCount;
}

export function renderInlineDirective(
  md: MarkdownIt, name: string, content: string, values: Record<string, string>, today?: string, m: Messages = EN, spec: SpecEnv = {},
  counts?: TaskCount,
): string {
  const color = values.color ? resolveColor(values.color) : null;
  const render = DIRECTIVES.get(name);
  return render ? render({ md, content, values, color, today, m, spec, counts }) : escapeHtml(content);
}

/**
 * A directive outside the vocabulary, which spec v2 reads as one (RFC proposal 7b): its content as inline Markdown
 * in `<span class="smd-directive smd-directive-<name>">`, its attributes applied as on a styled span (`.class`,
 * `#id` and the style keys; other keys are kept on the token for the tools that know the directive, and not shown).
 */
export function renderUnknownDirective(md: MarkdownIt, name: string, content: string, attrs: Attrs, spec: SpecEnv): string {
  const classes = ['smd-directive', `smd-directive-${name}`, ...attrs.classes.map((c) => `smd-u-${c}`)];
  const { style } = attrsToStyle(attrs);
  const html = ` class="${escapeHtml(classes.join(' '))}"${style ? ` style="${escapeHtml(style)}"` : ''}${attrs.id ? ` id="${escapeHtml(attrs.id)}"` : ''}`;
  return `<span${html}>${md.renderInline(content, { ...spec })}</span>`;
}

/** A directive's content as inline Markdown, read with the document's rules. */
const inlineContent = ({ md, content, spec }: Directive): string => md.renderInline(content, { ...spec });

function badge(d: Directive): string {
  const style = d.color ? ` style="--smd-badge:${escapeHtml(d.color)}"` : '';
  return `<span class="smd-badge"${style}>${inlineContent(d)}</span>`;
}

function kbd({ content }: Directive): string {
  return splitKbdKeys(content)
    .map((k) => `<kbd>${escapeHtml(k)}</kbd>`)
    .join('<span class="smd-kbd-plus">+</span>');
}

function progress({ content, values, color, m, counts }: Directive): string {
  const state = progressState(values, content, counts);
  if (state.kind !== 'plain') return progressWithBasis(state, values, color, m);
  const raw = Number.parseFloat(values.value ?? content ?? '0');
  const value = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
  const barStyle = `width:${value}%${color ? `;background:${color}` : ''}`;
  const label = values.label ?? `${Math.round(value)}%`;
  // A progress bar needs a name; the label inside it is presentational to assistive technology.
  const name = escapeHtml(values.label ?? m['progress.label']);
  return `<span class="smd-progress" role="progressbar" aria-label="${name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><span class="smd-progress-track"><span class="smd-progress-bar" style="${escapeHtml(barStyle)}"></span></span><span class="smd-progress-label">${escapeHtml(label)}</span></span>`;
}

/** The words a bar with a basis shows, in the document's language. */
export function progressLabel(state: Exclude<ProgressState, { kind: 'plain' }>, m: Messages): string {
  if (state.kind === 'tasks') return label(m, 'progress.tasks', { checked: state.checked, total: state.total });
  if (state.kind === 'unknown') return m['progress.unknown'];
  return label(m, state.basis === 'measured' ? 'progress.measured' : 'progress.estimated', { value: `${Math.round(state.percent)}%` });
}

/**
 * A bar with a basis: its words are shown and are its `aria-valuetext`. Unknown progress has no filled bar and no
 * `aria-valuenow`, and neither has a task count with no tasks. `label` stays the bar's name.
 */
function progressWithBasis(state: Exclude<ProgressState, { kind: 'plain' }>, values: Record<string, string>, color: string | null, m: Messages): string {
  const name = escapeHtml(values.label ?? m['progress.label']);
  const words = escapeHtml(progressLabel(state, m));
  const percent = state.kind === 'unknown' ? undefined : state.percent;
  const now = percent === undefined ? '' : ` aria-valuenow="${percent}"`;
  const bar = percent === undefined ? '' : `<span class="smd-progress-bar" style="${escapeHtml(`width:${percent}%${color ? `;background:${color}` : ''}`)}"></span>`;
  return `<span class="smd-progress smd-progress-${state.kind}" role="progressbar" aria-label="${name}" aria-valuemin="0" aria-valuemax="100"${now} aria-valuetext="${words}"><span class="smd-progress-track">${bar}</span><span class="smd-progress-label">${words}</span></span>`;
}

/** The named colour of each priority, for the :priority pill and the exporters. */
export const PRIORITY_COLORS = new Map(Object.entries({
  p0: 'red', critical: 'red', p1: 'orange', high: 'orange', p2: 'amber', medium: 'amber', p3: 'blue', low: 'gray', p4: 'gray',
}));

function priority({ content, m }: Directive): string {
  const level = content.trim();
  const color = PRIORITY_COLORS.get(level.toLowerCase()) ?? 'gray';
  return `<span class="smd-priority" style="--smd-badge:var(--smd-${color})">${escapeHtml(term(m, 'priority', level))}</span>`;
}

function due({ content, today, m }: Directive): string {
  const date = content.trim();
  const state = dueState(date, today);
  const title = label(m, state === 'overdue' ? 'due.titleOverdue' : 'due.title', { date });
  // ISO dates stay as written: unambiguous for distributed teams.
  return `<span class="smd-due smd-due-${state}" title="${escapeHtml(title)}">📅 ${escapeHtml(date)}${dueNote(state, m)}</span>`;
}

/** Overdue and due soon in words as well as colour: "overdue" visibly, "due soon" for screen readers. Hidden on done tasks. */
export function dueNote(state: string, m: Messages = EN): string {
  if (state === 'overdue') return `<span class="smd-due-note"> · ${m['due.overdue']}</span>`;
  return state === 'soon' ? `<span class="smd-due-note smd-sr-only"> (${m['due.soon']})</span>` : '';
}

const DUE_NOTE = '<span class="smd-due-note';

/** HTML without the notes dueNote adds: a done task is neither overdue nor due soon. */
export function withoutDueNotes(html: string): string {
  let out = html;
  for (let at = out.indexOf(DUE_NOTE); at >= 0; at = out.indexOf(DUE_NOTE, at)) {
    const end = out.indexOf('</span>', at);
    if (end < 0) break;
    out = out.slice(0, at) + out.slice(end + '</span>'.length);
  }
  return out;
}

const TREND_ARROWS = new Map([['up', '▲'], ['down', '▼'], ['flat', '■']]);

/** The trend as written (in lower case: `Up` is `up`), or from the sign of `delta`. */
function metricTrend(values: Record<string, string>): string {
  if (values.trend !== undefined) return values.trend.toLowerCase();
  if (!values.delta) return '';
  return values.delta.trim().startsWith('-') ? 'down' : 'up';
}

function metricTone(trend: string, good: string): string {
  if (!trend || trend === 'flat') return 'flat';
  return trend === good ? 'good' : 'bad';
}

function parseSeries(raw: string): number[] {
  return raw.split(/[,\s]+/).map((s) => Number.parseFloat(s.trim())).filter((n) => Number.isFinite(n));
}

function renderSparklineSvg(raw: string, color: string | null, customLabel: string | undefined, m: Messages): string {
  const nums = parseSeries(raw);
  if (nums.length < 2) return `<span class="smd-sparkline-text">${escapeHtml(raw)}</span>`;
  const w = 76;
  const h = 22;
  const pad = 3;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = nums.map((n, i) => {
    const x = pad + (i / (nums.length - 1)) * (w - pad * 2);
    const y = h - pad - ((n - min) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = pts.at(-1)!.split(',');
  const aria = customLabel || label(m, 'sparkline.aria', { first: nums[0], last: nums.at(-1)!, count: nums.length });
  const stroke = color ? ` style="--smd-spark:${escapeHtml(color)}"` : '';
  return `<svg class="smd-sparkline"${stroke} viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeHtml(aria)}">` +
    `<title>${escapeHtml(aria)}</title>` +
    `<polyline points="${pts.join(' ')}" fill="none" stroke="var(--smd-spark, var(--smd-accent))" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<circle cx="${last[0]}" cy="${last[1]}" r="2.2" fill="var(--smd-spark, var(--smd-accent))"/>` +
    `</svg>`;
}

function metric(d: Directive): string {
  const { values, m } = d;
  const trend = metricTrend(values);
  const tone = metricTone(trend, (values.good ?? 'up').toLowerCase());
  const arrow = TREND_ARROWS.get(trend) ?? '';
  // Good or bad shows as colour; screen readers get it as text, and the arrow as the trend's name.
  const spoken = [TREND_ARROWS.has(trend) ? term(m, 'trend', trend) : '', tone === 'flat' ? '' : term(m, 'tone', tone)].filter(Boolean).join(', ');
  const sr = spoken ? `<span class="smd-sr-only"> (${spoken})</span>` : '';
  const delta = values.delta ? `<span class="smd-metric-delta smd-metric-${tone}"><span aria-hidden="true">${arrow}</span> ${escapeHtml(values.delta)}${sr}</span>` : '';
  const spark = values.series ? `<span class="smd-metric-spark">${renderSparklineSvg(values.series, null, values.label, m)}</span>` : '';
  const target = values.target ? `<span class="smd-metric-target">${escapeHtml(label(m, 'metric.target', { target: values.target }))}</span>` : '';
  return `<span class="smd-metric"><span class="smd-metric-value">${inlineContent(d)}</span><span class="smd-metric-label">${escapeHtml(values.label ?? '')}</span>${delta}${target}${spark}</span>`;
}

function fileDirective({ content }: Directive): string {
  const raw = content.trim();
  const { path, line } = splitFileRef(raw);
  const safeHref = quoteCite(path);
  const href = safeHref ? `${safeHref}${line ? `#L${line.replace('-', '-L')}` : ''}` : undefined;
  const labelHtml = `<span class="smd-file-icon" aria-hidden="true">📄</span><code>${escapeHtml(raw)}</code>`;
  if (!href) return `<span class="smd-file">${labelHtml}</span>`;
  return `<a class="smd-file" href="${escapeHtml(href)}" data-file-path="${escapeHtml(path)}"${line ? ` data-file-line="${escapeHtml(line)}"` : ''}>${labelHtml}</a>`;
}

function httpDirective({ content }: Directive): string {
  const raw = content.trim();
  const code = /^([1-5])\d\d\b/.exec(raw)?.[1];
  const cls = code ? `smd-http-${code}xx` : 'smd-http-other';
  return `<span class="smd-http ${cls}">${escapeHtml(raw)}</span>`;
}

function sparklineDirective({ content, color, values, m }: Directive): string {
  return renderSparklineSvg(content.trim(), color, values.label, m);
}

function flagDirective({ content, values }: Directive): string {
  const state = values.state?.toLowerCase();
  const slug = state ? state.replace(/[^a-z0-9-]/g, '') : '';
  const stateHtml = state ? ` <span class="smd-flag-state">${escapeHtml(state)}</span>` : '';
  return `<span class="smd-flag${slug ? ` smd-flag-${slug}` : ''}"><code>${escapeHtml(content.trim())}</code>${stateHtml}</span>`;
}

function roleDirective({ content, color }: Directive): string {
  const raw = content.trim();
  const slug = raw.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const style = color ? ` style="--smd-badge:${escapeHtml(color)}"` : '';
  return `<span class="smd-role${slug ? ` smd-role-${slug}` : ''}"${style}>${escapeHtml(raw)}</span>`;
}

function status(d: Directive): string {
  const { content, values, color, m } = d;
  const dot = color ?? 'var(--smd-gray)';
  // The text says the status; the dot only repeats it in colour. Without text, the colour name stands in.
  const text = content.trim() ? '' : escapeHtml(values.color === undefined ? m['statusDot.label'] : term(m, 'color', values.color));
  const dotA11y = text ? ` role="img" aria-label="${text}"` : ' aria-hidden="true"';
  return `<span class="smd-status"><span class="smd-status-dot" style="background:${escapeHtml(dot)}"${dotA11y}></span>${inlineContent(d)}</span>`;
}

const DIRECTIVES = new Map<string, (d: Directive) => string>([
  ['badge', badge],
  ['kbd', kbd],
  ['progress', progress],
  ['mention', ({ content }) => `<span class="smd-mention">${escapeHtml(content)}</span>`],
  ['priority', priority],
  ['due', due],
  ['metric', metric],
  ['status', status],
  ['depends', depends],
  ['since', ({ content, m }) => `<span class="smd-since">${escapeHtml(label(m, 'tag.since', { version: content.trim() }))}</span>`],
  ['file', fileDirective],
  ['http', httpDirective],
  ['sparkline', sparklineDirective],
  ['flag', flagDirective],
  ['role', roleDirective],
]);

/** `:depends[R1,R2]` (spec v2): "depends on R1, R2", each id linked to its block. */
function depends({ content, m }: Directive): string {
  const ids = idList(content).map((id) => {
    const other = splitIdRef(id);
    const href = other.path ? idHref(other) : `#${id}`;
    const cls = other.path ? 'smd-ref smd-ref-document' : 'smd-ref';
    return `<a class="${cls}" href="${escapeHtml(href)}">${escapeHtml(id)}</a>`;
  }).join(', ');
  return `<span class="smd-depends">${htmlLabel(m, 'tag.dependsOn', { ids })}</span>`;
}

// Footnotes (GitHub's markup: ids, data-footnote-* attributes and the hidden "Footnotes" label)

/** The id of the n-th footnote's reference number `sub` (1-based): fnref-1, fnref-1-2… */
const footnoteRefId = ({ n, sub }: FootnoteMeta) => (sub > 1 ? `fnref-${n}-${sub}` : `fnref-${n}`);

/** `<sup>` with the footnote's number, linking to it. */
export const footnoteRef: RenderRule = (tokens, idx) => {
  const meta = tokens[idx].meta as FootnoteMeta;
  return `<sup class="smd-footnote-ref"><a href="#fn-${meta.n}" id="${footnoteRefId(meta)}" data-footnote-ref role="doc-noteref" aria-describedby="footnote-label">${meta.n}</a></sup>`;
};

/** A back link from a footnote to one of its references; the second and later ones are numbered. */
export const footnoteBackref = (m: (env: unknown) => Messages): RenderRule => (tokens, idx, _opts, env) => {
  const meta = tokens[idx].meta as FootnoteMeta;
  const id = footnoteRefId(meta);
  const backTo = escapeHtml(label(m(env), 'footnote.backref', { ref: id.slice(6) }));
  return ` <a href="#${id}" class="smd-footnote-backref" data-footnote-backref role="doc-backlink" aria-label="${backTo}">↩︎${meta.sub > 1 ? `<sup>${meta.sub}</sup>` : ''}</a>`;
};

export const footnotesOpen = (m: (env: unknown) => Messages): RenderRule => (_tokens, _idx, _opts, env) =>
  `<section class="footnotes smd-footnotes" data-footnotes>\n<h2 id="footnote-label" class="smd-sr-only">${m(env)['footnote.heading']}</h2>\n<ol>\n`;
export const footnotesClose: RenderRule = () => '</ol>\n</section>\n';
export const footnoteOpen: RenderRule = (tokens, idx) => `<li id="fn-${(tokens[idx].meta as FootnoteMeta).n}">\n`;
export const footnoteClose: RenderRule = () => '</li>\n';

export function renderMath(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml', maxSize: 100 });
  } catch (e) {
    return `<span class="smd-error">${escapeHtml(String(e))}</span>`;
  }
}

const MATH_FENCES = new Set(['math', 'latex', 'katex']);

/** Fenced code: Mermaid diagrams, math, and titles, file embeds and line highlights around the host's own rendering. */
export function fenceRule(previous: RenderRule, ctx: SmdContext, frames: boolean): RenderRule {
  return (tokens, idx, opts, env, self) => {
    const token = tokens[idx];
    const fence = parseFenceInfo(token.info);
    const line = token.attrGet('data-line') ?? '';
    const lower = fence.lang.toLowerCase();
    if (lower === 'flow') {
      let figMeta: ContainerMeta | undefined;
      for (let k = idx - 1; k >= 0; k--) {
        if (tokens[k].type === 'container_smd_close') break;
        if (tokens[k].type === 'container_smd_open' && (tokens[k].meta as ContainerMeta | undefined)?.name === 'figure') {
          figMeta = tokens[k].meta as ContainerMeta;
          break;
        }
      }
      return renderFlowHtml(token.content, {
        title: fence.title,
        line,
        figureId: figMeta?.attrs.id,
        figureCaption: figMeta?.title,
        messages: ctx.messages(env),
      });
    }
    if (lower === 'mermaid') {
      return `<div class="smd-diagram" data-line="${line}"><pre class="smd-mermaid">${escapeHtml(token.content)}</pre></div>\n`;
    }
    if (MATH_FENCES.has(lower)) return `<div class="smd-math-block" data-line="${line}">${renderMath(token.content, true)}</div>\n`;
    if (!frames && !fence.title && !fence.file && !fence.highlight.size) return previous(tokens, idx, opts, env, self);
    // data-line moves to the frame when renderSmd's own source lines put it there; a host's attributes stay.
    if (ctx.ownLines) token.attrs = (token.attrs ?? []).filter(([k]) => k !== 'data-line');
    return framedFence({ tokens, idx, opts, env, self }, previous, fence, line, ctx);
  };
}

interface RuleCall {
  tokens: Token[];
  idx: number;
  opts: Options;
  env: unknown;
  self: Renderer;
}

/** ```ts file="../src/app.ts" lines="10-20" — embed (part of) a real file so docs never drift from code. */
function framedFence(call: RuleCall, previous: RenderRule, fence: FenceInfo, line: string, ctx: SmdContext): string {
  const token = call.tokens[call.idx];
  const savedInfo = token.info;
  const savedContent = token.content;
  let title = fence.title;
  try {
    if (fence.file) {
      const loaded = ctx.options(call.env).readFile?.(fence.file, call.env);
      const range = fence.lines ? `:${fence.lines[0]}-${fence.lines[1]}` : '';
      title ??= fence.file + range;
      if (loaded === undefined) {
        return `<div class="smd-code" data-line="${line}"><div class="smd-code-title">${escapeHtml(title)}</div><div class="smd-error">${label(ctx.messages(call.env), 'code.cannotRead', { file: escapeHtml(fence.file) })}</div></div>\n`;
      }
      token.content = sliceLines(loaded, fence.lines).text;
      if (!fence.lang) token.info = langFromPath(fence.file);
    }
    // Highlight hljs output needs a language without the extra info words.
    token.info = (fence.lang || token.info).trim();
    const code = highlightLines(previous(call.tokens, call.idx, call.opts, call.env, call.self), fence);
    return `<div class="smd-code" data-line="${line}">${codeHeader(title, fence.lang)}${code}</div>\n`;
  } finally {
    token.info = savedInfo;
    token.content = savedContent;
  }
}

/** Absolutely positioned bands behind the code; keeps hljs markup intact across lines. */
function highlightLines(code: string, fence: FenceInfo): string {
  if (!fence.highlight.size) return code;
  const shift = fence.file && fence.lines ? fence.lines[0] - 1 : 0;
  const bands = [...fence.highlight].sort((a, b) => a - b)
    .map((n) => n - shift)
    .filter((n) => n >= 1)
    .map((n) => `<span class="smd-hl-line" style="top:calc(14px + ${n - 1} * 1.55em)"></span>`).join('');
  return code.replace('<pre>', `<pre class="smd-has-hl">${bands}`);
}

function codeHeader(title: string | undefined, lang: string): string {
  if (title) return `<div class="smd-code-title">${escapeHtml(title)}</div>`;
  return lang ? `<div class="smd-code-lang">${escapeHtml(lang)}</div>` : '';
}

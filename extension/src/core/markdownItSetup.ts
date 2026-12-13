import type MarkdownIt from 'markdown-it';
import type { StateCore, StateInline, Token } from 'markdown-it';
import type { ReviewItem } from './review';
import { alertOf, githubAlerts } from './alerts';
import { escapeHtml } from './attrs';
import {
  fenceRule, footnoteBackref, footnoteClose, footnoteOpen, footnoteRef, footnotesClose, footnotesOpen, renderContainer, renderHeader,
  renderFrontMatterError, renderMath, renderRef, type RenderRule,
} from './markdownItHtml';
import { addChangelogRules, changelogEntries } from './markdownItChangelog';
import { expandIncludes, includedLinks } from './markdownItInclude';
import {
  annotateContainers, collectVariables, containerBlock, envBlockIds, envFigures, footnoteDefinition, footnoteReference, footnoteTail, frontMatterBlock,
  headingAttrs, headingIds, hostSpec, indexBlockIds, inlineDirective, inlineVariable, mark, mathBlock, mathInline, numberFigures, sourceLines, styledSpan, taskLists,
  variablesAsText,
} from './markdownItRules';
import { glossaryTerms } from './markdownItGlossary';
import { progressTasks } from './markdownItProgress';
import { documentLanguage, languageTag, messagesFor, type Messages } from './i18n';
import type { MarkdownItSmdOptions } from './markdownIt';
import { REVIEW_CONTAINERS } from './reviewKinds';
import { addTextRules } from './typography';
import { shownValues } from './variables';

/** Registers the .smd rules on a markdown-it instance, for renderSmd and for markdown-it hosts. */

/**
 * Reads a file for embeds (`file="…"` on a code block) and `:::include` blocks, for renderSmd and the markdown-it
 * plugin alike (one signature since 2.0). `relativePath` is relative to the document being rendered; nested
 * includes ask for paths relative to that document too. `env` is the render's markdown-it env, the same object for
 * every file one render reads: the `env` a host passes to `md.render`, or renderSmd's own (opaque). It returns the
 * file's text, or undefined when the file is missing or not allowed.
 */
export type ReadFile = (relativePath: string, env?: unknown) => string | undefined;

/** Options read while rendering. */
export interface SmdRenderOptions {
  agentBlocks?: 'collapsed' | 'expanded' | 'hidden';
  reviewBlocks?: 'shown' | 'hidden';
  today?: string;
  readFile?: ReadFile;
  /** The document's path (see RenderOptions.file). */
  file?: string;
}

/** Options forwarded to computed block synthesizers (`:::risk-matrix`, `:::trace-matrix`, `:::dependency-graph`, `:::doc-health`). */
export interface ComputedSourceOptions {
  today?: string;
  readFile?: (relativePath: string) => string | undefined;
  reviewBlocks?: 'shown' | 'hidden';
}

/** What the rules read at render time; renderSmd and markdown-it hosts fill it differently. */
export interface SmdContext {
  /** The options for one render. */
  options(env: unknown): SmdRenderOptions;
  /** Inline Markdown in container titles. */
  title(text: string, env: unknown): string;
  /** The computed grid of `:::risk-matrix` for a document's source, labelled with `messages`; left out when absent. */
  riskMatrix?: (source: string, messages: Messages, options?: ComputedSourceOptions) => string;
  /** The computed traceability matrix of `:::trace-matrix` for a document's source. */
  traceMatrix?: (source: string, messages: Messages, today?: string, options?: ComputedSourceOptions) => string;
  /** The computed SVG dependency graph of `:::dependency-graph` for a document's source. */
  dependencyGraph?: (source: string, messages: Messages, root?: string, today?: string, options?: ComputedSourceOptions) => string;
  /** The computed health summary strip of `:::doc-health` for a document's source. */
  docHealth?: (source: string, messages: Messages, today?: string, options?: ComputedSourceOptions) => string;
  /** Reads a document's review items (targets, revisions, staleness); left out for standalone markdown-it hosts. */
  reviewItems?: (source: string) => ReviewItem[];
  /** Optional hook called whenever `smd_span`, `smd_mark`, or `smd_directive` accepts a non-silent inline match. */
  onInlineItem?: (state: StateInline, start: number, end: number) => void;
  /** The `data-line` attributes are the plugin's own (sourceLines), so code frames may move them. */
  ownLines: boolean;
  /** Front matter variables are on: `{{name}}` in directive content is replaced too. */
  variables?: boolean;
  /** The labels for one render, in the document's language. */
  messages(env: unknown): Messages;
  /**
   * For hosts: puts the spec version on the env before block parsing (see hostSpec). renderSmd leaves it out: it
   * sets `env.smdSpec` itself.
   */
  spec?: (state: StateCore) => void;
}

/** The syntax to add, all resolved. */
export type SmdFeatures = Required<Pick<MarkdownItSmdOptions,
  'containers' | 'directives' | 'attributes' | 'mark' | 'math' | 'footnotes' | 'tasks' | 'fences' | 'codeFrames' | 'headingIds' | 'sourceLines' |
  'frontMatter' | 'glossary' | 'variables'>>;

export function smdFeatures(options: MarkdownItSmdOptions): SmdFeatures {
  return {
    containers: options.containers ?? true,
    directives: options.directives ?? true,
    attributes: options.attributes ?? true,
    mark: options.mark ?? true,
    math: options.math ?? true,
    footnotes: options.footnotes ?? true,
    tasks: options.tasks ?? true,
    fences: options.fences ?? true,
    codeFrames: options.codeFrames ?? false,
    headingIds: options.headingIds ?? false,
    sourceLines: options.sourceLines ?? false,
    frontMatter: options.frontMatter ?? false,
    glossary: options.glossary ?? true,
    variables: options.variables ?? true,
  };
}

/** The tokens without `:::comment` and `:::suggestion` containers and what is inside them. */
function withoutReviewTokens(tokens: Token[]): Token[] {
  if (!tokens.some((t) => t.type === 'container_smd_open' && REVIEW_CONTAINERS.includes((t.meta as { name?: string } | null)?.name ?? ''))) return tokens;
  const out: Token[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (depth > 0) {
      if (t.type === 'container_smd_open') depth++;
      else if (t.type === 'container_smd_close') depth--;
      continue;
    }
    if (t.type === 'container_smd_open' && REVIEW_CONTAINERS.includes((t.meta as { name?: string } | null)?.name ?? '')) {
      depth = 1;
      continue;
    }
    out.push(t);
  }
  return out;
}

/** Context for a host: the plugin's options, and titles rendered by the host's own instance. */
export function hostContext(md: MarkdownIt, options: MarkdownItSmdOptions): SmdContext {
  const render: SmdRenderOptions = { agentBlocks: options.agentBlocks ?? 'collapsed', today: options.today, readFile: options.readFile };
  return {
    options: () => render,
    title: (text, env) => md.renderInline(text, env as object | undefined),
    ownLines: options.sourceLines ?? false,
    variables: options.variables ?? true,
    messages: (env) => messagesFor(hostLanguage(env, options.lang)),
    spec: hostSpec(),
  };
}

/** What a host's render env may say about the language: `lang`, and the front matter's (see addFrontMatter). */
interface LanguageEnv {
  lang?: unknown;
  smdLang?: unknown;
}

/** A host render's language: the document's front matter `lang`, else `env.lang`, else the plugin's `lang` option. */
function hostLanguage(env: unknown, fallback: string | undefined): string {
  const e = (env && typeof env === 'object' ? env : {}) as LanguageEnv;
  return documentLanguage(e.smdLang, languageTag(e.lang) ?? fallback);
}

const ALT = { alt: ['paragraph', 'reference', 'blockquote', 'list'] };
const applied = new WeakSet<MarkdownIt>();

/** Whether the .smd rules are on `md` already. */
export function hasSmd(md: MarkdownIt): boolean {
  return applied.has(md);
}

/**
 * renderSmd's tables (and `preset: 'smd'`'s): each in a `<div class="smd-table-wrap">`, so a wide one scrolls on a
 * narrow page, and `scope="col"` on header cells, since a Markdown table's one header row heads its columns.
 */
export function addTableRules(md: MarkdownIt): void {
  const rules = md.renderer.rules;
  const own: RenderRule = (tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts);
  const open = rules.table_open ?? own;
  const close = rules.table_close ?? own;
  const header = rules.th_open ?? own;
  rules.table_open = (tokens, idx, opts, env, self) => `<div class="smd-table-wrap">${open(tokens, idx, opts, env, self)}`;
  rules.table_close = (tokens, idx, opts, env, self) => `${close(tokens, idx, opts, env, self)}</div>`;
  rules.th_open = (tokens, idx, opts, env, self) => {
    tokens[idx].attrSet('scope', 'col');
    return header(tokens, idx, opts, env, self);
  };
}

/** Register the rules for `features` on `md`. Rule order matches renderSmd's, whatever is left out. */
export function applySmd(md: MarkdownIt, features: SmdFeatures, ctx: SmdContext): void {
  if (applied.has(md)) return;
  applied.add(md);
  // First of all, so every rule after it can read the spec version from the env.
  if (ctx.spec) md.core.ruler.after('normalize', 'smd_spec', ctx.spec);
  // Spec v2's typography and autolink literals, around the core linkify and typographer rules.
  addTextRules(md);
  if (features.frontMatter) addFrontMatter(md, ctx);
  if (features.containers) addContainers(md, ctx);
  if (features.math) addMath(md);
  if (features.footnotes) addFootnotes(md, ctx);
  addInline(md, features, ctx);
  // After linkify and the typographer, so URLs are links by then; before source lines.
  if (features.containers && features.glossary) md.core.ruler.push('smd_glossary', glossaryTerms);
  addCorePasses(md, features);
  // After heading ids, task ids, included blocks and glossary terms, so `:ref[id]` can name any block (D4).
  if (features.directives) md.core.ruler.push('smd_block_ids', indexBlockIds);
  // After task lists, so a `basis=tasks` bar can count its section's checkboxes.
  if (features.directives) md.core.ruler.push('smd_progress_tasks', (state) => progressTasks(state, ctx));
  if (features.fences) {
    const previous: RenderRule = md.renderer.rules.fence ?? ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
    md.renderer.rules.fence = fenceRule(previous, ctx, features.codeFrames);
  }
}

function addFrontMatter(md: MarkdownIt, ctx: SmdContext): void {
  md.block.ruler.before('table', 'smd_front_matter', frontMatterBlock);
  // The front matter's `lang` goes on the env before inline parsing, so every label of the render follows it.
  md.core.ruler.after('block', 'smd_front_matter_lang', (state) => {
    const data = state.tokens.find((t) => t.type === 'smd_front_matter')?.meta as Record<string, unknown> | undefined;
    if (data?.lang !== undefined && state.env && typeof state.env === 'object') (state.env as LanguageEnv).smdLang = data.lang;
  });
  // Front matter values are shown as written: `{{name}}` in the title is not replaced. In spec v2 the token holds the
  // front matter's source (see frontMatterBlock), so numbers keep their spelling.
  md.renderer.rules.smd_front_matter = (tokens, idx, _opts, env) => {
    if (tokens[idx].info === 'error') return renderFrontMatterError(tokens[idx].content.split('\n'), ctx.messages(env));
    const data = tokens[idx].meta as Record<string, unknown>;
    const shown = shownValues(data, tokens[idx].content) as Record<string, unknown>;
    const header = renderHeader((s) => md.renderInline(s, { ...(env as object), smdVariables: {} }), data, ctx.messages(env), shown);
    return `${header}\n`;
  };
}

function addContainers(md: MarkdownIt, ctx: SmdContext): void {
  md.block.ruler.before('fence', 'smd_container', containerBlock, ALT);
  md.renderer.rules.container_smd_open = (tokens, idx, _opts, env) => renderContainer(tokens, idx, env, ctx, md);
  md.renderer.rules.container_smd_close = (tokens, idx, _opts, env) => renderContainer(tokens, idx, env, ctx, md);
  md.core.ruler.after('block', 'smd_container_meta', annotateContainers);
  // :::include splices in the included blocks before inline parsing; their links are rebased at the end.
  md.core.ruler.after('smd_container_meta', 'smd_include', (state) => expandIncludes(state, ctx));
  md.core.ruler.push('smd_include_links', includedLinks);
  // Figures are numbered once included blocks are in place, so their figures count too.
  md.core.ruler.after('smd_include', 'smd_figures', numberFigures);
  // Exports leave review blocks out before figures are numbered, so a figure in a comment takes no number.
  md.core.ruler.before('smd_figures', 'smd_review', (state) => {
    if (ctx.options(state.env).reviewBlocks === 'hidden') state.tokens = withoutReviewTokens(state.tokens);
  });
  // GitHub alerts render as callouts; marked once included blocks are in place, before inline parsing.
  md.core.ruler.after('smd_figures', 'smd_alerts', githubAlerts);
  addAlertRules(md, ctx);
  // After inline parsing and the heading passes, so entry headings keep the ids and outline entries they have anywhere.
  md.core.ruler.push('smd_changelog', changelogEntries);
  addChangelogRules(md.renderer.rules);
}

/** A blockquote that is a GitHub alert renders as its callout; any other renders as before (the host's rule, if any). */
function addAlertRules(md: MarkdownIt, ctx: SmdContext): void {
  for (const type of ['blockquote_open', 'blockquote_close']) {
    const previous: RenderRule = md.renderer.rules[type] ?? ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
    md.renderer.rules[type] = (tokens, idx, opts, env, self) =>
      (alertOf(tokens[idx]) ? renderContainer(tokens, idx, env, ctx, md) : previous(tokens, idx, opts, env, self));
  }
}

function addMath(md: MarkdownIt): void {
  md.block.ruler.before('fence', 'smd_math_block', mathBlock, ALT);
  md.renderer.rules.smd_math_block = (tokens, idx) =>
    `<div class="smd-math-block" data-line="${tokens[idx].attrGet('data-line') ?? ''}">${renderMath(tokens[idx].content, true)}</div>\n`;
  md.renderer.rules.smd_math_inline = (tokens, idx) => renderMath(tokens[idx].content, false);
}

/** GFM footnotes, unless markdown-it-footnote already handles them on this instance. */
function addFootnotes(md: MarkdownIt, ctx: SmdContext): void {
  if (md.renderer.rules.footnote_ref) return;
  md.block.ruler.before('reference', 'smd_footnote_def', footnoteDefinition, { alt: ['paragraph', 'reference'] });
  // After links, so `[^1](url)` stays a link.
  md.inline.ruler.after('image', 'smd_footnote_ref', footnoteReference);
  // Added before the passes in addCorePasses, so it runs after them.
  md.core.ruler.after('inline', 'smd_footnote_tail', footnoteTail);
  md.renderer.rules.smd_footnote_ref = footnoteRef;
  md.renderer.rules.smd_footnote_backref = footnoteBackref(ctx.messages);
  md.renderer.rules.smd_footnotes_open = footnotesOpen(ctx.messages);
  md.renderer.rules.smd_footnotes_close = footnotesClose;
  md.renderer.rules.smd_footnote_open = footnoteOpen;
  md.renderer.rules.smd_footnote_close = footnoteClose;
}

function addInline(md: MarkdownIt, features: SmdFeatures, ctx: SmdContext): void {
  const wrap = (rule: (state: StateInline, silent: boolean) => boolean) => {
    const onItem = ctx.onInlineItem;
    if (!onItem) return rule;
    return (state: StateInline, silent: boolean) => {
      const start = state.pos;
      const accepted = rule(state, silent);
      if (accepted && !silent) onItem(state, start, state.pos);
      return accepted;
    };
  };
  if (features.attributes) md.inline.ruler.before('link', 'smd_span', wrap(styledSpan));
  if (features.directives) addDirectives(md, ctx, wrap);
  if (features.mark) md.inline.ruler.before('emphasis', 'smd_mark', wrap(mark));
  if (features.math) md.inline.ruler.after('escape', 'smd_math_inline', mathInline);
  if (features.variables) addVariables(md);
}

function addVariables(md: MarkdownIt): void {
  md.core.ruler.before('inline', 'smd_variables', collectVariables);
  md.inline.ruler.before('emphasis', 'smd_variable', inlineVariable);
  md.renderer.rules.smd_variable = (tokens, idx) => escapeHtml(tokens[idx].content);
}

function addDirectives(
  md: MarkdownIt,
  ctx: SmdContext,
  wrap: (rule: (state: StateInline, silent: boolean) => boolean) => (state: StateInline, silent: boolean) => boolean,
): void {
  md.inline.ruler.before('emphasis', 'smd_directive', wrap((state, silent) => inlineDirective(state, silent, ctx)));
  md.renderer.rules.smd_ref = (tokens, idx, _opts, env) => {
    const id = (tokens[idx].meta as { id: string }).id;
    return renderRef(id, envFigures(env).get(id), ctx.messages(env), envBlockIds(env).get(id));
  };
}

function addCorePasses(md: MarkdownIt, features: SmdFeatures): void {
  // Each goes right after 'inline', so the last added runs first: heading attributes, heading ids, tasks, then
  // variables become text.
  if (features.variables) md.core.ruler.after('inline', 'smd_variable_text', variablesAsText);
  if (features.tasks) md.core.ruler.after('inline', 'smd_tasks', taskLists);
  if (features.headingIds) md.core.ruler.after('inline', 'smd_headings', headingIds);
  if (features.attributes) md.core.ruler.after('inline', 'smd_heading_attrs', headingAttrs);
  if (features.sourceLines) md.core.ruler.push('smd_lines', sourceLines);
}

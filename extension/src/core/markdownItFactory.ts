import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/common';
import { EN, type Messages } from './i18n';
import { addTableRules, applySmd, smdFeatures, type ReadFile, type SmdContext } from './markdownItSetup';
import type { FigureEnv, VariableEnv } from './markdownItRules';
import { specEnv, type SpecEnv, type SpecVersion } from './specVersion';

/**
 * Leaf markdown-it factory and shared render types, kept free of `riskHtml` and `review`
 * so `parse.ts` can construct a parser without creating a runtime cycle through `render.ts`.
 */

export interface RenderOptions {
  /** Allow raw HTML in the source (scripts are still blocked by the host CSP). */
  allowHtml?: boolean;
  /** How :::agent blocks are presented to human readers. */
  agentBlocks?: 'collapsed' | 'expanded' | 'hidden';
  /**
   * `:::comment` and `:::suggestion` blocks: `shown` (the default, as the preview shows them) or `hidden`, left out with
   * their content, as exports leave them out.
   */
  reviewBlocks?: 'shown' | 'hidden';
  /**
   * Read a file relative to the document, for ```lang file="…"` embeds and `:::include` blocks (nested includes ask
   * for paths relative to this document too). Return undefined when not allowed/missing. Without it nothing is included.
   * The markdown-it plugin's `readFile` is the same function: the second argument is the render's env (see ReadFile).
   */
  readFile?: ReadFile;
  /** "Today" as YYYY-MM-DD, for :due[] states. Defaults to the current date. */
  today?: string;
  /**
   * The language of the labels the renderer adds ("Note", "Figure 2", "overdue"…) for a document without a `lang:`
   * of its own: a BCP 47 tag such as `de` or `pt-BR`. Unsupported languages, and the default, are English.
   */
  lang?: string;
  /**
   * The spec version for a document whose front matter has no `smd` key, for hosts that can't see the front
   * matter. The document's own `smd` wins over it. Default 1.
   */
  spec?: SpecVersion;
  /** The document's path, so that `supersedes=this.smd#D1` counts like `supersedes=D1` (semantic tags R19, R53). */
  file?: string;
}

export interface Heading {
  level: number;
  text: string;
  slug: string;
  /** Zero-based line in the full .smd file. */
  line: number;
  /** `agent=skip` from a heading attribute list: the section is omitted from agent views. */
  agent?: string;
}

export type ResolvedOptions = Required<Omit<RenderOptions, 'readFile' | 'lang' | 'spec' | 'file'>> & Pick<RenderOptions, 'readFile' | 'file'>;

export interface Env extends FigureEnv, VariableEnv, SpecEnv {
  lineOffset: number;
  headings: Heading[];
  slugs: Map<string, number>;
  options: ResolvedOptions;
  /** Per heading, the slug before de-duplication, or null for an explicit {#id} (see parse.ts). */
  bases?: Array<string | null>;
  references?: Record<string, unknown>;
  /** The whole document, for blocks that summarize it (`:::risk-matrix`). */
  source?: string;
  /** The labels in the document's language (English when absent). */
  messages?: Messages;
}

const ALL_SYNTAX = smdFeatures({ codeFrames: true, headingIds: true, sourceLines: true });

const MAX_HLJS_CACHE = 256;
const hljsCache = new Map<string, string>();

export function highlightCode(code: string, lang: string): string {
  if (!lang || !hljs.getLanguage(lang)) return '';
  const key = `${lang}\0${code}`;
  const cached = hljsCache.get(key);
  if (cached !== undefined) {
    hljsCache.delete(key);
    hljsCache.set(key, cached);
    return cached;
  }
  let out = '';
  try {
    out = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch { /* fall through to default escaping */ }
  if (hljsCache.size >= MAX_HLJS_CACHE) {
    const oldest = hljsCache.keys().next().value;
    if (oldest !== undefined) hljsCache.delete(oldest);
  }
  hljsCache.set(key, out);
  return out;
}

export function baseSmdContext(overrides: Partial<SmdContext> = {}): SmdContext {
  return {
    options: (env) => (env as Env | undefined)?.options ?? {},
    // Only the document's figures, variables, labels and rules (spec version, typography) go along, so `:ref[id]` and
    // `{{name}}` in a title resolve, the title reads with the document's rules, and nothing else changes.
    title: (text, env) => {
      const { smdFigures, smdVariables, messages } = (env as Env | undefined) ?? {};
      return titleMarkdown().renderInline(text, { smdFigures, smdVariables, messages, ...specEnv(env) });
    },
    ownLines: true,
    variables: true,
    messages: (env) => (env as Env | undefined)?.messages ?? EN,
    ...overrides,
  };
}

export function createMarkdownItWithContext(options: RenderOptions = {}, context: SmdContext = baseSmdContext()): MarkdownIt {
  const md = new MarkdownIt({
    html: options.allowHtml ?? true,
    linkify: true,
    typographer: true,
    highlight: highlightCode,
  });
  applySmd(md, ALL_SYNTAX, context);
  // Tables scroll on narrow previews, and their header cells head their columns.
  addTableRules(md);
  return md;
}

let titleMd: MarkdownIt | undefined;
export function titleMarkdown(): MarkdownIt {
  return (titleMd ??= createMarkdownItWithContext({ allowHtml: false }));
}

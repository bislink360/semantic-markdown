import type { Token } from 'markdown-it';
import { resolveColor } from './attrs';
import { alertOf } from './alerts';
import { computeDocHealth, dependencyGraphEdges, effectiveSource } from './computedHtml';
import { isKnownContainer } from './containers';
import { langFromPath, parseFenceInfo, sliceLines } from './fence';
import { flowToMermaid } from './flowMermaid';
import { parseFlowBlock } from './flowParser';
import { FigureCounter } from './figures';
import { idHref, splitIdRef } from './idTarget';
import { label, term, type MessageKey, type Messages } from './i18n';
import { includeHref, includeLabel, includeProblemText, includeRequest } from './include';
import { figureLabel, parentRequirementOf, PRIORITY_COLORS, progressLabel, questionStateOf, supersedersOf } from './markdownItHtml';
import type { ComputedSourceOptions } from './markdownItSetup';
import { progressState } from './progress';
import {
  envBlockIds, envFigures, type ContainerMeta, type DirectiveMeta, type FootnoteMeta, type SpanMeta, type TaskBoxMeta,
} from './markdownItRules';
import { quoteCite } from './quote';
import { parseSmdTokens, type ParsedTokens } from './render';
import { riskMatrix, riskRegister } from './risks';
import { CALLOUT_TYPES, idList } from './spec';
import { specEnv } from './specVersion';
import { traceRequirements } from './trace';

/**
 * The document tree the exporters (confluence.ts, notion.ts) write. It is built from the very tokens renderSmd
 * renders, so every .smd rule (includes, figures, footnotes, glossaries, variables, tasks) has already run; this
 * only reads them. Human view rules apply as in rendering: `:::agent` follows `agentBlocks`, `:::human` and
 * `{agent=skip}` sections stay. Raw HTML never passes through: its tags are dropped and its text kept.
 */

export interface ExportOptions {
  /** Read a file relative to the document, for `:::include` blocks and ```lang file="…"` embeds. Without it nothing is included. */
  readFile?: (relativePath: string) => string | undefined;
  /** How `:::agent` blocks are exported: `collapsed` (the default) as an expand/toggle, `expanded` as a panel, `hidden` left out. */
  agentBlocks?: 'collapsed' | 'expanded' | 'hidden';
  /** The language of the labels added ("Note", "Figure 2") for a document without a `lang:` of its own. */
  lang?: string;
  /** Start with the front matter's status, version, dates, summary, owners and tags (default true). The title is the page's own. */
  header?: boolean;
  /** Keep `:::comment` and `:::suggestion` blocks, which exports leave out by default. */
  comments?: boolean;
  /** The document's path, so that `supersedes=this.smd#D1` counts like `supersedes=D1` (semantic tags R19, R53). */
  file?: string;
  /** "Today" as YYYY-MM-DD for overdue checks in computed blocks (default: `'1970-01-01'` for deterministic exports). */
  today?: string;
}

/** exportTree's options: the public ones, and those only smd's own writers use. */
export interface TreeOptions extends ExportOptions {
  /** Leave out `{.no-print}` containers and headings, as printing does (the Word export). Default false. */
  print?: boolean;
}

/** Text styles. Colours are as written in the document: a named colour (`red`) or a CSS colour (`#0ea5e9`). */
export interface Marks {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  underline?: boolean;
  code?: boolean;
  color?: string;
  /** A background colour (`==mark==` is `yellow`). */
  highlight?: string;
  /** A link: `#id` for a place in the document, else the URL as markdown-it normalized it. */
  href?: string;
}

export type Inline =
  | { kind: 'text'; text: string; marks: Marks }
  | { kind: 'break' }
  | { kind: 'math'; tex: string; marks: Marks }
  /** `:badge`, `:status`, `:priority` and statuses of decisions: a coloured label. */
  | { kind: 'status'; text: string; color: string }
  /** A YYYY-MM-DD date (`:due`, decision dates, changelog dates). */
  | { kind: 'date'; date: string }
  | { kind: 'footnote'; n: number }
  | { kind: 'image'; src: string; alt: string };

/** What a panel stands for, so a writer can give it an icon. */
export type PanelType = 'card' | 'agent' | 'human' | 'decision' | 'risk' | 'api' | 'requirement' | 'constraint' | 'acceptance' | 'assumption' | 'evidence'
  | 'non-goals' | 'example' | 'limitation' | 'deprecated';

export interface ListItem {
  /** Set for task list items. */
  task?: { checked: boolean };
  blocks: Block[];
}

export type Block =
  | { kind: 'heading'; level: number; content: Inline[]; id?: string }
  | { kind: 'paragraph'; content: Inline[] }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  /** Fenced code; Mermaid diagrams are code with lang `mermaid`. */
  | { kind: 'code'; code: string; lang: string; title?: string }
  | { kind: 'math'; tex: string }
  | { kind: 'quote'; blocks: Block[] }
  /** A callout: `type` is one of CALLOUT_TYPES; `title` is plain text. */
  | { kind: 'callout'; type: string; title: string; blocks: Block[] }
  | { kind: 'panel'; type: PanelType; title: string; blocks: Block[] }
  /** Content shown on demand: `:::details`, tabs, collapsed agent blocks and collapsible callouts. */
  | { kind: 'expand'; title: string; blocks: Block[] }
  | { kind: 'rule' }
  | { kind: 'table'; header: boolean; rows: Inline[][][] }
  /** A place links can point at (`#id`), such as a figure's id. */
  | { kind: 'anchor'; id: string }
  | { kind: 'footnotes'; items: Array<{ n: number; blocks: Block[] }> };

/** Compile-time exhaustive visitor map over every `Block['kind']` (`CE4`). */
export type BlockVisitor<T> = {
  [K in Block['kind']]: (block: Extract<Block, { kind: K }>) => T;
};

/** Dispatch a `Block` through an exhaustive `BlockVisitor<T>`. */
export function visitBlock<T>(block: Block, visitor: BlockVisitor<T>): T {
  return visitor[block.kind](block as never);
}

export interface ExportDocument {
  blocks: Block[];
  /** The front matter title, for the page's own title. */
  title?: string;
  lang: string;
  messages: Messages;
}

/** The export tree of a .smd document. */
export function exportTree(text: string, options: TreeOptions = {}): ExportDocument {
  const parsed = parseSmdTokens(text, {
    readFile: options.readFile, agentBlocks: options.agentBlocks, lang: options.lang, today: options.today ?? '1970-01-01', reviewBlocks: options.comments ? 'shown' : 'hidden',
  });
  const builder = new TreeBuilder(parsed, options);
  const header = options.header === false ? [] : builder.header();
  const blocks = [...builder.unreadFrontMatter(), ...header, ...builder.blocks(0, parsed.tokens.length)];
  const title = typeof parsed.data.title === 'string' ? parsed.data.title : undefined;
  return { blocks, title, lang: parsed.lang, messages: parsed.messages };
}

/** The blocks directly inside a block. */
export function childBlocks(block: Block): Block[] {
  switch (block.kind) {
    case 'quote': case 'callout': case 'panel': case 'expand':
      return block.blocks;
    case 'list':
      return block.items.flatMap((i) => i.blocks);
    case 'footnotes':
      return block.items.flatMap((i) => i.blocks);
    default:
      return [];
  }
}

/** The runs of inline content of a block itself (not of the blocks inside it). */
export function blockInlines(block: Block): Inline[][] {
  if (block.kind === 'heading' || block.kind === 'paragraph') return [block.content];
  return block.kind === 'table' ? block.rows.flat() : [];
}

/** The text of inline content, without styles. */
export function inlineText(inlines: Inline[]): string {
  return inlines.map((i) => INLINE_TEXT[i.kind](i as never)).join('');
}

const INLINE_TEXT: { [K in Inline['kind']]: (i: Extract<Inline, { kind: K }>) => string } = {
  text: (i) => i.text,
  break: () => '\n',
  math: (i) => i.tex,
  status: (i) => i.text,
  date: (i) => i.date,
  footnote: (i) => `[${i.n}]`,
  image: (i) => i.alt,
};

/** A named colour (`red`), else a CSS colour the renderer accepts (`#0ea5e9`, `rgb(…)`), else undefined. */
export function exportColor(value: string | undefined): { named?: string; css?: string } | undefined {
  if (value === undefined) return undefined;
  const css = resolveColor(value);
  if (!css) return undefined;
  return css.startsWith('var(') ? { named: value.trim() } : { css };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOC_STATUS_COLORS = new Map([['draft', 'amber'], ['review', 'blue'], ['approved', 'green'], ['deprecated', 'red']]);
const DECISION_COLORS = new Map([['proposed', 'blue'], ['accepted', 'green'], ['rejected', 'red']]);
const MATH_FENCES = new Set(['math', 'latex', 'katex']);
const text = (value: string, marks: Marks = {}): Inline => ({ kind: 'text', text: value, marks });
const paragraph = (content: Inline[]): Block => ({ kind: 'paragraph', content });
const dateOrText = (value: string, marks: Marks = {}): Inline => (ISO_DATE.test(value) ? { kind: 'date', date: value } : text(value, marks));
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Facts joined with ` · `. */
function joinFacts(facts: Inline[][]): Inline[] {
  return facts.filter((f) => f.length).flatMap((f, n) => (n ? [text(' · '), ...f] : f));
}

/** The index of the token that closes the one opened at `open` (same type, `_open` → `_close`, nested ones skipped). */
function closeOf(tokens: Token[], open: number): number {
  const type = tokens[open].type;
  const closeType = type.replace(/_open$/, '_close');
  let depth = 0;
  for (let j = open + 1; j < tokens.length; j++) {
    const t = tokens[j].type;
    if (t === type) depth++;
    else if (t === closeType && depth-- === 0) return j;
  }
  return tokens.length;
}

interface Step { blocks: Block[]; next: number }

/** A container or heading with the `no-print` class (`{.no-print}`). */
function isNoPrint(t: Token): boolean {
  if (t.type === 'container_smd_open') return (t.meta as ContainerMeta | null)?.attrs.classes.includes('no-print') ?? false;
  return t.type === 'heading_open' && (t.attrGet('class') ?? '').split(' ').includes('smd-u-no-print');
}

/** A container being exported: its meta, its plain title and its body. */
interface ContainerCall {
  b: TreeBuilder;
  messages: Messages;
  meta: ContainerMeta;
  title: string;
  body: () => Block[];
  open: number;
}

class TreeBuilder {
  readonly tokens: Token[];
  readonly m: Messages;
  private readonly inlines: InlineReader;

  constructor(readonly parsed: ParsedTokens, readonly options: TreeOptions) {
    this.tokens = parsed.tokens;
    this.m = parsed.messages;
    this.inlines = new InlineReader(this);
  }

  /** The blocks of the tokens from `from` up to (not including) `to`. */
  blocks(from: number, to: number): Block[] {
    const out: Block[] = [];
    let i = from;
    while (i < to) {
      const step = this.block(i);
      out.push(...step.blocks);
      i = step.next;
    }
    return out;
  }

  /** Inline content of an `inline` token. */
  inline(token: Token | undefined): Inline[] {
    return this.inlines.read(token?.children ?? []);
  }

  /** Inline Markdown in a title or an attribute, parsed as renderSmd parses container titles. */
  inlineMarkdown(source: string): Inline[] {
    const { smdVariables, smdFigures } = this.parsed.env;
    const tokens = this.parsed.md.parseInline(source, { smdVariables, smdFigures, ...specEnv(this.parsed.env), messages: this.m });
    return this.inline(tokens[0]);
  }

  plain(source: string): string {
    return inlineText(this.inlineMarkdown(source)).trim();
  }

  private block(i: number): Step {
    const t = this.tokens[i];
    const close = () => closeOf(this.tokens, i);
    if (this.options.print && isNoPrint(t)) return { blocks: [], next: close() + 1 };
    switch (t.type) {
      case 'heading_open': {
        const id = t.attrGet('id') ?? undefined;
        return { blocks: [{ kind: 'heading', level: Number(t.tag.slice(1)), content: this.inline(this.tokens[i + 1]), id }], next: close() + 1 };
      }
      case 'paragraph_open':
        return { blocks: [paragraph(this.inline(this.tokens[i + 1]))], next: close() + 1 };
      case 'bullet_list_open':
      case 'ordered_list_open':
        return this.list(i, close());
      case 'blockquote_open':
        // A GitHub alert is its callout.
        if (alertOf(t)) return this.container(i, close());
        return { blocks: [{ kind: 'quote', blocks: this.blocks(i + 1, close()) }], next: close() + 1 };
      case 'table_open':
        return this.table(i, close());
      case 'container_smd_open':
        return this.container(i, close());
      case 'smd_footnotes_open':
        return this.footnotes(i, close());
      case 'smd_glossary_open':
        return this.glossary(i, close());
      case 'fence':
        return { blocks: this.fence(t), next: i + 1 };
      case 'code_block':
        return { blocks: [{ kind: 'code', code: t.content.replace(/\n$/, ''), lang: '' }], next: i + 1 };
      case 'smd_math_block':
        return { blocks: [{ kind: 'math', tex: t.content.trim() }], next: i + 1 };
      case 'hr':
        return { blocks: [{ kind: 'rule' }], next: i + 1 };
      case 'html_block':
        return { blocks: htmlParagraphs(t.content), next: i + 1 };
      default:
        // Wrappers without meaning of their own (changelog lists, the tokens of other plugins): their content is read on.
        return { blocks: [], next: i + 1 };
    }
  }

  private list(open: number, close: number): Step {
    const items: ListItem[] = [];
    let j = open + 1;
    while (j < close) {
      const end = closeOf(this.tokens, j);
      const item = this.tokens[j];
      if (item.type === 'list_item_open') {
        const cls = item.attrGet('class') ?? '';
        const task = /\bsmd-task\b/.test(cls) ? { checked: /\bsmd-task-done\b/.test(cls) } : undefined;
        const id = item.attrGet('id') ?? undefined;
        const anchor: Block[] = id ? [{ kind: 'anchor', id }] : [];
        items.push({ task, blocks: [...anchor, ...this.blocks(j + 1, end)] });
      }
      j = end + 1;
    }
    return { blocks: [{ kind: 'list', ordered: this.tokens[open].type === 'ordered_list_open', items }], next: close + 1 };
  }

  private table(open: number, close: number): Step {
    const rows: Inline[][][] = [];
    let header = false;
    for (let j = open + 1; j < close; j++) {
      const t = this.tokens[j];
      if (t.type === 'thead_open') header = true;
      else if (t.type === 'tr_open') rows.push([]);
      else if (t.type === 'inline') rows.at(-1)?.push(this.inline(t));
    }
    return { blocks: [{ kind: 'table', header, rows }], next: close + 1 };
  }

  private footnotes(open: number, close: number): Step {
    const items: Array<{ n: number; blocks: Block[] }> = [];
    let j = open + 1;
    while (j < close) {
      const end = closeOf(this.tokens, j);
      if (this.tokens[j].type === 'smd_footnote_open') items.push({ n: (this.tokens[j].meta as FootnoteMeta).n, blocks: this.blocks(j + 1, end) });
      j = end + 1;
    }
    return { blocks: [{ kind: 'footnotes', items }], next: close + 1 };
  }

  /** `:::glossary` lists became `<dl>` tokens; they go back to `- **Term**: definition` items. */
  private glossary(open: number, close: number): Step {
    const items: ListItem[] = [];
    let j = open + 1;
    while (j < close) {
      const end = closeOf(this.tokens, j);
      if (this.tokens[j].type === 'smd_glossary_term_open') items.push(this.glossaryEntry(j, end));
      j = this.tokens[end + 1]?.type === 'smd_glossary_definition_open' ? closeOf(this.tokens, end + 1) + 1 : end + 1;
    }
    return { blocks: [{ kind: 'list', ordered: false, items }], next: close + 1 };
  }

  private glossaryEntry(termOpen: number, termClose: number): ListItem {
    const termText = this.inline(this.tokens[termOpen + 1]);
    const dd = termClose + 1;
    const definition = this.tokens[dd]?.type === 'smd_glossary_definition_open' ? this.blocks(dd + 1, closeOf(this.tokens, dd)) : [];
    const [first, ...rest] = definition;
    if (first?.kind !== 'paragraph') return { blocks: [paragraph(termText), ...definition] };
    return { blocks: [paragraph([...termText, text(': '), ...first.content]), ...rest] };
  }

  private fence(t: Token): Block[] {
    const info = parseFenceInfo(t.info);
    const lang = info.lang.toLowerCase();
    if (MATH_FENCES.has(lang)) return [{ kind: 'math', tex: t.content.trim() }];
    if (lang === 'flow') return this.flowFenceBlocks(t.content, info.title);
    if (!info.file) return [{ kind: 'code', code: t.content.replace(/\n$/, ''), lang: info.lang, title: info.title }];
    const loaded = this.options.readFile?.(info.file);
    const range = info.lines ? `:${info.lines[0]}-${info.lines[1]}` : '';
    const title = info.title ?? info.file + range;
    if (loaded === undefined) {
      const problem = label(this.m, 'code.cannotRead', { file: info.file });
      return [paragraph([text(title, { code: true }), text(` ${problem}`, { italic: true })])];
    }
    return [{ kind: 'code', code: sliceLines(loaded, info.lines).text.replace(/\n$/, ''), lang: info.lang || langFromPath(info.file), title }];
  }

  private flowFenceBlocks(source: string, title?: string): Block[] {
    const fb = parseFlowBlock(source, { title });
    const explicitNodes = fb.nodes.filter((n) => !n.implicit);
    const out: Block[] = [];
    if (explicitNodes.length > 0) {
      const nodeHead: Inline[][] = [[text('Component')], [text('Archetype / Stack')], [text('Boundary / Posture')]];
      const nodeRows: Inline[][][] = explicitNodes.map((n) => {
        const posture = [
          n.lenses[fb.defaultLens] ? `${fb.defaultLens}:${n.lenses[fb.defaultLens]}` : '',
          n.resilience.tier !== undefined ? `Tier-${n.resilience.tier}` : '',
          n.resilience.ha ?? '',
          n.compliance.retention ? `ret:${n.compliance.retention}` : '',
          n.finops.cost ?? '',
        ].filter(Boolean).join(' · ') || '—';
        return [
          [text(n.label, { bold: true }), text(` (${n.id})`, { code: true })],
          [text(n.tech ? `${n.kind} · ${n.tech}` : n.kind)],
          [text(posture)],
        ];
      });
      out.push({ kind: 'table', header: true, rows: [nodeHead, ...nodeRows] });
    }
    out.push({ kind: 'code', code: flowToMermaid(fb, title), lang: 'mermaid', title: title ?? 'Architecture flow' });
    return out;
  }

  private container(open: number, close: number): Step {
    const meta = this.tokens[open].meta as ContainerMeta;
    const call: ContainerCall = { b: this, messages: this.m, meta, title: meta.title ? this.plain(meta.title) : '', body: () => this.blocks(open + 1, close), open };
    const blocks = containerRule(meta.name)(call);
    if (!blocks.length) return { blocks, next: close + 1 };
    const id = meta.attrs.id;
    const anchor: Block[] = id && meta.name !== 'figure' ? [{ kind: 'anchor', id }] : [];
    return { blocks: [...anchor, ...blocks], next: close + 1 };
  }

  /** Front matter that could not be read: its lines as written, in a danger callout, as renderSmd's error block. */
  unreadFrontMatter(): Block[] {
    const lines = this.parsed.unread;
    if (!lines) return [];
    return [{ kind: 'callout', type: 'danger', title: this.m['frontMatter.error'], blocks: [{ kind: 'code', code: lines.join('\n'), lang: 'yaml' }] }];
  }

  /** The front matter facts renderSmd shows in its header, but the title (the page's own). */
  header(): Block[] {
    // `data` decides what is shown, `shown` how it is spelled (as written in spec v2), as in renderHeader.
    const { data, shown } = this.parsed;
    const m = this.m;
    const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
    const facts = joinFacts([
      status ? [{ kind: 'status', text: term(m, 'docStatus', status), color: DOC_STATUS_COLORS.get(status) ?? 'gray' }] : [],
      data.version === undefined ? [] : [text(label(m, 'header.version', { version: String(shown.version) }))],
      data.updated === undefined ? [] : [text(label(m, 'header.updated', { date: String(shown.updated) }))],
    ]);
    const lists = joinFacts([listFact(m['header.owners'], data.owners, shown.owners), listFact(m['header.tags'], data.tags, shown.tags)]);
    const summary = typeof data.summary === 'string' ? this.inlineMarkdown(data.summary) : [];
    return [facts, summary, lists].filter((c) => c.length).map(paragraph);
  }
}

/** A list of the header: the items of `value` that are text or numbers, spelled as in `shown`. */
function listFact(name: string, value: unknown, shown: unknown): Inline[] {
  const spelled: unknown[] = Array.isArray(shown) ? shown : [shown];
  const items = (Array.isArray(value) ? value : [value]).flatMap((v, i) => (typeof v === 'string' || typeof v === 'number' ? [String(spelled[i])] : []));
  return items.length ? [text(`${name}: `, { bold: true }), text(items.join(', '))] : [];
}

const withTitle = (prefix: string, title: string) => (title ? `${prefix}: ${title}` : prefix);
const titled = (c: ContainerCall): Block[] => (c.title ? [paragraph([text(c.title, { bold: true })]), ...c.body()] : c.body());

function callout(c: ContainerCall): Block[] {
  const type = c.meta.name;
  const typeLabel = c.messages[`callout.${type}` as MessageKey];
  // A question with lifecycle attributes starts with its state and facts; any other callout is as before.
  const body = () => [...(type === 'question' ? questionFacts(c) : []), ...c.body()];
  if (c.meta.attrs.values.collapsible === undefined) return [{ kind: 'callout', type, title: c.title || typeLabel, blocks: body() }];
  // Collapsible: the title on the expand, the type on the callout inside it.
  return [{ kind: 'expand', title: c.title || typeLabel, blocks: [{ kind: 'callout', type, title: typeLabel, blocks: body() }] }];
}

/** A question's state, owner, due date, conflict and reason, when it uses the lifecycle. */
function questionFacts(c: ContainerCall): Block[] {
  const tokens = c.b.tokens;
  if (tokens[c.open]?.type !== 'container_smd_open') return [];
  const status = questionStateOf(tokens, c.open);
  if (!status) return [];
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const between = idList(values.between ?? '');
  return [paragraph(joinFacts([
    [{ kind: 'status', text: term(m, 'questionStatus', status), color: status === 'open' ? 'amber' : 'gray' }],
    values.owner ? [text(values.owner)] : [],
    values.due ? [text(`${label(m, 'due.title', { date: '' }).trim()} `), dateOrText(values.due)] : [],
    between.length ? [text(label(m, 'question.between', { a: between[0], b: between.slice(1).join(', ') || '?' }))] : [],
    values.reason ? [text(label(m, 'question.reason', { reason: values.reason }))] : [],
  ]))];
}

const SEMANTIC_COLORS = new Map([
  ['proposed', 'amber'], ['accepted', 'green'], ['implemented', 'green'], ['verified', 'teal'], ['deprecated', 'gray'],
  ['unvalidated', 'amber'], ['validated', 'green'], ['invalid', 'red'], ['must', 'red'], ['should', 'orange'],
  ['pass', 'green'], ['fail', 'red'], ['inconclusive', 'gray'], ['open', 'amber'], ['mitigated', 'teal'], ['resolved', 'green'],
  ['chosen', 'green'], ['considered', 'blue'], ['deferred', 'gray'], ['rejected', 'red'],
  ['planned', 'blue'], ['in-progress', 'teal'], ['completed', 'green'], ['at-risk', 'amber'], ['delayed', 'red'],
  ['ready', 'green'], ['blocked', 'red'], ['waived', 'gray'], ['active', 'red'],
  ['sev1', 'red'], ['sev2', 'orange'], ['sev3', 'amber'], ['sev4', 'blue'],
]);

/** A coloured status label with its value as text. */
const statusOf = (word: string, value: string): Inline => ({ kind: 'status', text: word, color: SEMANTIC_COLORS.get(value.toLowerCase()) ?? 'gray' });
const idText = (value: string | readonly string[]) => (typeof value === 'string' ? idList(value) : value).join(', ');

/** A semantic tag as a panel: "Requirement R1: Title", then its facts, then the body. */
function tagPanel(c: ContainerCall, type: PanelType, kind: string, facts: Inline[][]): Block[] {
  const id = c.meta.attrs.id;
  const head = id ? `${kind} ${id}` : kind;
  const shown = joinFacts(facts);
  return [{ kind: 'panel', type, title: withTitle(head, c.title), blocks: [...(shown.length ? [paragraph(shown)] : []), ...c.body()] }];
}

const factIf = (value: string | undefined, make: (v: string) => Inline[]): Inline[] => (value ? make(value) : []);
const dependsFacts = (c: ContainerCall): Inline[] => factIf(c.meta.attrs.values['depends-on'], (v) => [text(label(c.messages, 'tag.dependsOn', { ids: idText(v) }))]);

function requirement(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'proposed').toLowerCase();
  return tagPanel(c, 'requirement', m['requirement.label'], [
    factIf(values.priority, (p) => [{ kind: 'status', text: term(m, 'priority', p), color: PRIORITY_COLORS.get(p.toLowerCase()) ?? 'gray' }]),
    [statusOf(term(m, 'requirementStatus', status), status)],
    factIf(values.owner, (o) => [text(o)]),
    dependsFacts(c),
  ]);
}

function constraint(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const level = (values.level ?? 'must').toLowerCase();
  let scope: Inline[] = [];
  if (values['applies-to']) scope = [text(label(m, 'tag.appliesTo', { ids: idText(values['applies-to']) }))];
  else if (values.scope?.toLowerCase() === 'document') scope = [text(m['tag.wholeDocument'])];
  return tagPanel(c, 'constraint', m['constraint.label'], [[statusOf(term(m, 'constraintLevel', level), level)], scope, factIf(values.owner, (o) => [text(o)]), dependsFacts(c)]);
}

function acceptance(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const parent = parentRequirementOf(c.b.tokens, c.open);
  const ids = [...new Set([...(parent ? [parent] : []), ...idList(values.verifies ?? '')])];
  const href = quoteCite(values.test);
  return tagPanel(c, 'acceptance', m['acceptance.label'], [
    ids.length ? [text(label(m, 'tag.verifies', { ids: idText(ids) }))] : [],
    factIf(values.test, (t) => [text(`${label(m, 'tag.test', { file: '' }).trim()} `), text(t, { code: true, ...(href ? { href } : {}) })]),
  ]);
}

function assumption(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'unvalidated').toLowerCase();
  return tagPanel(c, 'assumption', m['assumption.label'], [
    [statusOf(term(m, 'assumptionStatus', status), status)],
    factIf(values.owner, (o) => [text(o)]),
    factIf(values['review-by'], (d) => [text(label(m, 'tag.reviewBy', { date: d }))]),
    dependsFacts(c),
  ]);
}

function evidence(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const source = quoteCite(values.source);
  return tagPanel(c, 'evidence', m['evidence.label'], [
    factIf(values.result, (r) => [statusOf(term(m, 'evidenceResult', r.toLowerCase()), r)]),
    factIf(values.supports, (v) => [text(label(m, 'tag.supports', { ids: idText(v) }))]),
    factIf(values.contradicts, (v) => [text(label(m, 'tag.contradicts', { ids: idText(v) }))]),
    factIf(values.method, (v) => [text(v)]),
    factIf(values.commit, (v) => [text(v, { code: true })]),
    factIf(values.date, (v) => [dateOrText(v)]),
    factIf(values.by, (v) => [text(v)]),
    // A source the URL check refuses is left out (R42, evidence/source).
    factIf(source && values.source, (v) => [text(v, { href: source })]),
  ]);
}

// Phase 3 (RFC D10, D11)

function nonGoals(c: ContainerCall): Block[] {
  return tagPanel(c, 'non-goals', c.messages['nonGoals.label'], []);
}

function example(c: ContainerCall): Block[] {
  const kind = (c.meta.attrs.values.kind ?? '').toLowerCase();
  const known = kind === 'do' || kind === 'dont';
  return tagPanel(c, 'example', c.messages['example.label'], [known ? [statusOf(term(c.messages, 'exampleKind', kind), kind === 'do' ? 'pass' : 'fail')] : []]);
}

function limitation(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'open').toLowerCase();
  return tagPanel(c, 'limitation', m['limitation.label'], [
    [statusOf(term(m, 'limitationStatus', status), status)],
    factIf(values.affects, (v) => [text(label(m, 'tag.affects', { ids: idText(v) }))]),
    factIf(values.owner, (o) => [text(o)]),
  ]);
}

function deprecated(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  return tagPanel(c, 'deprecated', m['deprecated.label'], [
    factIf(values.since, (v) => [text(label(m, 'tag.since', { version: v }))]),
    factIf(values.use, (v) => [text(label(m, 'tag.use', { replacement: v }))]),
  ]);
}

/** A decision's links: what it supersedes, what supersedes it, what it depends on. */
function decisionLinks(c: ContainerCall): Inline[][] {
  const { values, id } = c.meta.attrs;
  const { m } = c.b;
  const by = supersedersOf(c.b.tokens, id, c.b.options.file);
  return [
    factIf(values.supersedes, (v) => [text(label(m, 'tag.supersedes', { ids: idText(v) }))]),
    by ? [text(label(m, 'tag.supersededBy', { ids: idText(by) }))] : [],
    dependsFacts(c),
  ];
}

function agent(c: ContainerCall): Block[] {
  const mode = c.b.options.agentBlocks ?? 'collapsed';
  if (mode === 'hidden') return [];
  const title = withTitle(c.messages['agent.label'], c.title);
  return [mode === 'expanded' ? { kind: 'panel', type: 'agent', title, blocks: c.body() } : { kind: 'expand', title, blocks: c.body() }];
}

function decision(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const status = (values.status ?? 'proposed').toLowerCase();
  const facts = joinFacts([
    [{ kind: 'status', text: term(c.messages, 'decisionStatus', status), color: DECISION_COLORS.get(status) ?? 'gray' }],
    values.date ? [dateOrText(values.date)] : [],
    values.owner ? [text(values.owner)] : [],
    ...decisionLinks(c),
  ]);
  return [{ kind: 'panel', type: 'decision', title: withTitle(c.messages['decision.label'], c.title), blocks: [paragraph(facts), ...c.body()] }];
}

/** A review block, kept with `comments`: a card with its kind, author, date and target. */
function review(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const name = c.meta.name === 'suggestion' ? m['review.suggestion'] : (values.kind ?? '').toLowerCase() === 'answer' ? m['review.answer'] : m['review.comment'];
  const facts = joinFacts([
    values.for ? [text(label(m, 'review.for', { id: values.for }))] : [],
    values.author ? [text(values.author)] : [],
    values.date ? [dateOrText(values.date)] : [],
  ]);
  return [{ kind: 'panel', type: 'card', title: withTitle(name, c.title), blocks: [...(facts.length ? [paragraph(facts)] : []), ...c.body()] }];
}

function risk(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const level = (name: string, group: 'impact' | 'likelihood', value: string | undefined) =>
    (value ? [text(`${name} `), text(term(m, group, value.toLowerCase()), { bold: true })] : []);
  const facts = joinFacts([
    level(m['label.impact'], 'impact', values.impact ?? 'medium'),
    level(m['label.likelihood'], 'likelihood', values.likelihood),
    values.owner ? [text(`${m['label.owner']} ${values.owner}`)] : [],
    values.status ? [{ kind: 'status', text: term(m, 'riskStatus', values.status), color: 'gray' }] : [],
    dependsFacts(c),
  ]);
  return [{ kind: 'panel', type: 'risk', title: withTitle(m['risk.title'], c.title), blocks: [paragraph(facts), ...c.body()] }];
}

function api(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const head = `${(values.method ?? 'GET').toUpperCase()} ${values.path ?? '/'}`;
  const auth = values.auth ? [paragraph([text('🔒 '), text(values.auth, { code: true })])] : [];
  return [{ kind: 'panel', type: 'api', title: c.title ? `${head} — ${c.title}` : head, blocks: [...auth, ...c.body()] }];
}

function computedSourceOf(c: ContainerCall): { source: string; today: string; opts: ComputedSourceOptions } {
  const today = c.b.options.today ?? '1970-01-01';
  const opts: ComputedSourceOptions = {
    today,
    readFile: c.b.options.readFile,
    reviewBlocks: c.b.options.comments ? 'shown' : 'hidden',
  };
  return { source: effectiveSource(c.b.parsed.env.source ?? c.meta.source ?? '', opts), today, opts };
}

/** `:::risk-matrix`: a table of the document's risks (closed ones left out) by impact and likelihood, as rendered. */
function riskMatrixBlocks(c: ContainerCall): Block[] {
  const { m } = c.b;
  const risks = riskRegister([{ path: '', text: computedSourceOf(c).source }]).risks;
  const matrix = riskMatrix(risks);
  const head = [[text(m['riskMatrix.corner'])], ...matrix.likelihood.map((l) => [text(capitalize(term(m, 'likelihood', l)))])];
  const rows = matrix.impact.map((impact) => [
    [text(capitalize(term(m, 'impact', impact)), { bold: true })],
    ...matrix.likelihood.map((likelihood) => risks
      .filter((r) => r.impact === impact && r.likelihood === likelihood)
      .flatMap((r, n): Inline[] => (n ? [{ kind: 'break' }, text(r.title)] : [text(r.title)]))),
  ]);
  return titled({ ...c, body: () => [{ kind: 'table', header: true, rows: [head, ...rows] }, ...c.body()] });
}

function traceMatrixBlocks(c: ContainerCall): Block[] {
  const { m } = c.b;
  const { source, today } = computedSourceOf(c);
  const { requirements, summary } = traceRequirements([{ path: 'document.smd', text: source }], { today });
  const title = c.title || m['traceMatrix.label'];
  if (!requirements.length) {
    return [{ kind: 'panel', type: 'card', title, blocks: [paragraph([text(m['traceMatrix.empty'], { italic: true })]), ...c.body()] }];
  }
  const counts = paragraph(joinFacts([
    [text(`${m['traceMatrix.covered']}: `, { bold: true }), text(`${summary.covered}/${summary.requirements}`)],
    [text(`${m['traceMatrix.verified']}: `, { bold: true }), text(`${summary.withPassingEvidence}/${summary.requirements}`)],
    [text(`${m['traceMatrix.humanAccepted']}: `, { bold: true }), text(`${summary.accepted}/${summary.requirements}`)],
  ]));
  const head = [
    m['traceMatrix.colId'], m['traceMatrix.colRequirement'], m['traceMatrix.colStatus'],
    m['traceMatrix.colAcceptance'], m['traceMatrix.colEvidence'], m['traceMatrix.colSignoff'],
  ].map((col) => [text(col)]);
  const rows = requirements.map((r): Inline[][] => {
    const idCell: Inline[] = r.id ? [text(r.id, { href: `#${r.id}` })] : [text(`L${r.line + 1}`)];
    const covCell: Inline[] = r.coverage.length
      ? r.coverage.flatMap((cov, i): Inline[] => [
        ...(i ? [text(', ')] : []),
        cov.id ? text(cov.id, { href: `#${cov.id}` }) : text(cov.title || 'AC'),
      ])
      : [text(['accepted', 'implemented', 'verified'].includes(r.status.toLowerCase()) ? m['traceMatrix.uncovered'] : m['traceMatrix.none'], { italic: true })];
    const evFacts: Inline[][] = [
      r.evidence.passing > 0 ? [statusOf(`${r.evidence.passing} ${term(m, 'evidenceResult', 'pass')}`, 'pass')] : [],
      r.evidence.failing > 0 ? [statusOf(`${r.evidence.failing} ${term(m, 'evidenceResult', 'fail')}`, 'fail')] : [],
      r.evidence.outdated > 0 ? [text(`${r.evidence.outdated} ${m['traceMatrix.outdated']}`)] : [],
      r.unsupportedVerified ? [text(m['traceMatrix.unsupported'], { italic: true })] : [],
    ].filter((f) => f.length > 0);
    const evCell: Inline[] = evFacts.length ? joinFacts(evFacts) : [text(m['traceMatrix.none'], { italic: true })];
    const signCell: Inline[] = r.acceptance.accepted ? [statusOf(m['traceMatrix.accepted'], 'pass')] : [text('—')];
    return [
      idCell,
      [text(r.title)],
      [statusOf(term(m, 'requirementStatus', r.status), r.status)],
      covCell,
      evCell,
      signCell,
    ];
  });
  return [{ kind: 'panel', type: 'card', title, blocks: [counts, { kind: 'table', header: true, rows: [head, ...rows] }, ...c.body()] }];
}

function dependencyGraphBlocks(c: ContainerCall): Block[] {
  const { m } = c.b;
  const { today, opts } = computedSourceOf(c);
  const raw = c.b.parsed.env.source ?? c.meta.source ?? '';
  const { edges, cycleCount } = dependencyGraphEdges(raw, c.meta.attrs.values.root, today, opts);
  const title = c.title || m['depGraph.label'];
  if (!edges.length) {
    return [{ kind: 'panel', type: 'card', title, blocks: [paragraph([text(m['depGraph.empty'], { italic: true })]), ...c.body()] }];
  }
  const items: ListItem[] = edges.map((e) => ({
    blocks: [paragraph([
      text(e.from, { href: `#${e.from}` }),
      text(' — '),
      text(e.type, { code: true }),
      text(' → '),
      text(e.to, { href: `#${e.to}` }),
    ])],
  }));
  const cycles = cycleCount > 0 ? [paragraph([text(label(m, 'depGraph.cycles', { count: cycleCount }), { italic: true })])] : [];
  return [{ kind: 'panel', type: 'card', title, blocks: [{ kind: 'list', ordered: false, items }, ...cycles, ...c.body()] }];
}

function docHealthBlocks(c: ContainerCall): Block[] {
  const { m } = c.b;
  const { today, opts } = computedSourceOf(c);
  const raw = c.b.parsed.env.source ?? c.meta.source ?? '';
  const h = computeDocHealth(raw, today, opts);
  const title = c.title || m['docHealth.label'];
  const row = (name: string, count: number, sub?: string): Inline[][] => [
    [text(name)],
    [text(String(count), { bold: true }), ...(sub ? [text(` (${sub})`)] : [])],
  ];
  const rows: Inline[][][] = [
    [[text(m['docHealth.label'])], [text(m['column.status'])]],
    row(m['docHealth.tasks'], h.openTasks, h.overdueTasks > 0 ? label(m, 'docHealth.overdue', { count: h.overdueTasks }) : undefined),
    row(m['docHealth.questions'], h.openQuestions),
    row(m['docHealth.assumptions'], h.unvalidatedAssumptions),
    row(m['docHealth.risks'], h.openRisks, h.highRisks > 0 ? label(m, 'docHealth.high', { count: h.highRisks }) : undefined),
    row(m['docHealth.reviews'], h.openReviews, h.staleReviews > 0 ? label(m, 'docHealth.stale', { count: h.staleReviews }) : undefined),
    ...(h.blockedGates > 0 ? [row(m['docHealth.blockedGates'], h.blockedGates)] : []),
  ];
  return [{ kind: 'panel', type: 'card', title, blocks: [{ kind: 'table', header: true, rows }, ...c.body()] }];
}

function alternativesBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  return tagPanel(c, 'card', m['alternatives.label'], [
    factIf(values.decides, (v) => [text(label(m, 'alternatives.decides', { ids: idText(v) }))]),
  ]);
}

function optionBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'considered').toLowerCase();
  return tagPanel(c, 'decision', m['option.label'], [
    [statusOf(term(m, 'optionStatus', status), status)],
    factIf(values.effort, (e) => [text(label(m, 'option.effort', { effort: term(m, 'effort', e.toLowerCase()) }))]),
    factIf(values.owner, (o) => [text(o)]),
  ]);
}

function schemaBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const format = (values.format ?? 'json').toUpperCase();
  return tagPanel(c, 'api', m['schema.label'], [
    [text(format, { code: true })],
    factIf(values.version, (v) => [text(`v${v}`)]),
  ]);
}

function milestoneBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'planned').toLowerCase();
  return tagPanel(c, 'card', m['milestone.label'], [
    [statusOf(term(m, 'milestoneStatus', status), status)],
    factIf(values.target, (d) => [text(label(m, 'milestone.target', { date: d }))]),
    factIf(values.owner, (o) => [text(o)]),
    dependsFacts(c),
  ]);
}

function gateBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const status = (values.status ?? 'open').toLowerCase();
  return tagPanel(c, 'card', m['gate.label'], [
    factIf(values.kind, (k) => [text(k, { code: true })]),
    [statusOf(term(m, 'gateStatus', status), status)],
    factIf(values.owner, (o) => [text(o)]),
    dependsFacts(c),
  ]);
}

function incidentBlocks(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const sev = values.severity?.toLowerCase();
  const status = (values.status ?? 'active').toLowerCase();
  return tagPanel(c, 'risk', m['incident.label'], [
    sev ? [statusOf(sev.toUpperCase(), sev)] : [],
    [statusOf(term(m, 'incidentStatus', status), status)],
    factIf(values.commander, (v) => [text(label(m, 'incident.commander', { name: v }))]),
    factIf(values.detected, (v) => [text(label(m, 'incident.detected', { time: v }))]),
    factIf(values.mitigated, (v) => [text(label(m, 'incident.mitigated', { time: v }))]),
    factIf(values.resolved, (v) => [text(label(m, 'incident.resolved', { time: v }))]),
  ]);
}

/** `:::include`: the included blocks (spliced in by markdownItInclude.ts), or a note and the fallback body. */
function include(c: ContainerCall): Block[] {
  const result = c.meta.include;
  if (result?.ok) return c.body();
  const request = includeRequest(c.meta.attrs.values);
  const { m } = c.b;
  if (!request) return [paragraph([text(m['include.needsFile'], { italic: true })]), ...c.body()];
  const failure = result && !result.ok ? result : undefined;
  const path = failure?.path ?? request.file;
  const href = includeHref(path, request.section);
  const note = [
    text(`${failure ? includeProblemText(failure, m) : m['include.unavailable']}: `, { italic: true }),
    text(includeLabel(path, request.section), { code: true, href }),
  ];
  return [paragraph(note), ...c.body()];
}

/** `:::figure`: an anchor for its id, the content, then the numbered caption. */
function figure(c: ContainerCall): Block[] {
  const { meta } = c;
  const number = figureLabel(meta.figure ?? new FigureCounter().next(meta.attrs.values.kind), c.messages);
  const caption = meta.title ? c.b.inlineMarkdown(meta.title).map((i) => withMarks(i, { italic: true })) : [];
  // "Figure 1: Caption", "Figure 1" without a caption.
  const content = caption.length ? [text(`${number}:`, { bold: true }), text(' '), ...caption] : [text(number, { bold: true })];
  const anchor: Block[] = meta.attrs.id ? [{ kind: 'anchor', id: meta.attrs.id }] : [];
  return [...anchor, ...c.body(), paragraph(content)];
}

/** `:::quote`: the quoted blocks, then `— Author, Source` (the source linking to `cite`). */
function quote(c: ContainerCall): Block[] {
  const { values } = c.meta.attrs;
  const { m } = c.b;
  const href = quoteCite(values.cite);
  const source = values.source ? c.b.inlineMarkdown(values.source).map((i) => withMarks(i, { italic: true, href })) : [];
  const author = values.author ? c.b.inlineMarkdown(values.author) : [];
  const by = [author, source].filter((p) => p.length).flatMap((p, n) => (n ? [text(m['quote.separator']), ...p] : p));
  const [before, after] = m['quote.caption'].split('{by}');
  const caption = by.length ? [paragraph([text(before), ...by, text(after ?? '')].filter((i) => i.kind !== 'text' || i.text))] : [];
  return [{ kind: 'quote', blocks: [...c.body(), ...caption] }];
}

function withMarks(inline: Inline, marks: Marks): Inline {
  return 'marks' in inline ? { ...inline, marks: { ...marks, ...inline.marks, href: inline.marks.href ?? marks.href } } : inline;
}

const CONTAINERS = new Map<string, (c: ContainerCall) => Block[]>([
  ['details', (c) => [{ kind: 'expand', title: c.title || c.messages['details.title'], blocks: c.body() }]],
  ['tab', (c) => [{ kind: 'expand', title: c.title || c.messages['tab.title'], blocks: c.body() }]],
  ['card', (c) => [{ kind: 'panel', type: 'card', title: c.title, blocks: c.body() }]],
  ['human', (c) => [{ kind: 'panel', type: 'human', title: withTitle(c.messages['human.label'], c.title), blocks: c.body() }]],
  ['agent', agent],
  ['decision', decision],
  ['comment', review],
  ['suggestion', review],
  ['risk', risk],
  ['requirement', requirement],
  ['constraint', constraint],
  ['acceptance', acceptance],
  ['assumption', assumption],
  ['evidence', evidence],
  ['non-goals', nonGoals],
  ['example', example],
  ['limitation', limitation],
  ['deprecated', deprecated],
  ['api', api],
  ['risk-matrix', riskMatrixBlocks],
  ['trace-matrix', traceMatrixBlocks],
  ['dependency-graph', dependencyGraphBlocks],
  ['doc-health', docHealthBlocks],
  ['alternatives', alternativesBlocks],
  ['option', optionBlocks],
  ['compare', titled],
  ['before', (c) => [{ kind: 'panel', type: 'card', title: withTitle(c.messages['compare.before'], c.meta.attrs.values.label || c.title), blocks: c.body() }]],
  ['after', (c) => [{ kind: 'panel', type: 'card', title: withTitle(c.messages['compare.after'], c.meta.attrs.values.label || c.title), blocks: c.body() }]],
  ['metrics', titled],
  ['schema', schemaBlocks],
  ['milestone', milestoneBlocks],
  ['gate', gateBlocks],
  ['incident', incidentBlocks],
  ['include', include],
  ['figure', figure],
  ['quote', quote],
  ['glossary', titled],
  ['changelog', titled],
]);

/** Content only, for the layout containers (box, tabs, columns, column, steps, timeline). */
const contentOnly = (c: ContainerCall): Block[] => c.body();

/** How a container exports: callouts and the containers above by their rule, unknown ones with their title (spec §3). */
function containerRule(name: string): (c: ContainerCall) => Block[] {
  if ((CALLOUT_TYPES as readonly string[]).includes(name)) return callout;
  return CONTAINERS.get(name) ?? (isKnownContainer(name) ? contentOnly : titled);
}

/** The marks a token opens; the matching `_close` token ends them. */
const MARK_OPENERS = new Map<string, (t: Token) => Marks>([
  ['strong_open', () => ({ bold: true })],
  ['em_open', () => ({ italic: true })],
  ['s_open', () => ({ strike: true })],
  ['smd_mark_open', () => ({ highlight: 'yellow' })],
  ['smd_dfn_open', () => ({ bold: true })],
  ['link_open', (t) => ({ href: t.attrGet('href') ?? undefined })],
  ['smd_span_open', (t) => spanMarks((t.meta as SpanMeta | null)?.values ?? {})],
]);
const MARK_CLOSERS = new Set([...MARK_OPENERS.keys()].map((k) => k.replace(/_open$/, '_close')));

const SPAN_STYLES = new Map<string, Marks>([['italic', { italic: true }], ['underline', { underline: true }], ['strike', { strike: true }]]);

/** `[text]{color=red weight=bold}`: the styles a page can keep (colours, weight, style, monospace); size, border and alignment are dropped. */
function spanMarks(values: Record<string, string>): Marks {
  const marks: Marks = {};
  for (const word of (values.style ?? '').trim().split(/\s+/)) {
    const styleMark = SPAN_STYLES.get(word);
    if (styleMark) Object.assign(marks, styleMark);
  }
  if (values.weight === 'bold') marks.bold = true;
  if (values.font === 'mono') marks.code = true;
  if (exportColor(values.color)) marks.color = values.color.trim();
  if (exportColor(values.bg)) marks.highlight = values.bg.trim();
  return marks;
}

class InlineReader {
  private out: Inline[] = [];
  private stack: Marks[] = [{}];

  constructor(private readonly b: TreeBuilder) {}

  read(children: Token[]): Inline[] {
    const saved = { out: this.out, stack: this.stack };
    this.out = [];
    this.stack = [{}];
    for (const c of children) this.token(c);
    const result = this.out;
    Object.assign(this, saved);
    return result;
  }

  private get marks(): Marks {
    return this.stack.at(-1)!;
  }

  private text(value: string, extra: Marks = {}): void {
    if (value) this.out.push(text(value, { ...this.marks, ...extra }));
  }

  private token(c: Token): void {
    const opener = MARK_OPENERS.get(c.type);
    if (opener) {
      this.stack.push({ ...this.marks, ...opener(c) });
      return;
    }
    if (MARK_CLOSERS.has(c.type)) {
      if (this.stack.length > 1) this.stack.pop();
      return;
    }
    this.leaf(c);
  }

  /** Content tokens; the rest (footnote back links, changelog version spans) add nothing. */
  private leaf(c: Token): void {
    switch (c.type) {
      case 'text':
      case 'smd_variable':
        return this.text(c.content);
      case 'code_inline':
        return this.text(c.content, { code: true });
      case 'softbreak':
        return this.text(' ');
      case 'smd_ref':
        return this.ref((c.meta as { id: string }).id);
      case 'html_inline':
        return this.html(c);
      default: {
        const inline = this.content(c);
        if (inline) this.out.push(inline);
      }
    }
  }

  private content(c: Token): Inline | undefined {
    switch (c.type) {
      case 'hardbreak':
        return { kind: 'break' };
      case 'image':
        return { kind: 'image', src: c.attrGet('src') ?? '', alt: c.content };
      case 'smd_math_inline':
        return { kind: 'math', tex: c.content, marks: this.marks };
      case 'smd_footnote_ref':
        return { kind: 'footnote', n: (c.meta as FootnoteMeta).n };
      case 'smd_changelog_date':
        return dateOrText(c.content, this.marks);
      default:
        return undefined;
    }
  }

  /**
   * `:ref[id]`: the figure's label ("Figure 2"), linking to it; for another block, its id, linking to it (D4). An id
   * two blocks give links to neither (R17).
   */
  private ref(id: string): void {
    const figure = envFigures(this.b.parsed.env).get(id);
    const other = figure ? undefined : splitIdRef(id);
    if (other?.path) { this.text(id, { href: idHref(other) }); return; }
    if (!figure && (envBlockIds(this.b.parsed.env).get(id)?.count ?? 0) > 1) this.text(id);
    else this.text(figure ? figureLabel(figure, this.b.m) : id, { href: `#${id}` });
  }

  /** A directive or task box from the .smd rules, else raw HTML: tags are dropped (the text between them is in text tokens). */
  private html(c: Token): void {
    const meta = c.meta as Partial<DirectiveMeta & TaskBoxMeta> | null;
    if (meta?.directive) this.out.push(...directive(meta as DirectiveMeta, this.b, this.marks));
    else if (!meta?.taskBox && /^<br\s*\/?>$/i.test(c.content.trim())) this.out.push({ kind: 'break' });
  }
}

type DirectiveExport = (d: DirectiveMeta, b: TreeBuilder, marks: Marks) => Inline[];

const statusColor = (value: string | undefined): string => (exportColor(value)?.named ?? 'gray');

const DIRECTIVES = new Map<string, DirectiveExport>([
  ['badge', (d, b) => [{ kind: 'status', text: b.plain(d.content), color: statusColor(d.values.color) }]],
  ['status', (d, b) => {
    const content = b.plain(d.content);
    const fallback = d.values.color === undefined ? b.m['statusDot.label'] : term(b.m, 'color', d.values.color);
    return [{ kind: 'status', text: content || fallback, color: statusColor(d.values.color) }];
  }],
  ['priority', (d, b) => {
    const level = d.content.trim();
    return [{ kind: 'status', text: term(b.m, 'priority', level), color: PRIORITY_COLORS.get(level.toLowerCase()) ?? 'gray' }];
  }],
  ['due', (d, _b, marks) => [dateOrText(d.content.trim(), marks)]],
  ['kbd', (d, _b, marks) => [text(d.content.trim(), { ...marks, code: true })]],
  ['mention', (d, _b, marks) => [text(d.content, marks)]],
  ['progress', (d, b, marks) => [text(progressText(d, b.m), marks)]],
  ['metric', metric],
  ['since', (d, b, marks) => [text(label(b.m, 'tag.since', { version: d.content.trim() }), marks)]],
  ['depends', (d, b, marks) => {
    const [before, after] = b.m['tag.dependsOn'].split('{ids}');
    const ids = idList(d.content).flatMap((rawId, i): Inline[] => {
      const other = splitIdRef(rawId);
      const ambiguous = !other.path && (envBlockIds(b.parsed.env).get(rawId)?.count ?? 0) > 1;
      const href = other.path ? idHref(other) : ambiguous ? undefined : `#${rawId}`;
      return [...(i ? [text(', ', marks)] : []), text(rawId, { ...marks, ...(href ? { href } : {}) })];
    });
    return [...(before ? [text(before, marks)] : []), ...ids, ...(after ? [text(after, marks)] : [])];
  }],
  ['file', (d, _b, marks) => {
    const raw = d.content.trim();
    const fm = /^(.*?):(\d+(?:-\d+)?)$/.exec(raw);
    const path = fm ? fm[1] : raw;
    const line = fm ? `#L${fm[2].replace('-', '-L')}` : '';
    const safe = quoteCite(path);
    return [text(raw, { ...marks, code: true, ...(safe ? { href: `${safe}${line}` } : {}) })];
  }],
  ['http', (d, _b, marks) => [text(d.content.trim(), { ...marks, code: true, bold: true })]],
  ['sparkline', (d, _b, marks) => {
    const nums = d.content.split(/[,\s]+/).map((s) => Number.parseFloat(s.trim())).filter((n) => Number.isFinite(n));
    return [text(nums.length >= 2 ? `${nums[0]} → ${nums.at(-1)}` : d.content.trim(), marks)];
  }],
  ['flag', (d, _b, marks) => [
    text(d.content.trim(), { ...marks, code: true }),
    ...(d.values.state ? [text(` (${d.values.state})`, marks)] : []),
  ]],
  ['role', (d, _b, marks) => [text(d.content.trim(), { ...marks, italic: true })]],
]);

function directive(d: DirectiveMeta, b: TreeBuilder, marks: Marks): Inline[] {
  return (DIRECTIVES.get(d.directive) ?? ((x: DirectiveMeta) => [text(x.content, marks)]))(d, b, marks);
}

function progressText(d: DirectiveMeta, m: Messages): string {
  // A bar with a basis says it in words: "8 of 10 tasks checked", "unknown", "40% (estimated)".
  const state = progressState(d.values, d.content, d.progress);
  if (state.kind !== 'plain') return progressLabel(state, m);
  const raw = Number.parseFloat(d.values.value ?? d.content ?? '0');
  const value = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
  return d.values.label ?? `${Math.round(value)}%`;
}

const TREND_ARROWS = new Map([['up', '▲'], ['down', '▼'], ['flat', '■']]);

/** `:metric[42%]{label="Activation" delta="+3%" trend=up}` → **42%** Activation ▲ +3% */
function metric(d: DirectiveMeta, b: TreeBuilder, marks: Marks): Inline[] {
  const { values } = d;
  const trend = values.trend?.toLowerCase() ?? (values.delta?.trim().startsWith('-') ? 'down' : 'up');
  const delta = values.delta ? [TREND_ARROWS.get(trend), values.delta] : [];
  const target = values.target ? [label(b.m, 'metric.target', { target: values.target })] : [];
  const nums = values.series ? values.series.split(/[,\s]+/).map((s) => Number.parseFloat(s.trim())).filter((n) => Number.isFinite(n)) : [];
  const series = nums.length >= 2 ? [`(${nums[0]} → ${nums.at(-1)})`] : [];
  const rest = [values.label, ...delta, ...target, ...series].filter(Boolean).join(' ');
  return [text(b.plain(d.content), { ...marks, bold: true }), ...(rest ? [text(` ${rest}`, marks)] : [])];
}

/** An HTML block as paragraphs of its text: tags, comments, scripts and styles dropped, entities decoded. */
export function htmlParagraphs(html: string): Block[] {
  return htmlToText(html).split(/\n[^\S\n]*\n/).map((p) => p.replaceAll(/\s+/g, ' ').trim()).filter(Boolean).map((p) => paragraph([text(p)]));
}

const SKIPPED_ELEMENTS = new Set(['script', 'style', 'template', 'textarea', 'title']);

/** The text of HTML: tags, comments, scripts and styles dropped, entities decoded. A `<` that starts no markup is text. */
export function htmlToText(html: string): string {
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const open = html.indexOf('<', pos);
    if (open < 0) break;
    const end = markupEnd(html, open);
    out += html.slice(pos, end === undefined ? open + 1 : open);
    pos = end ?? open + 1;
  }
  return decodeEntities(out + html.slice(pos));
}

/** The position after the markup starting at `open` (a comment, a tag, or an element whose content is not text), if it is markup. */
function markupEnd(html: string, open: number): number | undefined {
  if (html.startsWith('<!--', open)) return after(html, '-->', open + 4);
  const m = /^<(\/?)([a-z][a-z0-9-]*)|^<[!?]/i.exec(html.slice(open, open + 40));
  if (!m) return undefined;
  const end = after(html, '>', open);
  const name = m[2]?.toLowerCase();
  if (m[1] || !name || !SKIPPED_ELEMENTS.has(name)) return end;
  const closeAt = html.toLowerCase().indexOf(`</${name}`, end);
  return closeAt < 0 ? html.length : after(html, '>', closeAt);
}

/** The position after the first `token` at or after `from`, or the end. */
function after(html: string, token: string, from: number): number {
  const at = html.indexOf(token, from);
  return at < 0 ? html.length : at + token.length;
}

const ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' ']]);

function decodeEntities(s: string): string {
  return s.replaceAll(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (!body.startsWith('#')) return ENTITIES.get(body.toLowerCase()) ?? whole;
    const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

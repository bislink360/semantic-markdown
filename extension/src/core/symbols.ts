import { CONTAINER_CLOSE, CONTAINER_OPEN, displayMath, parseContainerInfo, type ContainerInfo } from './containers';
import { parseFenceInfo, sliceLines } from './fence';
import { parseFrontMatter } from './frontmatter';
import { aliasedHeading } from './headingAliases';
import { anchorLine } from './links';
import { htmlCommentLines, parseSmd } from './parse';
import type { Heading } from './render';
import { closesFenceLine, own } from './util';

/** Something worth jumping to from anywhere in a workspace. */
export interface SmdSymbol {
  kind: 'heading' | 'decision' | 'risk' | 'api' | 'requirement' | 'constraint' | 'acceptance' | 'assumption' | 'evidence'
    | 'non-goals' | 'limitation' | 'deprecated' | 'alternatives' | 'option' | 'schema' | 'milestone' | 'gate' | 'incident';
  /** What the symbol search matches: the heading text, a decision or risk title, `POST /v1/orders — Title`. */
  name: string;
  /** Short context: `H2`, `accepted · 2026-09-12`, `impact high`. */
  detail: string;
  /** Zero-based line. */
  line: number;
}

type ContainerSymbolKind = Exclude<SmdSymbol['kind'], 'heading'>;

const idAndTitle = (info: ContainerInfo, fallback: string): string =>
  [info.attrs.id, info.title].filter(Boolean).join(' — ') || fallback;

const CONTAINER_SYMBOLS: Readonly<Record<ContainerSymbolKind, (info: ContainerInfo) => { name: string; detail: string }>> = {
  decision: (info) => ({
    name: info.title || 'Decision',
    detail: [info.attrs.values.status, info.attrs.values.date].filter(Boolean).join(' · '),
  }),
  risk: (info) => ({
    name: info.title || 'Risk',
    detail: info.attrs.values.impact ? `impact ${info.attrs.values.impact}` : '',
  }),
  api: (info) => {
    const v = info.attrs.values;
    const endpoint = `${(v.method ?? '').toUpperCase()} ${v.path ?? ''}`.trim();
    return {
      name: [endpoint, info.title].filter(Boolean).join(' — ') || 'API',
      detail: v.auth ? `auth ${v.auth}` : '',
    };
  },
  requirement: (info) => ({
    name: idAndTitle(info, info.name),
    detail: [info.attrs.values.priority, info.attrs.values.status ?? 'proposed'].filter(Boolean).join(' · '),
  }),
  constraint: (info) => ({ name: idAndTitle(info, info.name), detail: info.attrs.values.level ?? 'must' }),
  acceptance: (info) => ({ name: idAndTitle(info, info.name), detail: info.attrs.values.verifies ? `verifies ${info.attrs.values.verifies}` : '' }),
  assumption: (info) => ({ name: idAndTitle(info, info.name), detail: info.attrs.values.status ?? 'unvalidated' }),
  evidence: (info) => ({
    name: idAndTitle(info, info.name),
    detail: [info.attrs.values.result, info.attrs.values.supports && `supports ${info.attrs.values.supports}`].filter(Boolean).join(' · '),
  }),
  'non-goals': (info) => ({ name: idAndTitle(info, info.name), detail: '' }),
  limitation: (info) => ({
    name: idAndTitle(info, info.name),
    detail: [info.attrs.values.status ?? 'open', info.attrs.values.affects && `affects ${info.attrs.values.affects}`].filter(Boolean).join(' · '),
  }),
  deprecated: (info) => ({
    name: idAndTitle(info, info.name),
    detail: [info.attrs.values.since && `since ${info.attrs.values.since}`, info.attrs.values.use && `use ${info.attrs.values.use}`].filter(Boolean).join(' · '),
  }),
  alternatives: (info) => ({
    name: idAndTitle(info, 'Alternatives'),
    detail: info.attrs.values.decides ? `for ${info.attrs.values.decides}` : '',
  }),
  option: (info) => ({
    name: idAndTitle(info, 'Option'),
    detail: [info.attrs.values.status ?? 'considered', info.attrs.values.effort && `effort ${info.attrs.values.effort}`].filter(Boolean).join(' · '),
  }),
  schema: (info) => ({
    name: idAndTitle(info, 'Schema'),
    detail: [(info.attrs.values.format ?? 'json').toUpperCase(), info.attrs.values.version && `v${info.attrs.values.version}`].filter(Boolean).join(' · '),
  }),
  milestone: (info) => ({
    name: idAndTitle(info, 'Milestone'),
    detail: [info.attrs.values.status ?? 'planned', info.attrs.values.target && `target ${info.attrs.values.target}`].filter(Boolean).join(' · '),
  }),
  gate: (info) => ({
    name: idAndTitle(info, 'Gate'),
    detail: [info.attrs.values.kind, info.attrs.values.status ?? 'open'].filter(Boolean).join(' · '),
  }),
  incident: (info) => ({
    name: idAndTitle(info, 'Incident'),
    detail: [info.attrs.values.severity?.toUpperCase(), info.attrs.values.status ?? 'active'].filter(Boolean).join(' · '),
  }),
};

/** Headings, decisions, risks, API endpoints, semantic tags and structural records, in document order. */
export function documentSymbols(text: string): SmdSymbol[] {
  const symbols: SmdSymbol[] = parseSmd(text).headings.map((h) => ({
    kind: 'heading' as const, name: h.text || '(untitled)', detail: `H${h.level}`, line: h.line,
  }));
  const comments = htmlCommentLines(text);
  const inComment = (line: number) => comments.some(([a, b]) => line >= a && line < b);
  const lines = text.split(/\r?\n/);
  const inMath = displayMath(lines);
  let fence: { char: string; len: number } | null = null;
  for (let i = parseFrontMatter(text).bodyStartLine; i < lines.length; i++) {
    const raw = lines[i];
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      continue;
    }
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (mark && (mark[1][0] !== '`' || !raw.slice(mark[0].length).includes('`'))) {
      fence = { char: mark[1][0], len: mark[1].length };
      continue;
    }
    if (inMath(i) || inComment(i) || CONTAINER_CLOSE.test(raw)) continue;
    const open = CONTAINER_OPEN.exec(raw);
    const info = open && parseContainerInfo(open[3] + open[4]);
    if (!info) continue;
    const make = own(CONTAINER_SYMBOLS, info.name);
    if (make) {
      const { name, detail } = make(info);
      symbols.push({ kind: info.name as ContainerSymbolKind, name, detail, line: i });
    }
  }
  return symbols.sort((a, b) => a.line - b.line);
}

/** A few lines of a section, for hover previews. */
export interface Excerpt {
  /** The heading's text, or undefined when the anchor is a `{#id}` block or HTML id. */
  title?: string;
  level?: number;
  line: number;
  lines: string[];
  truncated: boolean;
}

/**
 * The start of the section an anchor points at: from the heading to the next heading of the same or a
 * higher level (or, for other ids, from the element's line), at most `maxLines` lines.
 */
export function sectionExcerpt(text: string, id: string, maxLines = 20): Excerpt | undefined {
  const lines = text.split(/\r?\n/);
  const headings = parseSmd(text).headings;
  // A heading's GitHub id (`#foo_bar` for `#foobar`) names it too.
  const slug = aliasedHeading(text, id)?.slug ?? id;
  const i = headings.findIndex((h) => h.slug === slug);
  if (i >= 0) {
    const h = headings[i];
    const next = headings.slice(i + 1).find((n) => n.level <= h.level);
    return excerpt(lines, h.line + 1, next ? next.line : lines.length, maxLines, h);
  }
  const line = anchorLine(text, id);
  return line === undefined ? undefined : excerpt(lines, line, lines.length, maxLines);
}

function excerpt(lines: string[], from: number, to: number, maxLines: number, heading?: Heading): Excerpt {
  let body = lines.slice(from, to);
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body[body.length - 1].trim()) body.pop();
  const truncated = body.length > maxLines;
  if (truncated) body = body.slice(0, maxLines);
  while (body.length && !body[body.length - 1].trim()) body.pop();
  return { title: heading?.text, level: heading?.level, line: heading?.line ?? from, lines: body, truncated };
}

/** What a linked document is about: its title, summary and top-level sections. */
export function documentPreview(text: string, maxSections = 8): { title?: string; summary?: string; status?: string; sections: string[] } {
  const fm = parseFrontMatter(text);
  const headings = parseSmd(text).headings;
  const title = typeof fm.data.title === 'string' ? fm.data.title : headings.find((h) => h.level === 1)?.text;
  const top = Math.min(...headings.map((h) => h.level).filter((l) => l > 1), 6);
  return {
    title,
    summary: typeof fm.data.summary === 'string' ? fm.data.summary : undefined,
    status: typeof fm.data.status === 'string' ? fm.data.status : undefined,
    sections: headings.filter((h) => h.level === top).slice(0, maxSections).map((h) => h.text),
  };
}

/** The code a ```lang file="…" lines="…"``` fence embeds, for hover previews. */
export interface EmbedPreview {
  file: string;
  lang: string;
  lines?: [number, number];
  code?: string;
  truncated: boolean;
  /** Why the code can't be shown: the file is missing, outside the workspace, or the range is out of bounds. */
  problem?: string;
}

/** For a code fence opening line with `file="…"`, the embedded code (at most `maxLines` lines). */
export function embedPreview(line: string, readFile: ((path: string) => string | undefined) | undefined, maxLines = 30): EmbedPreview | undefined {
  const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!open || (open[1][0] === '`' && open[2].includes('`'))) return undefined;
  const info = parseFenceInfo(open[2]);
  if (!info.file) return undefined;
  const preview: EmbedPreview = { file: info.file, lang: info.lang, lines: info.lines, truncated: false };
  const source = readFile?.(info.file);
  if (source === undefined) return { ...preview, problem: `Cannot read ${info.file} (missing, or outside the workspace).` };
  const slice = sliceLines(source, info.lines);
  if (slice.outOfRange) return { ...preview, problem: `${info.file} has fewer lines than ${info.linesRaw}.` };
  const code = slice.text.replace(/\n$/, '').split('\n');
  return { ...preview, code: code.slice(0, maxLines).join('\n'), truncated: code.length > maxLines };
}

/** Does `name` contain the characters of `query` in order (case-insensitive)? Symbol search uses it. */
export function fuzzyMatch(query: string, name: string): boolean {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const n = name.toLowerCase();
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length;
}

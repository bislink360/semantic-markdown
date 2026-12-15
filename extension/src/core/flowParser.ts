import { emptyAttrs, findAttrsEnd, itemValue, lexAttrItems, parseAttrs, unquoteValue, type Attrs } from './attrs';
import { CONTAINER_CLOSE, CONTAINER_OPEN, closeContainers, closerColons, displayMath, openerColons, parseContainerInfo } from './containers';
import { parseFenceInfo } from './fence';
import {
  FLOW_ARROWS, FLOW_DIRECTIONS, FLOW_KIND_SPECS, FLOW_LENSES, FLOW_REF_ATTRS,
  type FlowKind, type FlowKindTraits,
} from './flowSpec';
import { parseFrontMatter } from './frontmatter';
import { splitIdRef } from './idTarget';
import { specVersion } from './specVersion';
import { closesFenceLine, codeFenceOpen, own } from './util';

/**
 * Parser and AST for Semantic Data-Flow & Enterprise Architecture (`flow`) fenced blocks (#FlowAstSchema v3).
 */

export type FlowArrowOp = '->' | '-->' | '<->' | '-.>' | '-.->';

export interface FlowSyntaxProblem {
  /** Zero-based document line. */
  readonly line: number;
  readonly column: number;
  readonly endColumn: number;
  readonly code: 'flow/syntax' | 'attrs/syntax';
  readonly message: string;
}

export interface FlowAttrSpan {
  /** Zero-based column of `{`. */
  readonly open: number;
  /** Zero-based column right after `}`. */
  readonly close: number;
  /** Raw text inside `{…}`. */
  readonly rawInner: string;
}

export interface FlowIdRefItem {
  readonly key: string;
  /** Raw value written for this item (e.g. `#D1`, `D1`, `other.smd#snapshot`). */
  readonly raw: string;
  /** Target document relative path (`''` for current document). */
  readonly path: string;
  /** Target block/heading ID without leading `#`. */
  readonly id: string;
  /** Zero-based document line. */
  readonly line: number;
  /** Zero-based start column of the whole reference (`path` if cross-doc, `#` or ID start if intra-doc). */
  readonly start: number;
  /** Zero-based start column of `id` itself (after `#` when `#` is written). */
  readonly column: number;
  /** Zero-based end column of `id`. */
  readonly endColumn: number;
}

export interface FlowStage {
  readonly id: string;
  readonly label: string;
  readonly rank: number;
  readonly line: number;
  readonly column: number;
  readonly explicit: boolean;
}

export interface FlowPhase {
  readonly id: string;
  readonly label: string;
  readonly order: number;
  readonly line: number;
  readonly column: number;
}

export interface FlowBoundary {
  readonly id: string;
  readonly lens: string;
  readonly label: string;
  readonly trust?: string;
  readonly cidr?: string;
  readonly region?: string;
  readonly egressCost?: string;
  readonly owner?: string;
  readonly color?: string;
  readonly drill?: string;
  readonly refs: Readonly<Record<string, string>>;
  readonly refItems: readonly FlowIdRefItem[];
  readonly attrs: Readonly<Record<string, string>>;
  readonly attrSpan?: FlowAttrSpan;
  readonly line: number;
  readonly idColumn: number;
}

export interface FlowNode {
  readonly id: string;
  readonly path: readonly string[];
  readonly depth: number;
  readonly parentId: string | null;
  readonly childIds: string[];
  readonly label: string;
  readonly kind: FlowKind;
  readonly rawKind?: string;
  readonly tech?: string;
  readonly semanticClass: FlowKindTraits;
  readonly drill?: string;
  readonly stage?: string;
  readonly lenses: Readonly<Record<string, string>>;
  readonly resilience: {
    readonly tier?: number;
    readonly ha?: string;
    readonly rto?: string;
    readonly rpo?: string;
    readonly slo?: string;
  };
  readonly compliance: {
    readonly region?: string;
    readonly retention?: string;
    readonly transforms: readonly string[];
    readonly data?: string;
  };
  readonly finops: {
    readonly cost?: string;
    readonly costMonthly?: number;
    readonly p99?: string;
    readonly p99Ms?: number;
    readonly saturation?: string;
    readonly saturationPct?: number;
    readonly throughput?: string;
    readonly partitions?: number;
  };
  readonly lifecycle: {
    readonly state?: string;
    readonly phase?: string;
    readonly sunset?: string;
  };
  readonly refs: Readonly<Record<string, string>>;
  readonly refItems: readonly FlowIdRefItem[];
  readonly attrs: Readonly<Record<string, string>>;
  readonly attrSpan?: FlowAttrSpan;
  readonly line: number;
  readonly idColumn: number;
  readonly implicit: boolean;
}

export interface FlowEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly op: FlowArrowOp;
  readonly label: string;
  readonly coupling: {
    readonly mode: string;
    readonly bidirectional: boolean;
    readonly dotted: boolean;
  };
  readonly contract: {
    readonly schema?: string;
    readonly api?: string;
    readonly compat?: string;
    readonly auth?: string;
    readonly throughput?: string;
    readonly throughputMbps?: number;
    readonly delivery?: string;
    readonly idempotent?: boolean;
    readonly sla?: string;
  };
  readonly compliance: {
    readonly data?: string;
    readonly transforms: readonly string[];
  };
  readonly resilience: {
    readonly strategy?: string;
    readonly fallback?: boolean;
  };
  readonly finops: {
    readonly cost?: string;
    readonly costMonthly?: number;
    readonly p99?: string;
    readonly p99Ms?: number;
    readonly saturation?: string;
    readonly saturationPct?: number;
  };
  readonly lifecycle: {
    readonly state?: string;
    readonly phase?: string;
    readonly sunset?: string;
  };
  readonly refs: Readonly<Record<string, string>>;
  readonly refItems: readonly FlowIdRefItem[];
  readonly attrs: Readonly<Record<string, string>>;
  readonly attrSpan?: FlowAttrSpan;
  readonly line: number;
  readonly fromColumn: number;
  readonly fromEndColumn: number;
  readonly toColumn: number;
  readonly toEndColumn: number;
}

export interface FlowDirectiveEntry {
  readonly name: 'lens' | 'direction' | 'zoom' | 'stage' | 'phase';
  readonly value: string;
  readonly label?: string;
  readonly line: number;
  readonly valueColumn: number;
  readonly valueEndColumn: number;
}

export interface FlowBlock {
  readonly title?: string;
  readonly figureId?: string;
  readonly figureCaption?: string;
  /** Zero-based opening fence line in the host document. */
  readonly fenceLine: number;
  /** Zero-based closing fence line in the host document. */
  readonly endLine: number;
  readonly defaultLens: string;
  readonly direction: 'lr' | 'tb';
  readonly explicitZoom?: number;
  readonly initialZoomDepth: number;
  readonly maxDepth: number;
  readonly directives: readonly FlowDirectiveEntry[];
  readonly stages: readonly FlowStage[];
  readonly phases: readonly FlowPhase[];
  readonly boundaries: readonly FlowBoundary[];
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly availableLenses: readonly string[];
  readonly refItems: readonly FlowIdRefItem[];
  readonly problems: readonly FlowSyntaxProblem[];
}

const IDENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const NODE_PATH_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_][A-Za-z0-9_-]*)*$/;

export function isValidNodePath(value: string): boolean {
  return NODE_PATH_RE.test(value);
}

/** Parse numeric `$4800/mo` or `4800` into monthly USD number when recognizable. */
export function parseMonthlyCost(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const compact = raw.replace(/[,\s]+/g, '');
  const m = /^\$?(\d+(?:\.\d+)?)(k)?/i.exec(compact);
  if (!m) return undefined;
  let val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val)) return undefined;
  if (m[2]) val *= 1000;
  if (/\/(?:yr|year)\b/i.test(compact)) val /= 12;
  else if (/\/(?:day|d)\b/i.test(compact)) val *= 30;
  else if (/\/(?:hr|h|hour)\b/i.test(compact)) val *= 730;
  return Math.round(val * 100) / 100;
}

/** Parse numeric `$0.09/GB` egress unit rate. */
export function parsePerGbRate(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^\$?(\d+(?:\.\d+)?)\/gb\b/i.exec(raw.replace(/[,\s]+/g, ''));
  return m ? Number.parseFloat(m[1]!) : undefined;
}

/** Parse `380ms` or `1.2s` into milliseconds. */
export function parseLatencyMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^(\d+(?:\.\d+)?)(us|µs|ms|s|m)\b/i.exec(raw.replace(/[,\s]+/g, ''));
  if (!m) return undefined;
  const n = Number.parseFloat(m[1]!);
  const u = m[2]!.toLowerCase();
  if (u === 'us' || u === 'µs') return n / 1000;
  if (u === 'ms') return n;
  if (u === 's') return n * 1000;
  if (u === 'm') return n * 60_000;
  return undefined;
}

/** Parse `88%` into `0..100`. */
export function parsePercent(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^(\d+(?:\.\d+)?)%/.exec(raw.replace(/[,\s]+/g, ''));
  return m ? Number.parseFloat(m[1]!) : undefined;
}

/** Parse `95 MB/s` or `1.2 GB/s` into MB/s. */
export function parseThroughputMbps(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^(\d+(?:\.\d+)?)(kb|mb|gb|tb)\/s\b/i.exec(raw.replace(/[,\s]+/g, ''));
  if (!m) return undefined;
  const n = Number.parseFloat(m[1]!);
  const unit = m[2]!.toLowerCase();
  if (unit === 'kb') return n / 1024;
  if (unit === 'mb') return n;
  if (unit === 'gb') return n * 1024;
  if (unit === 'tb') return n * 1024 * 1024;
  return undefined;
}

/** Strip trailing `# comment` outside quotes and `{…}` attribute braces. */
function stripTrailingComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      continue;
    }
    if (ch === '}' && braceDepth > 0) {
      braceDepth--;
      continue;
    }
    if (braceDepth === 0 && ch === '#' && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return raw.slice(0, i);
    }
  }
  return raw;
}

interface Token {
  readonly kind: 'word' | 'string' | 'arrow';
  readonly value: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Extract trailing `{…}` attribute block (if any) from an active statement line,
 * returning the head slice before `{` and the parsed attributes + span.
 */
function splitStatementAttrs(
  active: string,
  docLine: number,
  problems: FlowSyntaxProblem[],
): { head: string; attrs: Attrs; attrSpan?: FlowAttrSpan; refItems: FlowIdRefItem[] } {
  const trimmedEnd = active.trimEnd();
  // Locate the first `{` outside quotes
  let quote: '"' | "'" | null = null;
  let braceStart = -1;
  for (let i = 0; i < trimmedEnd.length; i++) {
    const ch = trimmedEnd[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      braceStart = i;
      break;
    }
  }
  if (braceStart < 0) {
    return { head: trimmedEnd, attrs: emptyAttrs(), refItems: [] };
  }
  const head = trimmedEnd.slice(0, braceStart);
  const closeAt = findAttrsEnd(trimmedEnd, braceStart);
  if (closeAt < 0 || trimmedEnd.slice(closeAt + 1).trim() !== '') {
    problems.push({
      line: docLine,
      column: braceStart,
      endColumn: trimmedEnd.length,
      code: 'attrs/syntax',
      message: 'Malformed attribute list in flow statement. Expected {key=value key2="value 2"}.',
    });
    return { head, attrs: emptyAttrs(), refItems: [] };
  }
  const rawInner = trimmedEnd.slice(braceStart + 1, closeAt);
  const parsed = parseAttrs(rawInner);
  const attrSpan: FlowAttrSpan = { open: braceStart, close: closeAt + 1, rawInner };
  if (!parsed) {
    problems.push({
      line: docLine,
      column: braceStart,
      endColumn: closeAt + 1,
      code: 'attrs/syntax',
      message: 'Malformed attribute list in flow statement. Expected {key=value key2="value 2"}.',
    });
    return { head, attrs: emptyAttrs(), attrSpan, refItems: [] };
  }
  const refItems = extractRefItems(rawInner, braceStart + 1, docLine);
  return { head, attrs: parsed, attrSpan, refItems };
}

/**
 * Extract exact column positions for `.smd` ID references inside `{…}` (`decision=#D1`, `decision=D1`, `drill=other.smd#l2`).
 */
function extractRefItems(rawInner: string, innerOffset: number, docLine: number): FlowIdRefItem[] {
  const items = lexAttrItems(rawInner);
  if (!items) return [];
  const out: FlowIdRefItem[] = [];
  for (const { match: m, pos } of items) {
    const key = m[3];
    if (!key || !FLOW_REF_ATTRS.includes(key)) continue;
    const { value, quote } = itemValue(m);
    if (value === undefined) continue;
    const keyIdx = m[0].indexOf(key);
    const eqIdx = m[0].indexOf('=', keyIdx + key.length);
    if (eqIdx < 0) continue;
    let from = eqIdx + 1;
    while (/\s/.test(m[0][from] ?? '')) from++;
    if (quote) from++; // step inside opening quote
    const valueOffset = innerOffset + pos + from;

    let at = 0;
    for (const part of value.split(',')) {
      const trimmed = part.trim();
      if (trimmed) {
        const partStart = valueOffset + at + (part.length - part.trimStart().length);
        if (trimmed.startsWith('#')) {
          const id = trimmed.slice(1);
          if (id) {
            out.push({
              key,
              raw: trimmed,
              path: '',
              id,
              line: docLine,
              start: partStart,
              column: partStart + 1,
              endColumn: partStart + 1 + id.length,
            });
          }
        } else if (!trimmed.includes('#') && /\.smd$/i.test(trimmed)) {
          out.push({
            key,
            raw: trimmed,
            path: trimmed,
            id: '',
            line: docLine,
            start: partStart,
            column: partStart + trimmed.length,
            endColumn: partStart + trimmed.length,
          });
        } else {
          const split = splitIdRef(trimmed);
          if (split.path) {
            const hashAt = trimmed.indexOf('#');
            const idCol = hashAt >= 0 ? partStart + hashAt + 1 : partStart + split.path.length;
            out.push({
              key,
              raw: trimmed,
              path: split.path,
              id: split.id,
              line: docLine,
              start: partStart,
              column: idCol,
              endColumn: idCol + split.id.length,
            });
          } else {
            out.push({
              key,
              raw: trimmed,
              path: '',
              id: split.id,
              line: docLine,
              start: partStart,
              column: partStart,
              endColumn: partStart + split.id.length,
            });
          }
        }
      }
      at += part.length + 1;
    }
  }
  return out;
}

const ARROW_SORTED = [...FLOW_ARROWS].sort((a, b) => b.length - a.length) as FlowArrowOp[];

/** Tokenize the statement head (before `{attrs}`) into words, quoted strings, and arrow operators. */
function tokenizeHead(head: string, docLine: number, problems: FlowSyntaxProblem[]): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < head.length) {
    while (i < head.length && /\s/.test(head[i]!)) i++;
    if (i >= head.length) break;

    const arrow = ARROW_SORTED.find((op) => head.startsWith(op, i));
    if (arrow) {
      tokens.push({ kind: 'arrow', value: arrow, raw: arrow, start: i, end: i + arrow.length });
      i += arrow.length;
      continue;
    }

    const ch = head[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let closed = false;
      while (i < head.length) {
        if (head[i] === '\\') {
          i += 2;
          continue;
        }
        if (head[i] === quote) {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      if (!closed) {
        problems.push({
          line: docLine,
          column: start,
          endColumn: head.length,
          code: 'flow/syntax',
          message: `Unclosed string literal (${quote}) in flow statement.`,
        });
        return null;
      }
      const raw = head.slice(start, i);
      const value = unquoteValue(head.slice(start + 1, i - 1), quote);
      tokens.push({ kind: 'string', value, raw, start, end: i });
      continue;
    }

    const start = i;
    while (i < head.length && !/\s/.test(head[i]!) && head[i] !== '"' && head[i] !== "'") {
      if (ARROW_SORTED.some((op) => head.startsWith(op, i))) break;
      i++;
    }
    const raw = head.slice(start, i);
    tokens.push({ kind: 'word', value: raw, raw, start, end: i });
  }
  return tokens;
}

function splitTransforms(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function collectRefs(values: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of FLOW_REF_ATTRS) {
    if (values[key] !== undefined) out[key] = values[key]!;
  }
  return out;
}

export interface ParseFlowOptions {
  /** Zero-based line of the opening ```flow fence in the host document (default 0). */
  readonly fenceLine?: number;
  /** Zero-based line of the closing ``` fence in the host document. */
  readonly endLine?: number;
  /** Optional title from ```flow title="…" fence info. */
  readonly title?: string;
  /** Enclosing :::figure{#id} identifier, if wrapped. */
  readonly figureId?: string;
  /** Enclosing :::figure caption, if wrapped. */
  readonly figureCaption?: string;
}

export function parseFlowBlock(content: string | readonly string[], options: ParseFlowOptions = {}): FlowBlock {
  const lines = typeof content === 'string' ? content.replace(/\n$/, '').split(/\r?\n/) : content;
  const fenceLine = options.fenceLine ?? 0;
  const endLine = options.endLine ?? fenceLine + lines.length + 1;

  let defaultLens = 'zone';
  let lensExplicit = false;
  let direction: 'lr' | 'tb' = 'lr';
  let explicitZoom: number | undefined;

  const directives: FlowDirectiveEntry[] = [];
  const stages: FlowStage[] = [];
  const stageMap = new Map<string, FlowStage>();
  const phases: FlowPhase[] = [];
  const boundaries: FlowBoundary[] = [];
  const rawNodes: Array<{
    id: string;
    path: string[];
    label: string;
    attrs: Attrs;
    attrSpan?: FlowAttrSpan;
    refItems: FlowIdRefItem[];
    line: number;
    idColumn: number;
  }> = [];
  const edges: FlowEdge[] = [];
  const problems: FlowSyntaxProblem[] = [];
  const allRefItems: FlowIdRefItem[] = [];

  for (let offset = 0; offset < lines.length; offset++) {
    const rawLine = lines[offset] ?? '';
    const docLine = fenceLine + 1 + offset;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const active = stripTrailingComment(rawLine);
    if (!active.trim()) continue;

    const { head, attrs, attrSpan, refItems } = splitStatementAttrs(active, docLine, problems);
    allRefItems.push(...refItems);

    const tokens = tokenizeHead(head, docLine, problems);
    if (!tokens || tokens.length === 0) {
      if (tokens && tokens.length === 0 && attrSpan) {
        problems.push({
          line: docLine,
          column: attrSpan.open,
          endColumn: attrSpan.close,
          code: 'flow/syntax',
          message: 'Unexpected attribute list without a boundary, node, or edge statement.',
        });
      }
      continue;
    }

    // 1. Edge statement: <NodePath> <ArrowOp> <NodePath> ["<Label>"] [{attrs}]
    const arrowIdx = tokens.findIndex((t) => t.kind === 'arrow');
    if (arrowIdx >= 0) {
      if (arrowIdx !== 1 || tokens.length < 3 || tokens.length > 4 || tokens[0]!.kind !== 'word' || tokens[2]!.kind !== 'word') {
        problems.push({
          line: docLine,
          column: tokens[0]!.start,
          endColumn: tokens.at(-1)!.end,
          code: 'flow/syntax',
          message: 'Malformed flow edge. Expected: <from> -> <to> ["Label"] [{attrs}].',
        });
        continue;
      }
      const fromTok = tokens[0]!;
      const arrowTok = tokens[1]!;
      const toTok = tokens[2]!;
      const labelTok = tokens[3];
      if (!isValidNodePath(fromTok.value)) {
        problems.push({
          line: docLine,
          column: fromTok.start,
          endColumn: fromTok.end,
          code: 'flow/syntax',
          message: `Invalid source node path "${fromTok.value}". Node paths use dot-separated identifiers (e.g. "gw" or "gw.post-ev").`,
        });
        continue;
      }
      if (!isValidNodePath(toTok.value)) {
        problems.push({
          line: docLine,
          column: toTok.start,
          endColumn: toTok.end,
          code: 'flow/syntax',
          message: `Invalid target node path "${toTok.value}". Node paths use dot-separated identifiers (e.g. "kafka" or "kafka.orders").`,
        });
        continue;
      }
      if (labelTok && labelTok.kind !== 'string') {
        problems.push({
          line: docLine,
          column: labelTok.start,
          endColumn: labelTok.end,
          code: 'flow/syntax',
          message: `Edge label "${labelTok.raw}" must be quoted, e.g. "${labelTok.value}".`,
        });
        continue;
      }
      const op = arrowTok.value as FlowArrowOp;
      const v = attrs.values;
      const dotted = op === '-.>' || op === '-.->';
      const defaultMode = dotted ? 'async' : 'sync';
      const mode = (v.mode ?? defaultMode).toLowerCase();
      edges.push({
        id: `e${edges.length + 1}`,
        from: fromTok.value,
        to: toTok.value,
        op,
        label: labelTok?.value ?? '',
        coupling: {
          mode,
          bidirectional: op === '<->',
          dotted,
        },
        contract: {
          ...(v.schema ? { schema: v.schema } : {}),
          ...(v.api ? { api: v.api } : {}),
          ...(v.compat ? { compat: v.compat.toLowerCase() } : {}),
          ...(v.auth ? { auth: v.auth.toLowerCase() } : {}),
          ...(v.throughput ? { throughput: v.throughput } : {}),
          ...(parseThroughputMbps(v.throughput) !== undefined ? { throughputMbps: parseThroughputMbps(v.throughput)! } : {}),
          ...(v.delivery ? { delivery: v.delivery.toLowerCase() } : {}),
          ...(v.idempotent !== undefined ? { idempotent: v.idempotent.toLowerCase() === 'true' } : {}),
          ...(v.sla ? { sla: v.sla } : {}),
        },
        compliance: {
          ...(v.data ? { data: v.data.toLowerCase() } : {}),
          transforms: splitTransforms(v.transforms),
        },
        resilience: {
          ...(v.resilience ? { strategy: v.resilience.toLowerCase() } : {}),
          ...(v.fallback !== undefined ? { fallback: v.fallback.toLowerCase() === 'true' } : {}),
        },
        finops: {
          ...(v.cost ? { cost: v.cost } : {}),
          ...(parseMonthlyCost(v.cost) !== undefined ? { costMonthly: parseMonthlyCost(v.cost)! } : {}),
          ...(v.p99 ? { p99: v.p99 } : {}),
          ...(parseLatencyMs(v.p99) !== undefined ? { p99Ms: parseLatencyMs(v.p99)! } : {}),
          ...(v.saturation ? { saturation: v.saturation } : {}),
          ...(parsePercent(v.saturation) !== undefined ? { saturationPct: parsePercent(v.saturation)! } : {}),
        },
        lifecycle: {
          ...(v.lifecycle ? { state: v.lifecycle.toLowerCase() } : {}),
          ...(v.phase ? { phase: v.phase } : {}),
          ...(v.sunset ? { sunset: v.sunset } : {}),
        },
        refs: collectRefs(v),
        refItems,
        attrs: { ...v },
        ...(attrSpan ? { attrSpan } : {}),
        line: docLine,
        fromColumn: fromTok.start,
        fromEndColumn: fromTok.end,
        toColumn: toTok.start,
        toEndColumn: toTok.end,
      });
      continue;
    }

    const first = tokens[0]!;
    const kw = first.kind === 'word' ? first.value.toLowerCase() : '';

    // 2. Directives: lens, direction, zoom, stage, phase (only when not written as a node declaration like `stage "Stage Svc" {kind=service}`)
    const isDirectiveForm = (
      (kw === 'lens' || kw === 'direction' || kw === 'zoom') && tokens.length === 2 && tokens[1]!.kind === 'word' && !attrSpan
    ) || (
      (kw === 'stage' || kw === 'phase') && tokens.length >= 2 && tokens.length <= 3 && tokens[1]!.kind === 'word'
      && (!tokens[2] || tokens[2].kind === 'string') && !attrSpan
    );

    if (isDirectiveForm) {
      const valTok = tokens[1]!;
      const labelTok = tokens[2];
      directives.push({
        name: kw as FlowDirectiveEntry['name'],
        value: valTok.value,
        ...(labelTok ? { label: labelTok.value } : {}),
        line: docLine,
        valueColumn: valTok.start,
        valueEndColumn: valTok.end,
      });
      if (kw === 'lens') {
        const low = valTok.value.toLowerCase();
        if (FLOW_LENSES.includes(low)) {
          defaultLens = low;
          lensExplicit = true;
        }
      } else if (kw === 'direction') {
        const low = valTok.value.toLowerCase();
        if (FLOW_DIRECTIONS.includes(low)) direction = low as 'lr' | 'tb';
      } else if (kw === 'zoom') {
        const n = Number.parseInt(valTok.value, 10);
        if (/^[1-9]$/.test(valTok.value) && n >= 1 && n <= 9) {
          explicitZoom = n;
        }
      } else if (kw === 'stage') {
        if (!IDENT_RE.test(valTok.value)) {
          problems.push({
            line: docLine,
            column: valTok.start,
            endColumn: valTok.end,
            code: 'flow/syntax',
            message: `Invalid stage identifier "${valTok.value}".`,
          });
        } else {
          const st: FlowStage = {
            id: valTok.value,
            label: labelTok?.value ?? humanizeId(valTok.value),
            rank: stages.length,
            line: docLine,
            column: valTok.start,
            explicit: true,
          };
          stages.push(st);
          if (!stageMap.has(st.id)) stageMap.set(st.id, st);
        }
      } else if (kw === 'phase') {
        if (!IDENT_RE.test(valTok.value)) {
          problems.push({
            line: docLine,
            column: valTok.start,
            endColumn: valTok.end,
            code: 'flow/syntax',
            message: `Invalid phase identifier "${valTok.value}".`,
          });
        } else {
          phases.push({
            id: valTok.value,
            label: labelTok?.value ?? humanizeId(valTok.value),
            order: phases.length,
            line: docLine,
            column: valTok.start,
          });
        }
      }
      continue;
    }

    // Check malformed single-token directives (`zoom`, `direction`, `lens` alone without label/attrs)
    if ((kw === 'lens' || kw === 'direction' || kw === 'zoom' || kw === 'boundary' || kw === 'zone') && tokens.length === 1 && !attrSpan) {
      problems.push({
        line: docLine,
        column: first.start,
        endColumn: first.end,
        code: 'flow/syntax',
        message: `Incomplete "${kw}" statement in flow block.`,
      });
      continue;
    }

    // 3. Boundary declaration: (boundary | zone) <id> "<Label>" [{attrs}]
    if ((kw === 'boundary' || kw === 'zone') && tokens.length >= 2 && !(tokens.length === 2 && tokens[1]!.kind === 'string')) {
      const idTok = tokens[1]!;
      const labelTok = tokens[2];
      if (tokens.length > 3 || idTok.kind !== 'word' || !IDENT_RE.test(idTok.value) || (labelTok && labelTok.kind !== 'string')) {
        problems.push({
          line: docLine,
          column: first.start,
          endColumn: tokens.at(-1)!.end,
          code: 'flow/syntax',
          message: 'Malformed boundary declaration. Expected: boundary <id> "Label" [{attrs}].',
        });
        continue;
      }
      const v = attrs.values;
      const bLens = (v.lens ?? 'zone').toLowerCase();
      boundaries.push({
        id: idTok.value,
        lens: bLens,
        label: labelTok?.value ?? humanizeId(idTok.value),
        ...(v.trust ? { trust: v.trust.toLowerCase() } : {}),
        ...(v.cidr ? { cidr: v.cidr } : {}),
        ...(v.region ? { region: v.region } : {}),
        ...(v['egress-cost'] ? { egressCost: v['egress-cost'] } : {}),
        ...(v.owner ? { owner: v.owner } : {}),
        ...(v.color ? { color: v.color } : {}),
        ...(v.drill ? { drill: v.drill } : {}),
        refs: collectRefs(v),
        refItems,
        attrs: { ...v },
        ...(attrSpan ? { attrSpan } : {}),
        line: docLine,
        idColumn: idTok.start,
      });
      continue;
    }

    // 4. Node declaration: [node] <NodePath> "<Label>" [{attrs}]
    let nodeIdx = 0;
    if (kw === 'node' && tokens.length >= 2 && tokens[1]!.kind === 'word') {
      nodeIdx = 1;
    }
    const pathTok = tokens[nodeIdx]!;
    const labelTok = tokens[nodeIdx + 1];
    const extraTok = tokens[nodeIdx + 2];
    if (
      pathTok.kind !== 'word'
      || !isValidNodePath(pathTok.value)
      || extraTok !== undefined
      || (labelTok && labelTok.kind !== 'string')
      || (!labelTok && !attrSpan && nodeIdx === 0)
    ) {
      problems.push({
        line: docLine,
        column: first.start,
        endColumn: tokens.at(-1)!.end,
        code: 'flow/syntax',
        message: 'Malformed flow statement. Expected a directive, `boundary <id> "Label"`, `<id> "Label" [{attrs}]`, or `<from> -> <to> ["Label"]`.',
      });
      continue;
    }

    const segments = pathTok.value.split('.');
    rawNodes.push({
      id: pathTok.value,
      path: segments,
      label: labelTok?.value ?? segments.at(-1)!,
      attrs,
      ...(attrSpan ? { attrSpan } : {}),
      refItems,
      line: docLine,
      idColumn: pathTok.start,
    });
  }

  // Synthesize implicit ancestor container nodes if a deep path (`a.b.c`) is declared without an explicit `a` or `a.b`
  const explicitIds = new Set(rawNodes.map((n) => n.id));
  const synthesized = new Map<string, FlowNode>();

  const buildFlowNode = (entry: {
    id: string;
    path: string[];
    label: string;
    attrs: Attrs;
    attrSpan?: FlowAttrSpan;
    refItems: FlowIdRefItem[];
    line: number;
    idColumn: number;
    implicit: boolean;
  }): FlowNode => {
    const v = entry.attrs.values;
    const rawKind = v.kind?.toLowerCase();
    const resolvedKind: FlowKind = (rawKind && own(FLOW_KIND_SPECS, rawKind)) ? (rawKind as FlowKind) : 'service';
    const spec = FLOW_KIND_SPECS[resolvedKind];
    const parentId = entry.path.length > 1 ? entry.path.slice(0, -1).join('.') : null;

    // Boundary region inheritance fallback is resolved after tree linking
    const lenses: Record<string, string> = {};
    if (v.zone) lenses.zone = v.zone;
    if (v.owner) lenses.owner = v.owner;
    if (v.domain) lenses.domain = v.domain;
    if (v.region) lenses.region = v.region;
    if (v.stage) lenses.stage = v.stage;
    if (v.lifecycle) lenses.lifecycle = v.lifecycle.toLowerCase();

    const tierNum = v.tier !== undefined && /^[0-3]$/.test(v.tier) ? Number.parseInt(v.tier, 10) : undefined;
    const partNum = v.partitions !== undefined && /^\d+$/.test(v.partitions) ? Number.parseInt(v.partitions, 10) : undefined;

    return {
      id: entry.id,
      path: entry.path,
      depth: entry.path.length,
      parentId,
      childIds: [],
      label: entry.label,
      kind: resolvedKind,
      ...(v.kind !== undefined ? { rawKind: v.kind } : {}),
      ...(v.tech ? { tech: v.tech } : {}),
      semanticClass: spec.traits,
      ...(v.drill ? { drill: v.drill } : {}),
      ...(v.stage ? { stage: v.stage } : {}),
      lenses,
      resilience: {
        ...(tierNum !== undefined ? { tier: tierNum } : {}),
        ...(v.ha ? { ha: v.ha.toLowerCase() } : {}),
        ...(v.rto ? { rto: v.rto } : {}),
        ...(v.rpo ? { rpo: v.rpo } : {}),
        ...(v.slo ? { slo: v.slo } : {}),
      },
      compliance: {
        ...(v.region ? { region: v.region } : {}),
        ...(v.retention ? { retention: v.retention } : {}),
        transforms: splitTransforms(v.transforms),
        ...(v.data ? { data: v.data.toLowerCase() } : {}),
      },
      finops: {
        ...(v.cost ? { cost: v.cost } : {}),
        ...(parseMonthlyCost(v.cost) !== undefined ? { costMonthly: parseMonthlyCost(v.cost)! } : {}),
        ...(v.p99 ? { p99: v.p99 } : {}),
        ...(parseLatencyMs(v.p99) !== undefined ? { p99Ms: parseLatencyMs(v.p99)! } : {}),
        ...(v.saturation ? { saturation: v.saturation } : {}),
        ...(parsePercent(v.saturation) !== undefined ? { saturationPct: parsePercent(v.saturation)! } : {}),
        ...(v.throughput ? { throughput: v.throughput } : {}),
        ...(partNum !== undefined ? { partitions: partNum } : {}),
      },
      lifecycle: {
        ...(v.lifecycle ? { state: v.lifecycle.toLowerCase() } : {}),
        ...(v.phase ? { phase: v.phase } : {}),
        ...(v.sunset ? { sunset: v.sunset } : {}),
      },
      refs: collectRefs(v),
      refItems: entry.refItems,
      attrs: { ...v },
      ...(entry.attrSpan ? { attrSpan: entry.attrSpan } : {}),
      line: entry.line,
      idColumn: entry.idColumn,
      implicit: entry.implicit,
    };
  };

  const nodes: FlowNode[] = [];
  const nodeById = new Map<string, FlowNode>();

  for (const r of rawNodes) {
    // Ensure ancestors exist first so document order preserves parent -> child hierarchy
    for (let d = 1; d < r.path.length; d++) {
      const ancPath = r.path.slice(0, d);
      const ancId = ancPath.join('.');
      if (!explicitIds.has(ancId) && !synthesized.has(ancId)) {
        const syn = buildFlowNode({
          id: ancId,
          path: ancPath,
          label: humanizeId(ancPath.at(-1)!),
          attrs: emptyAttrs(),
          refItems: [],
          line: r.line,
          idColumn: r.idColumn,
          implicit: true,
        });
        synthesized.set(ancId, syn);
        nodes.push(syn);
        nodeById.set(ancId, syn);
      }
    }
    const node = buildFlowNode({ ...r, implicit: false });
    nodes.push(node);
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }

  // Link parent -> childIds and inherit boundary region / stage / lenses downward to children & upward to implicit parents
  const zoneBoundaries = new Map(boundaries.filter((b) => b.lens === 'zone').map((b) => [b.id, b]));
  for (const n of nodes) {
    if (n.parentId) {
      const parent = nodeById.get(n.parentId);
      if (parent && !parent.childIds.includes(n.id)) {
        parent.childIds.push(n.id);
      }
    }
  }

  // Propagate region from zone boundary to nodes without explicit region=, and propagate parent lenses/stage to children lacking them
  const byDepthAsc = [...nodes].sort((a, b) => a.depth - b.depth);
  for (const n of byDepthAsc) {
    const lenses = n.lenses as Record<string, string>;
    if (!lenses.region && lenses.zone) {
      const zb = zoneBoundaries.get(lenses.zone);
      if (zb?.region) {
        lenses.region = zb.region;
        (n.compliance as { region?: string }).region = zb.region;
      }
    }
    if (n.parentId) {
      const p = nodeById.get(n.parentId);
      if (p) {
        for (const key of ['zone', 'owner', 'domain', 'region', 'stage', 'lifecycle'] as const) {
          if (!lenses[key] && p.lenses[key]) lenses[key] = p.lenses[key]!;
        }
        if (!n.stage && p.stage) (n as { stage?: string }).stage = p.stage;
        if (!n.compliance.region && p.compliance.region) {
          (n.compliance as { region?: string }).region = p.compliance.region;
        }
      }
    }
  }

  // Propagate first child's stage/lenses up to implicit synthesized parents
  for (const n of [...byDepthAsc].reverse()) {
    if (n.implicit && n.childIds.length) {
      const firstChild = nodeById.get(n.childIds[0]!);
      if (firstChild) {
        if (!n.stage && firstChild.stage) (n as { stage?: string }).stage = firstChild.stage;
        const lenses = n.lenses as Record<string, string>;
        for (const key of ['zone', 'owner', 'domain', 'region', 'stage'] as const) {
          if (!lenses[key] && firstChild.lenses[key]) lenses[key] = firstChild.lenses[key]!;
        }
      }
    }
  }

  // Collect implicit stages referenced on nodes in source order if not declared via `stage` directive
  for (const n of nodes) {
    if (n.stage && !stageMap.has(n.stage)) {
      const st: FlowStage = {
        id: n.stage,
        label: humanizeId(n.stage),
        rank: stages.length,
        line: n.line,
        column: n.idColumn,
        explicit: false,
      };
      stages.push(st);
      stageMap.set(st.id, st);
    }
  }

  // Discover available orthogonal lenses present in boundaries or node attributes
  const lensSet = new Set<string>();
  for (const b of boundaries) if (b.lens && b.lens !== 'none') lensSet.add(b.lens);
  for (const n of nodes) {
    for (const key of ['zone', 'owner', 'domain', 'region', 'stage', 'lifecycle'] as const) {
      if (n.lenses[key]) lensSet.add(key);
    }
  }
  const canonicalLensOrder = ['zone', 'owner', 'domain', 'region', 'stage', 'lifecycle'];
  const availableLenses = [
    ...canonicalLensOrder.filter((l) => lensSet.has(l)),
    ...[...lensSet].filter((l) => !canonicalLensOrder.includes(l)),
  ];
  if (!lensExplicit && availableLenses.length > 0 && !availableLenses.includes(defaultLens)) {
    defaultLens = availableLenses[0]!;
  } else if (!lensExplicit && availableLenses.length === 0) {
    defaultLens = 'none';
  }

  const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 1);
  const rootHasChildren = nodes.some((n) => n.depth === 1 && n.childIds.length > 0);
  const initialZoomDepth = explicitZoom !== undefined
    ? Math.min(Math.max(1, explicitZoom), Math.max(1, maxDepth))
    : (rootHasChildren ? 1 : maxDepth);

  return {
    ...(options.title ? { title: options.title } : {}),
    ...(options.figureId ? { figureId: options.figureId } : {}),
    ...(options.figureCaption ? { figureCaption: options.figureCaption } : {}),
    fenceLine,
    endLine,
    defaultLens,
    direction,
    ...(explicitZoom !== undefined ? { explicitZoom } : {}),
    initialZoomDepth,
    maxDepth,
    directives,
    stages,
    phases,
    boundaries,
    nodes,
    edges,
    availableLenses,
    refItems: allRefItems,
    problems,
  };
}

function humanizeId(id: string): string {
  return id
    .replace(/^@/, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Scan a full `.smd` document and parse every ```flow fenced block (respecting front matter, comments, and math). */
export function scanFlowBlocks(text: string): FlowBlock[] {
  if ((!text.includes('```') && !text.includes('~~~')) || !/flow/i.test(text)) return [];
  const fm = parseFrontMatter(text);
  const spec = specVersion(fm.data);
  const lines = text.split(/\r?\n/);
  const inMath = displayMath(lines);

  const blocks: FlowBlock[] = [];
  const containerStack: Array<{ name: string; title: string; id?: string; colons: number }> = [];
  let fence: { char: string; len: number; lang: string; title?: string; line: number; body: string[]; figure?: { id?: string; title: string } } | null = null;
  let inHtmlComment = false;

  for (let i = fm.bodyStartLine; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) {
        if (fence.lang === 'flow') {
          blocks.push(parseFlowBlock(fence.body, {
            fenceLine: fence.line,
            endLine: i,
            title: fence.title,
            figureId: fence.figure?.id,
            figureCaption: fence.figure?.title,
          }));
        }
        fence = null;
      } else if (fence.lang === 'flow') {
        fence.body.push(raw);
      }
      continue;
    }

    if (inHtmlComment) {
      if (raw.includes('-->')) inHtmlComment = false;
      continue;
    }
    if (/^ {0,3}<!--/.test(raw)) {
      if (!raw.includes('-->')) inHtmlComment = true;
      continue;
    }
    if (inMath(i)) continue;

    const openFence = codeFenceOpen(raw);
    if (openFence) {
      const info = parseFenceInfo(openFence.info);
      const lang = info.lang.toLowerCase();
      const fig = [...containerStack].reverse().find((c) => c.name === 'figure');
      fence = {
        char: openFence.char,
        len: openFence.len,
        lang,
        title: info.title,
        line: i,
        body: [],
        ...(fig ? { figure: { id: fig.id, title: fig.title } } : {}),
      };
      continue;
    }

    if (CONTAINER_CLOSE.test(raw)) {
      closeContainers(containerStack, closerColons(raw), spec, (c) => c.colons);
      continue;
    }
    const openC = CONTAINER_OPEN.exec(raw);
    if (openC) {
      const info = parseContainerInfo(openC[3] + openC[4]);
      if (info) {
        containerStack.push({
          name: info.name,
          title: info.title,
          id: info.attrs.id,
          colons: openerColons(raw),
        });
      }
    }
  }

  return blocks;
}

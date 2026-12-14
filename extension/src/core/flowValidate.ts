import { itemValue, lexAttrItems, resolveColor } from './attrs';
import { attrKeyFix, attrValueFix, booleanValue, uniqueSuggestion } from './fixes';
import {
  scanFlowBlocks,
  type FlowAttrSpan,
  type FlowBlock,
  type FlowBoundary,
  type FlowEdge,
  type FlowIdRefItem,
  type FlowNode,
} from './flowParser';
import {
  FLOW_BOUNDARY_ATTRS,
  FLOW_DIRECTIONS,
  FLOW_EDGE_ATTRS,
  FLOW_ENUM_VALUES,
  FLOW_KINDS,
  FLOW_LENSES,
  FLOW_NODE_ATTRS,
  FLOW_TRANSFORMS,
  FLOW_VENDOR_ALIASES,
} from './flowSpec';
import { NAMED_COLORS } from './spec';
import { figureTargets } from './figures';
import { dirOf, includePath } from './include';
import type { DocumentIds } from './includedIds';
import { idOwners, parseSmd } from './parse';
import { sectionsOf } from './sections';
import { own, suggest } from './util';
import type { Fix, Push, ValidateOptions } from './validationContext';

const PII_GATES = new Set(['mask-pii', 'tokenize', 'encrypt', 'anonymize']);
const SENSITIVE_DATA = new Set(['pii', 'pci']);
const RESIDENCY_SENSITIVE = new Set(['pii', 'pci', 'restricted']);
const WILDCARD_REGIONS = new Set(['global', 'any', 'multi', '*']);
const MAX_DRILL_DEPTH = 12;

export function checkFlowBlocks(
  text: string,
  lines: readonly string[],
  push: Push,
  options: ValidateOptions,
  sites: () => DocumentIds,
): void {
  const blocks = scanFlowBlocks(text);
  if (!blocks.length) return;

  for (const block of blocks) {
    validateSingleFlowBlock(block, text, lines, push, options, sites);
  }
}

function validateSingleFlowBlock(
  block: FlowBlock,
  text: string,
  lines: readonly string[],
  push: Push,
  options: ValidateOptions,
  sites: () => DocumentIds,
): void {
  // 1. Report lexical / syntax problems discovered during parsing
  for (const p of block.problems) {
    push(p.line, p.column, p.endColumn, 'error', p.code, p.message);
  }

  // 2. Validate header directives (`lens`, `direction`, `zoom`) and check duplicate `stage` / `phase` IDs
  const seenStages = new Map<string, number>();
  const seenPhases = new Map<string, number>();
  for (const dir of block.directives) {
    const rawLine = lines[dir.line] ?? '';
    if (dir.name === 'lens') {
      const low = dir.value.toLowerCase();
      if (!FLOW_LENSES.includes(low)) {
        const hint = uniqueSuggestion(dir.value, FLOW_LENSES);
        push(
          dir.line,
          dir.valueColumn,
          dir.valueEndColumn,
          'error',
          'flow/syntax',
          `Unknown flow lens "${dir.value}". Allowed: ${FLOW_LENSES.join(', ')}.`,
          hint
            ? { line: dir.line, column: dir.valueColumn, endColumn: dir.valueEndColumn, replacement: hint, title: `Change to "${hint}"` }
            : undefined,
        );
      }
    } else if (dir.name === 'direction') {
      const low = dir.value.toLowerCase();
      if (!FLOW_DIRECTIONS.includes(low)) {
        const hint = uniqueSuggestion(dir.value, FLOW_DIRECTIONS);
        push(
          dir.line,
          dir.valueColumn,
          dir.valueEndColumn,
          'error',
          'flow/syntax',
          `Invalid flow direction "${dir.value}". Use "lr" or "tb".`,
          hint
            ? { line: dir.line, column: dir.valueColumn, endColumn: dir.valueEndColumn, replacement: hint, title: `Change to "${hint}"` }
            : undefined,
        );
      }
    } else if (dir.name === 'zoom') {
      if (!/^[1-9]$/.test(dir.value)) {
        push(
          dir.line,
          dir.valueColumn,
          dir.valueEndColumn,
          'error',
          'flow/syntax',
          `Invalid flow zoom depth "${dir.value}". Expected an integer from 1 to 9.`,
        );
      }
    } else if (dir.name === 'stage') {
      const prev = seenStages.get(dir.value);
      if (prev !== undefined) {
        push(
          dir.line,
          dir.valueColumn,
          dir.valueEndColumn,
          'error',
          'flow/duplicate-id',
          `Duplicate stage "${dir.value}" (already declared on line ${prev + 1}).`,
        );
      } else {
        seenStages.set(dir.value, dir.line);
      }
    } else if (dir.name === 'phase') {
      const prev = seenPhases.get(dir.value);
      if (prev !== undefined) {
        push(
          dir.line,
          dir.valueColumn,
          dir.valueEndColumn,
          'error',
          'flow/duplicate-id',
          `Duplicate lifecycle phase "${dir.value}" (already declared on line ${prev + 1}).`,
        );
      } else {
        seenPhases.set(dir.value, dir.line);
      }
    }
    void rawLine;
  }

  // 3. Validate boundaries (`flow/duplicate-id` + attributes)
  const seenBoundaries = new Map<string, FlowBoundary>();
  const boundariesByLens = new Map<string, string[]>();
  for (const b of block.boundaries) {
    const bKey = `${b.lens}:${b.id}`;
    const prev = seenBoundaries.get(bKey);
    if (prev) {
      push(
        b.line,
        b.idColumn,
        b.idColumn + b.id.length,
        'error',
        'flow/duplicate-id',
        `Duplicate boundary "${b.id}" in lens "${b.lens}" (already declared on line ${prev.line + 1}).`,
      );
    } else {
      seenBoundaries.set(bKey, b);
    }
    const list = boundariesByLens.get(b.lens) ?? [];
    if (!list.includes(b.id)) list.push(b.id);
    boundariesByLens.set(b.lens, list);

    if (b.attrSpan) {
      validateFlowAttrs(b.line, lines[b.line] ?? '', b.attrSpan, b.attrs, FLOW_BOUNDARY_ATTRS, 'boundary', push);
    }
  }

  // 4. Validate nodes (`flow/duplicate-id`, `flow/vendor-kind`, `attrs/*`, `flow/unknown-boundary`)
  const seenNodes = new Map<string, FlowNode>();
  const nodeById = new Map<string, FlowNode>();
  for (const n of block.nodes) {
    if (!n.implicit) {
      const prev = seenNodes.get(n.id);
      if (prev) {
        push(
          n.line,
          n.idColumn,
          n.idColumn + n.id.length,
          'error',
          'flow/duplicate-id',
          `Duplicate node path "${n.id}" (already declared on line ${prev.line + 1}).`,
        );
      } else {
        seenNodes.set(n.id, n);
      }
    }
    if (!nodeById.has(n.id)) nodeById.set(n.id, n);

    if (!n.implicit && n.attrSpan) {
      validateFlowAttrs(n.line, lines[n.line] ?? '', n.attrSpan, n.attrs, FLOW_NODE_ATTRS, 'node', push);
      checkUnknownBoundariesOnEntity(n.line, lines[n.line] ?? '', n.attrSpan, n.attrs, block, boundariesByLens, push);
    }
  }

  // 5. Validate edges (`flow/unknown-node`, `attrs/*`, `flow/unknown-boundary` on `phase=`)
  const knownNodeIds = [...nodeById.keys()];
  for (const e of block.edges) {
    if (!nodeById.has(e.from)) {
      const hint = suggest(e.from, knownNodeIds);
      const fixTarget = uniqueSuggestion(e.from, knownNodeIds);
      push(
        e.line,
        e.fromColumn,
        e.fromEndColumn,
        'error',
        'flow/unknown-node',
        `Unknown source node "${e.from}" in flow edge${hint ? ` — did you mean "${hint}"?` : '.'}`,
        fixTarget
          ? { line: e.line, column: e.fromColumn, endColumn: e.fromEndColumn, replacement: fixTarget, title: `Change to "${fixTarget}"` }
          : undefined,
      );
    }
    if (!nodeById.has(e.to)) {
      const hint = suggest(e.to, knownNodeIds);
      const fixTarget = uniqueSuggestion(e.to, knownNodeIds);
      push(
        e.line,
        e.toColumn,
        e.toEndColumn,
        'error',
        'flow/unknown-node',
        `Unknown target node "${e.to}" in flow edge${hint ? ` — did you mean "${hint}"?` : '.'}`,
        fixTarget
          ? { line: e.line, column: e.toColumn, endColumn: e.toEndColumn, replacement: fixTarget, title: `Change to "${fixTarget}"` }
          : undefined,
      );
    }
    if (e.attrSpan) {
      validateFlowAttrs(e.line, lines[e.line] ?? '', e.attrSpan, e.attrs, FLOW_EDGE_ATTRS, 'edge', push);
      checkUnknownPhaseAttr(e.line, lines[e.line] ?? '', e.attrSpan, e.attrs, block, push);
    }
  }

  // 6. Validate `.smd` governance & drill-down references (`ref/unknown`, `ref/ambiguous`, `link/missing-file`, `flow/drill-cycle`)
  checkFlowIdRefs(block, text, push, options, sites);
  checkDrillCycles(block, text, push, options);

  // 7. Enterprise Architecture Policy Lints (`R12`)
  checkEnterprisePolicies(block, nodeById, seenBoundaries, push);
}

function validateFlowAttrs(
  line: number,
  rawLine: string,
  span: FlowAttrSpan,
  attrs: Readonly<Record<string, string>>,
  allowedKeys: readonly string[],
  construct: 'boundary' | 'node' | 'edge',
  push: Push,
): void {
  const items = lexAttrItems(span.rawInner);
  if (items) {
    const seenKeys = new Set<string>();
    for (const { match: m, pos } of items) {
      const key = m[3];
      if (!key) continue;
      if (seenKeys.has(key)) {
        const col = span.open + 1 + pos + m[0].indexOf(key);
        push(line, col, col + key.length, 'warning', 'attrs/duplicate', `Duplicate attribute "${key}" on flow ${construct}; the last value wins.`);
      }
      seenKeys.add(key);
    }
  }

  const present = Object.keys(attrs);
  for (const [key, value] of Object.entries(attrs)) {
    if (!allowedKeys.includes(key)) {
      push(
        line,
        span.open,
        span.close,
        'error',
        'attrs/unknown',
        `Unknown ${construct} attribute "${key}" in flow block.`,
        attrKeyFix(line, rawLine, span.open, span.close, key, allowedKeys, present),
      );
      continue;
    }

    if (key === 'kind' && construct === 'node') {
      const low = value.toLowerCase();
      const alias = own(FLOW_VENDOR_ALIASES, low);
      if (alias) {
        const fix = vendorKindFix(line, rawLine, span, value, alias.kind, alias.tech, attrs.tech !== undefined);
        push(
          line,
           fix?.column ?? span.open,
          fix?.endColumn ?? span.close,
          'warning',
          'flow/vendor-kind',
          `Cloud/product brand "${value}" used as kind=. Use vendor-independent kind=${alias.kind}${attrs.tech ? '' : ` tech="${alias.tech}"`}.`,
          fix,
        );
        continue;
      }
      if (!(FLOW_KINDS as readonly string[]).includes(low)) {
        const hint = suggest(value, FLOW_KINDS);
        push(
          line,
          span.open,
          span.close,
          'error',
          'attrs/value',
          `Unknown component kind="${value}"${hint ? ` — did you mean "${hint}"?` : '.'}`,
          attrValueFix(line, rawLine, span.open, span.close, key, value, uniqueSuggestion(value, FLOW_KINDS)),
        );
      }
      continue;
    }

    if (key === 'transforms') {
      for (const part of value.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!FLOW_TRANSFORMS.includes(part.toLowerCase())) {
          const hint = suggest(part, FLOW_TRANSFORMS);
          push(
            line,
            span.open,
            span.close,
            'error',
            'attrs/value',
            `Invalid transform "${part}"${hint ? ` — did you mean "${hint}"?` : '.'} Allowed: ${FLOW_TRANSFORMS.join(', ')}.`,
            !value.includes(',')
              ? attrValueFix(line, rawLine, span.open, span.close, key, value, uniqueSuggestion(part, FLOW_TRANSFORMS))
              : undefined,
          );
        }
      }
      continue;
    }

    if (key === 'color') {
      if (!resolveColor(value)) {
        push(
          line,
          span.open,
          span.close,
          'error',
          'attrs/value',
          `Invalid color "${value}". Use a named color (${NAMED_COLORS.slice(0, 6).join(', ')}…) or #hex.`,
          attrValueFix(line, rawLine, span.open, span.close, key, value, uniqueSuggestion(value, NAMED_COLORS)),
        );
      }
      continue;
    }

    const allowedValues = own(FLOW_ENUM_VALUES, key);
    if (allowedValues && !allowedValues.includes(value.toLowerCase())) {
      const replacement = (key === 'idempotent' || key === 'fallback')
        ? (booleanValue(value) ?? uniqueSuggestion(value, allowedValues))
        : uniqueSuggestion(value, allowedValues);
      const hint = replacement ?? suggest(value, allowedValues);
      push(
        line,
        span.open,
        span.close,
        'error',
        'attrs/value',
        `Invalid ${key}="${value}" on flow ${construct}${hint ? ` — did you mean "${hint}"?` : '.'} Allowed: ${allowedValues.join(', ')}.`,
        attrValueFix(line, rawLine, span.open, span.close, key, value, replacement),
      );
    }
  }
}

function vendorKindFix(
  line: number,
  rawLine: string,
  span: FlowAttrSpan,
  rawVal: string,
  neutralKind: string,
  techName: string,
  hasTech: boolean,
): Fix | undefined {
  const items = lexAttrItems(span.rawInner);
  if (!items) return undefined;
  const hits = items.filter(({ match }) => match[3] === 'kind');
  if (hits.length !== 1) return undefined;
  const hit = hits[0]!;
  const keyStart = span.open + 1 + hit.pos + hit.match[0].indexOf('kind');
  const { quote } = itemValue(hit.match);
  const eq = rawLine.indexOf('=', keyStart + 4);
  if (eq < 0 || eq >= span.close) return undefined;
  let valStart = eq + 1;
  while (valStart < span.close && /\s/.test(rawLine[valStart] ?? '')) valStart++;
  const rawSpanLen = quote ? rawVal.length + 2 : rawVal.length;
  const itemEnd = valStart + rawSpanLen;
  if (itemEnd > span.close) return undefined;
  const replacement = hasTech ? `kind=${neutralKind}` : `kind=${neutralKind} tech="${techName}"`;
  return {
    line,
    column: keyStart,
    endColumn: itemEnd,
    replacement,
    title: `Use vendor-neutral kind=${neutralKind}${hasTech ? '' : ` tech="${techName}"`}`,
  };
}

function checkUnknownBoundariesOnEntity(
  line: number,
  rawLine: string,
  span: FlowAttrSpan,
  attrs: Readonly<Record<string, string>>,
  block: FlowBlock,
  boundariesByLens: ReadonlyMap<string, readonly string[]>,
  push: Push,
): void {
  for (const lensKey of ['zone', 'owner', 'domain', 'region'] as const) {
    const val = attrs[lensKey];
    const declared = boundariesByLens.get(lensKey);
    if (val !== undefined && declared && declared.length > 0 && !declared.includes(val)) {
      const hint = suggest(val, declared);
      push(
        line,
        span.open,
        span.close,
        'warning',
        'flow/unknown-boundary',
        `Node references undeclared ${lensKey} boundary "${val}"${hint ? ` — did you mean "${hint}"?` : '.'}`,
        attrValueFix(line, rawLine, span.open, span.close, lensKey, val, uniqueSuggestion(val, declared)),
      );
    }
  }

  const explicitStages = block.stages.filter((s) => s.explicit).map((s) => s.id);
  if (attrs.stage !== undefined && explicitStages.length > 0 && !explicitStages.includes(attrs.stage)) {
    const hint = suggest(attrs.stage, explicitStages);
    push(
      line,
      span.open,
      span.close,
      'warning',
      'flow/unknown-boundary',
      `Node references undeclared stage "${attrs.stage}"${hint ? ` — did you mean "${hint}"?` : '.'}`,
      attrValueFix(line, rawLine, span.open, span.close, 'stage', attrs.stage, uniqueSuggestion(attrs.stage, explicitStages)),
    );
  }

  checkUnknownPhaseAttr(line, rawLine, span, attrs, block, push);
}

function checkUnknownPhaseAttr(
  line: number,
  rawLine: string,
  span: FlowAttrSpan,
  attrs: Readonly<Record<string, string>>,
  block: FlowBlock,
  push: Push,
): void {
  const phaseIds = block.phases.map((p) => p.id);
  if (attrs.phase !== undefined && phaseIds.length > 0 && !phaseIds.includes(attrs.phase)) {
    const hint = suggest(attrs.phase, phaseIds);
    push(
      line,
      span.open,
      span.close,
      'warning',
      'flow/unknown-boundary',
      `Statement references undeclared phase "${attrs.phase}"${hint ? ` — did you mean "${hint}"?` : '.'}`,
      attrValueFix(line, rawLine, span.open, span.close, 'phase', attrs.phase, uniqueSuggestion(attrs.phase, phaseIds)),
    );
  }
}

function checkFlowIdRefs(
  block: FlowBlock,
  text: string,
  push: Push,
  options: ValidateOptions,
  sites: () => DocumentIds,
): void {
  if (!block.refItems.length) return;
  const docIds = sites();
  const ownParsed = parseSmd(text);
  const ownKnown = [...new Set([...docIds.owners.keys(), ...ownParsed.ids, ...figureTargets(ownParsed.figures).keys()])];

  for (const item of block.refItems) {
    if (!item.path) {
      if (!item.id) continue;
      const found = docIds.owners.get(item.id);
      if (found && found.length > 1) {
        push(
          item.line,
          item.start,
          item.endColumn,
          'warning',
          'ref/ambiguous',
          `"${item.id}" in ${item.key}= is the id of ${found.length} blocks in this document, so it names none of them.`,
        );
      } else if (!found && !ownParsed.ids.has(item.id) && !figureTargets(ownParsed.figures).has(item.id)) {
        const hint = suggest(item.id, ownKnown);
        push(
          item.line,
          item.start,
          item.endColumn,
          'error',
          'ref/unknown',
          `No block with id "${item.id}" in this document for ${item.key}=${item.raw}${hint ? ` — did you mean "${hint}"?` : '.'}`,
          hint
            ? { line: item.line, column: item.column, endColumn: item.endColumn, replacement: hint, title: `Change to "${hint}"` }
            : undefined,
        );
      }
      continue;
    }

    // Cross-document reference (`path/to/doc.smd` or `path/to/doc.smd#id`)
    if (options.fileExists && !options.fileExists(item.path)) {
      push(
        item.line,
        item.start,
        item.endColumn,
        'warning',
        'link/missing-file',
        `"${item.path}" does not exist (named in ${item.key}=).`,
      );
      continue;
    }
    if (item.id && options.readFile && /\.smd$/i.test(item.path)) {
      const otherText = options.readFile(item.path);
      if (otherText === undefined) continue;
      const otherOwners = idOwners(otherText);
      const found = otherOwners.get(item.id);
      if (found && found.length > 1) {
        push(
          item.line,
          item.start,
          item.endColumn,
          'warning',
          'ref/ambiguous',
          `"${item.raw}" in ${item.key}= is the id of ${found.length} blocks in "${item.path}".`,
        );
      } else if (!found) {
        const otherParsed = parseSmd(otherText);
        if (!otherParsed.ids.has(item.id) && !figureTargets(otherParsed.figures).has(item.id)) {
          const otherKnown = [...new Set([...otherOwners.keys(), ...otherParsed.ids, ...figureTargets(otherParsed.figures).keys()])];
          const hint = suggest(item.id, otherKnown);
          push(
            item.line,
            item.start,
            item.endColumn,
            'error',
            'ref/unknown',
            `No block with id "${item.id}" in "${item.path}" for ${item.key}=${item.raw}${hint ? ` — did you mean "${hint}"?` : '.'}`,
            hint
              ? { line: item.line, column: item.column, endColumn: item.endColumn, replacement: hint, title: `Change to "${item.path}#${hint}"` }
              : undefined,
          );
        }
      }
    }
  }
}

const normalizeLf = (s: string) => s.replaceAll(/\r\n?/g, '\n');

function enclosingScopeIds(text: string, block: FlowBlock): Set<string> {
  const ids = new Set<string>();
  if (block.figureId) ids.add(block.figureId);
  const parsed = parseSmd(text);
  const lines = text.split(/\r?\n/);
  for (const s of sectionsOf(parsed.headings, lines.length)) {
    if (block.fenceLine >= s.start && block.fenceLine <= s.end) {
      ids.add(s.heading.slug);
    }
  }
  return ids;
}

/** Flow blocks inside `docText` targeted by `#anchor` (or all flow blocks in `docText` when `anchor` is empty). */
function flowBlocksForAnchor(docText: string, anchor: string): FlowBlock[] {
  const all = scanFlowBlocks(docText);
  if (!anchor || !all.length) return all;
  const byFigure = all.filter((b) => b.figureId === anchor);
  if (byFigure.length) return byFigure;
  const parsed = parseSmd(docText);
  const lines = docText.split(/\r?\n/);
  const sec = sectionsOf(parsed.headings, lines.length).find((s) => s.heading.slug === anchor);
  if (sec) return all.filter((b) => b.fenceLine >= sec.start && b.fenceLine <= sec.end);
  return [];
}

function checkDrillCycles(
  block: FlowBlock,
  rootText: string,
  push: Push,
  options: ValidateOptions,
): void {
  const drills = block.refItems.filter((r) => r.key === 'drill');
  if (!drills.length) return;
  const rootNorm = normalizeLf(rootText);
  const ownScopeIds = enclosingScopeIds(rootText, block);

  for (const item of drills) {
    // Direct intra-document self-loop (`drill=#this-figure` or `drill=#this-section`)
    if (!item.path && item.id && ownScopeIds.has(item.id)) {
      push(
        item.line,
        item.start,
        item.endColumn,
        'warning',
        'flow/drill-cycle',
        `Self-referential drill="${item.raw}" points back to this flow diagram's own scope.`,
      );
      continue;
    }

    const cycle = findDrillCycleFrom(item, rootText, rootNorm, block, options);
    if (cycle) {
      push(
        item.line,
        item.start,
        item.endColumn,
        'warning',
        'flow/drill-cycle',
        `Drill-down cycle detected (${cycle.join(' → ')}).`,
      );
    }
  }
}

function findDrillCycleFrom(
  startItem: FlowIdRefItem,
  rootText: string,
  rootNorm: string,
  startBlock: FlowBlock,
  options: ValidateOptions,
): string[] | undefined {
  const startBlockKey = `__root__:${startBlock.fenceLine}`;

  const walk = (
    currentDir: string,
    currentDocKey: string,
    currentText: string,
    ref: { path: string; id: string; raw: string },
    visited: string[],
    labels: string[],
    depth: number,
  ): string[] | undefined => {
    if (depth > MAX_DRILL_DEPTH) return undefined;
    let nextDocKey = currentDocKey;
    let nextDir = currentDir;
    let nextText = currentText;

    if (ref.path) {
      if (!options.readFile) return undefined;
      const resolved = includePath(currentDir, ref.path);
      const loaded = options.readFile(resolved);
      if (loaded === undefined) return undefined;
      nextText = loaded;
      nextDir = dirOf(resolved);
      nextDocKey = normalizeLf(loaded) === rootNorm ? '__root__' : resolved;
    }

    const targets = flowBlocksForAnchor(nextText, ref.id);
    if (!targets.length) {
      // Whole-file cycle check even if target anchor is a document-level drill (`a.smd -> b.smd -> a.smd`)
      if (!ref.id && nextDocKey === '__root__') {
        return [...labels, ref.raw];
      }
      return undefined;
    }

    for (const tb of targets) {
      const key = `${nextDocKey}:${tb.fenceLine}`;
      const stepLabel = ref.path ? (ref.id ? `${ref.path}#${ref.id}` : ref.path) : `#${ref.id}`;
      if (key === startBlockKey || visited.includes(key)) {
        return [...labels, stepLabel];
      }
      for (const nextDrill of tb.refItems.filter((r) => r.key === 'drill')) {
        const found = walk(
          nextDir,
          nextDocKey,
          nextText,
          nextDrill,
          [...visited, key],
          [...labels, stepLabel],
          depth + 1,
        );
        if (found) return found;
      }
    }
    return undefined;
  };

  return walk('', '__root__', rootText, startItem, [startBlockKey], ['this diagram'], 0);
}

/**
 * Enterprise Architecture policy rules (`R12`):
 * - `flow/unmasked-pii`
 * - `flow/residency-violation`
 * - `flow/untrusted-direct-access`
 * - `flow/tier-inversion`
 * - `flow/tier0-readiness`
 * - `flow/orphan-node`
 */
function checkEnterprisePolicies(
  block: FlowBlock,
  nodeById: ReadonlyMap<string, FlowNode>,
  seenBoundaries: ReadonlyMap<string, FlowBoundary>,
  push: Push,
): void {
  const zoneBoundaryOf = (node: FlowNode): FlowBoundary | undefined => {
    const zoneId = node.lenses.zone;
    return zoneId ? seenBoundaries.get(`zone:${zoneId}`) : undefined;
  };

  const trustOf = (node: FlowNode): string | undefined => zoneBoundaryOf(node)?.trust;

  const regionOf = (node: FlowNode): string | undefined => {
    const r = (node.compliance.region ?? node.lenses.region ?? zoneBoundaryOf(node)?.region)?.toLowerCase();
    return r && !WILDCARD_REGIONS.has(r) ? r : undefined;
  };

  const tierOf = (node: FlowNode): number | undefined => {
    if (node.resilience.tier !== undefined) return node.resilience.tier;
    if (node.parentId) {
      const p = nodeById.get(node.parentId);
      return p ? tierOf(p) : undefined;
    }
    return undefined;
  };

  const hasNodePiiGate = (node: FlowNode): boolean => {
    if (node.compliance.transforms.some((t) => PII_GATES.has(t))) return true;
    // If edge targets a parent container whose child operator declares transforms, keep direct node check precise
    return false;
  };

  const isComplianceSink = (node: FlowNode): boolean => {
    if (node.semanticClass.complianceSink) return true;
    if (node.parentId) {
      const p = nodeById.get(node.parentId);
      if (p?.semanticClass.complianceSink) return true;
    }
    return trustOf(node) === 'untrusted';
  };

  // A. Edge-level & multi-hop EA checks
  const adj = new Map<string, FlowEdge[]>();
  for (const e of block.edges) {
    if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
    const list = adj.get(e.from) ?? [];
    list.push(e);
    adj.set(e.from, list);

    const src = nodeById.get(e.from)!;
    const dst = nodeById.get(e.to)!;

    // 1. `flow/untrusted-direct-access`: trust=untrusted -> trust=restricted bypassing trust=dmz
    const srcTrust = trustOf(src);
    const dstTrust = trustOf(dst);
    if (srcTrust === 'untrusted' && dstTrust === 'restricted' && !dst.semanticClass.dmzGate) {
      push(
        e.line,
        e.fromColumn,
        e.toEndColumn,
        'warning',
        'flow/untrusted-direct-access',
        `Direct flow from untrusted "${e.from}" to restricted "${e.to}" bypasses a DMZ boundary (trust=dmz).`,
      );
    }

    // 2. `flow/residency-violation`: data=pii|pci|restricted crossing distinct regions without transforms=anonymize
    const edgeData = (e.compliance.data ?? src.compliance.data)?.toLowerCase();
    const srcRegion = regionOf(src);
    const dstRegion = regionOf(dst);
    const anonymized = e.compliance.transforms.includes('anonymize') || src.compliance.transforms.includes('anonymize');
    if (edgeData && RESIDENCY_SENSITIVE.has(edgeData) && srcRegion && dstRegion && srcRegion !== dstRegion && !anonymized) {
      push(
        e.line,
        e.fromColumn,
        e.toEndColumn,
        'warning',
        'flow/residency-violation',
        `Sensitive "${edgeData}" flow from "${e.from}" (${srcRegion}) to "${e.to}" (${dstRegion}) crosses regional jurisdictions without transforms=anonymize.`,
      );
    }

    // 3. `flow/tier-inversion`: mode=sync from tier=0 to tier>=2 without fallback/cache-fallback/circuit-breaker
    if (e.coupling.mode === 'sync') {
      const srcTier = tierOf(src);
      const dstTier = tierOf(dst);
      const guarded = e.resilience.fallback === true
        || e.resilience.strategy === 'cache-fallback'
        || e.resilience.strategy === 'circuit-breaker';
      if (srcTier === 0 && dstTier !== undefined && dstTier >= 2 && !guarded) {
        push(
          e.line,
          e.fromColumn,
          e.toEndColumn,
          'info',
          'flow/tier-inversion',
          `Tier-0 "${e.from}" makes an unguarded synchronous call to Tier-${dstTier} "${e.to}". Add resilience=cache-fallback|circuit-breaker or decouple asynchronously.`,
        );
      }
    }
  }

  // 4. `flow/unmasked-pii`: trace flows carrying `data=pii|pci` through edges that lack PII gates into compliance sinks / untrusted zones
  const flaggedSinkEdges = new Set<string>();
  for (const seedEdge of block.edges) {
    const src = nodeById.get(seedEdge.from);
    const dst = nodeById.get(seedEdge.to);
    if (!src || !dst) continue;
    const dataTag = seedEdge.compliance.data;
    if (!dataTag || !SENSITIVE_DATA.has(dataTag)) continue;
    if (seedEdge.compliance.transforms.some((t) => PII_GATES.has(t)) || hasNodePiiGate(src)) continue;

    // Check immediate destination first, else BFS forward along edges that do not explicitly downgrade data=masked/public/internal or apply a PII gate
    const queue: Array<{ node: FlowNode; viaEdge: FlowEdge }> = [{ node: dst, viaEdge: seedEdge }];
    const visited = new Set<string>([seedEdge.from]);

    while (queue.length > 0) {
      const { node, viaEdge } = queue.shift()!;
      if (hasNodePiiGate(node)) continue;

      if (isComplianceSink(node) && node.id !== seedEdge.from) {
        const key = `${viaEdge.id}->${node.id}`;
        if (!flaggedSinkEdges.has(key)) {
          flaggedSinkEdges.add(key);
          push(
            viaEdge.line,
            viaEdge.fromColumn,
            viaEdge.toEndColumn,
            'warning',
            'flow/unmasked-pii',
            `Unmasked "${dataTag.toUpperCase()}" flow reaches compliance sink "${node.id}" (${node.kind}) without transforms=mask-pii|tokenize|encrypt|anonymize.`,
          );
        }
        continue;
      }

      if (visited.has(node.id)) continue;
      visited.add(node.id);

      for (const nextEdge of adj.get(node.id) ?? []) {
        if (nextEdge.compliance.transforms.some((t) => PII_GATES.has(t))) continue;
        // If downstream edge explicitly re-labels data as masked/public/internal, respect explicit transformation boundary
        if (nextEdge.compliance.data && !SENSITIVE_DATA.has(nextEdge.compliance.data)) continue;
        const nextNode = nodeById.get(nextEdge.to);
        if (nextNode) queue.push({ node: nextNode, viaEdge: nextEdge });
      }
    }
  }

  // 5. `flow/tier0-readiness`: tier=0 + explicit lifecycle=live missing rto=, rpo= (when stateful), or runbook= (on node or zone boundary)
  for (const n of block.nodes) {
    if (n.implicit) continue;
    if (n.resilience.tier === 0 && n.lifecycle.state === 'live') {
      const zb = zoneBoundaryOf(n);
      const hasRunbook = Boolean(n.refs.runbook || zb?.refs.runbook);
      const missing: string[] = [];
      if (!n.resilience.rto) missing.push('rto=');
      if (n.semanticClass.stateful && !n.resilience.rpo) missing.push('rpo=');
      if (!hasRunbook) missing.push('runbook=');
      if (missing.length > 0) {
        push(
          n.line,
          n.idColumn,
          n.idColumn + n.id.length,
          'info',
          'flow/tier0-readiness',
          `Live Tier-0 component "${n.id}" omits operational readiness attributes: ${missing.join(', ')}.`,
        );
      }
    }
  }

  // 6. `flow/orphan-node`: top-level component (no children) has zero incoming/outgoing edges across the entire block (when block has at least 1 edge)
  if (block.edges.length > 0) {
    const connected = new Set<string>();
    for (const e of block.edges) {
      for (const endpoint of [e.from, e.to]) {
        const parts = endpoint.split('.');
        for (let d = 1; d <= parts.length; d++) {
          connected.add(parts.slice(0, d).join('.'));
        }
      }
    }
    for (const n of block.nodes) {
      if (n.implicit || n.depth > 1 || n.childIds.length > 0) continue;
      if (!connected.has(n.id)) {
        push(
          n.line,
          n.idColumn,
          n.idColumn + n.id.length,
          'info',
          'flow/orphan-node',
          `Component "${n.id}" has no zoomable children and zero incoming or outgoing flow edges.`,
        );
      }
    }
  }
}

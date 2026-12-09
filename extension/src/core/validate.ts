import katex from 'katex';
import { applyRuleSettings, applySuppressions, diagnosticClass, VIEW_FIDELITY, type RuleSettings } from './rules';
import { attrsToStyle, findIdDefinitionColumn, isStyleKey, parseAttrs, resolveColor, type AttrProblem, type Attrs } from './attrs';
import {
  closeContainers, closesDisplayMath, columnIndent, CONTAINER_CLOSE, CONTAINER_OPEN, displayMathOpener, parseContainerInfo, type ContainerInfo,
} from './containers';
import { specVersion, type SpecVersion } from './specVersion';
import { parseFrontMatter } from './frontmatter';
import { dueState, HEADING_ATTRS, renderSmd, type Heading, type RenderResult } from './render';
import { findFootnotes, type FootnoteDefinition, type FootnoteReference } from './footnotes';
import { anchorIds, findLinks, isDocumentPath, splitTarget } from './links';
import { checkIncludes, documentIds, includedFigureIds, includedTermIds } from './includeCheck';
import { documentIdIndex, type DocumentIds, type IdSite } from './includedIds';
import { aliasedHeading } from './headingAliases';
import { parseFenceInfo, sliceLines } from './fence';
import { figureTargets, findRefs, type Figure, type FigureRef } from './figures';
import { splitIdRef, type IdTarget } from './idTarget';
import { tagBlocks, type TagBlock } from './semanticTags';
import { compareVersions, findChangelogs, isIsoDate, parseVersion, versionKey, versionLabel, type ChangelogEntry, type Version } from './changelog';
import { findQuotes, quoteCite, type QuoteBlock } from './quote';
import { findGlossary, findTermUses, type GlossaryEntry, type GlossaryProblem } from './glossary';
import { duplicateIds } from './ids';
import { idGrammarMessage, idProblemChar, rejectedIds } from './idGrammar';
import { dependencyProblems } from './graph';
import { checkSemanticTags, parseIncidentTimestamp } from './semanticCheck';
import { taskViewProblems } from './taskViews';
import {
  alertLines, codeLines, idOwners, inlineItemLines, inlineMathLines, lazyLineSet, literalLines, mathOnLine, parseSmd, withParses, type IdBlock, type InlineMathLines,
} from './parse';
import { scanTasks, type TaskScanLine } from './taskLines';
import { todayOf } from './clock';
import { dependsOnLine, maskCodeSpans } from './codeSpans';
import { isUnknownValue, progressBasis } from './progress';
import { evidenceRecords, isAcceptance, recordName, supportFor, verifies, type EvidenceRecord } from './evidence';
import { documentBlocks } from './documentBlocks';
import { checkTablePipes } from './tableCheck';
import { hasAccTitle, mermaidTitle } from './mermaid';
import { headingAttrList, sectionsOf, withoutHeadingAttrs, type Section } from './sections';
import { outsideCode, readOnce } from './include';
import { findVariables, lookupVariable, substituteLine, variableNames, type Variables, type VariableUse } from './variables';
import { closesFenceLine, codeFenceOpen, escapeRegExp, isSparklineSeries, own, splitFileRef, stripTrailingHashes, suggest } from './util';
import type { Push } from './validationContext';
import {
  checkContainerHints, checkHeadingHints, checkInlineAttrLists, checkSmdVersion, removedAgentPriority, type OpenContainer,
} from './v2Hints';
import {
  attrKeyFix, attrValueFix, booleanValue, closeAtEndFix, frontMatterValueFix, normalizeDate, replaceOnceFix, uniqueSuggestion,
} from './fixes';
import {
  ALIGN_VALUES, FONT_VALUES, NAMED_COLORS, PRIORITY_VALUES, SIZE_VALUES, STYLE_KEYS, WEIGHT_VALUES,
  CONTAINERS, ID_ATTRIBUTES, idList, INLINE_DIRECTIVES, isKnownDirective, MERMAID_TYPES, V1_DIRECTIVES, type InlineDirectiveSpec, valueSeverity } from './spec';
import { FRONTMATTER_SCHEMA, frontMatterProperty } from './frontmatterSchema';
import { languageTag, matchLanguage, SUPPORTED_LANGUAGES } from './i18n';
import { hasReviewBlocks, reviewItems } from './review';

export type Severity = 'error' | 'warning' | 'info' | 'hint';

export interface Diagnostic {
  /** Zero-based line. */
  line: number;
  /** Zero-based start column. */
  column: number;
  /** Zero-based end column (exclusive). */
  endColumn: number;
  severity: Severity;
  /** Stable rule id, e.g. "container/unknown". Useful for agents and CI filters. */
  code: string;
  message: string;
  /** A machine-applicable fix: replace [column, endColumn) on `line` with `replacement`. */
  fix?: Fix;
  /** `view-fidelity`: the agent view would differ from the source (R7). Such a diagnostic is an error. */
  class?: 'view-fidelity';
}

/** A diagnostic's severity, code and message, with the class of its code: a view fidelity state is an error that says what the agent sees. */
function classed(severity: Severity, code: string, message: string): Pick<Diagnostic, 'severity' | 'code' | 'message' | 'class'> {
  const cls = diagnosticClass(code);
  if (!cls) return { severity, code, message };
  const sees = VIEW_FIDELITY[code];
  return { severity: 'error', code, message: sees && !message.includes(sees) ? `${message} ${sees}` : message, class: cls };
}

export interface Fix {
  line: number;
  column: number;
  endColumn: number;
  replacement: string;
  title: string;
}

export interface ValidateOptions {
  /** Return true when a path (relative to the document) exists. Omit to skip link checks. */
  fileExists?: (relativePath: string) => boolean;
  /** Read a file relative to the document, for checking `file="…" lines="…"` embeds and `:::include` blocks. */
  readFile?: (relativePath: string) => string | undefined;
  /** "Today" as YYYY-MM-DD for overdue and stale checks. Defaults to the current date. */
  today?: string;
  /**
   * Report `frontmatter/stale` when `updated` is more than this many days before today and the
   * status is not archived or deprecated. Default 180; 0 turns the check off.
   */
  staleAfterDays?: number;
  /**
   * Rule settings, e.g. from `smd.config.json`: `{ "link/missing-file": "off", "frontmatter/*": "hint" }`.
   * Inline `<!-- smd-disable… -->` comments are always honored.
   */
  rules?: RuleSettings;
}

export function validateSmd(text: string, options: ValidateOptions = {}): Diagnostic[] {
  return withParses(() => validateSmdInner(text, memoizeValidateOptions(options)));
}

function memoizeValidateOptions(options: ValidateOptions): ValidateOptions {
  if (!options.readFile && !options.fileExists) return options;
  const readFile = readOnce(options.readFile);
  let fileExists = options.fileExists;
  if (fileExists) {
    const raw = fileExists;
    const seen = new Map<string, boolean>();
    fileExists = (p: string) => {
      if (seen.has(p)) return seen.get(p)!;
      const v = raw(p);
      seen.set(p, v);
      return v;
    };
  }
  return { ...options, ...(readFile ? { readFile } : {}), ...(fileExists ? { fileExists } : {}) };
}

function validateSmdInner(text: string, options: ValidateOptions): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const lines = text.split(/\r?\n/);
  const push: Push = (line, column, endColumn, severity, code, message, fix) =>
    diagnostics.push({ line, column, endColumn: Math.max(endColumn, column + 1), ...classed(severity, code, message), ...(fix ? { fix } : {}) });
  const wholeLine = (line: number, severity: Severity, code: string, message: string) =>
    push(line, 0, lines[line]?.length ?? 1, severity, code, message);

  const fm = parseFrontMatter(text);
  // The lines of code as rendering reads them, found on the first ask: a `$$` line there opens no math.
  let code: Set<number> | undefined;
  const inCode = (line: number) => (code ??= codeLines(text)).has(line);
  // The ids and rendered HTML the document gives once its includes are read, shared across views, link, figure and glossary checks.
  let index: DocumentIds | undefined;
  const sites = () => (index ??= documentIdIndex(text, options.readFile));
  let variableUses: VariableUse[] | undefined;
  const getVariables = () => (variableUses ??= findVariables(lines, fm.bodyStartLine, inCode));
  if (fm.error) wholeLine(fm.error.line, 'error', 'frontmatter/invalid', fm.error.message);
  if (fm.present && !fm.error) {
    checkFrontMatter(fm.data, lines, fm.bodyStartLine, push, options, getVariables);
    for (const p of taskViewProblems(text, { sites })) push(p.line, p.column, p.endColumn, p.severity, p.code, p.message);
  }
  // For the checks of text: nothing in code or math is syntax, so what they find there is not reported.
  const pushText = outsideLiteral(push, literalText(text, lines, fm.bodyStartLine));
  // The rules the body is read with: display math, closing fences, headings, directives and attribute escapes differ in spec v2.
  const spec = specVersion(fm.data);
  let scannedTasks: TaskScanLine[] | undefined;
  const getTasks = () => (scannedTasks ??= scanTasks(text, undefined, spec));

  const stack: OpenContainer[] = [];
  let fence: { char: string; len: number; lang: string; info: string; line: number; content: string[] } | null = null;
  let mathStart = -1;
  let mathLines: string[] = [];
  const unclosedMath = unclosedMathLines(lines, fm.bodyStartLine, spec, inCode);
  let firstH1: { text: string; line: number } | null = null;
  const isOpenTask = lazyLineSet(() => new Set(getTasks().flatMap((t) => (t.kind === 'task' && t.mark === ' ' ? [t.line] : []))));
  const isTaskLine = lazyLineSet(() => new Set(getTasks().flatMap((t) => (t.kind === 'task' ? [t.line] : []))));
  // Directives whose text runs over several lines are checked whole, at the line their attributes end on.
  const multiLine = multiLineDirectives(text, lines, spec);
  const multiLineEnds = new Map(multiLine.map((d) => [d.line, [d.col, d.end] as [number, number]]));
  // Containers with id attributes (verifies, applies-to…), checked once every block's id is known.
  const idAttrBlocks: IdAttrBlock[] = [];

  for (let i = fm.bodyStartLine; i < lines.length; i++) {
    const raw = lines[i];

    // Fenced code: nothing inside is SMD syntax, except we check diagrams and math.
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) {
        checkFence(fence.lang, fence.content, fence.line, push, wholeLine, stack.some((c) => c.name === 'figure'));
        checkEmbed(fence.info, fence.content, fence.line, lines[fence.line], push, options);
        fence = null;
      } else {
        fence.content.push(raw);
      }
      continue;
    }
    const fenceOpen = codeFenceOpen(raw);
    if (fenceOpen) {
      const lang = /^\s*([^\s`{]*)/.exec(fenceOpen.info)?.[1]?.toLowerCase() ?? '';
      fence = { char: fenceOpen.char, len: fenceOpen.len, lang, info: fenceOpen.info, line: i, content: [] };
      continue;
    }

    if (mathStart >= 0) {
      if (closesDisplayMath(raw, columnIndent(lines[mathStart] ?? '') + 3)) {
        mathLines.push(raw.trimEnd().slice(0, -2));
        checkMath(mathLines.join('\n'), mathStart, wholeLine);
        mathStart = -1;
        mathLines = [];
      } else {
        mathLines.push(raw);
      }
      continue;
    }
    const trimmed = raw.trim();
    // A `$$` in indented code is code: it opens no math (its text checks are dropped as literal).
    const math = trimmed.startsWith('$$') && !inCode(i) ? mathOpener(trimmed) : null;
    if (math === 'line') {
      checkMath(trimmed.slice(2, -2), i, wholeLine);
      continue;
    }
    if (math === 'block') {
      // Math that nothing closes opens nothing, as rendering reads it: the lines after it are checked as usual.
      if (unclosedMath.has(i)) continue;
      mathStart = i;
      mathLines = [trimmed.slice(2)];
      continue;
    }

    const close = CONTAINER_CLOSE.exec(raw);
    if (close) {
      closeContainer(stack, { line: i, indent: close[1].length, colons: close[2].length }, { lines, push });
      continue;
    }
    const open = CONTAINER_OPEN.exec(raw);
    if (open) {
      const len = open[2].length;
      const col = open[1].length;
      const info = parseContainerInfo(open[3] + open[4]);
      if (info) {
        const parent = stack[stack.length - 1];
        const nameStart = raw.indexOf(open[3], col + len);
        const nameEnd = nameStart + info.name.length;
        checkContainer(info, i, nameStart, nameEnd, parent?.name, push, raw);
        checkContainerHints(info, i, raw, nameEnd, push);
        if (Object.entries(ID_ATTRIBUTES).some(([key, names]) => names.includes(info.name) && info.attrs.values[key] !== undefined)) idAttrBlocks.push({ line: i, raw, info });
        stack.push({ name: info.name, len, line: i });
      }
      continue;
    }

    const h1 = /^#\s+(.+)$/.exec(raw);
    if (h1 && !firstH1) {
      const h1Text = stripTrailingHashes(h1[1]);
      if (h1Text) firstH1 = { text: withoutHeadingAttrs(h1Text), line: i };
    }
    if (/^\s{0,3}#{1,6}\s/.test(raw)) checkHeadingAttrs(raw, i, pushText, spec);

    // Open tasks that are past their due date: lines rendering shows with a checkbox (see scanTasks)
    const openTask = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s/.test(raw) && isOpenTask(i);
    const due = openTask ? (spec >= 2 ? DUE_V2 : DUE_V1).exec(raw) : null;
    if (due && dueState(due[1], options.today) === 'overdue') {
      pushText(i, due.index, due.index + due[0].length, 'info', 'task/overdue', `Open task is overdue (due ${due[1]}).`);
    }

    checkInline(raw, i, pushText, { variables: fm.data, spec, fileExists: options.fileExists, isTaskLine }, multiLineEnds.get(i));
  }

  if (fence) {
    push(fence.line, 0, lines[fence.line].length, 'error', 'fence/unclosed', `Code block opened here is never closed with ${fence.char.repeat(fence.len)}.`,
      closeAtEndFix(lines, fence.line, fence.char.repeat(fence.len)));
  }
  for (const line of unclosedMath) wholeLine(line, 'error', 'math/unclosed', 'Display math "$$" is never closed.');
  for (const o of stack) {
    push(o.line, 0, lines[o.line].length, 'error', 'container/unclosed', `":::${o.name}" is never closed. Add a line with ${':'.repeat(o.len)} after its content.`,
      containerCloseFix(lines, o.line, o.len, fence, mathStart));
  }

  if (firstH1 && typeof fm.data.title === 'string' && firstH1.text.trim() === fm.data.title.trim()) {
    wholeLine(firstH1.line, 'hint', 'frontmatter/duplicate-title',
      'The front matter title is already rendered as the document heading; this "# heading" duplicates it.');
  }

  for (const d of multiLine) checkDirective({ line: d.line, text: withoutCode(lines[d.line]), push: pushText, spec, fileExists: options.fileExists, isTaskLine }, d, fm.data);
  checkTablePipes(text, lines, push);
  let rendered: RenderResult | undefined;
  const getRendered = () => (rendered ??= renderSmd(text, { readFile: options.readFile }));
  checkLinks(text, pushText, options, { index: sites, rendered: getRendered });
  checkIncludes(text, push, options);
  // Documents that id attributes and `:ref` name (`other.smd#R1`), each read once.
  const others = otherDocuments(options);
  checkFigures(text, lines, fm.bodyStartLine, pushText, { included: () => includedFigureIds(text, options.readFile, getRendered), others, sites });
  checkDuplicateIds(text, lines, pushText);
  checkTaskIds(getTasks(), lines, pushText);
  checkIdAttributes(idAttrBlocks, pushText, others, sites);
  if (spec >= 2) checkTaskDepends(text, getTasks(), lines, pushText, sites);
  checkDependencies(text, lines, idAttrBlocks, pushText, options.today);
  if (hasReviewBlocks(text)) checkReview(text, lines, fm.data, push);
  checkSemanticTags(text, lines, pushText, { today: options.today, fileExists: options.fileExists, spec });
  checkEvidence(text, lines, pushText, options.today);
  checkFootnotes(text, pushText);
  // Release headings and glossary terms are read with their `{{name}}` values in, as they render.
  const expanded = lines.map((l) => substituteLine(l, fm.data));
  const terms = checkGlossary({ lines, expanded, spec }, fm.bodyStartLine, push, () => includedTermIds(text, options.readFile, getRendered));
  checkTermIds(terms, text, lines, fm.bodyStartLine, push);
  for (const block of findChangelogs(expanded, fm.bodyStartLine, spec)) checkChangelog(block.entries, lines, push);
  for (const quote of findQuotes(lines, fm.bodyStartLine, spec)) checkQuote(quote, lines[quote.line], push);
  checkVariables(lines, fm.data, pushText, getVariables);
  checkAgentInSkipped(text, lines, fm.bodyStartLine, push);
  checkCautionAlerts(text, lines, push);
  checkRulesForPeople(text, lines, fm.bodyStartLine, push);

  let result = applySuppressions(text, diagnostics);
  if (options.rules) result = applyRuleSettings(result, options.rules);
  return result.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Is a place in the body inside code or math? */
type InLiteral = (line: number, column: number) => boolean;

/**
 * Where nothing is syntax, as rendering, the agent view and `smd to-md` read the document: the lines of code and
 * display math (literalLines) and `$inline math$` on the other lines (mathOnLine: math may run on from one line to
 * the next). Found on the first ask.
 */
function literalText(text: string, lines: string[], bodyStart: number): InLiteral {
  let literal: Set<number> | undefined;
  let multiLine: InlineMathLines | undefined;
  const math = new Map<number, ReadonlyArray<[number, number]>>();
  const mathOn = (line: number) => {
    const spans = math.get(line) ?? mathOnLine(multiLine ??= inlineMathLines(text), line, lines[line] ?? '');
    math.set(line, spans);
    return spans;
  };
  return (line, column) => {
    if (line < bodyStart) return false;
    literal ??= literalLines(text);
    return literal.has(line) || mathOn(line).some(([start, end]) => column >= start && column < end);
  };
}

/** `push` for the checks of text: what starts inside code or math is not reported. */
function outsideLiteral(push: Push, inLiteral: InLiteral): Push {
  return (line, column, ...rest) => {
    if (!inLiteral(line, column)) push(line, column, ...rest);
  };
}
type WholeLine = (line: number, severity: Severity, code: string, message: string) => void;
type MarkKey = (key: string, severity: Severity, code: string, message: string, fix?: FrontMatterFix) => void;

/** A front matter key outside the schema, with a rename to the close standard key when there is one. */
function unknownKey(key: string, l: number, lines: string[], push: Push): void {
  const hint = suggest(key, Object.keys(FRONTMATTER_SCHEMA.properties));
  // Only offer the rename where the key is written as-is; never rewrite the `---` line.
  const found = l > 0;
  push(l, 0, found ? key.length : lines[0].length, 'hint', 'frontmatter/unknown-key',
    `"${key}" is not a standard front matter key${hint ? ` — did you mean "${hint}"?` : '.'} It is kept as custom metadata.`,
    hint && found ? { line: l, column: 0, endColumn: key.length, replacement: hint, title: `Change to "${hint}"` } : undefined);
}

/** Status values whose documents are not expected to be kept up to date. */
const RETIRED_STATUS = ['archived', 'deprecated'];

/** Front matter checks, driven by FRONTMATTER_SCHEMA. Keys outside the schema are custom metadata. */
function checkFrontMatter(
  data: Record<string, unknown>, lines: string[], end: number, push: Push, options: ValidateOptions, getVariables: () => readonly VariableUse[],
): void {
  // The line that starts with `key:`, or 0 (the opening `---`) when YAML wrote it differently,
  // e.g. `"quoted":` or `[a]:`. Keys are escaped, since any text can be a YAML key.
  const keyLine = (key: string) => {
    const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
    for (let i = 1; i < end; i++) if (re.test(lines[i])) return i;
    return 0;
  };
  const markKey: MarkKey = (key, severity, code, message, fix) => {
    const l = keyLine(key);
    push(l, 0, lines[l]?.length ?? key.length, severity, code, message, fix?.(lines, l, key, String(data[key])));
  };

  if (data.smd !== undefined) {
    checkSmdVersion(data.smd, keyLine('smd'), lines, push);
  }

  // Custom keys the body shows with `{{key}}` are meant: no unknown-key hint for them.
  const shown = new Set(getVariables().map((v) => v.name.split('.')[0]));
  for (const [key, value] of Object.entries(data)) {
    const prop = frontMatterProperty(key);
    if (!prop) {
      if (!shown.has(key)) unknownKey(key, keyLine(key), lines, push);
      continue;
    }
    if (key === 'smd' || key === 'lang' || value === undefined || value === null) continue;
    if (key === 'accent') {
      if (!resolveColor(String(value))) markKey(key, 'error', 'frontmatter/accent', `Invalid accent color "${value}".`, fixColorValue);
    } else if (prop.enum) {
      // Enumerated values are matched case-insensitively (status always was; the others since 1.10).
      const v = String(value).toLowerCase();
      if (!prop.enum.map((e) => String(e).toLowerCase()).includes(v)) {
        const code = key === 'status' ? 'frontmatter/status' : key === 'audience' ? 'frontmatter/audience' : 'frontmatter/value';
        markKey(key, 'warning', code, `Unknown ${key} "${value}". Use one of: ${prop.enum.join(', ')}.`, fixEnumValue(prop.enum.map(String)));
      }
    } else if (prop.anyOf?.some((a) => a.type === 'array')) {
      if (!Array.isArray(value) && typeof value !== 'string') markKey(key, 'warning', 'frontmatter/type', `"${key}" should be a list, e.g. ${key}: [a, b].`);
    } else if (prop.type === 'boolean') {
      if (typeof value !== 'boolean') markKey(key, 'warning', 'frontmatter/type', `"${key}" should be true or false.`, fixBooleanValue);
    } else if (prop.format === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}/.test(String(value))) markKey(key, 'warning', 'frontmatter/date', `"${key}" should be a date like 2026-09-26.`, fixDateValue);
    } else if (prop.type === 'object') {
      // A mapping (views), checked on its own (see taskViewProblems).
    } else if (typeof value === 'object') {
      markKey(key, 'warning', 'frontmatter/type', `"${key}" should be a single value, not a list or a mapping.`);
    }
  }

  checkLanguage(data.lang, markKey);

  // Stale documents: `updated` long ago on a document that is still live.
  const staleAfter = options.staleAfterDays ?? 180;
  const updated = typeof data.updated === 'string' ? data.updated.slice(0, 10) : '';
  if (staleAfter > 0 && /^\d{4}-\d{2}-\d{2}$/.test(updated) && !RETIRED_STATUS.includes(String(data.status ?? '').toLowerCase())) {
    const today = todayOf(options);
    const days = Math.floor((Date.parse(today) - Date.parse(updated)) / 86_400_000);
    if (days > staleAfter) {
      markKey('updated', 'info', 'frontmatter/stale',
        `Last updated ${days} days ago (more than ${staleAfter}). Review the document and bump "updated", or set "status: archived".`);
    }
  }
}

/** `lang`: a language tag the renderer has labels for. Anything else is only information: labels render in English. */
function checkLanguage(value: unknown, markKey: MarkKey): void {
  if (value === undefined || value === null) return;
  const supported = `Supported: ${SUPPORTED_LANGUAGES.join(', ')}.`;
  const tag = languageTag(value);
  if (!tag) {
    markKey('lang', 'info', 'frontmatter/lang', `"lang" should be a language tag such as de or pt-BR; labels render in English. ${supported}`);
  } else if (!matchLanguage(tag)) {
    markKey('lang', 'info', 'frontmatter/lang', `No labels for language "${tag}" yet; they render in English. ${supported}`);
  }
}

/**
 * Close an unclosed container at the end of the document, unless a code block or `$$` math is still open there:
 * it would swallow the closing line, so that one is fixed first.
 */

/**
 * The `$$` lines that open multi-line display math that no later line closes (since 2.0, in both versions). Rendering
 * reads such a line as text that opens nothing, so the lines after it are not math: the body checks read them as
 * usual (containers, headings, inline syntax), and the `$$` line gets `math/unclosed`. Code fences are skipped as
 * the body checks skip them, also inside math, so a fence is a fence whether math is open or not. Hence once one
 * opener is never closed, no line after it closes math, and every later multi-line opener is unclosed too.
 */
function unclosedMathLines(lines: readonly string[], start: number, _spec: SpecVersion, inCode: (line: number) => boolean): Set<number> {
  const opensBlock = (i: number) => {
    const trimmed = lines[i].trim();
    return trimmed.startsWith('$$') && !inCode(i) && mathOpener(trimmed) === 'block';
  };
  const unclosed = new Set<number>();
  let open = -1;
  outsideFences(lines, start, (i) => {
    if (open < 0) {
      if (opensBlock(i)) open = i;
    } else if (closesDisplayMath(lines[i], columnIndent(lines[open] ?? '') + 3)) {
      open = -1;
    }
  });
  if (open < 0) return unclosed;
  unclosed.add(open);
  outsideFences(lines, open + 1, (i) => {
    if (opensBlock(i)) unclosed.add(i);
  });
  return unclosed;
}

/** Visit each line from `start` that is not in a code fence or a fence line itself, as the body checks find fences. */
function outsideFences(lines: readonly string[], start: number, visit: (line: number) => void): void {
  let fence: { char: string; len: number } | null = null;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (closesFenceLine(line, fence.char, fence.len)) fence = null;
      continue;
    }
    const open = codeFenceOpen(line);
    if (open) fence = { char: open.char, len: open.len };
    else visit(i);
  }
}

function containerCloseFix(lines: string[], line: number, len: number, fence: object | null, mathStart: number): Fix | undefined {
  return fence || mathStart >= 0 ? undefined : closeAtEndFix(lines, line, ':'.repeat(len));
}

function mathOpener(trimmed: string): 'line' | 'block' | null {
  return displayMathOpener(trimmed);
}

/** A closing fence: its zero-based line, its indentation and its colon count. */
interface Closer { line: number; indent: number; colons: number }

function closeContainer(stack: OpenContainer[], closer: Closer, at: { lines: string[]; push: Push }): void {
  const { line, indent, colons } = closer;
  const closed = closeContainers(stack, colons, 2, (o) => o.len);
  const own = closed.at(-1);
  if (!own) {
    at.push(line, 0, at.lines[line]?.length ?? 1, 'warning', 'container/stray-close', `Closing "${':'.repeat(colons)}" has no matching opening container.`);
    return;
  }
  for (const inner of closed.slice(0, -1)) {
    const fence = ':'.repeat(inner.len);
    at.push(inner.line, 0, at.lines[inner.line].length, 'warning', 'container/unclosed',
      `"${fence}${inner.name}" has no closing fence of its own: the "${':'.repeat(colons)}" on line ${line + 1} closes "${':'.repeat(own.len)}${own.name}" on line ${own.line + 1}, and this container with it. Add a line with ${fence} where its content ends.`,
      /^\s/.test(at.lines[inner.line]) ? undefined : { line, column: 0, endColumn: 0, replacement: `${fence}\n`, title: `Add "${fence}" before line ${line + 1}` });
  }
  if (own.len === colons) return;
  const fence = ':'.repeat(own.len);
  at.push(line, indent, indent + colons, 'warning', 'container/colons',
    `This closing fence has ${colons} colons, and no open container has as many, so it closes the innermost one, "${fence}${own.name}" on line ${own.line + 1}, which has ${own.len}. Write it with ${own.len} colons.`,
    { line, column: indent, endColumn: indent + colons, replacement: fence, title: `Change to "${fence}"` });
}

/** Builds the fix for a front matter value on line `line`, if one is unambiguous. */
type FrontMatterFix = (lines: string[], line: number, key: string, value: string) => Fix | undefined;

const fixEnumValue = (allowed: string[]): FrontMatterFix => (lines, line, key, value) =>
  frontMatterValueFix(lines, line, key, value, uniqueSuggestion(value, allowed));

const fixColorValue: FrontMatterFix = (lines, line, key, value) => frontMatterValueFix(lines, line, key, value, namedColor(value));

const fixDateValue: FrontMatterFix = (lines, line, key, value) => frontMatterValueFix(lines, line, key, value, normalizeDate(value));

/** `toc: "true"` or `toc: yes` → `toc: true` (unquoted). */
const fixBooleanValue: FrontMatterFix = (lines, line, key, value) =>
  frontMatterValueFix(lines, line, key, value, booleanValue(value), true);

/** The named color a misspelled color word meant, e.g. "bleu" or "Blue" → "blue". Never for #hex or rgb(). */
function namedColor(value: string): string | undefined {
  return /^[a-z]+$/i.test(value) ? uniqueSuggestion(value, NAMED_COLORS) : undefined;
}

/** Values of the single-word style keys, for fixing typos such as {weight=bld}. */
const STYLE_CHOICES: Record<string, readonly string[]> = {
  size: Object.keys(SIZE_VALUES), weight: Object.keys(WEIGHT_VALUES), font: Object.keys(FONT_VALUES), align: ALIGN_VALUES,
};
const COLOR_KEYS = new Set(['color', 'bg', 'border']);

/** Fix a misspelled style value in the attribute list in `text[start, end)`. `style` takes several words and is left alone. */
function styleFix(line: number, text: string, start: number, end: number, problem: AttrProblem): Fix | undefined {
  const { key = '', value = '' } = problem;
  const choices = own(STYLE_CHOICES, key) ?? [];
  const replacement = COLOR_KEYS.has(key) ? namedColor(value) : uniqueSuggestion(value, choices);
  return attrValueFix(line, text, start, end, key, value, replacement);
}

/** Replace a directive's `[content]`, e.g. :priority[hgh] → :priority[high]. */
function contentFix(line: number, text: string, col: number, name: string, content: string, replacement: string | undefined): Fix | undefined {
  const start = col + 1 + name.length;
  return replaceOnceFix(line, text, start, text.indexOf(']', start) + 1, content, replacement);
}

/** A due date written year-first with other separators or without zero padding, when that makes it valid. */
function dueDate(content: string): string | undefined {
  const date = normalizeDate(content);
  return date && dueState(date) !== 'invalid' ? date : undefined;
}

/**
 * Attributes a container doesn't take: `attrs/unknown`, with a fix when one accepted name is close. `priority` on
 * `:::agent`, removed in 2.0, is reported on the attribute itself with a fix that removes it.
 */
function checkUnknownAttrs(info: ContainerInfo, allowed: Set<string>, line: number, nameStart: number, nameEnd: number, push: Push, raw: string): void {
  const keys = Object.keys(info.attrs.values);
  // A container with title text is never offered `title`: both together are a container/title-conflict error.
  const names = [...allowed, ...Object.keys(STYLE_KEYS)].filter((k) => k !== 'title' || !info.title);
  for (const key of keys) {
    if (allowed.has(key) || isStyleKey(key)) continue;
    if (info.name === 'agent' && key === 'priority' && removedAgentPriority(line, raw, nameEnd, push)) continue;
    push(line, nameStart, nameEnd, 'warning', 'attrs/unknown', `Unknown attribute "${key}" on ":::${info.name}".`,
      attrKeyFix(line, raw, nameEnd, raw.length, key, names, keys));
  }
}

function checkContainer(
  info: NonNullable<ReturnType<typeof parseContainerInfo>>,
  line: number, nameStart: number, nameEnd: number, parent: string | undefined, push: Push, raw: string,
): void {
  // Own names only: `:::constructor` is an unknown container.
  const spec = own(CONTAINERS, info.name);
  if (!spec) {
    const hint = suggest(info.name, Object.keys(CONTAINERS));
    push(line, nameStart, nameEnd, 'warning', 'container/unknown',
      `Unknown container ":::${info.name}"${hint ? ` — did you mean ":::${hint}"?` : '.'} It will render as a plain box.`,
      hint ? { line, column: nameStart, endColumn: nameEnd, replacement: hint, title: `Change to ":::${hint}"` } : undefined);
    return;
  }
  if (info.attrsError) attrSyntax(push, { line, column: nameEnd, end: nameEnd + 1 }, raw.slice(nameEnd + 1), `:::${info.name}`, info.attrsError);
  if (spec.parent && parent !== spec.parent) {
    push(line, nameStart, nameEnd, 'warning', 'container/parent',
      `":::${info.name}" should be placed directly inside "::::${spec.parent}".`);
  }
  checkUnknownAttrs(info, new Set([...(spec.attrs ?? []), 'title']), line, nameStart, nameEnd, push, raw);
  for (const p of attrsToStyle(info.attrs, true).problems) {
    push(line, nameStart, nameEnd, p.severity, 'attrs/value', p.message, styleFix(line, raw, nameEnd, raw.length, p));
  }
  // Every enumerated value, `:::figure{kind}` included (its own `figure/kind` warning until 2.0).
  for (const [key, allowed] of Object.entries(spec.values ?? {})) {
    const v = info.attrs.values[key];
    if (v !== undefined && !allowed.some((a) => a.toLowerCase() === v.toLowerCase())) {
      const hint = suggest(v, allowed);
      push(line, nameStart, nameEnd, valueSeverity(`:::${info.name}`, key), 'attrs/value', `Invalid ${key} "${v}" on ":::${info.name}"${hint ? ` — did you mean "${hint}"?` : '.'} Use one of: ${allowed.join(', ')}.`,
        attrValueFix(line, raw, nameEnd, raw.length, key, v, uniqueSuggestion(v, allowed)));
    }
  }
  for (const key of spec.required ?? []) {
    if (info.attrs.values[key] === undefined) {
      const example = info.name === 'api' ? ':::api{method=GET path="/v1/items"}' : `{${key}=…}`;
      push(line, nameStart, nameEnd, 'error', 'attrs/required', `":::${info.name}" needs a ${key} attribute, e.g. ${example}.`);
    }
  }
  checkContainerDatesAndFormats(info, line, nameStart, nameEnd, push, raw);
  const width = info.attrs.values.width;
  if (info.name === 'column' && width && !/^\d+(\.\d+)?%?$/.test(width)) {
    push(line, nameStart, nameEnd, 'error', 'attrs/value', `Invalid column width "${width}". Use a percentage (30%) or a ratio (2).`);
  }
  if (info.name === 'card' && info.attrs.values.accent && !resolveColor(info.attrs.values.accent)) {
    push(line, nameStart, nameEnd, 'error', 'attrs/value', `Invalid accent color "${info.attrs.values.accent}".`,
      attrValueFix(line, raw, nameEnd, raw.length, 'accent', info.attrs.values.accent, namedColor(info.attrs.values.accent)));
  }
}

const CONTAINER_DATE_KEYS: Readonly<Record<string, readonly string[]>> = {
  decision: ['date'],
  evidence: ['date'],
  comment: ['date', 'on'],
  suggestion: ['date', 'on'],
  question: ['due', 'on'],
  assumption: ['review-by'],
  milestone: ['target'],
};

function checkContainerDatesAndFormats(
  info: ContainerInfo, line: number, nameStart: number, nameEnd: number, push: Push, raw: string,
): void {
  for (const key of own(CONTAINER_DATE_KEYS, info.name) ?? []) {
    const val = info.attrs.values[key];
    if (val !== undefined && !isIsoDate(val)) {
      const norm = normalizeDate(val);
      const fixed = norm && isIsoDate(norm) ? norm : undefined;
      push(line, nameStart, nameEnd, 'warning', 'attrs/value', `"${key}" should look like 2026-09-26.`,
        attrValueFix(line, raw, nameEnd, raw.length, key, val, fixed));
    }
  }
  if (info.name === 'metrics' && info.attrs.values.columns !== undefined && !/^[1-6]$/.test(info.attrs.values.columns.trim())) {
    push(line, nameStart, nameEnd, 'error', 'attrs/value',
      `Invalid columns "${info.attrs.values.columns}" on ":::metrics". Use a whole number from 1 to 6.`);
  }
  if (info.name === 'incident') {
    for (const key of ['detected', 'mitigated', 'resolved'] as const) {
      const val = info.attrs.values[key];
      if (val !== undefined && parseIncidentTimestamp(val) === undefined) {
        push(line, nameStart, nameEnd, 'warning', 'attrs/value',
          `"${key}" on ":::incident" should be an ISO timestamp like 2026-11-20T00:05Z.`);
      }
    }
  }
}

/** A line with inline code blanked out, so its contents are never treated as syntax. */
const withoutCode = maskCodeSpans;

/**
 * The inline checks of one line. `ending` is the part of a directive that runs on from the lines above and ends here
 * (see multiLineDirectives): it is checked whole, so its `]{…}` is not a styled span.
 */
function checkInline(
  raw: string, line: number, push: Push,
  read: { variables: Variables; spec: SpecVersion; fileExists?: (p: string) => boolean; isTaskLine?: (line: number) => boolean },
  ending?: [number, number],
): void {
  const text = withoutCode(raw);
  const { spec, fileExists, isTaskLine } = read;

  const at: InlineAt = { line, text, push, spec, fileExists, isTaskLine };

  // :directive[content]{attrs}; any case in spec v2, where `:Badge[x]` is `:badge[x]` (RFC proposal 11)
  const directiveSpans: Array<[number, number]> = ending ? [[ending[0] - 1, ending[1]]] : [];
  for (const m of text.matchAll(spec >= 2 ? DIRECTIVE_USE_V2 : DIRECTIVE_USE_V1)) {
    if (!m[3] && !m[4]) continue;
    const col = m.index + m[1].length;
    const end = col + m[0].length - m[1].length;
    directiveSpans.push([col, end]);
    checkDirective(at, { name: directiveName(m[2], spec), col, end, content: m[3], attrList: m[4] }, read.variables);
  }
  checkStyledSpans(at, directiveSpans);
  checkInlineAttrLists(raw, text, line, push);
}

/** `:name[content]{attrs}` on a line: the name in lower case in spec v1, in any case in spec v2. */
const DIRECTIVE_USE_V1 = /(^|[\s([{>*_~"'-]):([a-z][a-z0-9-]*)(\[[^\]\n]*\])?(\{[^{}\n]*\})?/g;
const DIRECTIVE_USE_V2 = /(^|[\s([{>*_~"'-]):([A-Za-z][A-Za-z0-9-]*)(\[[^\]\n]*\])?(\{[^{}\n]*\})?/g;
/** A `:due[date]` on a task line. */
const DUE_V1 = /:due\[(\d{4}-\d{2}-\d{2})\]/;
const DUE_V2 = /:due\[(\d{4}-\d{2}-\d{2})\]/i;

/** A directive's name as rendering reads it: as written in spec v1, lower-cased in spec v2. */
const directiveName = (name: string, spec: SpecVersion) => (spec >= 2 ? name.toLowerCase() : name);

/**
 * The inline directives whose text runs over several lines (`:badge[foo` on one line, `bar]{color=green}` on the
 * next), as rendering reads them (see inlineItemLines). Each is placed on its last line, from the start of its part
 * there to its end, where its attribute list is.
 */
function multiLineDirectives(text: string, lines: string[], spec: SpecVersion): Array<DirectiveUse & { line: number }> {
  if (!lines.some((l) => l.includes(':') && l.includes('['))) return [];
  const found: Array<DirectiveUse & { line: number }> = [];
  const item = spec >= 2 ? /^:([A-Za-z][A-Za-z0-9-]*)(\[[^\]]*\])?(\{[^{}\n]*\})?$/ : /^:([a-z][a-z0-9-]*)(\[[^\]]*\])?(\{[^{}\n]*\})?$/;
  for (const parts of inlineItemLines(text).values()) {
    for (const { item: { text: source, parts: all }, index } of parts) {
      const m = index === 0 ? item.exec(source) : null;
      const [line, start, end] = all.at(-1)!;
      // A line break in the content reads as a space, as it renders.
      if (m) found.push({ line, name: directiveName(m[1], spec), col: start, end, content: m[2]?.replaceAll('\n', ' '), attrList: m[3] });
    }
  }
  return found;
}

/** Where an inline check reports: the line, its text with inline code blanked out, the push, and the spec version. */
interface InlineAt {
  line: number;
  text: string;
  push: Push;
  spec: SpecVersion;
  fileExists?: (relativePath: string) => boolean;
  isTaskLine?: (line: number) => boolean;
}

/** One `:name[content]{attrs}` on the line: `content` and `attrList` keep their brackets. */
interface DirectiveUse { name: string; col: number; end: number; content?: string; attrList?: string }

function checkDirective(at: InlineAt, d: DirectiveUse, variables: Variables): void {
  const { line, push } = at;
  // Spec v1 knows only its frozen names (D5); a directive added later is text there.
  const spec = isKnownDirective(d.name, at.spec) ? own(INLINE_DIRECTIVES, d.name) : undefined;
  if (!spec) { unknownDirective(at, d); return; }
  const attrs = d.attrList ? parseAttrs(d.attrList.slice(1, -1)) : null;
  if (d.attrList && !attrs) { attrSyntax(push, { line, column: d.col, end: d.end }, d.attrList, `:${d.name}`, 'Malformed attribute list.'); return; }
  // Checked with front matter variables replaced: :due[{{deadline}}] is the date in "deadline".
  const content = substituteLine(d.content?.slice(1, -1) ?? '', variables).trim();
  const statusDot = d.name === 'status' && Boolean(attrs?.values.color);
  if (spec.content && !content && !statusDot) {
    push(line, d.col, d.end, 'error', 'directive/content', `":${d.name}" needs content in brackets, e.g. ${spec.example}.`);
  }
  if (at.spec >= 2 && d.name === 'depends' && at.isTaskLine && !at.isTaskLine(line)) {
    push(line, d.col, d.end, 'info', 'depends/outside-task',
      '":depends" outside a task list item is shown as text only; put it on a "- [ ] …" task or use depends-on= on the container.');
  }
  checkDirectiveContent(at, d, content, attrs);
  if (attrs) checkDirectiveAttrs(at, d, spec, attrs);
}

/**
 * A name outside the vocabulary. In spec v1 it is text, and only a name that looks intentional is flagged, e.g.
 * ":badg[..]", not "see:[link]". In spec v2 it is a directive that renders its content (RFC proposal 7b): every one
 * is a `directive/unknown` warning, with a fix when a known name is close, and its style attributes are checked as a
 * styled span's are (other keys may be the directive's own, in a tool that knows it).
 */
function unknownDirective(at: InlineAt, d: DirectiveUse): void {
  const { line, push, spec } = at;
  const { name, col, end } = d;
  const hint = suggest(name, spec < 2 ? [...V1_DIRECTIVES] : Object.keys(INLINE_DIRECTIVES));
  const hintNeedsContent = Boolean(hint && own(INLINE_DIRECTIVES, hint)?.content && !d.content);
  const fix: Fix | undefined = hint && !hintNeedsContent ? { line, column: col + 1, endColumn: col + 1 + name.length, replacement: hint, title: `Change to ":${hint}"` } : undefined;
  if (spec < 2) {
    if (hint) push(line, col, end, 'warning', 'directive/unknown', `Unknown inline directive ":${name}" — did you mean ":${hint}"?`, fix);
    return;
  }
  push(line, col, end, 'warning', 'directive/unknown',
    `Unknown inline directive ":${name}"${hint ? ` — did you mean ":${hint}"?` : '.'} It renders as its content, in a plain span.`, fix);
  const attrs = d.attrList ? parseAttrs(d.attrList.slice(1, -1)) : null;
  if (d.attrList && !attrs) { attrSyntax(push, { line, column: col, end }, d.attrList, `:${name}`, 'Malformed attribute list.'); return; }
  for (const p of attrs ? attrsToStyle(attrs).problems : []) push(line, col, end, p.severity, 'attrs/value', p.message, styleFix(line, at.text, col, end, p));
}

function checkDirectiveContent({ line, text, push, fileExists }: InlineAt, { name, col, end }: DirectiveUse, content: string, attrs: Attrs | null): void {
  if (name === 'priority' && content && !PRIORITY_VALUES.some((v) => v.toLowerCase() === content.toLowerCase())) {
    push(line, col, end, 'warning', 'attrs/value', `Unknown priority "${content}". Use one of: ${PRIORITY_VALUES.join(', ')}.`,
      contentFix(line, text, col, name, content, uniqueSuggestion(content, PRIORITY_VALUES)));
  }
  if (name === 'due' && content && dueState(content) === 'invalid') {
    push(line, col, end, 'error', 'attrs/value', `Due date "${content}" should look like 2026-10-15.`, contentFix(line, text, col, name, content, dueDate(content)));
  }
  if (name === 'metric' && !attrs?.values.label) {
    push(line, col, end, 'warning', 'attrs/required', `":metric" should have a label, e.g. :metric[${content || '42%'}]{label="Activation"}.`);
  }
  if (name === 'file' && content && fileExists) {
    const filePath = splitFileRef(content).path;
    if (filePath && !/^[a-z][a-z0-9+.-]+:/i.test(filePath) && !fileExists(filePath)) {
      push(line, col, end, 'warning', 'link/missing-file', `File "${filePath}" does not exist.`);
    }
  }
  if (name === 'http' && content && !/^[1-5]\d\d(?:\s+\S[\s\S]*)?$/.test(content)) {
    push(line, col, end, 'warning', 'attrs/value', '":http" should start with a 3-digit HTTP status code (100–599), e.g. :http[201 Created].');
  }
  if (name === 'sparkline' && content && !isSparklineSeries(content)) {
    push(line, col, end, 'warning', 'attrs/value', '":sparkline" needs at least two comma-separated numbers, e.g. :sparkline[12,15,14,19,24].');
  }
}

function checkDirectiveAttrs(at: InlineAt, d: DirectiveUse, spec: InlineDirectiveSpec, attrs: Attrs): void {
  const keys = Object.keys(attrs.values);
  for (const [key, value] of Object.entries(attrs.values)) checkDirectiveAttr(at, d, spec, { key, value, keys });
  if (d.name === 'progress') checkProgressBasis(at, d, attrs.values);
}

/**
 * A bar's basis (research AF25): a value next to `basis=tasks` is ignored (`progress/basis-value`), and a written
 * percentage should say how it was found (`progress/basis`, a hint, in every spec version so a document validates
 * the same in both).
 */
function checkProgressBasis({ line, push }: InlineAt, { col, end }: DirectiveUse, values: Record<string, string>): void {
  const basis = progressBasis(values);
  const value = values.value;
  if (value === undefined) return;
  const n = Number(value);
  if (basis === 'tasks') {
    push(line, col, end, 'warning', 'progress/basis-value',
      `This bar counts the checked tasks of its section (basis=tasks), so value="${value}" is ignored. Remove the value, or the basis to show the value.`);
  } else if (basis === undefined && Number.isFinite(n) && n >= 0 && n <= 100) {
    push(line, col, end, 'hint', 'progress/basis',
      `Say how ${value}% was found: basis=measured or basis=estimate. Or count the section's checked tasks with basis=tasks, or write value=unknown.`);
  }
}

/** One attribute of a directive: an allowed value, an accepted key, a color, a progress value. */
function checkDirectiveAttr(
  { line, text, push }: InlineAt, { name, col, end }: DirectiveUse, spec: InlineDirectiveSpec, { key, value, keys }: { key: string; value: string; keys: string[] },
): void {
  const allowed = own(spec.values ?? {}, key);
  // Enumerated values are matched in any case, as container values are (`trend=Up` is `up`).
  if (allowed && !allowed.some((a) => a.toLowerCase() === value.toLowerCase())) {
    push(line, col, end, valueSeverity(`:${name}`, key), 'attrs/value', `Invalid ${key} "${value}" for ":${name}". Use one of: ${allowed.join(', ')}.`,
      attrValueFix(line, text, col, end, key, value, uniqueSuggestion(value, allowed)));
  } else if (!spec.attrs.includes(key)) {
    push(line, col, end, 'warning', 'attrs/unknown', `":${name}" does not take "${key}". Accepted: ${spec.attrs.join(', ') || 'none'}.`,
      attrKeyFix(line, text, col, end, key, spec.attrs, keys));
  } else if (key === 'color' && !resolveColor(value)) {
    push(line, col, end, 'error', 'attrs/value', `Invalid color "${value}".`, attrValueFix(line, text, col, end, key, value, namedColor(value)));
  } else if (key === 'value' && !(name === 'progress' && isUnknownValue(value))) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 100) push(line, col, end, 'error', 'attrs/value', `Progress value must be a number from 0 to 100 or unknown, got "${value}".`);
  } else if (name === 'metric' && key === 'series' && !isSparklineSeries(value)) {
    push(line, col, end, 'warning', 'attrs/value', `Invalid series "${value}" for ":metric". Write at least two comma-separated numbers, e.g. series="12,15,19".`);
  }
}

/** `[text]{attrs}` styled spans; the attribute lists that belong to directives are skipped. */
function checkStyledSpans({ line, text, push }: InlineAt, directiveSpans: Array<[number, number]>): void {
  for (const m of text.matchAll(/\]\{([^{}\n]*)\}/g)) {
    const col = m.index! + 1;
    const end = col + m[0].length - 1;
    if (directiveSpans.some(([s, e]) => col > s && col < e)) continue;
    const attrs = parseAttrs(m[1]);
    if (!attrs) { attrSyntax(push, { line, column: col, end }, m[1], 'this styled span', 'Malformed attribute list. Expected {key=value key2="value 2" .class}.'); continue; }
    const keys = Object.keys(attrs.values);
    for (const key of keys) {
      if (!isStyleKey(key)) {
        push(line, col, end, 'warning', 'attrs/unknown', `Unknown style attribute "${key}". Known: color, bg, border, size, weight, font, style.`,
          attrKeyFix(line, text, col, end, key, Object.keys(STYLE_KEYS), keys));
      }
    }
    for (const p of attrsToStyle(attrs).problems) push(line, col, end, p.severity, 'attrs/value', p.message, styleFix(line, text, col, end, p));
  }
}

/**
 * Links, images, reference definitions, HTML href/src and `related:` entries must resolve: `#anchor` to an
 * id in this document, relative paths to existing files and `file.smd#anchor` to an id in that file.
 * File checks run only when `fileExists` is given; anchors in other files also need `readFile`.
 */
function checkLinks(
  text: string,
  push: Push,
  options: ValidateOptions,
  shared?: { index?: () => DocumentIds; rendered?: () => RenderResult },
): void {
  const { links, references, definitions } = findLinks(text);
  let ownIds: Set<string> | undefined;
  const otherIds = new Map<string, Set<string> | undefined>();
  const otherTexts = new Map<string, string>();
  const idsIn = (path: string): Set<string> | undefined => {
    if (!otherIds.has(path)) {
      const other = options.readFile?.(path);
      if (other !== undefined) otherTexts.set(path, other);
      otherIds.set(path, other === undefined ? undefined : anchorIds(other));
    }
    return otherIds.get(path);
  };

  // `:::include` files have their own checks (includeCheck.ts).
  for (const link of links.filter((l) => l.kind !== 'include')) {
    const parts = splitTarget(link.target);
    if (!parts) continue;
    const { line, column } = link;
    const end = column + link.target.length;
    if (!parts.path) {
      if (!parts.anchor) continue;
      ownIds ??= documentIds(text, options.readFile, shared);
      if (!ownIds.has(parts.anchor)) {
        unresolvedAnchor({ anchor: parts.anchor, ids: ownIds, text, where: 'in this document', target: link.target, line, column, end }, push);
      } else ambiguousAnchor(parts.anchor, idOwners(text).get(parts.anchor), 'in this document', { line, column, end }, push);
      continue;
    }
    if (!options.fileExists) continue;
    if (!options.fileExists(parts.path)) {
      const where = link.kind === 'related' ? ' (listed in "related")' : '';
      push(line, column, end, 'warning', 'link/missing-file', `"${parts.path}" does not exist${where}.`);
      continue;
    }
    if (parts.anchor && isDocumentPath(parts.path)) {
      const ids = idsIn(parts.path);
      if (ids && !ids.has(parts.anchor)) {
        unresolvedAnchor({ anchor: parts.anchor, ids, text: otherTexts.get(parts.path) ?? '', where: `in "${parts.path}"`, target: link.target, line, column, end }, push);
      } else if (ids) ambiguousAnchor(parts.anchor, idOwners(otherTexts.get(parts.path) ?? '').get(parts.anchor), `in "${parts.path}"`, { line, column, end }, push);
    }
  }

  for (const ref of references) {
    if (!definitions.has(ref.label)) {
      push(ref.line, ref.column, ref.endColumn, 'warning', 'link/undefined-reference',
        `No definition for the reference "[${ref.label}]". Add a line like "[${ref.label}]: https://…" or use an inline link.`);
    }
  }
}

/**
 * Footnotes: every `[^label]` needs a definition, and each definition a reference and a label of its own.
 * Without any definition in the document, `[^x]` is as likely plain text (a regex class such as `[^a-z]`),
 * so an undefined reference is only `info` then.
 */
function checkFootnotes(text: string, push: Push): void {
  const { definitions, references } = findFootnotes(text);
  const defined = new Map<string, FootnoteDefinition>();
  for (const d of definitions) {
    const first = defined.get(d.label);
    if (first) {
      push(d.line, d.column, d.endColumn, 'warning', 'footnote/duplicate',
        `Footnote "[^${d.raw}]" is already defined on line ${first.line + 1}; this definition is ignored.`);
    } else {
      defined.set(d.label, d);
    }
  }
  const labels = [...defined.values()].map((d) => d.raw);
  for (const r of references) {
    if (!defined.has(r.label)) undefinedFootnote(r, labels, push);
  }
  const used = new Set(references.map((r) => r.label));
  for (const d of defined.values()) {
    if (!used.has(d.label)) {
      push(d.line, d.column, d.endColumn, 'info', 'footnote/unused', `Footnote "[^${d.raw}]" is never referenced, so it is not shown.`);
    }
  }
}

function undefinedFootnote(ref: FootnoteReference, labels: string[], push: Push): void {
  const hint = uniqueSuggestion(ref.raw, labels);
  const column = ref.column + 2;
  push(ref.line, ref.column, ref.endColumn, labels.length ? 'warning' : 'info', 'footnote/undefined',
    `No definition for the footnote "[^${ref.raw}]"${hint ? ` — did you mean "[^${hint}]"?` : '.'} Add a line like "[^${ref.raw}]: …"; until then it shows as plain text.`,
    hint ? { line: ref.line, column, endColumn: column + ref.raw.length, replacement: hint, title: `Change to "[^${hint}]"` } : undefined);
}

/** A link's `#anchor` that no id of its document matches. */
interface UnresolvedAnchor {
  anchor: string;
  ids: Set<string>;
  /** The linked document. */
  text: string;
  /** "in this document" or `in "file.smd"`. */
  where: string;
  target: string;
  line: number;
  column: number;
  end: number;
}

/**
 * An anchor that is the GitHub id of a heading (`#foo_bar` for `## foo_bar`, whose id is `#foobar`) works on GitHub
 * but not in the rendered HTML: `info`, with a fix to the heading's own id. Any other is `link/missing-anchor`.
 */
function unresolvedAnchor(link: UnresolvedAnchor, push: Push): void {
  const { anchor, target, line, column, end } = link;
  const heading = aliasedHeading(link.text, anchor);
  if (!heading) {
    missingAnchor(anchor, link.ids, link.where, target, line, column, end, push);
    return;
  }
  const fixed = target.slice(0, target.indexOf('#') + 1) + heading.slug;
  push(line, column, end, 'info', 'link/github-anchor',
    `"#${anchor}" is the id GitHub gives the heading "${heading.text}" ${link.where}; its Semantic Markdown id is "#${heading.slug}". The link works on GitHub, but not in the preview or rendered HTML.`,
    { line, column, endColumn: end, replacement: fixed, title: `Change to "${fixed}"` });
}

/**
 * A link to an id that two or more blocks give resolves to none of them (research contract, semantic tags R17), though
 * a browser would go to the first: `link/ambiguous-anchor`.
 */
function ambiguousAnchor(
  anchor: string, owners: readonly IdBlock[] | undefined, where: string, at: { line: number; column: number; end: number }, push: Push,
): void {
  if (!owners || owners.length < 2) return;
  push(at.line, at.column, at.end, 'warning', 'link/ambiguous-anchor',
    `"#${anchor}" is the id of ${owners.length} blocks ${where} (lines ${listLines(owners)}), so the link resolves to none of them. Give each block its own id.`);
}

/** "6 and 8", "6, 8 and 12": one-based lines, with the file for a line of an included file ("6 and 3 of inc.smd"). */
function listLines(owners: ReadonlyArray<{ line: number; file?: string }>): string {
  const lines = owners.map((o) => (o.file ? `${o.line + 1} of ${o.file}` : String(o.line + 1)));
  return lines.length > 1 ? `${lines.slice(0, -1).join(', ')} and ${lines[lines.length - 1]}` : lines.join('');
}

/**
 * An attribute list that does not parse: `id/grammar` for each id in it the grammar rejects (idGrammar.ts), naming the
 * character, the construct and the rule; otherwise `attrs/syntax` with `message`. `list` is the list as written from
 * its opening brace or first item, and may run on past its closing brace.
 */
function attrSyntax(push: Push, at: Place, list: string, construct: string, message: string): void {
  const from = list.startsWith('{') ? 1 : 0;
  const close = list.indexOf('}', from);
  const rejected = rejectedIds(list.slice(from, close < 0 ? undefined : close));
  if (!rejected.length) {
    push(at.line, at.column, at.end, 'error', 'attrs/syntax', message);
    return;
  }
  for (const { written, char } of rejected) push(at.line, at.column, at.end, 'error', 'id/grammar', idGrammarMessage(written, char, construct));
}

/** The id written in a line's trailing `{#…}` after a space, with the columns of the braces; undefined without one. */
function trailingIdList(line: string): { written: string; column: number; end: number } | undefined {
  const end = line.trimEnd();
  const open = end.lastIndexOf('{#');
  if (open < 1 || !end.endsWith('}') || !/\s/.test(end[open - 1])) return undefined;
  const written = end.slice(open + 2, -1);
  return /[\s{}]/.test(written) ? undefined : { written, column: open, end: end.length };
}

/**
 * A task whose trailing `{#…}` holds an id the grammar rejects: the line keeps it as text (splitTaskId), so the task
 * has no id and references to it name nothing.
 */
function checkTaskIds(tasks: readonly TaskScanLine[], lines: string[], push: Push): void {
  for (const task of tasks) {
    if (task.kind !== 'task' || task.id) continue;
    const list = trailingIdList(lines[task.line] ?? '');
    const char = list ? idProblemChar(list.written) : undefined;
    if (!list || char === undefined) continue;
    push(task.line, list.column, list.end, 'error', 'id/grammar', idGrammarMessage(list.written, char, 'this task'));
  }
}

/**
 * Ids share one namespace per document (semantic tags R13): headings, tasks, containers, figures and raw HTML. Each
 * block after the first that gives an id gets `id/duplicate`, since links and feedback naming it resolve to none of
 * them (R17). Two figures already get `figure/duplicate-id`, as released, so a figure whose earlier owners are all
 * figures is left to that check.
 */
function checkDuplicateIds(text: string, lines: string[], push: Push): void {
  const duplicates = duplicateIds(text);
  if (!duplicates.size) return;
  const figureLines = new Set(parseSmd(text).figures.map((f) => f.line));
  for (const [id, owners] of duplicates) {
    owners.forEach((owner, i) => {
      if (i === 0 || (figureLines.has(owner.line) && owners.slice(0, i).every((o) => figureLines.has(o.line)))) return;
      const raw = lines[owner.line] ?? '';
      const defCol = findIdDefinitionColumn(raw, id);
      const at = defCol !== undefined && raw[defCol - 1] === '#' ? defCol - 1 : defCol ?? raw.indexOf(`#${id}`);
      const spanLen = defCol !== undefined && raw[defCol - 1] !== '#' ? id.length : id.length + 1;
      const [column, end] = at < 0 ? [raw.length - raw.trimStart().length, raw.length] : [at, at + spanLen];
      const subject = owner.heading && !owner.stable ? `This heading's id "${id}", from its text,` : `The id "${id}"`;
      push(owner.line, column, end, 'warning', 'id/duplicate',
        `${subject} is also given on line ${owners[0].line + 1}, so links and feedback naming #${id} resolve to neither. Give each its own id.`);
    });
  }
}

function missingAnchor(
  anchor: string, ids: Set<string>, where: string, target: string,
  line: number, column: number, end: number, push: Push,
): void {
  const hint = suggest(anchor, [...ids]);
  const fixed = hint ? target.slice(0, target.indexOf('#') + 1) + hint : undefined;
  push(line, column, end, 'warning', 'link/missing-anchor',
    `No heading or element with id "${anchor}" ${where}${hint ? ` — did you mean "#${hint}"?` : '.'}`,
    fixed ? { line, column, endColumn: end, replacement: fixed, title: `Change to "${fixed}"` } : undefined);
}

/**
 * Figure ids and `:ref[id]` references; `included` lists the ids of figures brought in by `:::include`. A reference
 * names a figure first (the first with the id, as released), else the one block that gives the id (D4). An id two
 * blocks give names neither: `ref/ambiguous` (R17). `:ref[other.smd#id]` names a block of another document (R19).
 */
function checkFigures(
  text: string, lines: string[], bodyStart: number, push: Push,
  from: { included: () => Set<string>; others: OtherDocuments; sites: () => DocumentIds },
): void {
  const { included, others, sites } = from;
  const { figures, spec } = parseSmd(text);
  const targets = figureTargets(figures);
  for (const f of figures) {
    const first = f.id ? targets.get(f.id) : undefined;
    if (first && first !== f) duplicateFigure(f, first, lines[f.line], push);
  }
  let fromIncludes: Set<string> | undefined;
  const refs = findRefs(lines, bodyStart, spec);
  // Blocks of included files count, and an include's fallback text doesn't once the file is read (t-15).
  const owners = refs.length ? sites().owners : new Map<string, readonly IdSite[]>();
  for (const ref of refs) {
    const target = splitIdRef(ref.id);
    if (target.path) {
      otherDocumentRef(ref, target, lines[ref.line] ?? '', others, push);
      continue;
    }
    if (targets.has(ref.id)) continue;
    const blocks = owners.get(ref.id);
    if (blocks?.length === 1) continue;
    // A figure an include brings in comes before any other block, as rendering resolves it.
    fromIncludes ??= included();
    if (fromIncludes.has(ref.id)) continue;
    if (blocks) ambiguousRef(ref.id, blocks, ':ref', { line: ref.line, column: ref.column, end: ref.endColumn }, push);
    else unknownRef(ref, [...new Set([...targets.keys(), ...fromIncludes, ...owners.keys()])], push);
  }
}

/**
 * Review comments and suggestions (feedback loop RFC): each names its target (`review/for`) against a revision
 * (`review/rev`), an open one whose target changed is stale (`review/stale`), an open one is a hint and an error once
 * the document is approved (`review/open`), and a closed one says who closed it and when (`review/transition`).
 * Answers to questions are not review remarks: they are never `review/open` or `review/stale`.
 */
function checkReview(text: string, lines: string[], data: Record<string, unknown>, push: Push): void {
  const approved = String(data.status ?? '').trim().toLowerCase() === 'approved';
  for (const item of reviewItems(text)) {
    const raw = lines[item.line];
    const at = raw.length - raw.trimStart().length;
    const whole = (severity: Severity, code: string, message: string) => push(item.line, at, raw.length, severity, code, message);
    const name = `:::${item.type}`;
    if (item.target === 'none') whole('warning', 'review/for', `"${name}" has no for=…: name the block it is about by its id.`);
    else if (!item.attrs.rev && item.open) whole('hint', 'review/rev', `"${name}" has no rev=…, so a later change to ${item.for ?? 'its target'} can't be detected (smd review rebase records it).`);
    if (item.open && !item.answer && item.stale) {
      whole('warning', 'review/stale', `"${name}" is stale: ${item.for} changed since it was written (rev ${item.attrs.rev}, now ${item.currentRev}). Read it again, then rebase or close the ${item.type}.`);
    }
    if (item.open && !item.answer) {
      whole(approved ? 'error' : 'hint', 'review/open', approved
        ? `Open ${item.type} in an approved document: resolve it, or set the status back to review.`
        : `Open ${item.type}${item.for ? ` on ${item.for}` : ''}.`);
    }
    if (!item.open && (!item.attrs.by || !item.attrs.on)) {
      whole('warning', 'review/transition', `"${name}" is ${item.status} without by=… and on=…: say who did it and when.`);
    }
  }
}

/** A container whose attributes name blocks by id (see ID_ATTRIBUTES). */
interface IdAttrBlock { line: number; raw: string; info: ContainerInfo }

/**
 * Every id an id attribute names (`verifies=R1,R2`, `applies-to=C1`) is the id of exactly one block of this document:
 * `ref/unknown` when it names nothing (R16), with a fix to the closest id, and `ref/ambiguous` when two blocks give it
 * (R17). An id in another document (`other.smd#R1`) is checked in that document, as links are (R19).
 */
function checkIdAttributes(blocks: readonly IdAttrBlock[], push: Push, others: OtherDocuments, sites: () => DocumentIds): void {
  if (!blocks.length) return;
  const owners = sites().owners;
  const known = [...owners.keys()];
  for (const { line, raw, info } of blocks) {
    for (const [key, names] of Object.entries(ID_ATTRIBUTES)) {
      const value = info.attrs.values[key];
      if (value === undefined || !names.includes(info.name)) continue;
      for (const id of idList(value)) {
        const [column, end] = idColumns(raw, key, id);
        const target = splitIdRef(id);
        if (target.path) {
          otherDocumentAttr({ target, written: id, key, name: info.name, at: { line, column, end }, others, push });
          continue;
        }
        const found = owners.get(id);
        if (found && found.length > 1) ambiguousRef(id, found, key, { line, column, end }, push);
        else if (!found) unknownIdAttr(id, key, info.name, known, { line, column, end }, push);
      }
    }
  }
}

/**
 * Every id a task's `:depends[…]` names (spec v2) is the id of exactly one block, as an id attribute's is: `ref/unknown`
 * when it names nothing, with a fix to the closest id, and `ref/ambiguous` when two blocks give it. Ids resolve through
 * included content, as a read resolves them. An id in another document is left to the reads that follow it.
 */
function checkTaskDepends(text: string, tasks: readonly TaskScanLine[], lines: string[], push: Push, sites: () => DocumentIds): void {
  if (!/:depends\[/i.test(text)) return;
  const owners = sites().owners;
  for (const task of tasks) {
    if (task.kind !== 'task') continue;
    const raw = lines[task.line] ?? '';
    for (const id of dependsOnLine(raw).filter((written) => !splitIdRef(written).path)) {
      const found = owners.get(id);
      const [column, end] = dependsColumns(raw, id);
      if (found && found.length > 1) ambiguousRef(id, found, ':depends', { line: task.line, column, end }, push);
      else if (!found) unknownDepends(id, [...owners.keys()], { line: task.line, column, end }, push);
    }
  }
}

function unknownDepends(id: string, known: string[], at: Place, push: Push): void {
  const hint = suggest(id, known);
  push(at.line, at.column, at.end, 'warning', 'ref/unknown',
    `No block with id "${id}" in this document, so :depends on this task names nothing${hint ? ` — did you mean "${hint}"?` : '.'}`,
    hint ? { line: at.line, column: at.column, endColumn: at.end, replacement: hint, title: `Change to "${hint}"` } : undefined);
}

/**
 * `depends-on` and `supersedes` chains that return to their start (`depends/cycle`), and accepted decisions that depend
 * on a superseded one (`decision/depends-superseded`), from the graph (filtering G7). Only read when the document
 * has such an edge.
 */
function checkDependencies(text: string, lines: string[], blocks: readonly IdAttrBlock[], push: Push, today?: string): void {
  const typed = blocks.some((b) => b.info.attrs.values['depends-on'] !== undefined || b.info.attrs.values.supersedes !== undefined);
  if (!typed && !/:depends\[/i.test(text)) return;
  for (const p of dependencyProblems(text, today)) {
    const raw = lines[p.line] ?? '';
    const [column, end] = p.key === ':depends' ? dependsColumns(raw, p.id) : idColumns(raw, p.key, p.id);
    push(p.line, column, end, 'warning', p.code, p.message);
  }
}

/**
 * Evidence that a change made outdated (`evidence/stale`, AF28), and requirements that say `status=verified` with no
 * current passing verification to support it (`requirement/verified`, AF26). A person rechecks: neither has a fix.
 */
function checkEvidence(text: string, lines: string[], push: Push, today?: string): void {
  if (!/:{3,}\s*evidence\b/i.test(text) && !/\bstatus\s*=\s*["']?verified\b/i.test(text)) return;
  const blocks = documentBlocks(text, today);
  const records = evidenceRecords(text, blocks);
  for (const r of records) {
    for (const t of r.supports.filter((s) => s.freshness === 'outdated')) {
      const [column, end] = idColumns(lines[r.line] ?? '', 'rev', t.id);
      push(r.line, column, end, 'warning', 'evidence/stale',
        `${t.id} changed after ${recordName(r)} was recorded: it was at revision ${t.recorded} and is now at ${t.current}. ` +
        `Recheck ${t.id} before treating this evidence as current, then record the new revision in rev.`);
    }
  }
  for (const b of blocks) {
    if (b.type !== 'requirement' || typeof b.attrs.status !== 'string' || b.attrs.status.trim().toLowerCase() !== 'verified') continue;
    const id = typeof b.attrs.id === 'string' ? b.attrs.id : undefined;
    const [column, end] = idColumns(lines[b.line] ?? '', 'status', 'verified');
    if (!id) {
      push(b.line, column, end, 'warning', 'requirement/verified',
        'This requirement says status=verified, but it has no id, so no evidence can support it. Give it an {#id} and record passing evidence, or change the status.');
    } else if (!records.some((r) => verifies(r, id))) {
      push(b.line, column, end, 'warning', 'requirement/verified',
        `${id} says status=verified, but no current passing evidence supports it (${unverifiedReason(records, id)}). ` +
        'A checked task or an acceptance criterion is not evidence: record an :::evidence block with supports, method, result=pass and rev, or change the status.');
    }
  }
}

/** Why the records that support `id` don't verify it, in a few words. */
function unverifiedReason(records: readonly EvidenceRecord[], id: string): string {
  const mine = records.filter((r) => supportFor(r, id));
  if (!mine.length) return `no evidence supports ${id}`;
  return mine.map((r) => {
    const name = recordName(r);
    const target = supportFor(r, id);
    if (target?.freshness === 'outdated') return `${name} is outdated`;
    if (r.hasRev && target?.recorded === undefined) return `${name} records no rev for ${id}`;
    if (isAcceptance(r)) return `${name} is a person's acceptance, not verification`;
    return r.result ? `${name} says result=${r.result}` : `${name} records no result`;
  }).join('; ');
}

/** Where `id` is written in a task's `:depends[…]`; the whole line when it can't be found. */
function dependsColumns(raw: string, id: string): [number, number] {
  const at = raw.search(/:depends\[/i);
  const found = at < 0 ? null : new RegExp(`(?<![\\w.-])${escapeRegExp(id)}(?![\\w.-])`).exec(raw.slice(at));
  if (!found) return [raw.length - raw.trimStart().length, raw.length];
  return [at + found.index, at + found.index + id.length];
}

/** Where `id` is written in the value of `key` on a container's opening line; the whole line when it can't be found. */
function idColumns(raw: string, key: string, id: string): [number, number] {
  const at = raw.search(new RegExp(`(?<![\\w-])${escapeRegExp(key)}\\s*=`));
  const found = at < 0 ? null : new RegExp(`(?<![\\w.-])${escapeRegExp(id)}(?![\\w.-])`).exec(raw.slice(at + key.length));
  if (!found) return [raw.length - raw.trimStart().length, raw.length];
  const start = at + key.length + found.index;
  return [start, start + id.length];
}


function unknownIdAttr(id: string, key: string, name: string, known: string[], at: { line: number; column: number; end: number }, push: Push): void {
  const hint = id.includes('#') ? undefined : suggest(id, known);
  const elsewhere = id.includes('#') ? ' To name a block of another document, write the path of a .smd or .md file before the id, as in other.smd#R1.' : '';
  push(at.line, at.column, at.end, 'warning', 'ref/unknown',
    `No block with id "${id}" in this document, so ${key} on ":::${name}" names nothing${hint ? ` — did you mean "${hint}"?` : '.'}${elsewhere}`,
    hint ? { line: at.line, column: at.column, endColumn: at.end, replacement: hint, title: `Change to "${hint}"` } : undefined);
}

/** Where a diagnostic goes: a zero-based line and columns. */
interface Place { line: number; column: number; end: number }

/** What a path to another document holds, as the validator may read it: undefined when files aren't checked. */
type OtherDocuments = (path: string) => { exists: false } | { exists: true; text?: string } | undefined;

/**
 * Other documents that id attributes and `:ref` name (R19), read as links read them: nothing without `fileExists`, and
 * their text only through `readFile` (the files the host allows). Each is read once per validation.
 */
function otherDocuments(options: ValidateOptions): OtherDocuments {
  const read = new Map<string, { exists: false } | { exists: true; text?: string }>();
  return (path) => {
    if (!options.fileExists) return undefined;
    let found = read.get(path);
    if (!found) {
      found = options.fileExists(path) ? { exists: true, text: options.readFile?.(path) } : { exists: false };
      read.set(path, found);
    }
    return found;
  };
}

/** An id in another document as written (`other.smd#R1`), where it is written and how to report it. */
interface OtherDocumentId {
  target: IdTarget;
  written: string;
  /** `verifies on ":::acceptance"`, `:ref[other.smd#R1]`. */
  where: string;
  /** The whole reference as written. */
  at: Place;
  others: OtherDocuments;
  push: Push;
}

/**
 * An id in another document (R19), checked with the reader links use: `link/missing-file` when the file does not
 * exist, and once it can be read, `unknown` when no block there gives the id (with the ids there and where the id
 * itself is written) and `ref/ambiguous` when two do. Returns the other document and the line of the one block that
 * gives the id, when it resolves to one.
 */
function checkOtherDocumentId(ref: OtherDocumentId, unknown: (ids: string[], idAt: Place) => void): { text: string; line: number } | undefined {
  const { target, written, where, at, push } = ref;
  const other = ref.others(target.path);
  if (!other) return undefined;
  if (!other.exists) {
    push(at.line, at.column, at.end, 'warning', 'link/missing-file', `"${target.path}" does not exist (named in ${where}).`);
    return undefined;
  }
  if (other.text === undefined) return undefined;
  const owners = idOwners(other.text);
  const found = owners.get(target.id);
  if (found && found.length > 1) {
    push(at.line, at.column, at.end, 'warning', 'ref/ambiguous',
      `"${written}" in ${where} is the id of ${found.length} blocks in "${target.path}" (lines ${listLines(found)}), so it names none of them. Give each block its own id.`);
    return undefined;
  }
  if (found) return { text: other.text, line: found[0].line };
  const parsed = parseSmd(other.text);
  if (parsed.ids.has(target.id) || figureTargets(parsed.figures).has(target.id)) return undefined;
  const idColumn = at.column + written.length - target.id.length;
  unknown([...owners.keys()], { line: at.line, column: idColumn, end: idColumn + target.id.length });
  return undefined;
}

/** An id attribute's id in another document (R19): see checkOtherDocumentId. `verifies` must name a requirement there too. */
function otherDocumentAttr(ref: Omit<OtherDocumentId, 'where'> & { key: string; name: string }): void {
  const { target, key, name, at, push } = ref;
  const resolved = checkOtherDocumentId({ ...ref, where: `${key} on ":::${name}"` }, (ids, idAt) => {
    const hint = suggest(target.id, ids);
    push(at.line, at.column, at.end, 'warning', 'ref/unknown',
      `No block with id "${target.id}" in "${target.path}", so ${key} on ":::${name}" names nothing${hint ? ` — did you mean "${hint}"?` : '.'}`,
      hint ? { line: idAt.line, column: idAt.column, endColumn: idAt.end, replacement: hint, title: `Change to "${target.path}#${hint}"` } : undefined);
  });
  if (!resolved) return;
  if (key === 'verifies' && name === 'acceptance') {
    const block = tagBlocks(resolved.text).find((b) => b.line === resolved.line && b.id === target.id);
    if (block?.name === 'requirement') return;
    const what = block ? `a :::${block.name}` : 'not a requirement';
    push(at.line, at.column, at.end, 'warning', 'acceptance/verifies-type', `verifies names "${ref.written}", which is ${what}. An acceptance block verifies requirements.`);
  } else if (key === 'decides' && name === 'alternatives') {
    const block = tagBlocks(resolved.text).find((b) => b.line === resolved.line && b.id === target.id);
    if (block?.name === 'decision') return;
    const what = block ? `a :::${block.name}` : 'not a decision';
    push(at.line, at.column, at.end, 'warning', 'alternatives/decides-type', `decides names "${ref.written}", which is ${what}. An ::::alternatives block decides a :::decision.`);
  }
}

/** `:ref[other.smd#id]` (R19): see checkOtherDocumentId. An unknown id keeps the code of `:ref`, `figure/unknown-ref`. */
function otherDocumentRef(ref: FigureRef, target: IdTarget, raw: string, others: OtherDocuments, push: Push): void {
  const column = raw.indexOf(ref.id, ref.column + ':ref['.length);
  const at = column < 0 ? { line: ref.line, column: ref.column, end: ref.endColumn } : { line: ref.line, column, end: column + ref.id.length };
  checkOtherDocumentId({ target, written: ref.id, where: `:ref[${ref.id}]`, at, others, push }, (ids, idAt) => {
    const hint = suggest(target.id, ids);
    push(ref.line, ref.column, ref.endColumn, 'warning', 'figure/unknown-ref',
      `No block with id "${target.id}" in "${target.path}"${hint ? ` — did you mean "${hint}"?` : '.'} Give a block there that id with {#${target.id}}.`,
      hint ? { line: idAt.line, column: idAt.column, endColumn: idAt.end, replacement: hint, title: `Change to ":ref[${target.path}#${hint}]"` } : undefined);
  });
}

/** An id two or more blocks give, named by `where` (`:ref` or an id attribute): it resolves to none of them (R17). */
function ambiguousRef(id: string, owners: ReadonlyArray<{ line: number; file?: string }>, where: string, at: { line: number; column: number; end: number }, push: Push): void {
  push(at.line, at.column, at.end, 'warning', 'ref/ambiguous',
    `"${id}" in ${where} is the id of ${owners.length} blocks (lines ${listLines(owners)}), so it names none of them. Give each block its own id.`);
}

/**
 * `{{name}}` in the body names a front matter key with a text value. Undefined names are only `info`: until
 * 1.6, `{{…}}` was plain text (templates, Handlebars or Jinja examples), so it must not start failing checks.
 */
function checkVariables(lines: string[], data: Variables, push: Push, getVariables: () => readonly VariableUse[]): void {
  const uses = getVariables();
  if (!uses.length) return;
  const names = [...new Set([...Object.keys(data), ...variableNames(data).map((v) => v.name)])];
  for (const use of uses) {
    const value = lookupVariable(data, use.name);
    if (value.kind === 'undefined') undefinedVariable(use, lines[use.line], names, push);
    else if (value.kind === 'not-text') {
      push(use.line, use.column, use.endColumn, 'warning', 'variable/not-text',
        `"${use.name}" in the front matter is a mapping or has no value, so {{${use.name}}} is shown as written. Use a key with a text, number or list value${nestedHint(data, use.name)}.`);
    }
  }
}

/** ", e.g. {{owner.name}}" when the name is a mapping with text values. */
function nestedHint(data: Variables, name: string): string {
  const nested = variableNames(data).find((v) => v.name.startsWith(`${name}.`));
  return nested ? `, e.g. {{${nested.name}}}` : '';
}

function undefinedVariable(use: VariableUse, raw: string, names: string[], push: Push): void {
  const hint = suggest(use.name, names);
  const start = raw.indexOf(use.name, use.column);
  push(use.line, use.column, use.endColumn, 'info', 'variable/undefined',
    `"${use.name}" is not defined in the front matter, so {{${use.name}}} is shown as written${hint ? ` — did you mean "${hint}"?` : '.'} Add "${use.name}: …" to the front matter, or write \\{{${use.name}}} to keep the braces.`,
    hint ? { line: use.line, column: start, endColumn: start + use.name.length, replacement: hint, title: `Change to "{{${hint}}}"` } : undefined);
}

function duplicateFigure(figure: Figure, first: Figure, raw: string, push: Push): void {
  const defCol = figure.id ? findIdDefinitionColumn(raw, figure.id) : undefined;
  const at = defCol !== undefined && raw[defCol - 1] === '#' ? defCol - 1 : defCol ?? raw.indexOf(`#${figure.id}`);
  const [column, end] = at < 0 ? [0, raw.length] : [at, at + figure.id!.length + 1];
  push(figure.line, column, end, 'warning', 'figure/duplicate-id',
    `The figure on line ${first.line + 1} already has the id "${figure.id}"; :ref[${figure.id}] refers to that one. Give this figure its own id.`);
}

function unknownRef(ref: FigureRef, ids: string[], push: Push): void {
  const hint = ref.id ? suggest(ref.id, ids) : undefined;
  const start = ref.column + ':ref['.length;
  push(ref.line, ref.column, ref.endColumn, 'warning', 'figure/unknown-ref',
    `No block with id "${ref.id}" in this document${hint ? ` — did you mean "${hint}"?` : '.'} Give a :::figure, heading or other block that id with {#${ref.id || 'fig-id'}}.`,
    hint ? { line: ref.line, column: start, endColumn: ref.endColumn - 1, replacement: hint, title: `Change to ":ref[${hint}]"` } : undefined);
}

/**
 * Glossary entries are `**Term**: definition` items, each term is defined once, and each is used in the text;
 * `included` gives the terms used in included text (rendering it only when a term is not used otherwise). A use in
 * a `{{name}}` value counts, as rendering marks it: uses are found in the lines as written and with the values in.
 */
function checkGlossary(text: { lines: string[]; expanded: string[]; spec: SpecVersion }, bodyStart: number, push: Push, included: () => Set<string>): GlossaryEntry[] {
  const { lines, expanded } = text;
  const glossary = findGlossary(lines, bodyStart);
  for (const problem of glossary.problems) glossaryProblem(problem, push);
  const first = new Map<string, GlossaryEntry>();
  for (const entry of glossary.entries) {
    const earlier = first.get(entry.id);
    if (earlier) {
      push(entry.line, entry.column, entry.endColumn, 'warning', 'glossary/duplicate',
        `"${entry.term}" is already defined on line ${earlier.line + 1}; its uses link to that definition. Remove or merge this entry.`);
    } else {
      first.set(entry.id, entry);
    }
  }
  if (!first.size) return [];
  const used = new Set(findTermUses(lines, bodyStart, glossary).map((u) => u.entry.id));
  if (expanded.some((l, i) => l !== lines[i])) {
    for (const use of findTermUses(expanded, bodyStart, glossary)) used.add(use.entry.id);
  }
  const unused = [...first.values()].filter((e) => !used.has(e.id));
  const usedInIncludes = unused.length ? included() : new Set<string>();
  for (const entry of unused) {
    if (!usedInIncludes.has(entry.id)) {
      push(entry.line, entry.column, entry.endColumn, 'info', 'glossary/unused', `"${entry.term}" is defined in the glossary but never used in the text.`);
    }
  }
  return [...first.values()];
}

/** Where an id is given to something other than a glossary term: the zero-based line, and what has it. */
interface IdOwner { line: number; what: 'heading' | 'element' }

/**
 * A term's definition has the id `term-{slug}`. When a heading or another element has the same id, links to it and
 * the term's uses may go to the wrong one. Ids never change silently (inbound links keep working), so this warns
 * instead: the author gives the other element its own `{#id}` or renames one of them.
 */
function checkTermIds(terms: GlossaryEntry[], text: string, lines: string[], bodyStart: number, push: Push): void {
  if (!terms.length) return;
  const owners = termLikeIds(parseSmd(text).headings, lines, bodyStart);
  for (const entry of terms) {
    const owner = owners.get(entry.id);
    if (!owner) continue;
    push(entry.line, entry.column, entry.endColumn, 'warning', 'glossary/duplicate-id',
      `The definition of "${entry.term}" gets the id "${entry.id}", which the ${owner.what} on line ${owner.line + 1} also has, so links to #${entry.id} and the uses of "${entry.term}" may lead there. Give the ${owner.what} its own id with {#…}, or rename one of them.`);
  }
}

/** Ids starting with `term-` that headings, attribute lists or raw HTML give, outside code, with their first owner. */
function termLikeIds(headings: Heading[], lines: string[], bodyStart: number): Map<string, IdOwner> {
  const owners = new Map<string, IdOwner>();
  const add = (id: string, owner: IdOwner) => {
    if (id.startsWith('term-') && !owners.has(id)) owners.set(id, owner);
  };
  for (const h of headings) add(h.slug, { line: h.line, what: 'heading' });
  for (const [i, fence] of outsideCode(lines, bodyStart, lines.length - 1)) {
    if (fence || !lines[i].includes('term-')) continue;
    for (const id of explicitIds(lines[i])) add(id, { line: i, what: 'element' });
  }
  return owners;
}

/** The ids a line gives in attribute lists (`{#id}`) and raw HTML (`id="…"`), outside inline code. */
function explicitIds(raw: string): string[] {
  const line = raw.replaceAll(/(`+)[\s\S]*?\1/g, (m) => ' '.repeat(m.length));
  const fromAttrs = [...line.matchAll(/\{([^{}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(?:^|\s)#([^\s{}]+)/g)].map((id) => id[1]));
  const fromHtml = line.includes('<') ? [...line.matchAll(/\s(?:id|name)=["']([^"']+)["']/g)].map((m) => m[1]) : [];
  return [...fromAttrs, ...fromHtml];
}

/**
 * `alert/caution` (6.0.0): a `> [!CAUTION]` alert is GitHub's spelling of a danger. It renders as `:::danger` and agent
 * views carry it like one (spec §3.8), so the hint asks for the container, which says outright whether the text is a
 * hard constraint (`:::danger`) or only a caveat (`:::warning`). The editor's quick fixes convert the blockquote. An
 * info only: the alert keeps working.
 */
function checkCautionAlerts(text: string, lines: string[], push: Push): void {
  for (const alert of alertLines(text)) {
    if (alert.callout !== 'danger') continue;
    const marker = /\[!caution\]/i.exec(lines[alert.marker] ?? '');
    if (!marker) continue;
    push(alert.marker, marker.index, marker.index + marker[0].length, 'info', 'alert/caution',
      'A `[!CAUTION]` alert reaches agents as a danger. Write `:::danger` for a hard constraint or `:::warning` for a caveat.');
  }
}

/**
 * `:::agent` instructions inside a section whose heading has `{agent=skip}` or a `:::human` block: the agent view leaves
 * that region out, so agents never read them. A warning only; rendering is not affected.
 */
function checkAgentInSkipped(text: string, lines: string[], bodyStart: number, push: Push): void {
  const skipped = sectionsOf(parseSmd(text).headings, lines.length).filter((s) => s.heading.agent === 'skip');
  const humans = tagBlocks(text).filter((b) => b.name === 'human');
  if (!skipped.length && !humans.length) return;
  for (const [i, fence] of outsideCode(lines, bodyStart, lines.length - 1)) {
    if (fence) continue;
    const open = CONTAINER_OPEN.exec(lines[i]);
    if (!open || parseContainerInfo(open[3] + open[4])?.name !== 'agent') continue;
    const section = skipped.find((s) => i > s.start && i <= s.end);
    if (section) {
      agentInSkipped(lines[i], i, section, push);
      continue;
    }
    const human = humans.find((h) => i > h.line && i <= h.endLine);
    if (human) agentInHuman(lines[i], i, human.line, push);
  }
}

function agentInSkipped(raw: string, line: number, section: Section, push: Push): void {
  const column = raw.indexOf('agent');
  push(line, column, column + 'agent'.length, 'warning', 'container/agent-in-skip',
    `This :::agent block is in the section "${section.heading.text}" (line ${section.start + 1}), whose heading has {agent=skip}, so agent views leave it out and agents never receive these instructions, even when a read names the section. If agents need them, move the instructions into visible content and keep the background in the section, or remove agent=skip from the heading. Nothing is moved for you.`);
}

function agentInHuman(raw: string, line: number, humanLine: number, push: Push): void {
  const column = raw.indexOf('agent');
  push(line, column, column + 'agent'.length, 'warning', 'container/agent-in-skip',
    `This :::agent block is in the :::human block at line ${humanLine + 1}, so agent views leave it out and agents never receive these instructions. If agents need them, move the instructions outside the :::human block. Nothing is moved for you.`);
}

/** A part of the document that agent views leave out: a section marked {agent=skip} or a :::human block (zero-based). */
interface PeopleOnly { start: number; end: number; what: string }

const RULE_BLOCKS = new Set(['constraint', 'danger', 'requirement', 'non-goals']);
/** Prose that reads like a rule. Kept narrow on purpose: an info, not a judgement of every sentence. */
const NORMATIVE = /\b(must not|never|do not|should not be used|at most \d+)\b/i;

/**
 * Rules that agents never see because they sit where agent views leave text out (4.1.0): a constraint, danger,
 * requirement, non-goals, accepted decision or rejected option there is a warning (`audience/rule-in-skip`), and prose that reads like a rule is an
 * info, once per section or block (`audience/normative-in-skip`). An :::agent block there has its own warning
 * (container/agent-in-skip), so its lines are not looked at again. Rendering is not affected.
 */
function checkRulesForPeople(text: string, lines: string[], bodyStart: number, push: Push): void {
  const blocks = tagBlocks(text);
  const regions: PeopleOnly[] = [
    ...sectionsOf(parseSmd(text).headings, lines.length).filter((s) => s.heading.agent === 'skip')
      .map((s) => ({ start: s.start, end: s.end, what: `the section "${s.heading.text}" (line ${s.start + 1}), whose heading has {agent=skip}` })),
    ...blocks.filter((b) => b.name === 'human').map((b) => ({ start: b.line, end: b.endLine, what: `the :::human block at line ${b.line + 1}` })),
  ];
  if (!regions.length) return;
  const regionOf = (line: number) => regions.find((r) => line > r.start && line <= r.end);
  const isRule = (b: TagBlock) =>
    RULE_BLOCKS.has(b.name)
    || (b.name === 'decision' && (b.values.status ?? '').trim().toLowerCase() === 'accepted')
    || (b.name === 'option' && (b.values.status ?? '').trim().toLowerCase() === 'rejected');
  const flagged = new Set<PeopleOnly>();
  for (const b of blocks.filter(isRule)) {
    const region = regionOf(b.line);
    if (!region) continue;
    flagged.add(region);
    const column = Math.max(0, lines[b.line].indexOf(b.name));
    push(b.line, column, column + b.name.length, 'warning', 'audience/rule-in-skip',
      `This :::${b.name}${b.id ? ` (${b.id})` : ''} is in ${region.what}, so agent views leave it out and agents never receive the rule, even when a read names the section. If agents need it, state it in visible content (keep the background here), or remove the mark if agents should read this part. Nothing is moved for you.`);
  }
  const inAgent = (line: number) => blocks.some((b) => b.name === 'agent' && line >= b.line && line <= b.endLine);
  for (const [i, fence] of outsideCode(lines, bodyStart, lines.length - 1)) {
    if (fence) continue;
    const region = regionOf(i);
    if (!region || flagged.has(region) || inAgent(i) || /^\s*(:{3,}|#{1,6}\s)/.test(lines[i])) continue;
    const m = NORMATIVE.exec(lines[i]);
    if (!m) continue;
    flagged.add(region);
    push(i, m.index, m.index + m[0].length, 'info', 'audience/normative-in-skip',
      `"${m[0]}" reads like a rule, but it is in ${region.what}, which agent views leave out, even when a read names the section. If agents must follow it, write it as a :::constraint or an :::agent instruction outside that part and keep the background here.`);
  }
}

function glossaryProblem(problem: GlossaryProblem, push: Push): void {
  const message = problem.kind === 'empty'
    ? 'This glossary entry has no definition; write it after the colon.'
    : 'Glossary entries are list items written "**Term**: definition". This item is not one, so its list renders as a plain list and defines no terms.';
  push(problem.line, problem.column, problem.endColumn, 'warning', 'glossary/entry', message);
}

/** A changelog's entries: dates are YYYY-MM-DD, versions run newest first, and each version appears once. */
function checkChangelog(entries: ChangelogEntry[], lines: string[], push: Push): void {
  const seen = new Map<string, ChangelogEntry>();
  let previous: { entry: ChangelogEntry; version: Version } | undefined;
  for (const entry of entries) {
    if (entry.date !== undefined && !isIsoDate(entry.date)) changelogDate(entry, lines[entry.line], push);
    const key = versionKey(entry.version);
    const first = seen.get(key);
    if (first) {
      push(entry.line, entry.column, lines[entry.line].length, 'warning', 'changelog/duplicate',
        `Version ${versionLabel(entry.version)} is already listed on line ${first.line + 1}. Merge the two entries.`);
      continue;
    }
    seen.set(key, entry);
    const version = parseVersion(entry.version);
    if (!version) continue;
    if (previous && compareVersions(version, previous.version) > 0) {
      push(entry.line, entry.column, lines[entry.line].length, 'warning', 'changelog/order',
        `Version ${versionLabel(entry.version)} is newer than ${versionLabel(previous.entry.version)} on line ${previous.entry.line + 1}. List releases newest first.`);
    }
    previous = { entry, version };
  }
}

function changelogDate(entry: ChangelogEntry, raw: string, push: Push): void {
  const date = entry.date!;
  const message = `"${date}" is not a date like 2026-03-01; release headings are written "## 1.2.0 — 2026-03-01".`;
  const column = raw.lastIndexOf(date);
  // A date from a {{name}} value is not in the line: mark the heading, with no fix to the text.
  if (column < 0) { push(entry.line, entry.column, raw.length, 'warning', 'changelog/date', message); return; }
  const fixed = normalizeDate(date);
  const valid = fixed && isIsoDate(fixed) ? fixed : undefined;
  push(entry.line, column, column + date.length, 'warning', 'changelog/date', message,
    valid ? { line: entry.line, column, endColumn: column + date.length, replacement: valid, title: `Change to "${valid}"` } : undefined);
}

/** A quote has text, says who said it, and cites only http(s) or relative URLs. */
function checkQuote(quote: QuoteBlock, raw: string, push: Push): void {
  const name = raw.indexOf('quote');
  const [column, end] = [name, name + 'quote'.length];
  const { author, cite } = quote.info.attrs.values;
  if (quote.empty) push(quote.line, column, end, 'warning', 'quote/empty', 'This quote has no text; write the quotation between ":::quote" and ":::".');
  if (!author?.trim()) {
    push(quote.line, column, end, 'warning', 'quote/author', 'Say who is quoted with author="…" (and source="…" for where), e.g. :::quote{author="Ada Lovelace"}.');
  }
  if (cite !== undefined && !quoteCite(cite)) {
    push(quote.line, column, end, 'warning', 'quote/cite', `cite="${cite}" is left out: it must be an http(s) or relative URL without spaces.`);
  }
}

function checkFence(lang: string, content: string[], line: number, push: Push, wholeLine: WholeLine, inFigure = false): void {
  if (lang === 'mermaid') {
    let inConfig = false;
    for (const [offset, l] of content.entries()) {
      const t = l.trim();
      if (t === '---') { inConfig = !inConfig; continue; }
      if (inConfig || !t || t.startsWith('%%')) continue;
      const kind = t.split(/[\s;:]/)[0];
      if (!MERMAID_TYPES.includes(kind)) {
        const hint = suggest(kind, MERMAID_TYPES);
        const at = line + 1 + offset;
        const col = l.indexOf(kind);
        push(at, col, col + kind.length, 'error', 'mermaid/type', `Unknown Mermaid diagram type "${kind}"${hint ? ` — did you mean "${hint}"?` : '.'}`,
          hint ? { line: at, column: col, endColumn: col + kind.length, replacement: hint, title: `Change to "${hint}"` } : undefined);
      } else if (!inFigure && !hasAccTitle(content) && !mermaidTitle(content)) {
        // The page names a diagram from accTitle, the figure caption or its own title; with none it is just "Diagram".
        wholeLine(line, 'hint', 'mermaid/acc-title',
          'Screen readers can only call this diagram "Diagram". Add an accTitle: line that says what it shows (and accDescr: for a summary), or put it in a :::figure with a caption.');
      }
      return;
    }
    wholeLine(line, 'warning', 'mermaid/empty', 'Empty Mermaid diagram.');
  } else if (lang === 'math' || lang === 'latex' || lang === 'katex') {
    checkMath(content.join('\n'), line, wholeLine);
  }
}

/** KaTeX results by formula, so re-validating after an edit only checks formulas that changed. */
const mathResults = new Map<string, string | null>();

function checkMath(tex: string, line: number, wholeLine: WholeLine): void {
  let error = mathResults.get(tex);
  if (error === undefined) {
    try {
      katex.renderToString(tex, { displayMode: true, throwOnError: true });
      error = null;
    } catch (e) {
      error = (e as Error).message.replace(/^KaTeX parse error:\s*/, '');
    }
    if (mathResults.size >= 1000) mathResults.clear();
    mathResults.set(tex, error);
  }
  if (error !== null) wholeLine(line, 'error', 'math/syntax', `Math error: ${error}`);
}

function checkHeadingAttrs(raw: string, line: number, push: Push, spec: SpecVersion): void {
  const m = HEADING_ATTRS.exec(raw);
  if (!m) return;
  const col = m.index + m[0].indexOf('{');
  const end = col + m[1].length + 2;
  const attrs = parseAttrs(m[1]);
  if (!attrs) { attrSyntax(push, { line, column: col, end }, m[1], 'this heading', 'Malformed heading attribute list. Expected {#id .class agent=skip}.'); return; }
  // In spec v2 an empty list, or one with a bare word, is heading text (RFC proposal 5): there is nothing to check.
  if (spec >= 2 && !headingAttrList(raw)) return;
  checkHeadingHints(line, raw, m.index, col, end - 1, push);
  const keys = Object.keys(attrs.values);
  for (const [key, value] of Object.entries(attrs.values)) {
    if (key !== 'agent') {
      push(line, col, end, 'warning', 'attrs/unknown', `Unknown heading attribute "${key}". Headings accept #id, .class and agent=skip.`,
        attrKeyFix(line, raw, col, end, key, ['agent'], keys));
    } else if (value !== 'skip') {
      push(line, col, end, 'error', 'attrs/value', `agent="${value}" is not supported on headings — use agent=skip to hide the section from agent views.`,
        attrValueFix(line, raw, col, end, key, value, uniqueSuggestion(value, ['skip'])));
    }
  }
}

function checkEmbed(info: string, content: string[], line: number, raw: string, push: Push, options: ValidateOptions): void {
  const fence = parseFenceInfo(info);
  const at = (s: string): [number, number] => { const c = raw.indexOf(s); return c < 0 ? [0, raw.length] : [c, c + s.length]; };
  for (const problem of fence.problems) push(line, 0, raw.length, 'error', 'fence/range', problem);
  if (fence.lines && !fence.file) push(line, ...at('lines='), 'warning', 'fence/lines-without-file', '"lines" only applies together with file="…".');
  if (!fence.file) return;
  const [c0, c1] = at(fence.file);
  if (content.some((l) => l.trim())) {
    push(line, c0, c1, 'warning', 'fence/embed-body', 'This code block embeds a file, so its own content is ignored. Leave the block empty.');
  }
  if (options.readFile) {
    const text = options.readFile(fence.file);
    if (text === undefined) {
      push(line, c0, c1, 'error', 'fence/embed-missing', `Cannot embed "${fence.file}": the file does not exist or is outside the workspace.`);
    } else if (fence.lines && sliceLines(text, fence.lines).outOfRange) {
      const total = text.replace(/\n$/, '').split(/\r?\n/).length;
      push(line, ...at(fence.linesRaw ?? 'lines='), 'error', 'fence/range', `lines="${fence.linesRaw}" is outside "${fence.file}", which has ${total} lines.`);
    }
  } else if (options.fileExists && !options.fileExists(fence.file)) {
    push(line, c0, c1, 'error', 'fence/embed-missing', `Cannot embed "${fence.file}": the file does not exist.`);
  }
}

/**
 * Apply every diagnostic fix to the text (bottom-up, skipping overlaps). Returns the new text and the count applied.
 * Adjacent edits all apply. Insertions at one point are written in diagnostic order reversed, so closings added
 * at the end of the document close the innermost (latest opened) block first.
 */
export function applyFixes(text: string, diagnostics: Diagnostic[]): { text: string; applied: number } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const fixes = diagnostics
    .flatMap((d) => (d.fix ? [{ at: d, fix: d.fix }] : []))
    .sort(bottomUp)
    .map((f) => f.fix);
  let applied = 0;
  let last: Fix | undefined;
  for (const f of fixes) {
    if (last && last.line === f.line && f.endColumn > last.column) continue; // overlapping
    const l = lines[f.line] ?? '';
    const replaced = l.slice(0, f.column) + f.replacement + l.slice(f.endColumn);
    lines.splice(f.line, 1, ...replaced.split('\n'));
    applied++;
    last = f;
  }
  return { text: lines.join(eol), applied };
}

/** Last fix first; a replacement before an insertion at its start; tied insertions in diagnostic order. */
function bottomUp(a: { at: Diagnostic; fix: Fix }, b: { at: Diagnostic; fix: Fix }): number {
  return b.fix.line - a.fix.line || b.fix.column - a.fix.column || b.fix.endColumn - a.fix.endColumn
    || a.at.line - b.at.line || a.at.column - b.at.column;
}

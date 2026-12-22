import { todayOf } from './clock';
import {
  containerHeader,
  lexAttrs,
  removeContainerAttr,
  setContainerAttr,
  setContainerTitle,
  setId,
} from './attrEdit';
import { CONTAINER_CLOSE } from './containers';
import { parseFrontMatter } from './frontmatter';
import { idOwners } from './parse';
import { CONTAINERS, NAMED_COLORS, type ContainerSpec } from './spec';
import { own as ownEntry } from './util';
import {
  acceptSuggestion,
  addComment,
  answerQuestion,
  incorporateQuestion,
  normalizeActor,
  rebaseItem,
  rejectSuggestion,
  reopenItem,
  resolveComment,
  reviewItems,
  withdrawItem,
  type ReviewResult,
} from './review';
import { nextIds } from './semanticCheck';
import {
  answeredQuestions,
  enclosing,
  hasAnswer,
  questionStatus,
  supersededBy,
  tagBlocks,
  tagValue,
  type TagBlock,
} from './semanticTags';
import { specVersion, type SpecVersion } from './specVersion';
import { validateSmd } from './validate';
import type { Diagnostic, ValidateOptions } from './validationContext';

/**
 * Interactive semantic transitions shared by the live Preview (`smd.preview`) and the Block Editor (`smd.blockEditor`).
 *
 * Every transition is surgical: only the targeted block's opening attributes (and, for answers or comments, an
 * inserted `:::comment` block directly after the target) are modified. Line endings and all untouched lines remain
 * byte-for-byte identical, and `smd fmt` is never run implicitly. Browser-safe (no Node or VS Code imports).
 */

export type InteractiveKind =
  | 'question'
  | 'decision'
  | 'option'
  | 'assumption'
  | 'gate'
  | 'suggestion'
  | 'comment';

export type InteractiveAction =
  | 'answer'
  | 'incorporate'
  | 'withdraw'
  | 'accept'
  | 'reject'
  | 'rebase'
  | 'resolve'
  | 'reopen'
  | 'comment'
  | 'choose'
  | 'defer'
  | 'validate'
  | 'invalidate'
  | 'ready'
  | 'block'
  | 'waive';

export const INTERACTIVE_KINDS: readonly InteractiveKind[] = [
  'question',
  'decision',
  'option',
  'assumption',
  'gate',
  'suggestion',
  'comment',
];

export const INTERACTIVE_ACTIONS: readonly InteractiveAction[] = [
  'answer',
  'incorporate',
  'withdraw',
  'accept',
  'reject',
  'rebase',
  'resolve',
  'reopen',
  'comment',
  'choose',
  'defer',
  'validate',
  'invalidate',
  'ready',
  'block',
  'waive',
];

/** Actionable state of one semantic container in the document, keyed by its 0-based opening line. */
export interface InteractiveBlock {
  /** Zero-based opening line in the source document. */
  line: number;
  kind: InteractiveKind;
  id?: string;
  status: string;
  stale?: boolean;
  actions: InteractiveAction[];
}

export interface InteractiveRequest {
  /** Zero-based opening line of the target block. */
  line: number;
  /** Expected block kind, refused if the line now holds a different block kind. */
  kind?: InteractiveKind;
  action: InteractiveAction;
  /** Reviewer handle (`@name`), required for review/question transitions and comments. */
  by?: string;
  /** ISO date `YYYY-MM-DD`; defaults to today. */
  today?: string;
  /** User-supplied text (answer body, comment body, withdrawal reason, or optional rejection note). */
  text?: string;
}

export type InteractiveResult =
  | {
      ok: true;
      text: string;
      /** Zero-based line of the updated or inserted block in `text`. */
      line: number;
      message: string;
    }
  | {
      ok: false;
      error: string;
      /** True when the caller must supply `by` (`@name`) and retry. */
      needsActor?: boolean;
    };

/** Whether an action requires a reviewer identity (`@name`) to record `by=` / `author=`. */
export function actionNeedsActor(kind: InteractiveKind, action: InteractiveAction, text?: string): boolean {
  if (kind === 'question' || kind === 'suggestion' || kind === 'comment') return true;
  if (kind === 'decision') {
    if (action === 'comment') return true;
    if ((action === 'accept' || action === 'reject') && Boolean(text?.trim())) return true;
  }
  return false;
}

/** Whether an action requires non-empty `text` input before executing. */
export function actionNeedsText(kind: InteractiveKind, action: InteractiveAction): boolean {
  if (action === 'answer' || action === 'comment') return true;
  if (kind === 'question' && action === 'withdraw') return true;
  return false;
}

/** Discover every interactive semantic block in `text`, sorted by opening line. */
export function interactiveBlocks(text: string, options: { file?: string } = {}): InteractiveBlock[] {
  const blocks = tagBlocks(text);
  const answered = answeredQuestions(blocks);
  const superseded = supersededBy(blocks, options.file);
  const reviewsByLine = new Map(reviewItems(text).map((r) => [r.line, r]));
  const out: InteractiveBlock[] = [];

  for (const b of blocks) {
    if (b.name === 'question') {
      const status = questionStatus(b, hasAnswer(b, blocks, answered));
      const actions: InteractiveAction[] =
        status === 'open'
          ? ['answer', 'withdraw']
          : status === 'answered'
            ? ['incorporate', 'answer', 'reopen']
            : ['reopen'];
      out.push({ line: b.line, kind: 'question', ...(b.id ? { id: b.id } : {}), status, actions });
    } else if (b.name === 'decision') {
      const status = (tagValue(b, 'status') ?? 'proposed').toLowerCase();
      const isSuperseded = Boolean(b.id && superseded.get(b.id)?.length);
      let actions: InteractiveAction[];
      if (isSuperseded) {
        actions = ['comment'];
      } else if (status === 'proposed') {
        actions = ['accept', 'reject', 'comment'];
      } else if (status === 'accepted') {
        actions = ['reject', 'reopen', 'comment'];
      } else if (status === 'rejected') {
        actions = ['accept', 'reopen', 'comment'];
      } else {
        actions = ['reopen', 'comment'];
      }
      out.push({ line: b.line, kind: 'decision', ...(b.id ? { id: b.id } : {}), status, actions });
    } else if (b.name === 'option') {
      const status = (tagValue(b, 'status') ?? 'considered').toLowerCase();
      const actions: InteractiveAction[] =
        status === 'considered'
          ? ['choose', 'reject', 'defer']
          : status === 'deferred'
            ? ['choose', 'reject', 'reopen']
            : status === 'chosen'
              ? ['reject', 'reopen']
              : ['choose', 'reopen'];
      out.push({ line: b.line, kind: 'option', ...(b.id ? { id: b.id } : {}), status, actions });
    } else if (b.name === 'assumption') {
      const status = (tagValue(b, 'status') ?? 'unvalidated').toLowerCase();
      const actions: InteractiveAction[] =
        status === 'unvalidated'
          ? ['validate', 'invalidate']
          : status === 'validated'
            ? ['invalidate', 'reopen']
            : ['validate', 'reopen'];
      out.push({ line: b.line, kind: 'assumption', ...(b.id ? { id: b.id } : {}), status, actions });
    } else if (b.name === 'gate') {
      const status = (tagValue(b, 'status') ?? 'open').toLowerCase();
      const actions: InteractiveAction[] =
        status === 'open'
          ? ['ready', 'block', 'waive']
          : status === 'blocked'
            ? ['ready', 'waive', 'reopen']
            : status === 'ready'
              ? ['block', 'reopen']
              : ['ready', 'block', 'reopen'];
      out.push({ line: b.line, kind: 'gate', ...(b.id ? { id: b.id } : {}), status, actions });
    }
  }

  for (const r of reviewsByLine.values()) {
    if (r.answer) continue; // `kind=answer` comments belong to their question's lifecycle.
    if (r.type === 'suggestion') {
      let actions: InteractiveAction[];
      if (!r.open) {
        actions = ['reopen'];
      } else if (r.target === 'resolved' && Boolean(r.attrs.rev) && r.stale === false) {
        actions = ['accept', 'reject'];
      } else if (r.target === 'resolved') {
        actions = ['rebase', 'reject'];
      } else {
        actions = ['reject'];
      }
      const stale = r.open && (r.stale === true || !r.attrs.rev);
      out.push({
        line: r.line,
        kind: 'suggestion',
        ...(r.id ? { id: r.id } : {}),
        status: r.status,
        ...(stale ? { stale: true } : {}),
        actions,
      });
    } else {
      const actions: InteractiveAction[] = r.open ? ['resolve'] : ['reopen'];
      out.push({
        line: r.line,
        kind: 'comment',
        ...(r.id ? { id: r.id } : {}),
        status: r.status,
        actions,
      });
    }
  }

  return out.sort((a, b) => a.line - b.line);
}

/** Replace a single 0-based line in `text`, preserving every original `\r\n` / `\n` line ending. */
function replaceLineInText(text: string, lineIndex: number, newLine: string): string {
  const parts = text.split(/(\r\n|\n)/);
  const partIndex = lineIndex * 2;
  if (partIndex < 0 || partIndex >= parts.length) return text;
  parts[partIndex] = newLine;
  return parts.join('');
}

/** Set `{#id}` on a container opening line while keeping all other attributes intact. */
function setContainerId(line: string, id: string, spec: SpecVersion): string | null {
  const h = containerHeader(line, spec);
  if (!h) return null;
  if (!h.attrs) {
    if (line[h.name.end] === '{') return null;
    return `${line.slice(0, h.name.end)}{#${id}}${line.slice(h.name.end)}`;
  }
  const inner = line.slice(h.attrs.start + 1, h.attrs.end - 1);
  const updated = setId(inner, id, spec);
  if (updated === null) return null;
  return `${line.slice(0, h.attrs.start + 1)}${updated}${line.slice(h.attrs.end - 1)}`;
}

/**
 * Ensure the block opening at `block.line` has a unique `{#id}`, minting one in the document's naming pattern
 * (`Q1`, `D1`…) when omitted so `for=<id>` comments/answers can reference it unambiguously.
 */
function ensureBlockId(
  text: string,
  block: TagBlock,
  fallbackPrefix: string,
  spec: SpecVersion,
): { ok: true; text: string; id: string } | { ok: false; error: string } {
  const owners = idOwners(text);
  if (block.id) {
    const matches = owners.get(block.id) ?? [];
    if (matches.length > 1) {
      return { ok: false, error: `Id "${block.id}" is shared by multiple blocks: give each block a unique {#id} first.` };
    }
    return { ok: true, text, id: block.id };
  }
  const allOfKind = tagBlocks(text).filter((b) => b.name === block.name && b.id).map((b) => b.id!);
  const taken = new Set(owners.keys());
  const [minted] = nextIds(allOfKind, fallbackPrefix, taken, 1);
  const lines = text.split(/\r?\n/);
  const updatedLine = setContainerId(lines[block.line] ?? '', minted, spec);
  if (updatedLine === null) {
    return { ok: false, error: `The attributes on line ${block.line + 1} cannot be updated: check its {…} list.` };
  }
  return { ok: true, text: replaceLineInText(text, block.line, updatedLine), id: minted };
}

function editLineAttrs(
  line: string,
  updates: ReadonlyArray<readonly [string, string]>,
  spec: SpecVersion,
): string | null {
  let current: string | null = line;
  for (const [key, value] of updates) {
    if (current === null) return null;
    current = setContainerAttr(current, key, value, spec);
  }
  return current;
}

function fromReview(result: ReviewResult): InteractiveResult {
  return result.ok ? { ok: true, text: result.text, line: result.line, message: result.message } : { ok: false, error: result.error };
}

function requireActor(by: string | undefined): { ok: true; by: string } | { ok: false; error: string; needsActor: true } {
  const actor = normalizeActor(by);
  if (!actor) return { ok: false, error: 'Set your review author name (@name) first.', needsActor: true };
  return { ok: true, by: actor };
}

/** Apply an interactive semantic transition to `text` at `request.line`. */
export function applyInteractiveAction(text: string, request: InteractiveRequest): InteractiveResult {
  const lines = text.split(/\r?\n/);
  if (!Number.isInteger(request.line) || request.line < 0 || request.line >= lines.length) {
    return { ok: false, error: `Line ${request.line + 1} is outside the document.` };
  }
  const spec = specVersion(parseFrontMatter(text).data);
  const today = todayOf({ today: request.today });
  const ref = String(request.line + 1);

  const reviews = reviewItems(text);
  const reviewItem = reviews.find((r) => r.line === request.line && !r.answer);
  if (reviewItem) {
    if (request.kind && request.kind !== reviewItem.type) {
      return { ok: false, error: `Line ${request.line + 1} is a ${reviewItem.type}, not a ${request.kind}.` };
    }
    const actor = requireActor(request.by);
    if (!actor.ok) return actor;
    if (reviewItem.type === 'suggestion') {
      switch (request.action) {
        case 'accept':
          return fromReview(acceptSuggestion(text, ref, { by: actor.by, today }));
        case 'reject':
          return fromReview(rejectSuggestion(text, ref, { by: actor.by, today, reason: request.text?.trim() || undefined }));
        case 'rebase':
          return fromReview(rebaseItem(text, ref, { by: actor.by, today }));
        case 'reopen':
          return fromReview(reopenItem(text, ref, { by: actor.by, today }));
        default:
          return { ok: false, error: `Action "${request.action}" is not supported on a suggestion.` };
      }
    }
    switch (request.action) {
      case 'resolve':
        return fromReview(resolveComment(text, ref, { by: actor.by, today }));
      case 'reopen':
        return fromReview(reopenItem(text, ref, { by: actor.by, today }));
      default:
        return { ok: false, error: `Action "${request.action}" is not supported on a comment.` };
    }
  }

  const blocks = tagBlocks(text);
  const block = blocks.find((b) => b.line === request.line);
  if (!block) {
    return { ok: false, error: `No interactive semantic block opens on line ${request.line + 1}.` };
  }
  if (request.kind && block.name !== request.kind) {
    return { ok: false, error: `Line ${request.line + 1} opens a :::${block.name}, not a :::${request.kind}.` };
  }

  if (block.name === 'question') {
    const actor = requireActor(request.by);
    if (!actor.ok) return actor;
    switch (request.action) {
      case 'answer': {
        const body = request.text?.trim() ?? '';
        if (!body) return { ok: false, error: 'Enter an answer first.' };
        const ensured = ensureBlockId(text, block, 'Q', spec);
        if (!ensured.ok) return ensured;
        return fromReview(answerQuestion(ensured.text, ensured.id, { by: actor.by, today, text: body }));
      }
      case 'incorporate':
        return fromReview(incorporateQuestion(text, ref, { by: actor.by, today }));
      case 'withdraw': {
        const reason = request.text?.trim() ?? '';
        if (!reason) return { ok: false, error: 'Give a brief reason for withdrawing the question.' };
        return fromReview(withdrawItem(text, ref, { by: actor.by, today, reason }));
      }
      case 'reopen':
        return fromReview(reopenItem(text, ref, { by: actor.by, today }));
      default:
        return { ok: false, error: `Action "${request.action}" is not supported on a question.` };
    }
  }

  if (block.name === 'decision') {
    return applyDecisionAction(text, lines, block, request, spec, today);
  }

  if (block.name === 'option') {
    return applyOptionAction(text, lines, blocks, block, request.action, spec);
  }

  if (block.name === 'assumption') {
    const nextStatus =
      request.action === 'validate'
        ? 'validated'
        : request.action === 'invalidate'
          ? 'invalid'
          : request.action === 'reopen'
            ? 'unvalidated'
            : undefined;
    if (!nextStatus) return { ok: false, error: `Action "${request.action}" is not supported on an assumption.` };
    return updateSingleAttr(text, lines, block.line, [['status', nextStatus]], spec, `Assumption marked ${nextStatus}.`);
  }

  if (block.name === 'gate') {
    const nextStatus =
      request.action === 'ready'
        ? 'ready'
        : request.action === 'block'
          ? 'blocked'
          : request.action === 'waive'
            ? 'waived'
            : request.action === 'reopen'
              ? 'open'
              : undefined;
    if (!nextStatus) return { ok: false, error: `Action "${request.action}" is not supported on a gate.` };
    return updateSingleAttr(text, lines, block.line, [['status', nextStatus]], spec, `Gate marked ${nextStatus}.`);
  }

  return { ok: false, error: `Block :::${block.name} on line ${request.line + 1} has no interactive preview actions.` };
}

function applyDecisionAction(
  text: string,
  lines: readonly string[],
  block: TagBlock,
  request: InteractiveRequest,
  spec: SpecVersion,
  today: string,
): InteractiveResult {
  const note = request.text?.trim() ?? '';
  if (request.action === 'comment') {
    if (!note) return { ok: false, error: 'Enter a comment first.' };
    const actor = requireActor(request.by);
    if (!actor.ok) return actor;
    const ensured = ensureBlockId(text, block, 'D', spec);
    if (!ensured.ok) return ensured;
    return fromReview(addComment(ensured.text, ensured.id, { by: actor.by, today, text: note }));
  }

  const nextStatus =
    request.action === 'accept'
      ? 'accepted'
      : request.action === 'reject'
        ? 'rejected'
        : request.action === 'reopen'
          ? 'proposed'
          : undefined;
  if (!nextStatus) return { ok: false, error: `Action "${request.action}" is not supported on a decision.` };

  if (request.action !== 'reopen') {
    const superseded = supersededBy(tagBlocks(text));
    if (block.id && superseded.get(block.id)?.length) {
      return {
        ok: false,
        error: `Decision ${block.id} is superseded by ${superseded.get(block.id)!.join(', ')} and must remain superseded.`,
      };
    }
  }

  const actor = normalizeActor(request.by);
  if (note && !actor) {
    return { ok: false, error: 'Set your review author name (@name) to attach a comment.', needsActor: true };
  }

  const attrs: Array<readonly [string, string]> = [['status', nextStatus]];
  if (nextStatus === 'accepted' || nextStatus === 'rejected') {
    attrs.push(['date', today]);
    if (!block.values.owner && actor) attrs.push(['owner', actor]);
  }
  const updated = updateSingleAttr(text, lines, block.line, attrs, spec, `Decision marked ${nextStatus}.`);
  if (!updated.ok || !note || !actor) return updated;

  const refreshed = tagBlocks(updated.text).find((b) => b.line === block.line);
  if (!refreshed) return updated;
  const ensured = ensureBlockId(updated.text, refreshed, 'D', spec);
  if (!ensured.ok) return ensured;
  const commented = addComment(ensured.text, ensured.id, { by: actor, today, text: note });
  if (!commented.ok) return { ok: false, error: commented.error };
  return { ok: true, text: commented.text, line: block.line, message: `Decision marked ${nextStatus} with a comment.` };
}

function applyOptionAction(
  text: string,
  lines: readonly string[],
  blocks: readonly TagBlock[],
  block: TagBlock,
  action: InteractiveAction,
  spec: SpecVersion,
): InteractiveResult {
  const nextStatus =
    action === 'choose'
      ? 'chosen'
      : action === 'reject'
        ? 'rejected'
        : action === 'defer'
          ? 'deferred'
          : action === 'reopen'
            ? 'considered'
            : undefined;
  if (!nextStatus) return { ok: false, error: `Action "${action}" is not supported on an option.` };

  let current = text;
  if (nextStatus === 'chosen') {
    const parent = enclosing(block, 'alternatives');
    if (parent) {
      const siblings = blocks.filter(
        (b) => b.name === 'option' && b.parent === parent && b.line !== block.line && (tagValue(b, 'status') ?? 'considered').toLowerCase() === 'chosen',
      );
      for (const sib of siblings) {
        const sibLine = editLineAttrs(lines[sib.line] ?? '', [['status', 'considered']], spec);
        if (sibLine === null) {
          return { ok: false, error: `The attributes on line ${sib.line + 1} cannot be updated: check its {…} list.` };
        }
        current = replaceLineInText(current, sib.line, sibLine);
      }
    }
  }
  const currentLines = current.split(/\r?\n/);
  return updateSingleAttr(current, currentLines, block.line, [['status', nextStatus]], spec, `Option marked ${nextStatus}.`);
}

function updateSingleAttr(
  text: string,
  lines: readonly string[],
  line: number,
  attrs: ReadonlyArray<readonly [string, string]>,
  spec: SpecVersion,
  message: string,
): InteractiveResult {
  const updatedLine = editLineAttrs(lines[line] ?? '', attrs, spec);
  if (updatedLine === null) {
    return { ok: false, error: `The attributes on line ${line + 1} cannot be updated: check its {…} list.` };
  }
  return { ok: true, text: replaceLineInText(text, line, updatedLine), line, message };
}

/**
 * Diagnostics of severity `error` in `after` that were not already present in `before` (compared by code and message,
 * so shifted line numbers do not count as new errors). When `allowOpenReview` is true (e.g. explicitly adding a
 * review comment to an `approved` document), `review/open` is permitted so the editor can flag it naturally.
 */
export function newValidationErrors(
  before: string,
  after: string,
  options: ValidateOptions = {},
  allowOpenReview = false,
): Diagnostic[] {
  const errorsOf = (src: string) =>
    validateSmd(src, options).filter((d) => d.severity === 'error' && (!allowOpenReview || d.code !== 'review/open'));
  const seen = new Map<string, number>();
  for (const d of errorsOf(before)) {
    const key = `${d.code} ${d.message}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const added: Diagnostic[] = [];
  for (const d of errorsOf(after)) {
    const key = `${d.code} ${d.message}`;
    const left = seen.get(key) ?? 0;
    if (left > 0) seen.set(key, left - 1);
    else added.push(d);
  }
  return added;
}

// ---------------------------------------------------------------------------
// Card quick-edit for semantic containers (attributes, title, and body)
// ---------------------------------------------------------------------------

/** Semantic, project, developer, callout, and card containers that support inline quick-edit in Preview. */
export const EDITABLE_CONTAINERS: readonly string[] = [
  'note',
  'info',
  'tip',
  'success',
  'warning',
  'danger',
  'question',
  'requirement',
  'constraint',
  'acceptance',
  'assumption',
  'evidence',
  'non-goals',
  'example',
  'limitation',
  'deprecated',
  'decision',
  'risk',
  'option',
  'milestone',
  'gate',
  'incident',
  'api',
  'schema',
  'card',
  'details',
  'box',
  'agent',
  'human',
];

const EDITABLE_SET = new Set(EDITABLE_CONTAINERS);
const FLAG_ATTRS = new Set(['collapsible', 'open']);
const COLOR_SKIP = new Set(['color', 'bg', 'border']);
const COLOR_FIELDS = new Set(['accent']);
const FIELD_LABELS: Readonly<Record<string, string>> = {
  'applies-to': 'Applies to',
  'depends-on': 'Depends on',
  'review-by': 'Review by',
  accent: 'Accent color',
};

export interface EditableAttrField {
  name: string;
  kind: 'select' | 'flag' | 'text' | 'color';
  label: string;
  value: string;
  options?: string[];
}

export interface EditableBlock {
  /** Zero-based opening line in the source document. */
  line: number;
  kind: string;
  id?: string;
  title: string;
  hasTitle: boolean;
  body: string;
  fields: EditableAttrField[];
}

export interface ContainerBlockUpdate {
  line: number;
  kind?: string;
  title?: string;
  attrs?: Record<string, string | true | null>;
  body?: string;
}

function labelForAttr(key: string): string {
  return ownEntry(FIELD_LABELS, key) ?? key.charAt(0).toUpperCase() + key.slice(1).replaceAll('-', ' ');
}

function buildEditableField(key: string, spec: ContainerSpec, values: ReadonlyMap<string, string>): EditableAttrField {
  const value = values.get(key) ?? '';
  const choices = spec.values?.[key];
  if (choices) {
    const options = ['', ...choices, ...(value && !choices.includes(value) ? [value] : [])];
    return { name: key, kind: 'select', label: labelForAttr(key), value, options };
  }
  if (FLAG_ATTRS.has(key)) {
    return { name: key, kind: 'flag', label: labelForAttr(key), value: values.has(key) ? 'true' : '' };
  }
  if (COLOR_FIELDS.has(key)) {
    const named: readonly string[] = NAMED_COLORS;
    const options = ['', ...named, ...(value && !named.includes(value) ? [value] : [])];
    return { name: key, kind: 'color', label: labelForAttr(key), value, options };
  }
  return { name: key, kind: 'text', label: labelForAttr(key), value };
}

/** Return quick-edit descriptors (title, typed attributes, and raw body) for every editable semantic container. */
export function editableBlocks(text: string): EditableBlock[] {
  const lines = text.split(/\r?\n/);
  const specVer = specVersion(parseFrontMatter(text).data);
  const blocks = tagBlocks(text);
  const out: EditableBlock[] = [];

  for (const b of blocks) {
    if (!EDITABLE_SET.has(b.name)) continue;
    const spec = ownEntry(CONTAINERS, b.name);
    if (!spec) continue;
    const rawOpen = lines[b.line] ?? '';
    const header = containerHeader(rawOpen, specVer);
    if (!header || (!header.attrs && rawOpen[header.name.end] === '{')) continue;
    const items = header.attrs ? lexAttrs(rawOpen.slice(header.attrs.start + 1, header.attrs.end - 1), specVer) : [];
    if (!items) continue;

    const values = new Map<string, string>();
    for (const item of items) {
      if (item.kind === 'key') values.set(item.name, item.value ?? 'true');
    }
    const hasTitle = Boolean(spec.title || spec.attrs?.includes('title'));
    const title = hasTitle ? (values.get('title') ?? rawOpen.slice(header.title.start, header.title.end)) : '';
    const fields: EditableAttrField[] = [];
    for (const key of spec.attrs ?? []) {
      if (key === 'title' || COLOR_SKIP.has(key)) continue;
      fields.push(buildEditableField(key, spec, values));
    }

    const closed = b.endLine > b.line && CONTAINER_CLOSE.test(lines[b.endLine] ?? '');
    const bodyEnd = closed ? b.endLine - 1 : b.endLine;
    const body = bodyEnd >= b.line + 1 ? lines.slice(b.line + 1, bodyEnd + 1).join('\n') : '';

    out.push({
      line: b.line,
      kind: b.name,
      ...(b.id ? { id: b.id } : {}),
      title,
      hasTitle,
      body,
      fields,
    });
  }

  return out;
}

/**
 * Surgically update a semantic container's opening attributes, title, and/or body text while preserving original
 * line endings and leaving every other line in the document untouched.
 */
export function updateContainerBlock(text: string, request: ContainerBlockUpdate): InteractiveResult {
  const lines = text.split(/\r?\n/);
  if (!Number.isInteger(request.line) || request.line < 0 || request.line >= lines.length) {
    return { ok: false, error: `Line ${request.line + 1} is outside the document.` };
  }
  const specVer = specVersion(parseFrontMatter(text).data);
  const block = tagBlocks(text).find((b) => b.line === request.line);
  if (!block || !EDITABLE_SET.has(block.name)) {
    return { ok: false, error: `No editable semantic block opens on line ${request.line + 1}.` };
  }
  if (request.kind && block.name !== request.kind) {
    return { ok: false, error: `Line ${request.line + 1} opens a :::${block.name}, not a :::${request.kind}.` };
  }
  const spec = ownEntry(CONTAINERS, block.name);
  if (!spec) return { ok: false, error: `Unknown container "${block.name}".` };

  const allowedAttrs = new Set(spec.attrs ?? []);
  let openingLine: string | null = lines[block.line] ?? '';
  if (request.attrs) {
    for (const [key, value] of Object.entries(request.attrs)) {
      if (!allowedAttrs.has(key) || key === 'title') {
        return { ok: false, error: `Attribute "${key}" is not valid on :::${block.name}.` };
      }
      if (openingLine === null) break;
      if (value === null || value === '') {
        openingLine = removeContainerAttr(openingLine, key, specVer);
      } else {
        openingLine = setContainerAttr(openingLine, key, value, specVer);
      }
    }
  }
  if (openingLine !== null && request.title !== undefined && (spec.title || allowedAttrs.has('title'))) {
    openingLine = setContainerTitle(openingLine, request.title, specVer);
  }
  if (openingLine === null) {
    return { ok: false, error: `The opening line (${block.line + 1}) could not be updated: check its {…} attributes.` };
  }

  const eol = /\r\n/.exec(text)?.[0] ?? '\n';
  const parts = text.split(/(\r\n|\n)/);
  const rows: Array<{ text: string; eol: string }> = [];
  for (let i = 0; i < parts.length; i += 2) {
    rows.push({ text: parts[i] ?? '', eol: parts[i + 1] ?? '' });
  }
  rows[block.line]!.text = openingLine;

  if (request.body !== undefined) {
    const closed = block.endLine > block.line && CONTAINER_CLOSE.test(lines[block.endLine] ?? '');
    const bodyStart = block.line + 1;
    const bodyEnd = closed ? block.endLine - 1 : block.endLine;
    const normalized = request.body.replaceAll(/\r\n?/g, '\n');
    const bodyLines = normalized === '' ? [] : normalized.split('\n');
    const lastRow = bodyEnd >= bodyStart ? rows[bodyEnd] : undefined;
    const fresh = bodyLines.map((t) => ({ text: t, eol }));
    if (lastRow && bodyEnd === rows.length - 1 && fresh.length > 0) {
      fresh[fresh.length - 1]!.eol = lastRow.eol;
    }
    rows.splice(bodyStart, Math.max(0, bodyEnd - bodyStart + 1), ...fresh);
  }

  return {
    ok: true,
    text: rows.map((r) => r.text + r.eol).join(''),
    line: block.line,
    message: `Updated ${block.name} block.`,
  };
}

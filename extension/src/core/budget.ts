import { peopleOnly } from './audience';
import { alertLines, htmlCommentLines } from './parse';
import type { Heading } from './render';
import { SETTLED_REQUIREMENT, tagBlocks, type TagBlock } from './semanticTags';
import { CONTAINERS } from './spec';
import { openTaskLines } from './taskLines';
import { own } from './util';

/**
 * Token budgets for the agent view (`smd agent --max-tokens N`).
 *
 * A view over the budget is shrunk in two steps: first condensed as with --brief, then whole
 * sections are omitted, each replaced by a one-line pointer that says how to read it:
 *
 *   [section omitted: ## Rollout plan, L120-L160, ≈420 tokens — smd agent plan.smd --section "Rollout plan"]
 *
 * Never omitted: the header (title, front matter facts, summary), text before the first
 * subsection, level-1 sections as a whole, sections that contain `:::agent` instructions, `:::non-goals` or a danger (`:::danger`
 * or a CAUTION alert, their own or from a file they include), sections requested with `sections` (and their
 * subsections), and the head blocks "Constraints that apply here" and "Dependencies of the selected content". A section
 * holding a `scope=document` constraint is never omitted, nor, while what needs it is kept, one holding a constraint
 * whose `applies-to` target is kept or a dependency of kept content (see applicability.ts). A section constraint
 * without `applies-to` goes with its section, whose pointer says `holds constraint`. When these alone are over the budget, the view ends
 * with a `[budget: …, required content does not fit]` line (see agentView's withOverflowLine).
 *
 * Order: sections without key content go first; sections with a danger or warning callout (or alert), an accepted,
 * implemented or verified requirement, an unvalidated assumption, a limitation not resolved, a constraint, an
 * accepted decision, an open question or an open task are kept longer. A question the lifecycle settled (answered,
 * incorporated, withdrawn) is ordinary content. Within each group the deepest
 * headings go first, then the largest, then the latest in the document. A parent section is only
 * omitted after its subsections, and its pointer then replaces theirs.
 */

/** Counts the tokens of a text: an exact tokenizer, or `estimateTokens`. */
export interface Tokenizer {
  /** Shown next to counts, e.g. `o200k_base`. */
  name: string;
  count: (text: string) => number;
}

export interface OmittedSection {
  /** Heading text. */
  heading: string;
  level: number;
  /** Zero-based first and last line of the section, including its subsections. */
  line: number;
  endLine: number;
  /** Tokens the section would have cost in the view. */
  tokens: number;
}

export interface BudgetResult {
  maxTokens: number;
  /** Size of the returned view, counted with the tokenizer when one is given (else estimated). */
  tokens: number;
  /** False when even the smallest view (everything that is never omitted) is over the budget. */
  fits: boolean;
  /** Diagrams, long code, :::details and completed tasks were condensed as with `brief`. */
  condensed: boolean;
  /** Omitted sections, in document order. */
  omitted: OmittedSection[];
}

export interface BudgetSection { heading: Heading; start: number; end: number }

const within = (inner: BudgetSection, outer: BudgetSection) => inner.start >= outer.start && inner.end <= outer.end;
const overlaps = (a: BudgetSection, b: BudgetSection) => a.start <= b.end && b.start <= a.end;

const SETTLED_QUESTION_STATES = new Set(['answered', 'incorporated', 'withdrawn']);

/** Whether zero-based `line` is hidden from agents (`{agent=skip}`, `:::human` or a block HTML comment). */
function hiddenAgentLine(text: string): (line: number) => boolean {
  const people = peopleOnly(text);
  const comments = htmlCommentLines(text);
  if (!people.length && !comments.length) return () => false;
  return (line) => people.some(([a, b]) => line >= a && line <= b)
    || comments.some(([a, b]) => line >= a && line < b);
}

/** Whether a `TagBlock` is active key content under token budgeting (`CONTAINERS[name].budgetTier`). */
function isActiveKeyBlock(b: TagBlock): boolean {
  const spec = own(CONTAINERS, b.name);
  const tier = spec?.budgetTier;
  if (tier !== 'key' && tier !== 'mandatory') return false;
  const status = (b.values.status ?? spec?.defaults?.status ?? '').trim().toLowerCase();
  switch (b.name) {
    case 'decision': return status === 'accepted';
    case 'requirement': return SETTLED_REQUIREMENT.includes(status);
    case 'assumption': return status !== 'validated' && status !== 'invalid';
    case 'limitation': return status !== 'resolved';
    case 'risk': return status !== 'closed';
    case 'question': return !SETTLED_QUESTION_STATES.has(status);
    case 'gate': return status !== 'waived';
    case 'milestone': return status !== 'completed';
    case 'incident': return status !== 'resolved';
    default: return true;
  }
}

/** Zero-based lines of unconditionally mandatory containers (`agent`, `non-goals`, `danger`) and `[!CAUTION]` alerts. */
function mandatoryLines(text: string): number[] {
  const hidden = hiddenAgentLine(text);
  const out: number[] = [];
  for (const b of tagBlocks(text)) {
    const spec = own(CONTAINERS, b.name);
    if (spec?.budgetTier === 'mandatory' && spec.carriedIntoSections && !spec.attrs?.includes('applies-to') && !hidden(b.line)) {
      out.push(b.line);
    }
  }
  for (const a of alertLines(text)) {
    if (a.callout === 'danger' && !hidden(a.marker)) out.push(a.marker);
  }
  return out;
}

/** Zero-based lines of active key content (open tasks, key/mandatory containers, `[!WARNING]`/`[!CAUTION]` alerts). */
function keyContentLines(text: string, ordinary?: ReadonlySet<number>): number[] {
  const hidden = hiddenAgentLine(text);
  const out = openTaskLines(text).filter((line) => !hidden(line));
  for (const b of tagBlocks(text)) {
    if (!hidden(b.line) && !ordinary?.has(b.line) && isActiveKeyBlock(b)) out.push(b.line);
  }
  for (const a of alertLines(text)) {
    if ((a.callout === 'warning' || a.callout === 'danger') && !hidden(a.marker)) out.push(a.marker);
  }
  return out;
}

/** Sections that may be omitted: not level 1, not skipped, no mandatory instructions, not requested. */
export function omittableSections(sections: BudgetSection[], lines: string[], requested: BudgetSection[] | null): BudgetSection[] {
  const candidates = sections.filter((s) =>
    s.heading.level > 1
    && s.heading.agent !== 'skip'
    && !requested?.some((r) => overlaps(s, r)));
  if (!candidates.length) return [];
  const locked = mandatoryLines(lines.join('\n'));
  if (!locked.length) return candidates;
  return candidates.filter((s) => !locked.some((l) => l >= s.start && l <= s.end));
}

/**
 * Omission order: least important first (see the module comment). `lines` are the whole document's. `ordinary` are
 * lines that look like key content but are not, such as the questions the lifecycle settled.
 */
export function omissionOrder(
  candidates: BudgetSection[], lines: string[], cost: (s: BudgetSection) => number, ordinary?: ReadonlySet<number>,
): BudgetSection[] {
  if (!candidates.length) return [];
  const keyLines = keyContentLines(lines.join('\n'), ordinary);
  const keepTier = (s: BudgetSection) => (keyLines.some((l) => l >= s.start && l <= s.end) ? 1 : 0);
  const ranked = candidates.map((s) => ({ s, tier: keepTier(s), tokens: cost(s) }));
  ranked.sort((a, b) => a.tier - b.tier
    || b.s.heading.level - a.s.heading.level
    || b.tokens - a.tokens
    || b.s.start - a.s.start);
  return ranked.map((r) => r.s);
}

/** Add a section to the omitted set, replacing any of its omitted subsections. Keeps document order. */
export function withOmitted(omitted: BudgetSection[], section: BudgetSection): BudgetSection[] {
  return [...omitted.filter((o) => !within(o, section)), section].sort((a, b) => a.start - b.start);
}

/**
 * `[section omitted: ## Rollout plan, L120-L160, ≈420 tokens — smd agent plan.smd --section "Rollout plan"]`, with
 * `, holds danger, question` after the tokens when the section shows those cues.
 */
export function omissionPointer(s: BudgetSection, tokens: number, file = '<file>', cues: string[] = []): string {
  const heading = `${'#'.repeat(s.heading.level)} ${s.heading.text}`;
  const query = s.heading.text.includes('"') ? s.heading.slug : s.heading.text;
  const read = `smd agent ${quoteArg(file)} --section "${query}"`;
  const holds = cues.length ? `, holds ${cues.join(', ')}` : '';
  return `[section omitted: ${heading}, L${s.start + 1}-L${s.end + 1}, ≈${tokens} tokens${holds} — ${read}]`;
}

function quoteArg(arg: string): string {
  return /[\s"']/.test(arg) ? JSON.stringify(arg) : arg;
}

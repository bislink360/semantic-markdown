import { maskCodeSpans } from './codeSpans';
import { RULE_CODES, type RuleCode } from './ruleCodes';
import { closesFenceLine, codeFenceOpen, suggest } from './util';
import type { Diagnostic, RuleSetting, RuleSettings } from './validationContext';

export { RULE_CODES, type RuleCode, type RuleSetting, type RuleSettings };

/** What an agent sees when an id names nothing, or more than one block. */
const SEES_NOTHING = 'An agent reading the view finds this reference with nothing to follow.';
const SEES_TWO = 'An agent reading the view sees more than one block with this id and cannot tell which one is meant.';

/**
 * The view fidelity class (R7): every state where the agent view would show, hide or resolve something other than what
 * the source says. Each is an error on every construct, and its message ends with what the agent will see. A rule
 * setting can still change its severity, as for any rule.
 */
export const VIEW_FIDELITY: Readonly<Record<string, string>> = {
  'id/grammar': '',
  'id/duplicate': SEES_TWO,
  'figure/duplicate-id': SEES_TWO,
  'ref/ambiguous': SEES_TWO,
  'link/ambiguous-anchor': SEES_TWO,
  'ref/unknown': SEES_NOTHING,
  'figure/unknown-ref': SEES_NOTHING,
  'link/missing-anchor': SEES_NOTHING,
};

/** The class of a diagnostic code: `view-fidelity` for the codes of VIEW_FIDELITY, else undefined. */
export const diagnosticClass = (code: string): 'view-fidelity' | undefined => (Object.hasOwn(VIEW_FIDELITY, code) ? 'view-fidelity' : undefined);

/**
 * Codes Semantic Markdown 2.0 removed, with the code that reports their problems now and what changed. A rule setting
 * or suppression comment that names one is reported as `rules/unknown` with this explanation (a comment gets a fix
 * to the new code), rather than as a code that never existed.
 */
const REMOVED_CODES: Readonly<Record<string, { code: string; why: string }>> = {
  'figure/kind': { code: 'attrs/value', why: 'was merged into "attrs/value" in Semantic Markdown 2.0: an invalid kind on a ":::figure" is an "attrs/value" error' },
  'deprecated/agent-priority': {
    code: 'attrs/unknown', why: 'was removed in Semantic Markdown 2.0 with "priority" on ":::agent", which is now reported as "attrs/unknown"',
  },
};

/**
 * What became of a removed rule code, or of a category (`deprecated/*`) whose every code was removed: the code to
 * name instead and why. Undefined for any other pattern.
 */
export function removedRule(pattern: string): { code: string; why: string } | undefined {
  if (Object.hasOwn(REMOVED_CODES, pattern)) return REMOVED_CODES[pattern];
  if (!pattern.endsWith('/*') || isKnownRule(pattern)) return undefined;
  const removed = Object.keys(REMOVED_CODES).filter((c) => c.startsWith(pattern.slice(0, -1)));
  if (!removed.length) return undefined;
  const codes = [...new Set(removed.map((c) => REMOVED_CODES[c].code))];
  return { code: codes.join(', '), why: `names only codes removed in Semantic Markdown 2.0 (${removed.map((c) => `"${c}"`).join(', ')})` };
}

/** The `rules/unknown` message for a pattern that names no known code. */
function unknownRuleMessage(pattern: string, where: string): string {
  const removed = removedRule(pattern);
  if (removed) return `Rule "${pattern}"${where} ${removed.why}. Name "${removed.code}" instead.`;
  const hint = suggest(pattern, Object.keys(RULE_CODES));
  return `Unknown rule "${pattern}"${where}${hint ? ` — did you mean "${hint}"?` : '.'}`;
}

const SETTINGS: readonly string[] = ['off', 'error', 'warning', 'info', 'hint'];

/** Does a rule key or suppression pattern (`code`, `category/*` or `*`) name at least one known code? */
export function isKnownRule(pattern: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('/*')) return Object.keys(RULE_CODES).some((c) => c.startsWith(pattern.slice(0, -1)));
  return Object.hasOwn(RULE_CODES, pattern);
}

function matches(pattern: string, code: string): boolean {
  return pattern === '*' || pattern === code || (pattern.endsWith('/*') && code.startsWith(pattern.slice(0, -1)));
}

function settingFor(code: string, rules: RuleSettings): RuleSetting | undefined {
  if (Object.hasOwn(rules, code)) return rules[code];
  const category = `${code.split('/')[0]}/*`;
  if (Object.hasOwn(rules, category)) return rules[category];
  return Object.hasOwn(rules, '*') ? rules['*'] : undefined;
}

/** Apply rule settings: drop diagnostics whose rule is `off` and change the severity of the rest. */
export function applyRuleSettings(diagnostics: Diagnostic[], rules: RuleSettings): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const d of diagnostics) {
    const setting = settingFor(d.code, rules);
    if (setting === 'off') continue;
    out.push(setting ? { ...d, severity: setting } : d);
  }
  return out;
}

/**
 * Check a parsed config file (`smd.config.json` / `.smdrc`). Returns its rule settings and problems
 * such as unknown codes or settings, which callers report where the file is loaded.
 */
export function readRuleConfig(data: unknown): { rules: RuleSettings; problems: string[] } {
  const rules: RuleSettings = {};
  const problems: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { rules, problems: ['The config must be a JSON object.'] };
  const raw = (data as Record<string, unknown>).rules;
  if (raw === undefined) return { rules, problems };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { rules, problems: ['"rules" must be an object of rule code → setting.'] };
  for (const [key, value] of Object.entries(raw)) {
    if (!isKnownRule(key)) {
      problems.push(unknownRuleMessage(key, ''));
      continue;
    }
    if (typeof value !== 'string' || !SETTINGS.includes(value)) {
      problems.push(`Rule "${key}" must be one of: ${SETTINGS.join(', ')}.`);
      continue;
    }
    rules[key] = value as RuleSetting;
  }
  return { rules, problems };
}

// Inline suppression comments

const COMMENT = /<!--\s*smd-(disable-next-line|disable-line|disable|enable)\b([^>]*?)\s*-->/g;

/**
 * Honor suppression comments, outside code fences and inline code spans (a comment quoted as `code` is an example):
 * - `<!-- smd-disable-next-line [codes] -->` for the line below
 * - `<!-- smd-disable-line [codes] -->` for its own line
 * - `<!-- smd-disable [codes] -->` … `<!-- smd-enable [codes] -->` for a range of lines
 * Codes are separated by spaces or commas and may use `category/*`; no codes means every rule.
 * Unknown codes are reported as `rules/unknown`, with a fix when a close match exists.
 */
export function applySuppressions(text: string, diagnostics: Diagnostic[], reportUnknown = true): Diagnostic[] {
  const lines = text.split(/\r?\n/);
  const suppressed = new Map<number, string[]>();
  const add = (line: number, patterns: string[]) => suppressed.set(line, [...(suppressed.get(line) ?? []), ...patterns]);
  const problems: Diagnostic[] = [];
  let open: string[] = [];
  let fence: { char: string; len: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      if (open.length) add(i, open);
      continue;
    }
    const fenceOpen = codeFenceOpen(raw);
    if (fenceOpen) fence = { char: fenceOpen.char, len: fenceOpen.len };
    // Code spans are blanked to spaces of the same length, so columns still match `raw`.
    for (const m of maskCodeSpans(raw).matchAll(COMMENT)) {
      const patterns = m[2].split(/[\s,]+/).filter(Boolean);
      const start = m.index! + m[0].indexOf(m[2].trim() || '-->');
      for (const p of patterns) {
        if (isKnownRule(p)) continue;
        const col = raw.indexOf(p, start);
        const hint = removedRule(p)?.code ?? suggest(p, Object.keys(RULE_CODES));
        problems.push({
          line: i, column: col, endColumn: col + p.length, severity: 'warning', code: 'rules/unknown',
          message: unknownRuleMessage(p, ' in suppression comment'),
          ...(hint ? { fix: { line: i, column: col, endColumn: col + p.length, replacement: hint, title: `Change to "${hint}"` } } : {}),
        });
      }
      const list = patterns.length ? patterns : ['*'];
      if (m[1] === 'disable-next-line') add(i + 1, list);
      else if (m[1] === 'disable-line') add(i, list);
      else if (m[1] === 'disable') open = [...open, ...list];
      else {
        open = patterns.length ? reenablePatterns(open, patterns) : [];
      }
    }
    if (open.length) add(i, open);
  }

  const kept = diagnostics.filter((d) => !(suppressed.get(d.line) ?? []).some((p) => matches(p, d.code)));
  if (!reportUnknown) return kept;
  return [...kept, ...problems.filter((d) => !(suppressed.get(d.line) ?? []).some((p) => matches(p, d.code)))];
}

function reenablePatterns(open: readonly string[], patterns: readonly string[]): string[] {
  const allCodes = Object.keys(RULE_CODES);
  return open.flatMap((o) => {
    if (patterns.some((p) => matches(p, o))) return [];
    const isWildcard = o === '*' || o.endsWith('/*');
    if (isWildcard && patterns.some((p) => matches(o, p) || (o === '*' && p.endsWith('/*')))) {
      return allCodes.filter((c) => matches(o, c) && !patterns.some((p) => matches(p, c)));
    }
    return [o];
  });
}

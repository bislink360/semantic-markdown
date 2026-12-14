import { EN, LOCALES, type MessageKey, type Messages } from './locales';
import { own } from './util';

export { EN, type MessageKey, type Messages };

/**
 * Localized UI labels in rendered HTML: the words the renderer adds around a document's own text (callout titles,
 * "Overdue", "Figure 2", "Footnotes", the site's navigation…). A document picks its language with `lang:` in its
 * front matter, a BCP 47 tag such as `de` or `pt-BR`; renderers may take a fallback language for documents without
 * one. English is the base: a document without `lang`, or in English, renders exactly as it always has.
 *
 * Only the HTML for people is localized. Agent views, `smd to-md` and validator messages stay English: they are
 * read by agents and tools, where stable, compact output matters more.
 */

/**
 * Groups of words for values written in the document (`status: draft`, `impact=high`, `color=green`…). In
 * English each word is the value itself, so `term` changes nothing there.
 */
export type TermGroup =
  'audience' | 'docStatus' | 'decisionStatus' | 'impact' | 'likelihood' | 'riskStatus' | 'priority' | 'trend' | 'tone' | 'color'
  | 'requirementStatus' | 'constraintLevel' | 'assumptionStatus' | 'evidenceResult' | 'questionStatus' | 'exampleKind' | 'limitationStatus'
  | 'optionStatus' | 'effort' | 'milestoneStatus' | 'gateStatus' | 'incidentStatus';

/** The language when a document names none. */
export const DEFAULT_LANG = 'en';

/** Every language with labels, English first. */
export const SUPPORTED_LANGUAGES: readonly string[] = [DEFAULT_LANG, ...Object.keys(LOCALES).sort((a, b) => a.localeCompare(b, 'en'))];

/** A well-formed BCP 47 tag: a 2–3 letter language, then subtags (`pt-BR`, `zh-Hant-TW`). `_` is read as `-`. */
const TAG = /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i;

/** The value as a language tag (trimmed, `_` read as `-`), or undefined when it is not one. */
export function languageTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const tag = value.trim().replaceAll('_', '-');
  return TAG.test(tag) ? tag : undefined;
}

/**
 * The supported language for a tag, by BCP 47 lookup: the whole tag, then without its last subtag, and so on
 * (`pt-BR` → `pt`, `zh-Hant-TW` → `zh`). Undefined when none matches.
 */
export function matchLanguage(tag: string): string | undefined {
  const parts = (languageTag(tag) ?? '').toLowerCase().split('-');
  for (let n = parts.length; n > 0; n--) {
    const candidate = parts.slice(0, n).join('-');
    if (SUPPORTED_LANGUAGES.includes(candidate)) return candidate;
  }
  return undefined;
}

/** Is this tag English (`en`, `en-GB`…)? English documents render without language attributes, as before. */
export const isEnglish = (tag: string): boolean => tag.toLowerCase().split('-')[0] === DEFAULT_LANG;

/** The language a document renders in: its own `lang` when it is a language tag, else the fallback, else English. */
export function documentLanguage(lang: unknown, fallback?: unknown): string {
  return languageTag(lang) ?? languageTag(fallback) ?? DEFAULT_LANG;
}

const resolved = new Map<string, Messages>();

/** The labels for a language tag. Each label a locale lacks (or leaves empty) is the English one. */
export function messagesFor(tag: string | undefined): Messages {
  const lang = (tag && matchLanguage(tag)) || DEFAULT_LANG;
  let messages = resolved.get(lang);
  if (!messages) {
    messages = completeMessages(lang === DEFAULT_LANG ? undefined : own(LOCALES, lang));
    resolved.set(lang, messages);
  }
  return messages;
}

/** A locale with English in place of each label it lacks or leaves empty. */
export function completeMessages(locale: Partial<Messages> | undefined): Messages {
  const out: Record<string, string> = { ...EN };
  for (const [key, text] of Object.entries(locale ?? {})) if (text) out[key] = text;
  return out as Messages;
}

/** Are these the English labels? */
export const isEnglishMessages = (messages: Messages): boolean => messages === messagesFor(DEFAULT_LANG);

/** A label with its `{name}` placeholders filled in; unknown placeholders stay as written. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replaceAll(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : all));
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The word for a value written in the document, e.g. `term(m, 'docStatus', 'draft')`. A value written in lower
 * case or capitalized gets the word in the same case; any other value (unknown, or `HIGH`) stays as written.
 */
export function term(messages: Messages, group: TermGroup, value: string): string {
  const lower = value.toLowerCase();
  const key = `${group}.${lower}`;
  if (!Object.hasOwn(messages, key)) return value;
  const word = messages[key as MessageKey];
  if (value === lower) return word;
  return value === capital(lower) ? capital(word) : value;
}

/** A label by key, filled in: `label(m, 'figure.table', { n: 2 })`. */
export function label(messages: Messages, key: MessageKey, values: Record<string, string | number> = {}): string {
  return format(messages[key], values);
}

/** The labels the page runtime (media/runtime.js) reads from `data-smd-labels`, by their key without `runtime.`. */
export function runtimeLabels(messages: Messages): Record<string, string> {
  return prefixed(messages, 'runtime.');
}

/** The labels the site script (media/site.js) reads from `data-smd-labels`: search messages. */
export function siteScriptLabels(messages: Messages): Record<string, string> {
  return prefixed(messages, 'site.search');
}

function prefixed(messages: Messages, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, text] of Object.entries(messages)) {
    if (key.startsWith(prefix) && key !== prefix) out[key.slice(key.indexOf('.') + 1)] = text;
  }
  return out;
}

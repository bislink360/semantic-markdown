import { parseSmd } from './parse';
import { sectionsOf } from './sections';
import { tagBlocks } from './semanticTags';

/** The lines of a document that are for people only: its `{agent=skip}` sections, and its `:::human` blocks unless they are shown. */
export function peopleOnly(text: string, includeHuman = false): Array<[number, number]> {
  const lines = text.split(/\r?\n/);
  const hidden: Array<[number, number]> = sectionsOf(parseSmd(text).headings, lines.length)
    .filter((s) => s.heading.agent === 'skip').map((s) => [s.start, s.end]);
  if (!includeHuman) hidden.push(...tagBlocks(text).filter((b) => b.name === 'human').map((b) => [b.line, b.endLine] as [number, number]));
  return hidden;
}

/**
 * The text an agent-facing list reads (`smd tasks`, `risks`, `trace`, `decisions`, `meta`, and the counts of the
 * outline and the index): every line for people only, its `{agent=skip}` sections and `:::human` blocks, is blanked,
 * so nothing written for people reaches an agent through any command. Lines keep their numbers, so file:line
 * references still point at the source (6.0.0).
 */
export function agentText(text: string): string {
  const hidden = peopleOnly(text);
  if (!hidden.length) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const [start, end] of hidden) for (let i = start; i <= end && i < lines.length; i++) lines[i] = '';
  return lines.join(eol);
}

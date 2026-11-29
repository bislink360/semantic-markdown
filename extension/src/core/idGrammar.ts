/**
 * The id grammar (spec §5.3), the one definition every reader of an id uses: the `{#id}` of a container, a figure, a
 * heading, a task or an inline span, the id attributes and directives that name one, the editors' rename and the
 * TextMate grammars. An id is one or more runs of ASCII letters, digits, `_` and `-`, joined by single dots:
 * `R1`, `R-2.1-1`, `fig.3`. A space ends it, so `{#a.b .wide}` is the id `a.b` and the class `wide`.
 */

/** The characters of one run of an id. */
const ID_RUN = '[A-Za-z0-9_-]+';

/** An id as a regular expression source, without anchors. */
export const ID_SOURCE = `${ID_RUN}(?:\\.${ID_RUN})*`;

/** A whole string that is an id. */
export const ID_PATTERN = new RegExp(`^${ID_SOURCE}$`);

/** The rule as a person reads it, for messages. */
export const ID_RULE = 'An id is ASCII letters, digits, "_" and "-", with single dots between them (spec §5.3)';

/** Whether `text` is an id. */
export const isId = (text: string): boolean => ID_PATTERN.test(text);

const RUN_CHAR = /[A-Za-z0-9_-]/;

/**
 * The first character of `written` that keeps it from being an id, or undefined when it is one. A dot is reported
 * where it starts or ends the id or follows another dot; an empty id reports nothing to name, as `""`.
 */
export function idProblemChar(written: string): string | undefined {
  if (isId(written)) return undefined;
  if (!written) return '';
  for (let i = 0; i < written.length; i++) {
    const ch = written[i]!;
    if (RUN_CHAR.test(ch)) continue;
    const dotFits = ch === '.' && i > 0 && i < written.length - 1 && written[i - 1] !== '.';
    if (!dotFits) return String.fromCodePoint(written.codePointAt(i) ?? 0);
  }
  return undefined;
}

/**
 * The ids an attribute list writes after `#` that the grammar rejects: each as written up to the next space or the
 * end, with the character that breaks it. Used to say why a list does not parse.
 */
export function rejectedIds(attrList: string): Array<{ written: string; char: string }> {
  const found: Array<{ written: string; char: string }> = [];
  const unquoted = attrList.replaceAll(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g, '""');
  for (const m of unquoted.matchAll(/(?:^|\s)#([^\s{}]*)/g)) {
    const written = m[1] ?? '';
    const char = idProblemChar(written);
    if (char !== undefined) found.push({ written, char });
  }
  return found;
}

/** The message for an id the grammar rejects, naming the character, the construct and the rule. */
export function idGrammarMessage(written: string, char: string, construct: string): string {
  const what = char === '' ? 'is empty' : char === '.' ? 'has a "." at its start or end, or two in a row' : `has "${char}", which an id can't hold`;
  return `The id "${written}" on ${construct} ${what}. ${ID_RULE}. An agent reading the view sees no id here, so references to it name nothing.`;
}

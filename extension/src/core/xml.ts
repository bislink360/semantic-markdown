/**
 * XML 1.0 character filtering, entity escaping, and CDATA wrapping shared by Word (.docx)
 * and Confluence storage-format exporters.
 */

const isXmlChar = (code: number): boolean =>
  code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code < 0xd800) || (code > 0xdfff && code < 0xfffe) || code > 0xffff;

/** The characters XML 1.0 allows: tab, newlines, and U+0020+ excluding lone surrogates, U+FFFE and U+FFFF. */
function xmlChars(value: string): string {
  let out = '';
  for (const ch of value) if (isXmlChar(ch.codePointAt(0) ?? 0)) out += ch;
  return out;
}

/** Text in XML 1.0: invalid XML characters are dropped, markup characters escaped. */
export function xmlText(value: string): string {
  return xmlChars(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Double-quoted XML 1.0 attribute value. */
export function xmlAttr(value: string): string {
  return xmlText(value).replaceAll('"', '&quot;');
}

/** A CDATA section holding any text: `]]>` is split across two sections. */
export function cdata(value: string): string {
  return `<![CDATA[${xmlChars(value).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
}

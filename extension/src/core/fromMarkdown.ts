import { alertCallout } from './alerts';
import { todayOf } from './clock';
import { maskCodeSpans } from './codeSpans';
import { parseSmd } from './parse';
import { INLINE_DIRECTIVES, SMD_VERSION } from './spec';
import { own } from './util';

/** Escape unknown `:name[…]` patterns in plain Markdown outside code fences/spans so spec v2 keeps them literal. */
function escapeUnknownDirectives(text: string): string {
  const lines = text.split('\n');
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && raw.slice(m[0].length).trim() === '') fence = '';
      continue;
    }
    if (m) { fence = m[1]; continue; }
    if (!raw.includes(':')) continue;
    const masked = maskCodeSpans(raw);
    const cols: number[] = [];
    const re = /(^|[\s([{>*_~"'-]):([A-Za-z][A-Za-z0-9-]*)\[/g;
    for (const hit of masked.matchAll(re)) {
      const col = hit.index! + hit[1].length;
      if (col > 0 && raw[col - 1] === '\\') continue;
      if (!own(INLINE_DIRECTIVES, hit[2].toLowerCase())) cols.push(col);
    }
    if (!cols.length) continue;
    let next = raw;
    for (const col of cols.reverse()) next = `${next.slice(0, col)}\\${next.slice(col)}`;
    lines[i] = next;
  }
  return lines.join('\n');
}

/**
 * Upgrade plain Markdown: add front matter with `smd: 2` (SMD_VERSION) and turn GitHub alerts into callouts.
 */
export function markdownToSmd(md: string, fallbackTitle: string): string {
  let body = alertsToCallouts(md);
  if (/^---\r?\n/.test(body)) {
    if (/^smd\s*:/m.test(body.split(/\r?\n---/)[0])) return withoutHeadingAnchors(body);
    return withoutHeadingAnchors(escapeUnknownDirectives(body).replace(/^---\r?\n/, `---\nsmd: ${SMD_VERSION}\n`));
  }
  body = escapeUnknownDirectives(body);
  const h1 = /^#\s+(.+)$/m.exec(body);
  const title = h1 ? h1[1].trim() : fallbackTitle;
  if (h1) body = body.replace(h1[0] + '\n', '').replace(/^\s*\n/, '');
  const today = todayOf();
  return withoutHeadingAnchors(`---\nsmd: ${SMD_VERSION}\ntitle: ${JSON.stringify(title)}\nstatus: draft\nupdated: ${today}\n---\n\n${body}`);
}

/** GitHub alerts (`> [!NOTE]` and the rest, the marker in any case) as the callouts rendering gives them; lines joined with `\n`. */
function alertsToCallouts(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const callout = lines[i].startsWith('>') ? alertCallout(lines[i].slice(1).trim()) : undefined;
    if (!callout) { out.push(lines[i]); continue; }
    out.push(`:::${callout}`);
    while (i + 1 < lines.length && /^>/.test(lines[i + 1])) out.push(lines[++i].replace(/^>\s?/, ''));
    out.push(':::');
  }
  return out.join('\n');
}

/**
 * A Markdown body without front matter as `smd from-md` converts it for a spec v2 document.
 */
export function markdownBodyForSmd(body: string): string {
  return escapeUnknownDirectives(alertsToCallouts(body));
}

/** An anchor line as `smd to-md` writes it before a heading. */
const HEADING_ANCHOR = /^<a id="([^"]*)"><\/a>$/;

/**
 * Drop the `<a id="…"></a>` lines `smd to-md` writes before headings whose GitHub id differs from their own:
 * an anchor line right before a heading (or before a blank line and a heading) whose id is that heading's id
 * anyway. Any other anchor stays, so no id is lost.
 */
export function withoutHeadingAnchors(smd: string): string {
  const lines = smd.split('\n');
  if (!lines.some((l) => HEADING_ANCHOR.test(l))) return smd;
  const ids = new Map(parseSmd(smd).headings.map((h) => [h.line, h.slug]));
  const drop = new Set<number>();
  lines.forEach((line, i) => {
    const m = HEADING_ANCHOR.exec(line);
    if (!m) return;
    const id = m[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    if (ids.get(i + 1) === id) drop.add(i);
    else if (lines[i + 1] === '' && ids.get(i + 2) === id) drop.add(i).add(i + 1);
  });
  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

/** Fill a template's {{title}} and {{today}} placeholders. */
export function fillTemplate(text: string, title: string, today = todayOf()): string {
  return text.replace(/\{\{title\}\}/g, title.replace(/"/g, "'")).replace(/\{\{today\}\}/g, today);
}

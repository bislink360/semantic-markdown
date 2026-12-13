import { alertCallout } from './alerts';
import { todayOf } from './clock';
import { maskCodeSpans } from './codeSpans';
import { displayMath } from './containers';
import { parseFrontMatter } from './frontmatter';
import { parseSmd } from './parse';
import { INLINE_DIRECTIVES, SMD_VERSION } from './spec';
import { closesFenceLine, codeFenceOpen, own, stripTrailingHashes } from './util';

function maskInlineMathSpans(text: string): string {
  let out = text;
  let i = 0;
  const isOddEsc = (s: string, idx: number) => {
    let n = 0;
    for (let k = idx - 1; k >= 0 && s[k] === '\\'; k--) n++;
    return n % 2 === 1;
  };
  while (i < out.length) {
    const open = out.indexOf('$', i);
    if (open === -1) break;
    if (out[open + 1] === '$' || isOddEsc(out, open) || /\s/.test(out[open + 1] ?? ' ')) {
      i = open + (out[open + 1] === '$' ? 2 : 1);
      continue;
    }
    let close = open + 1;
    let found = -1;
    while ((close = out.indexOf('$', close)) !== -1) {
      if (!isOddEsc(out, close) && !/\s/.test(out[close - 1] ?? ' ') && !/\d/.test(out[close + 1] ?? '')) {
        found = close;
        break;
      }
      close++;
    }
    if (found === -1) { i = open + 1; continue; }
    out = out.slice(0, open) + ' '.repeat(found + 1 - open) + out.slice(found + 1);
    i = found + 1;
  }
  return out;
}

/** Escape unknown `:name[…]` patterns in plain Markdown outside front matter, code, and math so spec v2 keeps them literal. */
function escapeUnknownDirectives(text: string): string {
  const lines = text.split('\n');
  const fm = parseFrontMatter(text);
  const startLine = fm.present && fm.bodyStartLine > 0 ? fm.bodyStartLine : 0;
  const inMath = displayMath(lines);
  let fence: { char: string; len: number } | null = null;
  for (let i = startLine; i < lines.length; i++) {
    const raw = lines[i];
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      continue;
    }
    const open = codeFenceOpen(raw);
    if (open) { fence = { char: open.char, len: open.len }; continue; }
    if (inMath(i) || !raw.includes(':')) continue;
    const masked = maskInlineMathSpans(maskCodeSpans(raw));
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

function extractFirstH1(body: string): { title?: string; body: string } {
  const lines = body.split('\n');
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      continue;
    }
    const open = codeFenceOpen(raw);
    if (open) { fence = { char: open.char, len: open.len }; continue; }
    const m = /^ {0,3}#[ \t]+(\S[^\r\n]*)$/.exec(raw);
    if (m) {
      const title = stripTrailingHashes(m[1]!).trim();
      lines.splice(i, 1);
      while (i < lines.length && lines[i]!.trim() === '') lines.splice(i, 1);
      return { title: title || undefined, body: lines.join('\n') };
    }
  }
  return { body };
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
  const extracted = extractFirstH1(body);
  const title = extracted.title ?? fallbackTitle;
  body = extracted.body;
  const today = todayOf();
  return withoutHeadingAnchors(`---\nsmd: ${SMD_VERSION}\ntitle: ${JSON.stringify(title)}\nstatus: draft\nupdated: ${today}\n---\n\n${body}`);
}

/** GitHub alerts (`> [!NOTE]` and the rest, the marker in any case) as the callouts rendering gives them; lines joined with `\n`. */
function alertsToCallouts(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (fence) {
      if (closesFenceLine(raw, fence.char, fence.len)) fence = null;
      out.push(raw);
      continue;
    }
    const open = codeFenceOpen(raw);
    if (open) {
      fence = { char: open.char, len: open.len };
      out.push(raw);
      continue;
    }
    const callout = /^ {0,3}>/.test(raw) ? alertCallout(raw.replace(/^ {0,3}>/, '').trim()) : undefined;
    if (!callout) { out.push(raw); continue; }
    out.push(`:::${callout}`);
    while (i + 1 < lines.length && /^ {0,3}>/.test(lines[i + 1]!)) out.push(lines[++i]!.replace(/^ {0,3}>\s?/, ''));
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
  const safeTitle = title.replace(/"/g, "'");
  return text.replace(/\{\{title\}\}/g, () => safeTitle).replace(/\{\{today\}\}/g, () => today);
}

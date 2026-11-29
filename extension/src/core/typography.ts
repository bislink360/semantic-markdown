import type MarkdownIt from 'markdown-it';
import type { StateCore } from 'markdown-it';
import type { SpecEnv } from './specVersion';
import { own } from './util';

/**
 * Text rules (docs/reference/spec.md §4.8), for every markdown-it instance the .smd rules are on:
 * - **Typography:** no typographic replacements unless the front matter says `typography: true`.
 * - **Links:** only GFM autolink literals (`http://`, `https://`, `ftp://`, `mailto:`, `www.`, e-mail).
 */

/** The front matter key that turns typography on. */
export const TYPOGRAPHY_KEY = 'typography';

/** Whether front matter turns typography on: `typography: true` (a boolean; other values don't). */
export function typographyOf(data: Readonly<Record<string, unknown>> | undefined): boolean {
  return data !== undefined && own(data, TYPOGRAPHY_KEY) === true;
}

/** Whether the render `env` belongs to may make typographic replacements (only with `typography: true`). */
export function typographyOn(env: unknown): boolean {
  return (env as SpecEnv | null | undefined)?.smdTypography === true;
}

type Linkify = MarkdownIt['linkify'];
type Switchable = { options: MarkdownIt['options']; linkify: Linkify };

const saved = new WeakMap<StateCore, { typographer: boolean | undefined; linkify: Linkify }>();

/** Add the rules that read documents' text with spec v2 typography and GFM autolink literals. */
export function addTextRules(md: MarkdownIt): void {
  md.core.ruler.before('linkify', 'smd_text_rules', (state) => {
    const m = state.md as unknown as Switchable;
    saved.set(state, { typographer: m.options.typographer, linkify: m.linkify });
    if (!typographyOn(state.env)) m.options.typographer = false;
    m.linkify = gfmLinkify(m.linkify);
  });
  md.core.ruler.after('smartquotes', 'smd_text_rules_end', (state) => {
    const kept = saved.get(state);
    if (!kept) return;
    saved.delete(state);
    const m = state.md as unknown as Switchable;
    m.options.typographer = kept.typographer;
    m.linkify = kept.linkify;
  });
}

// GFM autolink literals

/** One GFM linkifier per linkify-it class: a host's own copy of linkify-it gets one of its own. */
const GFM = new WeakMap<object, Linkify>();

/** The GFM linkifier made with the class of `like` (so the plugin needs no linkify-it of its own). */
export function gfmLinkify(like: Linkify): Linkify {
  const Make = like.constructor as new () => Linkify;
  let gfm = GFM.get(Make);
  if (!gfm) {
    gfm = gfmAutolinks(new Make());
    GFM.set(Make, gfm);
  }
  return gfm;
}

const WWW = 'www.';

/**
 * linkify-it set to GFM's autolink literals: no fuzzy links (a domain without a scheme), e-mail addresses kept,
 * `//host` removed, and `www.` added as a scheme that must be written in lower case, as GitHub has it.
 */
function gfmAutolinks(linkify: Linkify): Linkify {
  return linkify
    .set({ fuzzyLink: false, fuzzyEmail: true, fuzzyIP: false })
    .add('//', null)
    .add(WWW, {
      validate: wwwLength,
      normalize: (match) => {
        match.url = `http://${match.url}`;
      },
    });
}

/** linkify-it's own patterns for a host (with an optional port) and a path. */
const HOSTS = new WeakMap<object, RegExp>();

/** The length of the host and path after `www.` at `pos` (0: not a link). */
function wwwLength(text: string, pos: number, self: Linkify): number {
  if (text.slice(pos - WWW.length, pos) !== WWW) return 0;
  let host = HOSTS.get(self);
  if (!host) {
    const re = (self as unknown as { re: Record<string, string> }).re;
    host = new RegExp(`^${re.src_host_port_strict}${re.src_path}`, 'i');
    HOSTS.set(self, host);
  }
  return host.exec(text.slice(pos))?.[0].length ?? 0;
}

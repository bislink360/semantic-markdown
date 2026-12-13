import { SMD_CSS, SMD_RUNTIME_JS, SMD_SITE_CSS, SMD_SITE_JS } from './assets';
import { blockActiveContent, contentPolicyMeta, withPageNonce } from './activeContent';
import { escapeHtml } from './attrs';
import { cdnNeeds, katexStylesheetTag, mermaidScriptTag } from './cdnAssets';
import { parseFrontMatter } from './frontmatter';
import { documentLanguage, isEnglishMessages, label, messagesFor, siteScriptLabels, term, type Messages } from './i18n';
import { renderSmd, type Heading } from './render';
import { dashboardHtml } from './siteDashboard';
import { linker as makeLinker, PAGE_SOURCE, pageOutput, rewriteLinks, siteBacklinks, type Linker } from './siteLinks';
import { headMetaHtml, imageUrl, llmsTxt, pageUrl, plainDescription, robotsTxt, sitemapXml, siteUrl } from './siteMeta';
import { breadcrumbsHtml, folderTitle, navOrder, navTree, pagerHtml, sidebarHtml, type NavFolder, type SitePage } from './siteNav';
import { searchDoc, searchIndexScript } from './siteSearch';
import { withoutReviewBlocks } from './review';
import { STATUS_VALUES } from './spec';

/**
 * A static documentation site from .smd documents (`smd build`), as a list of files to write: one page per
 * document in the same folder structure, a home page, a dashboard, a search index and shared assets in `_smd/`.
 * Pure: the caller reads the documents and writes the files.
 */

/** A document to publish; `path` is relative to the source folder with `/` separators. */
export interface SiteSource { path: string; text: string }

export interface SiteAssets { css: string; runtimeJs: string; siteCss: string; siteJs: string }

export interface SiteOptions {
  /** Site title (default: the home document's title, else `Documentation`). */
  title?: string;
  /** Deployment path such as `/docs/` or `https://example.com/docs/`: links become absolute. Default: relative links. */
  base?: string;
  /** YYYY-MM-DD for due dates and overdue tasks; defaults to the current date. */
  today?: string;
  /** The file reader for a document's code embeds (```lang file="…"```) and `:::include` blocks. */
  readFile?: (source: string) => ((relativePath: string) => string | undefined) | undefined;
  /** Stylesheets and scripts to write to `_smd/` (default: the bundled ones). */
  assets?: Partial<SiteAssets>;
  /**
   * The language of the site's navigation, search and dashboard, and of the labels in documents without a `lang:`
   * of their own: a BCP 47 tag such as `de`. Default: the home document's `lang`, else English.
   */
  lang?: string;
  /**
   * The site's public address, such as `https://example.com/docs/`, for canonical links, `og:url` and
   * `sitemap.xml` (and `robots.txt` at the root of a host). Links between pages stay as `base` makes them.
   * Default: `base` when it is an absolute `http(s)` URL, else none.
   */
  url?: string;
  /** The image link previews show (`og:image`): an absolute URL, or a path resolved against `url`. */
  image?: string;
  /** Keep `:::comment` and `:::suggestion` blocks on the pages, which a site leaves out by default. */
  comments?: boolean;
  /**
   * Load every page under the content policy (activeContent.ts), so the documents' scripts, event attributes,
   * frames and plug-ins do nothing and only the site's own scripts and the pinned diagram library run. Default
   * on; `false` leaves the documents' raw HTML active, as before 5.0.
   */
  contentPolicy?: boolean;
}

/** A file of the site: `path` relative to the site folder. */
export interface SiteFile { path: string; content: string }

export interface SiteBuild {
  files: SiteFile[];
  /** Local files the pages link to that are not documents (images, downloads), relative to the source folder, to copy. */
  assets: string[];
  pages: SitePage[];
  /** Documents left out because another document has the same page path (e.g. `a.md` next to `a.smd`). */
  skipped: string[];
}

/** Shared assets live here; a source folder with this name is left out. */
export const ASSET_DIR = '_smd';
export const SEARCH_INDEX = `${ASSET_DIR}/search-index.js`;

/** Root documents that become the home page, most preferred first. */
const HOME_NAMES = ['index.smd', 'index.md', 'index.markdown', 'readme.smd', 'readme.md', 'readme.markdown'];

interface BuiltPage extends SitePage {
  text: string;
  headings: Heading[];
  html: string;
  theme: string;
  /** The document's language tag. */
  lang: string;
}

interface Site {
  title: string;
  home: SitePage;
  dashboard: SitePage;
  tree: NavFolder;
  order: SitePage[];
  linker: Linker;
  assets: SiteAssets;
  /** The site's language tag, and its labels. */
  lang: string;
  m: Messages;
  /** The public address (ends in `/`) and the social image, when known. */
  url?: string;
  image?: string;
  /** Pages load under the content policy. */
  contentPolicy: boolean;
}

/** Build the site: every document rendered, linked and wrapped in the site's navigation. */
export function buildSite(sources: SiteSource[], options: SiteOptions = {}): SiteBuild {
  // Review blocks are left out of every page, and so of the search index and the dashboard too.
  const { chosen, skipped } = chooseSources(options.comments ? sources : sources.map((s) => ({ ...s, text: withoutReviewBlocks(s.text) })));
  const linker = makeLinker(options.base);
  const homePath = homeOf(chosen);
  const homeSource = chosen.find((s) => s.path === homePath);
  const lang = documentLanguage(options.lang, homeSource && parseFrontMatter(homeSource.text).data.lang);
  const m = messagesFor(lang);
  const outputs = new Map(chosen.map((s) => [s.path, s === homeSource ? 'index.html' : pageOutput(s.path)]));
  const assets = new Set<string>();
  const pages = chosen.map((s) => buildPage(s, outputs, linker, { ...options, lang }, assets));
  const homePage = pages.find((p) => p.source === homeSource?.path);
  const title = options.title?.trim() || homePage?.title || m['site.documentation'];
  const taken = new Set(pages.map((p) => p.output));
  const dashboardOutput = taken.has('dashboard.html') ? 'smd-dashboard.html' : 'dashboard.html';
  const dashboard: SitePage = { source: '', output: dashboardOutput, title: m['site.dashboard'] };
  const home: SitePage = homePage ?? { source: '', output: 'index.html', title };
  const tree = navTree(pages, homePage);
  const url = siteUrl(options.url, options.base);
  const site: Site = {
    title, home, dashboard, tree, order: navOrder(tree, home), linker, assets: { ...defaultAssets(), ...options.assets }, lang, m,
    url, image: imageUrl(options.image, url), contentPolicy: options.contentPolicy !== false,
  };
  const backlinks = siteBacklinks(chosen);
  const bySource = new Map(pages.map((p) => [p.source, p]));
  const files: SiteFile[] = pages.map((p) => ({
    path: p.output, content: pageShell(site, p, p.html, backlinksHtml(p, backlinks, bySource, site), { theme: p.theme, lang: p.lang }),
  }));
  if (!homePage) files.push({ path: home.output, content: pageShell(site, home, homeIndexHtml(site), '') });
  const dashboardBody = dashboardHtml(pages, { linker, output: dashboard.output, today: options.today, messages: m });
  files.push({ path: dashboard.output, content: pageShell(site, dashboard, dashboardBody, '') }, ...assetFiles(site, pages, options.today, options.readFile));
  // A file of the same name among the documents' linked files wins over the generated one.
  files.push(...discoveryFiles(site).filter((f) => !assets.has(f.path)));
  return { files, assets: [...assets].sort(compareText), pages: site.order, skipped };
}

/** `llms.txt` always; `sitemap.xml` and `robots.txt` when the site's public address is known. */
function discoveryFiles(site: Site): SiteFile[] {
  const documents = site.order.filter((p) => p.source);
  const href = (p: SitePage) => (site.url ? pageUrl(site.url, p.output) : site.linker.href('index.html', p.output));
  const llmsPages = documents.map((p) => ({ title: p.title, href: href(p), summary: plainDescription(p.summary) }));
  const files: SiteFile[] = [{ path: 'llms.txt', content: llmsTxt(site.title, plainDescription(site.home.summary), llmsPages) }];
  if (!site.url) return files;
  files.push({ path: 'sitemap.xml', content: sitemapXml(site.url, documents.length ? documents : [site.home]) });
  const robots = robotsTxt(site.url);
  if (robots) files.push({ path: 'robots.txt', content: robots });
  return files;
}

function defaultAssets(): SiteAssets {
  return { css: SMD_CSS, runtimeJs: SMD_RUNTIME_JS, siteCss: SMD_SITE_CSS, siteJs: SMD_SITE_JS };
}

/** One document per page path (`.smd` wins over `.md`), in path order; documents under `_smd/` are left out. */
function chooseSources(sources: SiteSource[]): { chosen: SiteSource[]; skipped: string[] } {
  const ordered = [...sources].filter((s) => PAGE_SOURCE.test(s.path))
    .sort((a, b) => Number(!a.path.endsWith('.smd')) - Number(!b.path.endsWith('.smd')) || compareText(a.path, b.path));
  const byOutput = new Map<string, SiteSource>();
  const skipped: string[] = [];
  for (const source of ordered) {
    const output = pageOutput(source.path).toLowerCase();
    if (byOutput.has(output) || source.path.startsWith(`${ASSET_DIR}/`)) skipped.push(source.path);
    else byOutput.set(output, source);
  }
  return { chosen: [...byOutput.values()].sort((a, b) => compareText(a.path, b.path)), skipped: skipped.sort(compareText) };
}

/** The root document that becomes the home page: `index`, else `README` (`.smd` before `.md`). */
function homeOf(sources: SiteSource[]): string | undefined {
  for (const name of HOME_NAMES) {
    const found = sources.find((s) => s.path.toLowerCase() === name);
    if (found) return found.path;
  }
  return undefined;
}

function buildPage(source: SiteSource, outputs: Map<string, string>, linker: Linker, options: SiteOptions, assets: Set<string>): BuiltPage {
  const output = outputs.get(source.path)!;
  const result = renderSmd(source.text, {
    readFile: options.readFile?.(source.path), file: source.path, today: options.today, lang: options.lang, reviewBlocks: options.comments ? 'shown' : 'hidden',
  });
  const rewritten = rewriteLinks(result.html, source.path, output, { pages: outputs, linker });
  rewritten.assets.forEach((a) => assets.add(a));
  const data = result.frontMatter;
  return {
    source: source.path,
    output,
    title: pageTitle(data, result.headings, source.path),
    summary: typeof data.summary === 'string' ? data.summary : null,
    status: typeof data.status === 'string' ? data.status.toLowerCase() : null,
    text: source.text,
    headings: result.headings,
    html: rewritten.html,
    theme: pageTheme(data.theme),
    lang: result.lang ?? 'en',
  };
}

/** Front matter `theme` (in any case), else auto. */
function pageTheme(value: unknown): string {
  const theme = String(value).toLowerCase();
  return theme === 'light' || theme === 'dark' ? theme : 'auto';
}

/** Front matter `title`, else the first `#` heading, else the file name. */
function pageTitle(data: Record<string, unknown>, headings: Heading[], path: string): string {
  if (typeof data.title === 'string' && data.title.trim()) return data.title.trim();
  const h1 = headings.find((h) => h.level === 1);
  return h1?.text ?? path.slice(path.lastIndexOf('/') + 1).replace(PAGE_SOURCE, '');
}

function backlinksHtml(page: BuiltPage, backlinks: Map<string, string[]>, bySource: Map<string, BuiltPage>, site: Site): string {
  const { linker, m } = site;
  const from = (backlinks.get(page.source) ?? []).map((s) => bySource.get(s)).filter((p): p is BuiltPage => p !== undefined);
  if (!from.length) return '';
  const items = from
    .sort((a, b) => compareText(a.title.toLowerCase(), b.title.toLowerCase()) || compareText(a.source, b.source))
    .map((p) => `<li><a href="${escapeHtml(linker.href(page.output, p.output))}">${escapeHtml(p.title)}</a></li>`);
  const title = m['site.linkedFrom'];
  return `<aside class="smd-site-backlinks" aria-label="${escapeHtml(title)}"><h2>${title}</h2><ul>${items.join('')}</ul></aside>`;
}

/** The generated home page when there is no index or README: every document by folder, with summary and status. */
function homeIndexHtml(site: Site): string {
  const count = site.order.filter((p) => p.source).length;
  const dashboard = `<a href="${escapeHtml(site.linker.href(site.home.output, site.dashboard.output))}">${site.m['site.dashboard']}</a>`;
  return `<article class="smd-doc smd-site-home"><h1 id="top">${escapeHtml(site.title)}</h1>`
    + `<p class="smd-site-lead">${label(site.m, 'site.documentCount', { count })} · ${dashboard}</p>${folderIndex(site, site.tree, 2)}</article>`;
}

function folderIndex(site: Site, folder: NavFolder, level: number): string {
  const pages = [...(folder.index ? [folder.index] : []), ...folder.pages];
  const list = pages.length ? `<ul class="smd-site-index">${pages.map((p) => indexItem(site, p)).join('')}</ul>` : '';
  const heading = Math.min(level, 4);
  const sub = folder.folders.map((f) => `<h${heading}>${escapeHtml(folderTitle(f))}</h${heading}>${folderIndex(site, f, level + 1)}`);
  return list + sub.join('');
}

function indexItem(site: Site, page: SitePage): string {
  const status = page.status ? statusBadge(page.status, site.m) : '';
  const summary = page.summary ? `<div class="smd-site-summary">${escapeHtml(page.summary)}</div>` : '';
  return `<li><a href="${escapeHtml(site.linker.href(site.home.output, page.output))}">${escapeHtml(page.title)}</a>${status}${summary}</li>`;
}

function statusBadge(status: string, m: Messages): string {
  const known = STATUS_VALUES.includes(status) ? status : 'unknown';
  return ` <span class="smd-doc-status smd-doc-status-${known}">${escapeHtml(term(m, 'docStatus', status))}</span>`;
}

/** The search index and the shared stylesheets and scripts. */
function assetFiles(site: Site, pages: BuiltPage[], today?: string, readFile?: SiteOptions['readFile']): SiteFile[] {
  const docs = pages.map((p) => searchDoc(p, { today, readFile: readFile?.(p.source) }));
  return [
    { path: `${ASSET_DIR}/smd.css`, content: site.assets.css },
    { path: `${ASSET_DIR}/site.css`, content: site.assets.siteCss },
    { path: `${ASSET_DIR}/runtime.js`, content: site.assets.runtimeJs },
    { path: `${ASSET_DIR}/site.js`, content: site.assets.siteJs },
    { path: SEARCH_INDEX, content: searchIndexScript({ v: 1, docs }) },
  ];
}

/** A page's theme preference and language tag (by default `auto` and the site's language). */
interface ShellOptions { theme?: string; lang?: string }

/** The labels the site script reads, on `<body>` when the site's language has them. */
function siteLabels(m: Messages): string {
  return isEnglishMessages(m) ? '' : ` data-smd-labels="${escapeHtml(JSON.stringify(siteScriptLabels(m)))}"`;
}

/**
 * A page of the site: header with search, sidebar, breadcrumbs, the content, backlinks and previous/next. Under the
 * content policy its nonce comes from the page itself, so a build is reproducible. Nonce-independent markup is
 * computed once before `withPageNonce` runs its two passes.
 */
function pageShell(site: Site, page: SitePage, content: string, backlinks: string, shell: ShellOptions = {}): string {
  const { m } = site;
  const body = site.contentPolicy ? blockActiveContent(content) : content;
  const theme = shell.theme ?? 'auto';
  const href = (to: string) => escapeHtml(site.linker.href(page.output, to));
  const root = escapeHtml(site.linker.href(page.output, 'index.html').replace(/index\.html$/, ''));
  const title = shellTitle(site, page);
  const meta = headMetaHtml({
    title: page === site.home ? site.title : page.title,
    siteTitle: site.title,
    description: plainDescription(page.summary),
    url: site.url ? pageUrl(site.url, page.output) : undefined,
    image: site.image,
  });
  const needs = cdnNeeds(content);
  const katex = needs.math ? katexStylesheetTag() : '';
  const headOpen = `<!DOCTYPE html>\n<html lang="${escapeHtml(shell.lang ?? site.lang)}" data-smd-theme-pref="${theme}">\n<head>\n<meta charset="utf-8">\n`;
  const middle = `<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Semantic Markdown">
<title>${escapeHtml(title)}</title>
${meta}${katex}<link rel="stylesheet" href="${href(`${ASSET_DIR}/smd.css`)}">
<link rel="stylesheet" href="${href(`${ASSET_DIR}/site.css`)}">
</head>
<body class="smd-body smd-site" data-smd-root="${root}"${siteLabels(m)}>
<a class="smd-site-skip" href="#smd-root">${m['site.skip']}</a>
<header class="smd-site-bar">
<button type="button" class="smd-site-menu" aria-controls="smd-site-nav" aria-expanded="false"><span aria-hidden="true">☰</span><span class="smd-site-sr">${m['site.menu']}</span></button>
<a class="smd-site-title" href="${href(site.home.output)}">${escapeHtml(site.title)}</a>
<div class="smd-site-search" role="search"><input type="search" id="smd-site-q" placeholder="${escapeHtml(m['site.search'])}" aria-label="${escapeHtml(m['site.searchLabel'])}" autocomplete="off" spellcheck="false"><div id="smd-site-results" class="smd-site-results" hidden></div></div>
<a class="smd-site-dash" href="${href(site.dashboard.output)}">${m['site.dashboard']}</a>
</header>
<div class="smd-site-layout">
<nav id="smd-site-nav" class="smd-site-nav" aria-label="${escapeHtml(m['site.documents'])}">${sidebarHtml(site.tree, page.output, site.linker)}</nav>
<div class="smd-site-content">
${breadcrumbsHtml(site.tree, page, site.home, site.linker, m)}
<main id="smd-root" tabindex="-1">${body}</main>
${backlinks}${pagerHtml(site.order, page, site.linker, m)}
</div>
</div>
`;
  const runtimeHref = href(`${ASSET_DIR}/runtime.js`);
  const siteJsHref = href(`${ASSET_DIR}/site.js`);
  const assemble = (policyNonce: string | undefined): string => {
    const nonce = policyNonce === undefined ? '' : ` nonce="${policyNonce}"`;
    const policy = policyNonce === undefined ? '' : contentPolicyMeta(policyNonce);
    const mermaid = needs.diagrams ? mermaidScriptTag(policyNonce) : '';
    return `${headOpen}${policy}${middle}${mermaid}<script${nonce} src="${runtimeHref}"></script>\n<script${nonce} src="${siteJsHref}"></script>\n</body>\n</html>\n`;
  };
  return site.contentPolicy ? withPageNonce(assemble) : assemble(undefined);
}

/**
 * The `<title>`: `Page · Site`; the home page is the site title, followed by its own title when that differs
 * (a site titled with `--title` whose home document has a longer title: `Site · Home title`).
 */
function shellTitle(site: Site, page: SitePage): string {
  if (page !== site.home) return `${page.title} · ${site.title}`;
  return page.source && page.title !== site.title ? `${site.title} · ${page.title}` : site.title;
}

/** Byte-order comparison, so the order doesn't depend on the locale. */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

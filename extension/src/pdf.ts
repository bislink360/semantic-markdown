import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requireOptional, searchPaths } from './optionalPackage';
import { browserEngine, fileExists, findInstalledBrowsers, type FindBrowserOptions, type InstalledBrowser } from './pdfBrowser';
import { embedRoots, isInside } from './workspace';

/**
 * `smd pdf`: print a rendered page to PDF with a headless Chromium: the browser given with `--browser` (or
 * SMD_BROWSER), else Playwright's or Puppeteer's when the user has installed one, else a Chrome, Edge,
 * Chromium or Brave installed on the machine (pdfBrowser.ts). smd doesn't bundle a browser; the packages are
 * resolved at run time like js-tiktoken (see optionalPackage.ts). Diagrams render in the page, so they print
 * as vector SVG.
 */
export const PDF_FORMATS = ['A4', 'Letter'];

export interface PdfOptions {
  /** Paper size, one of PDF_FORMATS. */
  format: string;
  landscape: boolean;
  /** Milliseconds to wait for the page to load, and again for diagrams to render. */
  timeout: number;
  /** Folders that `file:` subresources may be loaded from; defaults to the page's folder / workspace roots. */
  allowedRoots?: string[];
  /** Block outbound `http:` and `https:` requests during PDF rendering. */
  offline?: boolean;
}

export class PdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfError';
  }
}

/** True once the page runtime has rendered diagrams and loaded fonts (it sets data-smd-ready). */
export const PDF_READY_CHECK = "document.documentElement.getAttribute('data-smd-ready') === 'true'";

/** Headless printing doesn't fire beforeprint, on which the runtime expands collapsed blocks. */
export const PDF_BEFORE_PRINT = "window.dispatchEvent(new Event('beforeprint'))";

/** The same as the print stylesheet's @page margins, for browsers that don't apply those. */
const MARGIN = { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' };

const DEFAULT_TIMEOUT = 60_000;

/** The parts of a Playwright or Puppeteer page that printing uses. */
export interface PdfPage {
  goto(url: string, options: { waitUntil: 'load'; timeout: number }): Promise<unknown>;
  waitForFunction(expression: string, ...rest: unknown[]): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  pdf(options: Record<string, unknown>): Promise<Uint8Array>;
  setRequestFilter?: (allow: (url: string) => boolean) => Promise<void>;
  route?: (
    url: string,
    handler: (route: { request(): { url(): string }; continue(): Promise<unknown>; abort(errorCode?: string): Promise<unknown> }) => Promise<unknown> | void,
  ) => Promise<unknown>;
  setRequestInterception?: (value: boolean) => Promise<unknown>;
  on?: (
    event: string,
    listener: (request: { url(): string; continue(): Promise<unknown>; abort(errorCode?: string): Promise<unknown> }) => void,
  ) => void;
}

export interface PdfBrowser {
  newPage(): Promise<PdfPage>;
  close(): Promise<void>;
}

/** A browser package behind one interface: Playwright and Puppeteer differ in launching and waitForFunction. */
export interface PdfEngine {
  /** The package it came from. */
  name: string;
  launch(): Promise<PdfBrowser>;
  waitFor(page: PdfPage, expression: string, timeout: number): Promise<unknown>;
}

interface Launcher { launch(): Promise<PdfBrowser> }

/** Tried in this order; the first one installed wins. */
const PACKAGES: Array<{ name: string; adapt: (lib: unknown, name: string) => PdfEngine | undefined }> = [
  { name: 'playwright', adapt: playwrightEngine },
  { name: '@playwright/test', adapt: playwrightEngine },
  { name: 'puppeteer', adapt: puppeteerEngine },
];

export const PDF_MISSING_BROWSER = 'smd pdf needs a Chromium-based browser (Google Chrome, Microsoft Edge, Chromium or Brave), '
  + 'or a headless browser from Playwright or Puppeteer, which smd does not bundle. None was found. Install a browser, '
  + 'or give the one you have with --browser <path> (or the SMD_BROWSER environment variable), or install a package '
  + 'in your project or globally, then run the command again:\n'
  + '  npm install --save-dev playwright && npx playwright install chromium\n'
  + '  npm install --save-dev puppeteer\n'
  + 'Or print without one: smd render <file.smd> -o page.html, open the page in a browser and choose '
  + 'Print → Save as PDF (the page has a print stylesheet).';

export interface LoadPdfEngineOptions {
  /** Folders to resolve the packages from, instead of the working directory, smd's folder and the global folders. */
  paths?: string[];
  /** Load a package by name, or return undefined when it isn't installed (replaces resolving from `paths`). */
  load?: (name: string) => unknown;
  /** A browser executable given by the user (`--browser`, or the editor setting); it must exist. */
  browser?: string;
  /** Find the installed browsers (default: findInstalledBrowsers). */
  findBrowsers?: (options: FindBrowserOptions) => InstalledBrowser[];
  /** Default: process.env (SMD_BROWSER, and where browsers are installed). */
  env?: NodeJS.ProcessEnv;
  /** Default: a file exists at the path. */
  isFile?: (file: string) => boolean;
}

/**
 * The engine to print with: the browser at `browser` or SMD_BROWSER, else the first installed browser package
 * (Playwright, @playwright/test, Puppeteer), else an installed Chrome, Edge, Chromium or Brave. Throws a
 * PdfError with install hints when there is none, or when a given browser path doesn't exist.
 */
export function loadPdfEngine(options: LoadPdfEngineOptions = {}): PdfEngine {
  const env = options.env ?? process.env;
  const isFile = options.isFile ?? fileExists;
  for (const [given, source] of [[options.browser, '--browser'], [env.SMD_BROWSER, 'SMD_BROWSER']] as const) {
    if (!given) continue;
    if (!isFile(given)) throw new PdfError(`No browser was found at ${given} (from ${source}).`);
    return browserEngine([{ name: given, path: given }]);
  }
  const load = options.load ?? ((name: string) => requireOptional(name, options.paths ?? searchPaths()));
  for (const candidate of PACKAGES) {
    const engine = candidate.adapt(load(candidate.name), candidate.name);
    if (engine) return engine;
  }
  const installed = (options.findBrowsers ?? findInstalledBrowsers)({ env, isFile });
  if (installed.length) return browserEngine(installed);
  throw new PdfError(PDF_MISSING_BROWSER);
}

/** Playwright: `chromium.launch()`, and `waitForFunction(fn, arg, options)`. */
function playwrightEngine(lib: unknown, name: string): PdfEngine | undefined {
  const chromium = (lib as { chromium?: Partial<Launcher> } | undefined)?.chromium;
  if (!isLauncher(chromium)) return undefined;
  return {
    name,
    launch: () => chromium.launch(),
    waitFor: (page, expression, timeout) => page.waitForFunction(expression, undefined, { timeout }),
  };
}

/** Puppeteer: `launch()` on the module (or its default export), and `waitForFunction(fn, options)`. */
function puppeteerEngine(lib: unknown, name: string): PdfEngine | undefined {
  const mod = lib as (Partial<Launcher> & { default?: Partial<Launcher> }) | undefined;
  const puppeteer = isLauncher(mod) ? mod : mod?.default;
  if (!isLauncher(puppeteer)) return undefined;
  return {
    name,
    launch: () => puppeteer.launch(),
    waitFor: (page, expression, timeout) => page.waitForFunction(expression, { timeout }),
  };
}

function isLauncher(value: Partial<Launcher> | undefined): value is Launcher {
  return typeof value?.launch === 'function';
}

/** Options from `--format` (A4 or Letter, any case; default A4) and `--landscape`. Throws a PdfError on an unknown format. */
export function pdfOptions(format: string | undefined, landscape: boolean): PdfOptions {
  const match = PDF_FORMATS.find((f) => f.toLowerCase() === (format ?? 'A4').toLowerCase());
  if (!match) throw new PdfError(`--format needs one of: ${PDF_FORMATS.join(', ')}.`);
  return { format: match, landscape, timeout: DEFAULT_TIMEOUT };
}

/** The default output: the document's path with a .pdf extension. */
export function pdfPath(file: string): string {
  return path.join(path.dirname(file), path.basename(file, path.extname(file)) + '.pdf');
}

/** Whether headless Chromium may load `requestUrl` while printing a document from `allowedRoots`. */
export function isAllowedPdfRequest(requestUrl: string, allowedRoots: readonly string[], offline = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return false;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme === 'about:') return requestUrl.toLowerCase() === 'about:blank';
  if (scheme === 'data:' || scheme === 'blob:') return true;
  if (scheme === 'http:' || scheme === 'https:') return !offline;
  if (scheme !== 'file:') return false;
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return false;
  let filePath: string;
  try {
    filePath = fileURLToPath(parsed);
  } catch {
    return false;
  }
  if (/^[/\\]{2}/.test(filePath)) return false;
  for (const root of allowedRoots) {
    const resolvedRoot = path.resolve(root);
    if (!isInside(resolvedRoot, filePath)) continue;
    try {
      const realRoot = fs.realpathSync.native(resolvedRoot);
      if (!fs.existsSync(filePath)) return true;
      const realFile = fs.realpathSync.native(filePath);
      if (isInside(realRoot, realFile)) return true;
    } catch {
      // Unreadable or invalid root/symlink — reject.
    }
  }
  return false;
}

/** Print the page at `url` to PDF: wait for the runtime to finish, expand collapsed blocks, print. */
export async function printPdf(engine: PdfEngine, url: string, options: PdfOptions, warn: (message: string) => void): Promise<Uint8Array> {
  const browser = await launch(engine);
  try {
    const page = await browser.newPage();
    const roots = options.allowedRoots ?? defaultPdfRoots(url);
    const allow = (reqUrl: string) => isAllowedPdfRequest(reqUrl, roots, options.offline);
    if (page.setRequestFilter) {
      await page.setRequestFilter(allow);
    } else if (page.route) {
      await page.route('**/*', (route) => (allow(route.request().url()) ? route.continue() : route.abort('accessdenied')));
    } else if (page.setRequestInterception && page.on) {
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        void (allow(request.url()) ? request.continue() : request.abort('accessdenied')).catch(() => undefined);
      });
    }
    await page.goto(url, { waitUntil: 'load', timeout: options.timeout });
    try {
      await engine.waitFor(page, PDF_READY_CHECK, options.timeout);
    } catch {
      warn(`Diagrams had not finished rendering after ${options.timeout / 1000} s; printing the page as it is.`);
    }
    await page.evaluate(PDF_BEFORE_PRINT);
    return await page.pdf({ format: options.format, landscape: options.landscape, printBackground: true, margin: MARGIN });
  } finally {
    await browser.close();
  }
}

function defaultPdfRoots(url: string): string[] {
  if (!url.toLowerCase().startsWith('file:')) return [];
  try {
    return [path.dirname(fileURLToPath(url))];
  } catch {
    return [];
  }
}

async function launch(engine: PdfEngine): Promise<PdfBrowser> {
  try {
    return await engine.launch();
  } catch (err) {
    throw new PdfError(`${engine.name} could not start its browser: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface ExportPdfIo {
  engine: PdfEngine;
  warn: (message: string) => void;
  /** The random part of the print page's name (default: 16 hex digits), replaceable in tests. */
  random?: () => string;
}

/**
 * Render the page under the print content policy with a fresh nonce (activeContent.ts), write it beside the
 * document (so relative images and links resolve, and #anchor links stay within the page) under a name of its
 * own, print it, write the PDF to `out` and remove the page again. `render` gets the nonce the page's own scripts
 * carry: pass it to `renderPage` or `renderStandaloneHtml` as `nonce`.
 */
export async function exportPdf(
  source: string, render: (nonce: string) => string, out: string, options: PdfOptions, io: ExportPdfIo,
): Promise<void> {
  const html = lightTheme(render(crypto.randomBytes(18).toString('base64')));
  const page = createPrintPage(source, io.random);
  try {
    try {
      fs.writeFileSync(page.fd, html);
    } finally {
      fs.closeSync(page.fd);
    }
    const pdf = await printPdf(
      io.engine,
      pathToFileURL(page.file).href,
      { ...options, allowedRoots: options.allowedRoots ?? embedRoots(source) },
      io.warn,
    );
    fs.writeFileSync(out, pdf);
  } finally {
    // Only the page this export created: a file that was there before, or another export's page, is never touched.
    fs.rmSync(page.file, { force: true });
  }
}

/** How many names to try before giving up; a clash of 64 random bits is already all but impossible. */
const PAGE_ATTEMPTS = 8;

/**
 * Create the print page beside the document, exclusively, under a sibling name of its own
 * (`.plan.smd.<random>.print.html`), so two exports of one document, or a file already there, never collide
 * (improvement roadmap t-13, EV-03). Returns the path and the open file descriptor.
 */
export function createPrintPage(source: string, random: () => string = () => crypto.randomBytes(8).toString('hex')): { file: string; fd: number } {
  const dir = path.dirname(path.resolve(source));
  for (let attempt = 0; attempt < PAGE_ATTEMPTS; attempt++) {
    const file = path.join(dir, `.${path.basename(source)}.${random()}.print.html`);
    try {
      return { file, fd: fs.openSync(file, 'wx') };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new PdfError(`Could not create a print page beside ${source}: every name tried was taken.`);
}

/** PDFs use the light theme, so diagrams (themed when they render) match the print stylesheet's palette. */
export function lightTheme(html: string): string {
  return html.replace(/<html lang="([^"]*)" data-smd-theme-pref="[a-z]+"/, '<html lang="$1" data-smd-theme-pref="light"');
}

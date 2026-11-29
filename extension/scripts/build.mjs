// Bundles the extension and CLI with esbuild and copies browser vendor files into media/vendor.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStudyBuild, STUDY_PAGE_SCRIPT, studyDefine } from './study-build.mjs';
import { writeCdnPins } from './cdn-pins.mjs';
import { assetDefines, browserBundle, nodeBundle, versionDefines, WRITER_CLI_STUB } from './esbuild-common.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
// A Study 2 study build (--study or SMD_STUDY_BUILD=1): session logging compiled in, never released.
const study = isStudyBuild();
if (study) console.warn('\n*** STUDY BUILD: Study 2 session logging is compiled in. Never publish or release this build. ***\n');

// Vendor assets loaded by the preview webview.
const vendor = join(root, 'media', 'vendor');
mkdirSync(join(vendor, 'katex'), { recursive: true });
cpSync(join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'), join(vendor, 'mermaid.min.js'));
cpSync(join(root, 'node_modules', 'katex', 'dist', 'katex.min.css'), join(vendor, 'katex', 'katex.min.css'));
cpSync(join(root, 'node_modules', 'katex', 'dist', 'fonts'), join(vendor, 'katex', 'fonts'), { recursive: true });

// Exported pages and sites load the same versions from a CDN, pinned with integrity hashes of these bytes (t-14).
if (writeCdnPins(root)) console.log('[build] src/core/cdnPins.ts updated to the bundled KaTeX and Mermaid versions; commit it.');

// Stylesheet for VS Code's built-in Markdown preview (.md files): smd.css with its code colors limited
// to .smd code frames, so plain code blocks keep the preview's own highlighting.
const previewCss = readFileSync(join(root, 'media', 'smd.css'), 'utf8')
  .replace(/^(\.hljs[^{]*)\{/gm, (_, selectors) => selectors.split(',').map((s) => '.smd-code ' + s.trim()).join(', ') + ' {');
writeFileSync(join(vendor, 'smd-markdown-preview.css'), previewCss);

const common = nodeBundle({
  sourcemap: true,
  define: {
    ...versionDefines(root),
    ...assetDefines(root),
    ...studyDefine(study),
  },
  minify: !watch,
  logLevel: 'info',
});

const builds = [
  // VS Code 1.97, the oldest the extension supports, runs extensions on Node.js 20.
  { ...common, target: 'node20', entryPoints: [join(root, 'src', 'extension.ts')], outfile: join(root, 'dist', 'extension.js'), external: ['vscode'] },
  { ...common, entryPoints: [join(root, 'src', 'cliEntry.ts')], outfile: join(root, 'dist', 'cli.js'), banner: { js: '#!/usr/bin/env node' } },
  // The MkDocs plugin's renderer (integrations/mkdocs), shipped in its Python package.
  { ...common, entryPoints: [join(root, 'src', 'mkdocsBridgeMain.ts')], outfile: join(root, 'dist', 'mkdocs-bridge.cjs'), sourcemap: false },
  // Mermaid's parser for syntax diagnostics, loaded on demand by the extension and CLI.
  {
    ...common,
    entryPoints: [join(root, 'src', 'mermaidParser.ts')],
    outfile: join(root, 'dist', 'mermaid-parse.js'),
    alias: { dompurify: join(root, 'src', 'shims', 'dompurify.ts') },
    mainFields: ['module', 'main'],
    sourcemap: false,
    minify: true,
    logLevel: 'warning',
  },
  // The Block Editor's page script (a classic script in the webview, after media/runtime.js). It holds no .smd
  // logic: the extension renders and edits, the page only shows blocks and sends requests.
  browserBundle({
    entryPoints: [join(root, 'src', 'webview', 'blockEditor.ts')],
    outfile: join(root, 'dist', 'webview', 'block-editor.js'),
    format: 'iife',
    minify: !watch,
    logLevel: 'info',
  }),
];

// The preview's study page script exists only in a study build; any other build deletes a stale one, so a package
// made after a study build doesn't carry it.
const studyPage = join(root, ...STUDY_PAGE_SCRIPT.split('/'));
if (study) {
  builds.push(browserBundle({
    entryPoints: [join(root, 'src', 'webview', 'studyCues.ts')],
    outfile: studyPage,
    format: 'iife',
    minify: !watch,
    logLevel: 'info',
  }));
} else {
  rmSync(studyPage, { force: true });
}

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch();
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
}

// Keep one committed CLI bundle in skills/semantic-markdown-reader/scripts/smd.cjs; the writer skill forwards
// to it via a 2-line stub in git (t-34), and release.yml stages the full bundle when zipping standalone skills.
if (!watch && !study) {
  const readerScripts = join(root, '..', 'skills', 'semantic-markdown-reader', 'scripts');
  const writerScripts = join(root, '..', 'skills', 'semantic-markdown-writer', 'scripts');
  mkdirSync(readerScripts, { recursive: true });
  mkdirSync(writerScripts, { recursive: true });
  cpSync(join(root, 'dist', 'cli.js'), join(readerScripts, 'smd.cjs'));
  writeFileSync(join(writerScripts, 'smd.cjs'), WRITER_CLI_STUB);
  // The MkDocs plugin's Python package ships the bridge (CI checks that the committed copy is up to date).
  cpSync(join(root, 'dist', 'mkdocs-bridge.cjs'), join(root, '..', 'integrations', 'mkdocs', 'mkdocs_semantic_markdown', 'bridge.cjs'));
}

// Builds the `semantic-markdown` npm package into ../npm/dist:
//   index.cjs / index.mjs               stable library entry (browser-safe, zero runtime dependencies)
//   experimental.cjs / experimental.mjs experimental APIs (`semantic-markdown/experimental`, sharing ESM chunk)
//   markdown-it.cjs / markdown-it.mjs   the markdown-it plugin (`semantic-markdown/markdown-it`; markdown-it is the host's)
//   remark.* / rehype.*                 the remark and rehype plugins (import the library bundle)
//   cli.js                              the `smd` command (same bundle as the extension's CLI)
//   language-server.js                  the `smd-language-server` command: `smd lsp` under its own name, for editors
//   types/                              TypeScript declarations (emitted by tsc -p tsconfig.npm.json)
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetDefines } from './esbuild-common.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '..', 'npm', 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  sourcemap: false,
  target: 'es2022',
  legalComments: 'none',
  define: assetDefines(root),
  logLevel: 'info',
};

for (const [entryFile, outBase] of [['index.ts', 'index'], ['experimental.ts', 'experimental']]) {
  await esbuild.build({
    ...common,
    entryPoints: [join(root, 'src', 'core', entryFile)],
    platform: 'node',
    format: 'cjs',
    outfile: join(out, `${outBase}.cjs`),
  });
}

await esbuild.build({
  ...common,
  entryPoints: {
    index: join(root, 'src', 'core', 'index.ts'),
    experimental: join(root, 'src', 'core', 'experimental.ts'),
  },
  platform: 'neutral',
  mainFields: ['module', 'main'],
  format: 'esm',
  splitting: true,
  outdir: out,
  entryNames: '[name]',
  chunkNames: 'chunk-[hash]',
  outExtension: { '.js': '.mjs' },
});

// The markdown-it plugin (`semantic-markdown/markdown-it`). The host provides its own markdown-it instance to
// `md.use(markdownItSmd)`; a virtual shim captures `md.constructor` so internal parser helpers reuse the host's
// MarkdownIt class without bundling markdown-it or emitting `require("markdown-it")`.
const hostMarkdownItPlugin = {
  name: 'host-markdown-it',
  setup(build) {
    build.onResolve({ filter: /^markdown-it$/ }, () => ({ path: 'markdown-it', namespace: 'host-md' }));
    build.onLoad({ filter: /.*/, namespace: 'host-md' }, () => ({
      contents: [
        'let HostCtor;',
        'function MarkdownIt(...args) {',
        '  if (!HostCtor) throw new Error("markdown-it host instance not registered");',
        '  return new HostCtor(...args);',
        '}',
        'MarkdownIt.__setHost = (md) => { if (md && typeof md.constructor === "function") HostCtor = md.constructor; };',
        'export default MarkdownIt;',
      ].join('\n'),
      loader: 'js',
    }));
  },
};
const plugin = { ...common, entryPoints: [join(root, 'src', 'core', 'markdownIt.ts')], plugins: [hostMarkdownItPlugin] };
await esbuild.build({
  ...plugin,
  platform: 'node',
  format: 'cjs',
  outfile: join(out, 'markdown-it.cjs'),
  // require('semantic-markdown/markdown-it') is the plugin function itself, as markdown-it plugins usually are;
  // its `default` and `markdownItSmd` properties are the same function.
  footer: { js: 'module.exports=Object.assign(module.exports.default,module.exports);' },
});
await esbuild.build({ ...plugin, platform: 'neutral', mainFields: ['module', 'main'], format: 'esm', outfile: join(out, 'markdown-it.mjs') });

// semantic-markdown/remark and semantic-markdown/rehype: thin entries that import the main bundle.
const useMainBundle = (file) => ({
  name: 'use-main-bundle',
  setup(build) {
    build.onResolve({ filter: /^\.\/index$/ }, () => ({ path: `./${file}`, external: true }));
  },
});
for (const name of ['remark', 'rehype']) {
  const entry = { entryPoints: [join(root, 'src', 'core', `${name}.ts`)], bundle: true, target: 'es2022', logLevel: 'info' };
  await esbuild.build({ ...entry, platform: 'node', format: 'cjs', outfile: join(out, `${name}.cjs`), plugins: [useMainBundle('index.cjs')] });
  await esbuild.build({ ...entry, platform: 'neutral', format: 'esm', outfile: join(out, `${name}.mjs`), plugins: [useMainBundle('index.mjs')] });
}

// Stylesheet for users who render fragments with renderSmd().
copyFileSync(join(root, 'media', 'smd.css'), join(out, 'smd.css'));

// JSON Schema for front matter, for YAML tooling and pipelines that check document metadata.
copyFileSync(join(root, 'schemas', 'smd-frontmatter.schema.json'), join(out, 'frontmatter.schema.json'));

// The CLI is built by scripts/build.mjs; ship the identical file.
copyFileSync(join(root, 'dist', 'cli.js'), join(out, 'cli.js'));
// `smd-language-server` for editors that launch a server by name: runs the CLI as `smd lsp`.
writeFileSync(join(out, 'language-server.js'), [
  '#!/usr/bin/env node',
  '// smd-language-server: the same as `smd lsp` (the Semantic Markdown language server over stdio).',
  "process.argv.splice(2, 0, 'lsp');",
  "require('./cli.js');",
  '',
].join('\n'));
// Mermaid's parser, loaded by the CLI on demand for mermaid/syntax diagnostics.
copyFileSync(join(root, 'dist', 'mermaid-parse.js'), join(out, 'mermaid-parse.js'));

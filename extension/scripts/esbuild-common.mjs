// Shared esbuild configuration helpers used across extension/, npm/, playground/ and integrations/obsidian/.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Loaders for embedding Markdown and Semantic Markdown templates/skills as strings. */
export const TEXT_LOADERS = { '.md': 'text', '.smd': 'text' };

/**
 * Forwarding stub written to skills/semantic-markdown-writer/scripts/smd.cjs so the repo
 * commits only one copy of the ~1.5 MB bundled CLI (t-34). Standalone release zips stage
 * the full dist/cli.js in place of this stub.
 */
export const WRITER_CLI_STUB = "#!/usr/bin/env node\nrequire('../../semantic-markdown-reader/scripts/smd.cjs');\n";

/** Compile-time string defines for embedded stylesheets and page runtimes. */
export function assetDefines(extensionRoot) {
  return {
    __SMD_CSS__: JSON.stringify(readFileSync(join(extensionRoot, 'media', 'smd.css'), 'utf8')),
    __SMD_RUNTIME__: JSON.stringify(readFileSync(join(extensionRoot, 'media', 'runtime.js'), 'utf8')),
    __SMD_SITE_CSS__: JSON.stringify(readFileSync(join(extensionRoot, 'media', 'site.css'), 'utf8')),
    __SMD_SITE_JS__: JSON.stringify(readFileSync(join(extensionRoot, 'media', 'site.js'), 'utf8')),
  };
}

/** Compile-time string defines for the package version and latest spec version. */
export function versionDefines(extensionRoot) {
  const pkgVersion = JSON.parse(readFileSync(join(extensionRoot, 'package.json'), 'utf8')).version;
  const specSrc = readFileSync(join(extensionRoot, 'src', 'core', 'specVersion.ts'), 'utf8');
  const latestSpec = specSrc.match(/export const LATEST_SPEC = (\d+)/)?.[1] ?? '2';
  return {
    __SMD_PKG_VERSION__: JSON.stringify(pkgVersion),
    __SMD_LATEST_SPEC__: JSON.stringify(latestSpec),
  };
}

/** Base esbuild options for Node.js CommonJS bundles. */
export function nodeBundle(overrides = {}) {
  return {
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    loader: TEXT_LOADERS,
    ...overrides,
  };
}

/** Base esbuild options for browser bundles (webviews, playground, Obsidian). */
export function browserBundle(overrides = {}) {
  return {
    bundle: true,
    platform: 'browser',
    target: ['es2022'],
    legalComments: 'none',
    loader: TEXT_LOADERS,
    ...overrides,
  };
}

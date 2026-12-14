#!/usr/bin/env node
// Bump the lockstep version of every Semantic Markdown artifact and open a CHANGELOG entry.
//
//   node .claude/skills/smd-release/scripts/bump-version.mjs <major|minor|patch|X.Y.Z>
//
// Updates: extension/package.json, extension/package-lock.json, npm/package.json,
// integrations/obsidian/manifest.json and versions.json, integrations/mkdocs/pyproject.toml,
// .claude-plugin/plugin.json, server.json (the MCP registry entry),
// extension/CHANGELOG.md (new "## X.Y.Z — YYYY-MM-DD" section with empty headings),
// and rebuilds committed bundles (skills/semantic-markdown-reader/scripts/smd.cjs and
// integrations/mkdocs/mkdocs_semantic_markdown/bridge.cjs) when extension/node_modules is installed.
// Does not commit, tag or publish.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const arg = process.argv[2];
if (!arg) { console.error('Usage: bump-version.mjs <major|minor|patch|X.Y.Z>'); process.exit(2); }

const extPkgPath = join(ROOT, 'extension', 'package.json');
const extPkg = JSON.parse(readFileSync(extPkgPath, 'utf8'));
const [M, m, p] = extPkg.version.split('.').map(Number);
const next = arg === 'major' ? `${M + 1}.0.0` : arg === 'minor' ? `${M}.${m + 1}.0` : arg === 'patch' ? `${M}.${m}.${p + 1}` : arg;
if (!/^\d+\.\d+\.\d+$/.test(next)) { console.error(`Not a version: ${next}`); process.exit(2); }

const setVersion = (path, update) => {
  if (!existsSync(path)) return;
  const json = JSON.parse(readFileSync(path, 'utf8'));
  update(json);
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
  console.log(`updated ${path.replace(ROOT, '.')}`);
};
setVersion(extPkgPath, (j) => { j.version = next; });
setVersion(join(ROOT, 'extension', 'package-lock.json'), (j) => { j.version = next; if (j.packages?.['']) j.packages[''].version = next; });
setVersion(join(ROOT, 'npm', 'package.json'), (j) => { j.version = next; });
// The Obsidian plugin: its manifest, and versions.json (plugin version → minimum Obsidian version, read by the
// community plugin list).
let minAppVersion;
setVersion(join(ROOT, 'integrations', 'obsidian', 'manifest.json'), (j) => { j.version = next; minAppVersion = j.minAppVersion; });
if (minAppVersion) setVersion(join(ROOT, 'integrations', 'obsidian', 'versions.json'), (j) => { j[next] = minAppVersion; });
// The Claude Code plugin (its version pins what users get until the next release) and the MCP registry entry
// (the server's version and the npm package version it runs).
setVersion(join(ROOT, '.claude-plugin', 'plugin.json'), (j) => { j.version = next; });
setVersion(join(ROOT, 'server.json'), (j) => {
  j.version = next;
  for (const pkg of j.packages ?? []) if (pkg.registryType === 'npm') pkg.version = next;
});

// The MkDocs plugin's Python package: the `version = "…"` line of pyproject.toml (check-versions.mjs requires it).
const setTomlVersion = (path) => {
  if (!existsSync(path)) return;
  const toml = readFileSync(path, 'utf8');
  if (!/^version = "[^"]*"$/m.test(toml)) throw new Error(`no version line in ${path}`);
  writeFileSync(path, toml.replace(/^version = "[^"]*"$/m, `version = "${next}"`));
  console.log(`updated ${path.replace(ROOT, '.')}`);
};
setTomlVersion(join(ROOT, 'integrations', 'mkdocs', 'pyproject.toml'));

const changelogPath = join(ROOT, 'extension', 'CHANGELOG.md');
const changelog = readFileSync(changelogPath, 'utf8');
if (!changelog.includes(`## ${next} `)) {
  const today = new Date().toISOString().slice(0, 10);
  const entry = `## ${next} — ${today}\n\n### ⚠️ Breaking changes\n\n### Added\n\n### Changed\n\n### Deprecated\n\n### Fixed\n\n`;
  writeFileSync(changelogPath, changelog.replace(/^(# Changelog\s*\n\n)/, `$1${entry}`));
  console.log(`added "## ${next}" to extension/CHANGELOG.md (fill it in; delete empty headings)`);
}
const extDir = join(ROOT, 'extension');
if (existsSync(join(extDir, 'node_modules')) && existsSync(join(extDir, 'scripts', 'build.mjs'))) {
  const build = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: extDir, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(build.stderr || build.stdout);
  console.log('rebuilt skills/semantic-markdown-reader/scripts/smd.cjs and integrations/mkdocs/mkdocs_semantic_markdown/bridge.cjs');
}
console.log(`\n${extPkg.version} → ${next}. Next: npm run build && npm run build:npm (in extension/), then run release-check.mjs.`);

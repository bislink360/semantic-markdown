// Tests for the release workflow's scripts (extension/scripts/release).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changelogExcerpt, downloadsTable, dropEmptyHeadings, releaseNotes, versionFromTag } from '../scripts/release/changelog-excerpt.mjs';
import { checkRelease, isReleaseBranch, pyprojectVersion } from '../scripts/release/check-versions.mjs';
import { isListed, listedVersions, registryRequest, waitForVersion } from '../scripts/release/wait-for-version.mjs';
import { publishDecision } from '../scripts/release/publish-gate.mjs';
import { uploadOutcome, uploadPlugin, uploadRequest, UPLOAD_URL } from '../scripts/release/upload-jetbrains.mjs';
import { pickBaseTag, releaseTags } from '../../.claude/skills/smd-release/scripts/base-tag.mjs';

const changelog = [
  '# Changelog',
  '',
  '## 1.5.0 — 2026-10-01',
  '',
  '### ⚠️ Breaking changes',
  '',
  '### Added',
  '- Release workflow.',
  '',
  '### Changed',
  '',
  '### Fixed',
  '- A fix.',
  '',
  '## 1.4.0 — 2026-09-30',
  '',
  'No breaking changes.',
  '',
  '### Added',
  '- Tasks view.',
  '',
  '## 1.4.0-beta — 2026-09-29',
  '',
  '- Not this one.',
  '',
  '## 1.3.0 — 2026-09-29',
  '',
  '### Added',
  '',
].join('\n');

test('versionFromTag accepts vX.Y.Z, X.Y.Z and refs/tags/vX.Y.Z only', () => {
  assert.equal(versionFromTag('v1.5.0'), '1.5.0');
  assert.equal(versionFromTag('1.5.0'), '1.5.0');
  assert.equal(versionFromTag('refs/tags/v10.0.12'), '10.0.12');
  assert.equal(versionFromTag('v1.5'), undefined);
  assert.equal(versionFromTag('v1.5.0-rc.1'), undefined);
  assert.equal(versionFromTag(undefined), undefined);
});

test('changelogExcerpt returns one section without its heading or empty subheadings', () => {
  assert.equal(changelogExcerpt(changelog, '1.5.0'), '### Added\n- Release workflow.\n\n### Fixed\n- A fix.');
  assert.equal(changelogExcerpt(changelog, '1.4.0'), 'No breaking changes.\n\n### Added\n- Tasks view.');
});

test('changelogExcerpt is undefined for a missing or empty section', () => {
  assert.equal(changelogExcerpt(changelog, '1.3.0'), undefined);
  assert.equal(changelogExcerpt(changelog, '2.0.0'), undefined);
  assert.equal(changelogExcerpt(changelog, '1.4'), undefined);
});

test('changelogExcerpt handles CRLF and the last section', () => {
  const crlf = '# Changelog\r\n\r\n## 1.0.0 — 2026-09-26\r\n\r\nFirst release.\r\n';
  assert.equal(changelogExcerpt(crlf, '1.0.0'), 'First release.');
});

test('dropEmptyHeadings keeps headings with content, including nested ones', () => {
  assert.deepEqual(dropEmptyHeadings(['### A', '', '### B', '#### B1', 'text', '### C']), ['', '### B', '#### B1', 'text']);
  assert.deepEqual(dropEmptyHeadings(['### A', '#### A1', '', '### B']), ['']);
  assert.deepEqual(dropEmptyHeadings(['### A', '#### A1', '#### A2', 'text']), ['### A', '#### A2', 'text']);
});

test('the real CHANGELOG has an excerpt for every released version', () => {
  const real = readFileSync(join(import.meta.dirname, '..', 'CHANGELOG.md'), 'utf8');
  for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) {
    const excerpt = changelogExcerpt(real, version);
    assert.ok(excerpt && excerpt.length > 100, version);
    assert.ok(!/^## /m.test(excerpt), `${version} excerpt leaks into the next section`);
  }
});

test('releaseNotes puts the downloads table first when asked', () => {
  assert.equal(releaseNotes('1.5.0', 'Body'), 'Body\n');
  const notes = releaseNotes('1.5.0', 'Body', { downloads: true });
  assert.ok(notes.startsWith('## Downloads\n'));
  assert.ok(notes.endsWith('\n\nBody\n'));
  const assets = [
    'semantic-markdown-1.5.0.vsix', 'semantic-markdown-1.5.0.tgz', 'semantic-markdown-reader.zip', 'semantic-markdown-writer.zip',
    'semantic-markdown-playground.zip', 'mkdocs_semantic_markdown-1.5.0-py3-none-any.whl', 'mkdocs_semantic_markdown-1.5.0.tar.gz', 'semantic-markdown-obsidian-1.5.0.zip',
    'semantic-markdown-jetbrains-1.5.0.zip',
  ];
  for (const asset of assets) {
    assert.ok(downloadsTable('1.5.0').includes(`\`${asset}\``), asset);
  }
});

test('isReleaseBranch accepts main and release/* only', () => {
  for (const name of ['origin/main', 'origin/release/v1.5.0', 'main', 'release/v2.0.0', 'refs/remotes/origin/main']) assert.ok(isReleaseBranch(name), name);
  for (const name of ['origin/feat/x', 'origin/mainline', 'origin/release', 'origin/chore/release-automation', 'origin/HEAD -> origin/main']) {
    assert.ok(!isReleaseBranch(name), name);
  }
});

const good = {
  tag: 'v1.5.0', extensionVersion: '1.5.0', lockVersion: '1.5.0', npmVersion: '1.5.0', pythonVersion: '1.5.0', obsidianVersion: '1.5.0',
  pluginVersion: '1.5.0', mcpServerVersion: '1.5.0', mcpPackageVersion: '1.5.0', changelog,
};

test('checkRelease passes a consistent release', () => {
  assert.deepEqual(checkRelease(good), []);
  assert.deepEqual(checkRelease({ ...good, branches: ['origin/feat/x', 'origin/release/v1.5.0'] }), []);
});

test('checkRelease reports every mismatch', () => {
  const problems = checkRelease({ ...good, tag: 'v1.3.0', npmVersion: undefined, pythonVersion: '1.2.0', obsidianVersion: '1.4.0', branches: ['origin/feat/x'] });
  assert.equal(problems.length, 10);
  assert.match(problems[0], /extension\/package\.json has version 1\.5\.0, the tag is v1\.3\.0/);
  assert.match(problems[2], /npm\/package\.json has version \(none\)/);
  assert.match(problems[3], /integrations\/mkdocs\/pyproject\.toml has version 1\.2\.0/);
  assert.match(problems[4], /integrations\/obsidian\/manifest\.json has version 1\.4\.0/);
  assert.match(problems[5], /\.claude-plugin\/plugin\.json has version 1\.5\.0/);
  assert.match(problems[6], /^server\.json has version 1\.5\.0/);
  assert.match(problems[7], /^server\.json \(npm package\) has version 1\.5\.0/);
  assert.match(problems[8], /no "## 1\.3\.0" section/);
  assert.match(problems[9], /not on main or a release\/\* branch \(found on: origin\/feat\/x\)/);
  assert.match(checkRelease({ ...good, branches: [] })[0], /found on: no branch/);
});

test('pyprojectVersion reads the [project] version only', () => {
  assert.equal(pyprojectVersion('[build-system]\nrequires = []\n\n[project]\nname = "x"\nversion = "1.5.0"\n'), '1.5.0');
  assert.equal(pyprojectVersion('[tool.x]\r\nversion = "9"\r\n[project]\r\nversion = \'1.5.0\'\r\n'), '1.5.0');
  assert.equal(pyprojectVersion('[project]\nname = "x"\n[tool.y]\nversion = "1.5.0"\n'), undefined);
});

test('the MkDocs plugin has the extension version', () => {
  const root = join(__dirname, '..', '..');
  const python = pyprojectVersion(readFileSync(join(root, 'integrations', 'mkdocs', 'pyproject.toml'), 'utf8'));
  assert.equal(python, JSON.parse(readFileSync(join(root, 'extension', 'package.json'), 'utf8')).version);
});

test('committed CLI and MkDocs bridge bundles report the extension version', () => {
  const root = join(__dirname, '..', '..');
  const version = JSON.parse(readFileSync(join(root, 'extension', 'package.json'), 'utf8')).version;
  const cli = spawnSync(process.execPath, [join(root, 'skills', 'semantic-markdown-reader', 'scripts', 'smd.cjs'), '--version'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(cli.stdout.trim().startsWith(`smd ${version} `), `skills/semantic-markdown-reader/scripts/smd.cjs reported "${cli.stdout.trim()}", expected smd ${version}`);
  const bridge = spawnSync(process.execPath, [join(root, 'integrations', 'mkdocs', 'mkdocs_semantic_markdown', 'bridge.cjs')], {
    input: `${JSON.stringify({ id: 1, method: 'hello' })}\n`,
    encoding: 'utf8',
  });
  assert.equal(bridge.status, 0, bridge.stderr);
  assert.equal(JSON.parse(bridge.stdout.trim()).result.version, version, 'integrations/mkdocs/mkdocs_semantic_markdown/bridge.cjs version mismatch');
});

test('the Claude Code plugin and the MCP registry entry have the extension version', () => {
  const root = join(__dirname, '..', '..');
  const json = (...p: string[]) => JSON.parse(readFileSync(join(root, ...p), 'utf8'));
  const version = json('extension', 'package.json').version;
  const plugin = json('.claude-plugin', 'plugin.json');
  assert.equal(plugin.version, version);
  const server = json('server.json');
  assert.equal(server.version, version);
  assert.deepEqual(server.packages.map((p: { version: string }) => p.version), [version]);
  // The MCP registry verifies the npm package by its mcpName, which must be the server's name.
  const npmPkg = json('npm', 'package.json');
  assert.equal(npmPkg.mcpName, server.name);
  assert.equal(server.packages[0].identifier, npmPkg.name);
  // The marketplace's one plugin is the repository root, and its MCP server runs the CLI bundled in the reader skill.
  const marketplace = json('.claude-plugin', 'marketplace.json');
  assert.deepEqual(marketplace.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [[plugin.name, './']]);
  const [script, command] = plugin.mcpServers.smd.args as string[];
  assert.equal(script, '${CLAUDE_PLUGIN_ROOT}/skills/semantic-markdown-reader/scripts/smd.cjs');
  assert.equal(command, 'mcp');
  assert.ok(readFileSync(join(root, script.replace('${CLAUDE_PLUGIN_ROOT}/', ''))).length > 0);
});

test('checkRelease rejects tags that are not vX.Y.Z', () => {
  assert.deepEqual(checkRelease({ ...good, tag: 'v1.5.0-rc.1' }), ['"v1.5.0-rc.1" is not a release tag (expected vX.Y.Z).']);
});

test('registryRequest builds the public lookup for each registry', () => {
  assert.equal(registryRequest('npm', '1.5.0')?.url, 'https://registry.npmjs.org/semantic-markdown/1.5.0');
  assert.equal(registryRequest('openvsx', '1.5.0')?.url, 'https://open-vsx.org/api/bislink360/semantic-markdown/1.5.0');
  const marketplace = registryRequest('marketplace', '1.5.0');
  assert.equal(marketplace?.init.method, 'POST');
  assert.match(String(marketplace?.init.body), /"value":"bislink360\.semantic-markdown"/);
  assert.equal(registryRequest('pypi', '1.5.0')?.url, 'https://pypi.org/pypi/mkdocs-semantic-markdown/1.5.0/json');
  assert.equal(registryRequest('jetbrains', '1.5.0')?.url, 'https://plugins.jetbrains.com/api/plugins/35420/updates?size=100');
  assert.equal(registryRequest('crates', '1.5.0'), undefined);
});

test('listedVersions reads each registry response', () => {
  assert.deepEqual(listedVersions('npm', { version: '1.5.0' }), ['1.5.0']);
  assert.deepEqual(listedVersions('openvsx', { error: 'not found' }), []);
  const gallery = { results: [{ extensions: [{ versions: [{ version: '1.5.0' }, { version: '1.4.0' }] }] }] };
  assert.deepEqual(listedVersions('marketplace', gallery), ['1.5.0', '1.4.0']);
  assert.deepEqual(listedVersions('marketplace', { results: [{ extensions: [] }] }), []);
  assert.deepEqual(listedVersions('pypi', { info: { version: '1.5.0' } }), ['1.5.0']);
  assert.deepEqual(listedVersions('pypi', { message: 'Not Found' }), []);
  assert.deepEqual(listedVersions('jetbrains', [{ version: '1.5.0' }, { version: '1.4.0' }]), ['1.5.0', '1.4.0']);
  assert.deepEqual(listedVersions('jetbrains', { code: 'NOT_FOUND' }), []);
});

const reply = (ok: boolean, json: unknown) => async () => ({ ok, json: async () => json }) as Response;

test('isListed treats HTTP and network errors as not listed', async () => {
  assert.equal(await isListed('npm', '1.5.0', reply(true, { version: '1.5.0' })), true);
  assert.equal(await isListed('npm', '1.5.0', reply(false, {})), false);
  assert.equal(await isListed('npm', '1.5.0', async () => { throw new Error('offline'); }), false);
});

test('waitForVersion retries until the version is listed', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: calls >= 3, json: async () => ({ version: '1.5.0' }) } as Response;
  };
  const lines: string[] = [];
  assert.equal(await waitForVersion('openvsx', '1.5.0', { attempts: 5, delayMs: 0, fetchImpl, log: (line: string) => lines.push(line) }), true);
  assert.equal(calls, 3);
  assert.equal(lines.at(-1), 'openvsx: 1.5.0 is listed.');
  assert.equal(await waitForVersion('npm', '9.9.9', { attempts: 2, delayMs: 0, fetchImpl: reply(false, {}), log: () => {} }), false);
});

const gate = { registry: 'openvsx', version: '1.5.0', secret: 'OVSX_PAT', dryRun: false, hasToken: true, listed: false };

test('publishDecision publishes only with a token, outside a dry run, when not listed yet', () => {
  assert.deepEqual(publishDecision(gate), { ready: true });
  assert.deepEqual(publishDecision({ ...gate, dryRun: true, hasToken: false }), { ready: false, notice: 'Dry run: 1.5.0 was not published to Open VSX.' });
  const missing = publishDecision({ ...gate, registry: 'npm', secret: 'NPM_TOKEN', hasToken: false });
  assert.equal(missing.ready, false);
  assert.match(String(missing.notice), /^NPM_TOKEN is not set, so 1\.5\.0 was not published to npm\./);
  assert.deepEqual(publishDecision({ ...gate, registry: 'marketplace', listed: true }), { ready: false, notice: 'VS Code Marketplace already lists 1.5.0; nothing to publish.' });
  assert.match(String(publishDecision({ ...gate, registry: 'pypi', secret: 'PYPI_TOKEN', hasToken: false }).notice), /^PYPI_TOKEN is not set, so 1\.5\.0 was not published to PyPI\./);
});

test('publishDecision names the JetBrains Marketplace', () => {
  assert.match(String(publishDecision({ ...gate, registry: 'jetbrains', secret: 'JETBRAINS_TOKEN', hasToken: false }).notice), /^JETBRAINS_TOKEN is not set, so 1\.5\.0 was not published to JetBrains Marketplace\./);
});

test('uploadRequest posts the plugin id and the zip with the token as a bearer header', async () => {
  const { url, init } = uploadRequest(new Uint8Array([80, 75]), 'semantic-markdown-jetbrains-1.5.0.zip', 'secret-token');
  assert.equal(url, UPLOAD_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer secret-token');
  const form = init.body as FormData;
  assert.equal(form.get('pluginId'), '35420');
  const file = form.get('file') as File;
  assert.equal(file.name, 'semantic-markdown-jetbrains-1.5.0.zip');
  assert.equal(file.size, 2);
});

test('uploadOutcome: success, an already uploaded version, a refused token, other errors', () => {
  assert.deepEqual(uploadOutcome(200, '{"id":1}', '1.5.0'), { ok: true, message: 'Uploaded 1.5.0 to the JetBrains Marketplace. It is listed once JetBrains approves it.' });
  const again = uploadOutcome(400, 'Plugin already contains version 1.5.0', '1.5.0');
  assert.equal(again.ok, true);
  assert.match(again.message, /already has 1\.5\.0; nothing to upload/);
  assert.equal(uploadOutcome(401, '', '1.5.0').ok, false);
  assert.match(uploadOutcome(403, '', '1.5.0').message, /refused the token \(HTTP 403\)/);
  assert.deepEqual(uploadOutcome(500, '  boom  ', '1.5.0'), { ok: false, message: 'The JetBrains Marketplace upload failed (HTTP 500): boom' });
});

test('uploadPlugin reads the zip and never reports a network error as success', async () => {
  const zip = join(mkdtempSync(join(tmpdir(), 'smd-jb-')), 'semantic-markdown-jetbrains-1.5.0.zip');
  writeFileSync(zip, 'PK');
  let sent: FormData | undefined;
  const ok = await uploadPlugin(zip, '1.5.0', 't', async (_url: unknown, init?: RequestInit) => {
    sent = init?.body as FormData;
    return { status: 200, text: async () => '{}' } as Response;
  });
  assert.equal(ok.ok, true);
  assert.equal((sent?.get('file') as File).size, 2);
  const offline = await uploadPlugin(zip, '1.5.0', 't', async () => { throw new Error('offline'); });
  assert.deepEqual(offline, { ok: false, message: 'The JetBrains Marketplace upload failed: offline' });
});

// release-check.mjs: the tag it compares with (.claude/skills/smd-release/scripts/base-tag.mjs)

test('pickBaseTag: the newest release, or the one before when this tree is already released', () => {
  const tags = releaseTags(['v1.10.0', 'v1.6.0', 'v1.7.0', 'nightly', 'v1.7.0-rc.1', 'v1.9.0']);
  assert.deepEqual(tags, ['v1.6.0', 'v1.7.0', 'v1.9.0', 'v1.10.0'], 'by version, not by name');
  const released = ['v1.5.0', 'v1.6.0', 'v1.7.0'];
  const never = () => false;
  // Before the tag: the release branch is compared with the last release.
  assert.deepEqual(pickBaseTag({ tags: released, version: '1.7.1', sameTree: never }), { base: 'v1.7.0', released: false });
  // After the tag, on the tagged tree (the tracking PR into main): compared with the release before it.
  assert.deepEqual(pickBaseTag({ tags: released, version: '1.7.0', sameTree: (tag) => tag === 'v1.7.0' }), { base: 'v1.6.0', released: true });
  // The version's tag exists but the tree differs: the version was not bumped, so the newest tag stays the base.
  assert.deepEqual(pickBaseTag({ tags: released, version: '1.7.0', sameTree: never }), { base: 'v1.7.0', released: false });
  // --base wins; the first release has nothing before it.
  assert.deepEqual(pickBaseTag({ tags: released, version: '1.7.0', explicit: 'v1.5.0', sameTree: () => true }), { base: 'v1.5.0', released: false });
  assert.deepEqual(pickBaseTag({ tags: ['v1.0.0'], version: '1.0.0', sameTree: () => true }), { base: undefined, released: true });
  assert.deepEqual(pickBaseTag({ tags: [], version: '1.0.0', sameTree: never }), { base: undefined, released: false });
});

test('.vscodeignore keeps sources, tests and local output out of the .vsix, and the release checks the same list', () => {
  const ignored = readFileSync(join(__dirname, '..', '.vscodeignore'), 'utf8').split(/\r?\n/);
  const workflow = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'release.yml'), 'utf8');
  // The grep in the workflow's artifact check: ' extension/(src|test|…|\.vscode-test)/'.
  const guard = / extension\/\(([^)]+)\)\//.exec(workflow)?.[1].replaceAll(String.raw`\.`, '.').split('|') ?? [];
  assert.deepEqual([...guard].sort((a, b) => a.localeCompare(b)), ['.vscode-test', 'coverage', 'node_modules', 'scripts', 'src', 'test']);
  for (const folder of guard) assert.ok(ignored.includes(`${folder}/**`), `${folder}/** is in .vscodeignore`);
});

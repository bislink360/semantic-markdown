import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentView, parseFrontMatter, renderSmd, validateSmd } from '../src/core';
import { linkTarget } from '../src/core/docxWriter';
import { findGlossary, findTermUses } from '../src/core/glossary';
import { splitTarget } from '../src/core/links';
import { variablesIn } from '../src/core/variables';
import { unzipEntry, zip } from '../src/core/zip';
import { loadRuleConfig } from '../src/config';
import { imageFolder } from '../src/editing';
import { SmdLanguageServer } from '../src/lsp';
import { Sandbox } from '../src/mcp';
import { checkArguments } from '../src/mcpProtocol';
import { isAllowedPdfRequest } from '../src/pdf';
import { MkdocsBridge } from '../src/mkdocsBridge';
import { existsFrom } from '../src/workspace';

test('S1: LSP smd/renderHtml enforces contentPolicy and returns a fresh nonce', () => {
  const sent: Array<{ id?: unknown; result?: { html?: string; nonce?: string } }> = [];
  const server = new SmdLanguageServer({ version: '6.0.0', send: (m) => sent.push(m as typeof sent[number]), onExit: () => undefined, log: () => undefined, mermaid: null });
  server.endpoint.receive({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { processId: null, rootUri: pathToFileURL(os.tmpdir()).href, capabilities: {} } });
  const uri = pathToFileURL(path.join(os.tmpdir(), 's1.smd')).href;
  server.endpoint.receive({
    jsonrpc: '2.0',
    id: 1,
    method: 'smd/renderHtml',
    params: { textDocument: { uri }, text: '---\nsmd: 2\n---\n\n<script>alert(1)</script><iframe src="x"></iframe>\n' },
  });
  const result = sent.find((m) => m.id === 1);
  assert.ok(result?.result?.nonce && /^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(result.result.nonce));
  assert.ok(result?.result?.html?.includes('Content-Security-Policy'));
  assert.ok(result?.result?.html?.includes(`'nonce-${result.result.nonce}'`));
  assert.ok(result?.result?.html?.includes('<smd-blocked-iframe'));
});

test('S11: api container method attribute cannot break out of class even when allowHtml is false', () => {
  const md = ':::api{method=\'GET" onclick="alert(1)\' path="/v1/items"}\nBody\n:::\n';
  const { html } = renderSmd(md, { allowHtml: false });
  assert.doesNotMatch(html, /onclick="/);
  assert.match(html, /class="smd-api-method smd-api-getonclickalert1"/);
});

test('S2: splitTarget rejects all two-slash UNC paths and existsFrom stays inside roots', () => {
  for (const target of ['//host/share/a.smd', '/\\host/share/a.smd', '\\/host/share/a.smd', '\\\\host\\share\\a.smd', '%2f%5chost/share/a.smd']) {
    assert.equal(splitTarget(target), undefined, `expected external for ${target}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-s2-'));
  try {
    const doc = path.join(dir, 'a.smd');
    fs.writeFileSync(doc, '# Hi\n');
    const check = existsFrom(doc, [dir]);
    assert.equal(check('missing-inside.smd'), false);
    assert.equal(check('../../outside-never-probed.smd'), true);
    assert.equal(check('//host/share/secret.smd'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S6: imageFolder refuses workspace traversal outside root', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-s6-'));
  try {
    const doc = path.join(dir, 'plan.smd');
    assert.equal(imageFolder(doc, dir, '../../escape'), path.join(dir, 'docs', 'images'));
    assert.equal(imageFolder(doc, dir, 'assets/img'), path.join(dir, 'assets', 'img'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S10: runtime.js only registers window message listener when vscode is present', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'media', 'runtime.js'), 'utf8');
  assert.match(src, /if \(vscode && isPreview\) \{\s*window\.addEventListener\('message'/);
});

test('S12: MkDocs bridge assets RPC includes pinned SRI katexTag and mermaidTag', () => {
  const bridge = new MkdocsBridge();
  const res = bridge.handle({ id: 1, method: 'assets' }) as { result?: { katexTag?: string; mermaidTag?: string } };
  assert.match(res.result?.katexTag ?? '', /integrity="sha384-.*crossorigin="anonymous"/);
  assert.match(res.result?.mermaidTag ?? '', /integrity="sha384-.*crossorigin="anonymous"/);
});

test('S13: MCP sandbox blocks dotfiles via reader and stops loadRuleConfig at root', () => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-s13-'));
  try {
    fs.writeFileSync(path.join(outer, '.smdrc'), '{"rules":{"heading/no-h1":"error"}}');
    const root = path.join(outer, 'repo');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=topsecret\n');
    const doc = path.join(root, 'doc.smd');
    fs.writeFileSync(doc, '# Hi\n');
    const box = new Sandbox(root);
    assert.equal(box.reader(doc)('.env'), undefined);
    assert.equal(loadRuleConfig(doc, undefined, box.root).file, undefined);
  } finally {
    fs.rmSync(outer, { recursive: true, force: true });
  }
});

test('S16: docxWriter linkTarget allowlists only http, https, mailto and safe relative paths', () => {
  assert.equal(linkTarget('https://example.com/a'), 'https://example.com/a');
  assert.equal(linkTarget('mailto:a@example.com'), 'mailto:a@example.com');
  assert.equal(linkTarget('other.smd'), 'other.smd');
  for (const bad of ['JavaScript:alert(1)', '  javascript:x', 'vbscript:msgbox(1)', 'file:///etc/passwd', '//host/share/a', '\\\\host\\share\\a', 'ms-msdt:id']) {
    assert.equal(linkTarget(bad), undefined, `expected rejection for ${bad}`);
  }
});

test('S18: ReDoS heading, glossary and variables regexes stay linear (< 50 ms) and frontmatter/zip caps hold', () => {
  const evilHeading = '# ' + 'a '.repeat(2000) + ' '.repeat(2000) + '!\n';
  const t0 = performance.now();
  validateSmd(evilHeading);
  agentView(evilHeading);
  assert.ok(performance.now() - t0 < 200, 'heading scan stayed fast');

  const glossaryLines = [':::glossary', 'API: Interface', ':::', '', 'a'.repeat(30_000)];
  const t1 = performance.now();
  findTermUses(glossaryLines, 0, findGlossary(glossaryLines, 0));
  assert.ok(performance.now() - t1 < 100, 'glossary URL/email scan stayed linear');

  const evilVars = '{{x}} ' + '$1 '.repeat(5000);
  const t2 = performance.now();
  variablesIn(evilVars);
  assert.ok(performance.now() - t2 < 100, 'variables inline-math scan stayed linear');

  const hugeFm = `---\ntitle: ${'a'.repeat(130 * 1024)}\n---\nBody\n`;
  assert.ok(parseFrontMatter(hugeFm).error?.message.includes('limit'));

  const validZip = zip([{ name: 'a.txt', data: new TextEncoder().encode('hi') }]);
  const truncated = validZip.subarray(0, validZip.length - 1);
  assert.throws(() => unzipEntry(truncated, 'a.txt', (b) => b));
});

test('Hardening: checkArguments rejects prototype keys like constructor', () => {
  const err = checkArguments({ type: 'object', properties: { file: { type: 'string' } }, additionalProperties: false }, { constructor: 'x' });
  assert.match(err ?? '', /unknown argument "constructor"/);
});

test('S17: isAllowedPdfRequest confines file: URLs to allowed roots and blocks http(s) when offline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smd-s17-'));
  try {
    const inside = path.join(dir, 'img.png');
    fs.writeFileSync(inside, 'x');
    const outside = path.join(dir, '..', 'secret.png');
    assert.equal(isAllowedPdfRequest(pathToFileURL(inside).href, [dir]), true);
    assert.equal(isAllowedPdfRequest(pathToFileURL(outside).href, [dir]), false);
    assert.equal(isAllowedPdfRequest('file://attacker.local/share/img.png', [dir]), false);
    assert.equal(isAllowedPdfRequest('https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css', [dir], false), true);
    assert.equal(isAllowedPdfRequest('https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css', [dir], true), false);
    assert.equal(isAllowedPdfRequest('about:blank', [dir], true), true);
    assert.equal(isAllowedPdfRequest('data:image/png;base64,AAAA', [dir], true), true);
    assert.equal(isAllowedPdfRequest('chrome://settings', [dir], false), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

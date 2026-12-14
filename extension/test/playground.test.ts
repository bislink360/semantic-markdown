import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import {
  FRAGMENT_KEY, MAX_DOCUMENT_BYTES, SHARE_WARN_LENGTH, base64UrlToBytes, bytesToBase64Url, decodeDocument, documentFromHash,
  encodeDocument, fragmentPayload, shareFragment, shareLinkWarning,
} from '../../playground/src/codec';
import { indent, lineNumbers, offsetOf, outdent } from '../../playground/src/editor';
import { changedRange } from '../src/core/sourceEdit';
import { renderSemanticGraphView } from '../src/core/graphVisualizer';
import { CSP_PLACEHOLDER, appCsp } from '../../playground/src/csp.mjs';
import {
  PREVIEW_SANDBOX, needsRebuild, previewDocument, previewTheme, updateMessage, type FrameAssets,
} from '../../playground/src/frame';
import { compareNote, diagnosticsSummary, renderPanes } from '../../playground/src/panes';
import { githubHtml } from '../../playground/src/githubHtml';
import { isParentOrigin, isPortHandshake, linkAction } from '../../playground/src/previewLinks';
import { compareMode, markdownRenderer, readStored, themeSetting, writeStored, type KeyValueStore } from '../../playground/src/storage';
import { appBundleOptions, indexHtml, playgroundAssets, scriptHash } from '../scripts/build-playground.mjs';

const PLAYGROUND = join(__dirname, '..', '..', 'playground');
const STARTER = readFileSync(join(PLAYGROUND, 'starter.smd'), 'utf8');
const TODAY = '2026-10-10';
/** Every construct the Compare tests look for, independent of the example document. */
const FEATURES = [
  '---', 'smd: 2', 'title: Features', '---', '',
  ':::tip Share what you write', 'Body.', ':::', '',
  ':badge[Shipped]{color=green} :kbd[Ctrl] and $x^2$', '',
  '- [x] Open the playground', '',
  '```mermaid', 'flowchart LR', 'A-->B', '```', '',
].join('\n');

test('the URL codec round-trips documents, including Unicode, line endings and empty text', async () => {
  const samples = [
    '',
    '# Title\n\nPlain text.',
    'Ünïcödé — 日本語 — العربية — emoji 🧪👩🏽‍💻 — combining é — \u{1F600}',
    'Windows\r\nline\r\nendings\r\n',
    '\u0000 control \u001f characters and a lone surrogate-free BMP �',
    STARTER,
  ];
  for (const text of samples) {
    const payload = await encodeDocument(text);
    assert.match(payload, /^[A-Za-z0-9_-]*$/, 'payload is base64url');
    assert.equal(await decodeDocument(payload), text);
  }
});

test('the URL codec compresses and keeps the document in the fragment', async () => {
  const text = 'A line that repeats.\n'.repeat(500);
  const fragment = await shareFragment(text);
  assert.ok(fragment.startsWith(`#${FRAGMENT_KEY}=`));
  assert.ok(fragment.length < text.length / 10, `compressed to ${fragment.length} characters`);
  const found = await documentFromHash(fragment);
  assert.deepEqual(found, { kind: 'document', text });
});

test('base64url handles every byte value and rejects other alphabets', () => {
  const bytes = new Uint8Array(256).map((_, i) => i);
  const encoded = bytesToBase64Url(bytes);
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.deepEqual(base64UrlToBytes(encoded), bytes);
  assert.throws(() => base64UrlToBytes('abc+/='));
});

test('documentFromHash tells no document, a document and an unreadable link apart, without throwing', async () => {
  assert.deepEqual(await documentFromHash(''), { kind: 'none' });
  assert.deepEqual(await documentFromHash('#section-2'), { kind: 'none' });
  assert.equal(fragmentPayload('#other=abc'), undefined);
  assert.deepEqual(await documentFromHash(`#${FRAGMENT_KEY}=`), { kind: 'document', text: '' });
  for (const bad of ['%%%', 'AAAA', bytesToBase64Url(new TextEncoder().encode('not deflate data'))]) {
    const found = await documentFromHash(`#${FRAGMENT_KEY}=${bad}`);
    assert.equal(found.kind, 'invalid', bad);
  }
});

test('decoding stops at the size limit, so a tiny link cannot expand into a huge document', async () => {
  const bomb = await encodeDocument('a'.repeat(MAX_DOCUMENT_BYTES + 1));
  assert.ok(bomb.length < 10_000, 'the crafted payload is small');
  await assert.rejects(decodeDocument(bomb), /larger than/);
  const found = await documentFromHash(`#${FRAGMENT_KEY}=${bomb}`);
  assert.equal(found.kind, 'invalid');
  assert.equal(await decodeDocument(await encodeDocument('small'), 5), 'small');
});

test('long share links get a warning', async () => {
  assert.equal(shareLinkWarning('https://example.test/#smd=abc'), undefined);
  assert.equal(shareLinkWarning('x'.repeat(SHARE_WARN_LENGTH)), undefined);
  assert.match(shareLinkWarning('x'.repeat(SHARE_WARN_LENGTH + 1)) ?? '', /8 KB/);
  // Random text barely compresses, so a big random document makes an oversize link.
  let seed = 42;
  let noise = '';
  for (let i = 0; i < 12_000; i++) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    noise += String.fromCharCode(33 + (seed % 90));
  }
  const url = 'https://example.test/playground/' + (await shareFragment(noise));
  assert.ok(shareLinkWarning(url));
});

test('renderPanes returns the preview, agent view, diagnostics and Markdown of a document', () => {
  const panes = renderPanes(STARTER, { today: TODAY });
  assert.match(panes.preview.html, /^<article class="smd-doc"/);
  assert.match(panes.preview.html, /smd-callout/);
  assert.equal(panes.preview.mermaid, true);
  assert.equal(panes.preview.lang, 'en');
  assert.match(panes.agent.text, /Notes for AI agents/);
  assert.ok(panes.agent.tokens > 0 && panes.agent.originalTokens >= panes.agent.tokens);
  assert.deepEqual(panes.diagnostics, [], 'the starter document is clean');
  assert.match(panes.markdown, /^## Timeline$/m);
  assert.match(panes.markdown, /^> \[!TIP\]$/m);
  assert.doesNotMatch(panes.markdown, /^:::/m);
});

test('the starter is a sample roadmap: a timeline, a plan, decisions, a question and risks', () => {
  const panes = renderPanes(STARTER, { today: TODAY });
  for (const block of ['smd-timeline', 'smd-decision', 'smd-risk', 'smd-risk-matrix', 'smd-changelog', 'smd-metric', 'smd-progress']) {
    assert.match(panes.preview.html, new RegExp(block), block);
  }
  assert.match(panes.agent.text, /<decision status="proposed" owner="@maya"> One payment provider/);
  assert.match(panes.agent.text, /<question title="Launch payments in the EU at GA, or after\?">/);
  assert.doesNotMatch(panes.agent.text, /group chat that nobody can edit/, 'the Background section is for people');
  assert.match(panes.markdown, /^gantt$/m, 'the timeline diagram survives the export');
  assert.match(panes.markdown, /^> \[!CAUTION\]$/m, 'risks become alerts');
  assert.match(panes.markdown, /Trailhead 2\.0 general availability/, 'variables are filled in');
});

test('diagnostics are sorted and summarized', () => {
  const panes = renderPanes('# T\n\n:::nope\ntext\n:::\n\n:::warning\nunclosed\n', { today: TODAY });
  assert.ok(panes.diagnostics.length >= 2);
  const positions = panes.diagnostics.map((d) => [d.line, d.column]);
  const sorted = [...positions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(positions, sorted);
  assert.match(diagnosticsSummary(panes.diagnostics), /\d+ (error|warning)/);
  assert.equal(diagnosticsSummary([]), 'No problems');
});

test('the playground reads no files: includes and code embeds show their fallback notes', () => {
  const doc = '# T\n\n:::include{file="secret.smd"}\nFallback text.\n:::\n\n```ts file="../../etc/passwd"\n```\n';
  const panes = renderPanes(doc, { today: TODAY });
  assert.match(panes.preview.html, /Fallback text\./);
  assert.match(panes.preview.html, /Cannot read/);
  assert.doesNotMatch(panes.preview.html, /root:/);
  assert.match(panes.agent.text, /secret\.smd/);
});

test('Compare: the unconverted side is the .smd text as GitHub draws a .md file', () => {
  const panes = renderPanes(FEATURES, { today: TODAY });
  const plain = panes.compare.github.plain.html;
  assert.match(plain, /^<article class="markdown-body">/);
  assert.equal(panes.compare.github.plain.style, 'github');
  assert.match(plain, /<p>:::tip Share what you write/, 'blocks stay as text');
  assert.match(plain, /:badge\[Shipped\]\{color=green\}/, 'roles and attributes stay as text');
  assert.doesNotMatch(plain, /smd-callout|smd-badge|smd-decision|smd-doc/, 'nothing of the .smd renderer');
  assert.match(plain, /<div class="smd-diagram"><pre class="smd-mermaid">flowchart LR/, 'GitHub draws Mermaid fences');
  assert.match(renderPanes(STARTER).compare.github.plain.html, /:::decision\{#D1 status=accepted/, 'the example shows its syntax');
  assert.equal(panes.compare.github.plain.mermaid, true);
  assert.match(plain, /class="katex/, 'GitHub draws math');
  assert.equal(panes.compare.github.plain.lang, panes.preview.lang);
});

test('Compare: front matter is a table of its values, and task list items are GitHub checkboxes', () => {
  const plain = renderPanes('---\ntitle: <b>Hi</b> & **bye**\ntags: [a, b]\nowner: {name: x}\n---\n\n- [x] done\n- [ ] todo\n- not a task\n\n~~old~~\n').compare.github.plain.html;
  assert.match(plain, /<thead><tr><th>title<\/th><th>tags<\/th><th>owner<\/th><\/tr><\/thead>/);
  assert.match(plain, /<td>&lt;b&gt;Hi&lt;\/b&gt; &amp; \*\*bye\*\*<\/td>/, 'values are escaped text, not Markdown or HTML');
  assert.match(plain, /<td><table><tbody><tr><td>a<\/td><td>b<\/td><\/tr><\/tbody><\/table><\/td>/);
  assert.match(plain, /<th>name<\/th>/, 'mappings are nested tables');
  assert.doesNotMatch(plain, /<hr>/, 'the front matter fences are not rules');
  assert.match(plain, /<ul class="contains-task-list">/);
  assert.match(plain, /<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> done<\/li>/);
  assert.match(plain, /<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> todo<\/li>/);
  assert.match(plain, /<li>not a task<\/li>/);
  assert.match(plain, /<s>old<\/s>/);
});

test('Compare: broken front matter shows as YAML; unclosed front matter is ordinary text', () => {
  assert.match(renderPanes('---\nkey: [unclosed\n---\n\nBody\n').compare.github.plain.html, /<code class="language-yaml">key: \[unclosed\n<\/code>[\s\S]*<p>Body<\/p>/);
  assert.match(renderPanes('---\nkey: value\n\nBody\n').compare.github.plain.html, /<hr>/);
});

test('Compare: the exported side draws the Markdown export with GitHub\'s renderers, not the .smd one', () => {
  const panes = renderPanes(FEATURES, { today: TODAY });
  const exported = panes.compare.github.exported.html;
  assert.equal(panes.compare.github.exported.style, 'github');
  assert.match(exported, /^<article class="markdown-body">\n<table><thead><tr><th>smd<\/th><th>title<\/th>/, 'front matter as a table');
  assert.match(renderPanes(STARTER).compare.github.exported.html, /markdown-alert-caution[\s\S]*The PCI review takes longer/, 'the example\'s risks are GitHub alerts');
  assert.match(exported, /<div class="markdown-alert markdown-alert-tip">/, 'the export\'s > [!TIP] is a GitHub alert');
  assert.match(exported, /<code>Shipped<\/code>/, 'badges are code spans');
  assert.match(exported, /<kbd>Ctrl<\/kbd>/);
  assert.match(exported, /class="katex/, 'math is drawn');
  assert.equal(panes.compare.github.exported.mermaid, true, 'Mermaid diagrams are drawn');
  assert.doesNotMatch(exported, /:::|:badge\[|smd-callout|smd-doc/, 'nothing of the .smd syntax or renderer');
  assert.equal(panes.compare.github.exported.lang, panes.preview.lang);
});

test('Compare: the .md mode is stored, and anything unknown means the export', () => {
  assert.equal(compareMode('plain'), 'plain');
  for (const value of ['exported', undefined, '', 'nope']) assert.equal(compareMode(value), 'exported', String(value));
});

test('Compare: the Markdown frame gets GitHub\'s stylesheet, scoped to the theme, and blocks scripts like the preview', async () => {
  const { frame, hashes } = await assets();
  assert.match(frame.githubCss, /:root:not\(\[data-smd-theme="dark"\]\) \.markdown-body \{/);
  assert.match(frame.githubCss, /:root\[data-smd-theme="dark"\] \.markdown-body \{/);
  assert.doesNotMatch(frame.githubCss, /(^|[^ ])\.markdown-body\b/m, 'every rule is scoped');
  assert.doesNotMatch(frame.githubCss, /url\((?!["']?data:)/, 'nothing to load');
  const doc = '# Hi\n\n<script>parent.document.body.remove()</script>\n';
  const page = previewDocument(renderPanes(doc).compare.github.plain, 'auto', frame);
  assert.ok(page.includes(frame.githubCss));
  assert.ok(!previewDocument(renderPanes('# Hi').preview, 'auto', frame).includes(frame.githubCss), 'the preview keeps smd.css only');
  assert.equal(inlineScripts(page).length, 2, 'GitHub drops the document script, as github.com does: the runtime and the link handler');
  // A plain renderer keeps raw HTML, so the CSP is what stops the script there, as in the preview.
  const scripts = inlineScripts(previewDocument(renderPanes(doc).compare.plain.plain, 'auto', frame));
  assert.equal(scripts.length, 3, 'the document script, the runtime and the link handler');
  assert.equal(scripts.filter((s) => hashes.includes(scriptHash(s))).length, 2);
});

test('Compare, plain CommonMark: alerts stay quotes, math stays text, diagrams stay code, front matter is hidden', () => {
  const panes = renderPanes(FEATURES, { today: TODAY });
  const exported = panes.compare.plain.exported;
  assert.equal(exported.style, 'plain');
  assert.match(exported.html, /^<article class="plain-body">\n<blockquote>/, 'no front matter table');
  assert.match(exported.html, /<blockquote>\n<p>\[!TIP\]\n<strong>Share what you write<\/strong><\/p>/, 'the alert is an ordinary quote');
  assert.match(exported.html, /<code class="language-mermaid">flowchart LR/);
  assert.equal(exported.mermaid, false, 'a plain renderer never draws diagrams');
  assert.match(exported.html, /and \$x\^2\$/, 'math stays text');
  assert.doesNotMatch(exported.html, /katex|markdown-alert|task-list-item|smd-/);
  assert.match(exported.html, /<li>\[x\] Open the playground<\/li>/, 'task items keep their brackets');
  assert.match(panes.compare.plain.plain.html, /:::tip Share what you write/, 'unconverted text shows its syntax');
  assert.equal(panes.compare.plain.plain.lang, panes.preview.lang);
});

test('Compare: the note says what the .md side shows and how it is drawn', () => {
  assert.match(compareNote('exported', 'github'), /^What smd export --to md writes, drawn as GitHub draws a \.md file/);
  assert.match(compareNote('plain', 'github'), /^The \.smd text as if the file were renamed to \.md/);
  assert.match(compareNote('exported', 'plain'), /plain CommonMark renderer[\s\S]*\[!TIP\] line/);
  assert.match(compareNote('plain', 'plain'), /renamed to \.md[\s\S]*plain CommonMark/);
});

test('Compare, GitHub: footnotes in GitHub\'s markup, emoji shortcodes without smileys', () => {
  const doc = 'Note[^1] and again[^1], then[^two] :rocket: :)\n\n[^1]: First.\n[^two]: Second.\n';
  const github = renderPanes(doc).compare.github.plain.html;
  assert.match(github, /Note<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1<\/a><\/sup>/);
  assert.match(github, /again<sup><a href="#user-content-fn-1" id="user-content-fnref-1-2"/, 'a second reference gets its own id');
  assert.match(github, /then<sup><a href="#user-content-fn-2"[^>]*>2<\/a><\/sup>/, 'named footnotes are numbered');
  assert.match(github, /<section data-footnotes class="footnotes"><h2 id="footnote-label" class="sr-only">Footnotes<\/h2>\n<ol>\n<li id="user-content-fn-1"><p>First\. <a href="#user-content-fnref-1" data-footnote-backref aria-label="Back to reference 1" class="data-footnote-backref">↩<\/a>/);
  assert.doesNotMatch(github, /footnotes-sep|<hr/, 'no rule above the footnotes');
  assert.match(github, /🚀 :\)/, 'shortcodes become emoji; :) stays text, as on GitHub');
  const plain = renderPanes(doc).compare.plain.plain.html;
  assert.match(plain, /Note<a href="First\.">\^1<\/a>/, 'CommonMark has no footnotes: [^1]: First. is a link definition');
  assert.match(plain, /:rocket:/, 'or emoji shortcodes');
});

test('Compare, GitHub: raw HTML keeps only what GitHub keeps', () => {
  assert.equal(githubHtml('<span style="color:red" onclick="x()" class="c">red</span>'), '<span>red</span>');
  assert.equal(githubHtml('<a href="javascript:alert(1)" target="_blank">bad</a>'), '<a>bad</a>');
  assert.equal(githubHtml('<a href="https://x.test" title="T">ok</a> <a href="#top">in</a> <a href="mailto:a@x.test">m</a>'), '<a href="https://x.test" title="T">ok</a> <a href="#top">in</a> <a href="mailto:a@x.test">m</a>');
  assert.equal(githubHtml('<img src="a.png" width="20" onerror="x()"><img src="data:image/png;base64,AA">'), '<img src="a.png" width="20"><img>');
  assert.equal(githubHtml('<p id="top" name="n">x</p>'), '<p id="user-content-top" name="user-content-n">x</p>');
  assert.equal(githubHtml('<details open><summary>s</summary>d</details>'), '<details open><summary>s</summary>d</details>');
  assert.equal(githubHtml('<script>alert(1)</script><style>p{}</style>after'), 'after', 'script and style go with their content');
  assert.equal(githubHtml('<iframe src="https://x"></iframe><form><input value="v"></form>text'), 'text', 'unknown elements lose their tags, not their text');
  assert.equal(githubHtml('<!-- note -->kept'), 'kept');
  assert.equal(githubHtml('<kbd>Ctrl</kbd>+<kbd>S</kbd>'), '<kbd>Ctrl</kbd>+<kbd>S</kbd>', 'the export\'s keys survive');
  assert.equal(githubHtml('<span title="a &quot;b&quot; <c>">t</span>'), '<span title="a &amp;quot;b&amp;quot; &lt;c&gt;">t</span>', 'values are escaped again');
});

test('Compare, GitHub: the renderer\'s own markup is not filtered as raw HTML', () => {
  const html = renderPanes('- [x] done\n\n> [!NOTE]\n> n\n\n$x$\n').compare.github.plain.html;
  assert.match(html, /<input type="checkbox" class="task-list-item-checkbox" disabled checked> done/);
  assert.match(html, /markdown-alert-note/);
  assert.match(html, /class="katex/);
});

test('Compare: the renderer is stored, and anything unknown means GitHub', () => {
  assert.equal(markdownRenderer('plain'), 'plain');
  for (const value of ['github', undefined, '', 'nope']) assert.equal(markdownRenderer(value), 'github', String(value));
});

test('Compare: each Markdown frame gets its own stylesheet, and the preview neither', async () => {
  const { frame } = await assets();
  const github = previewDocument(renderPanes('# Hi').compare.github.exported, 'auto', frame);
  const plain = previewDocument(renderPanes('# Hi').compare.plain.exported, 'auto', frame);
  const preview = previewDocument(renderPanes('# Hi').preview, 'auto', frame);
  assert.ok(github.includes(frame.githubCss) && !github.includes(frame.plainCss));
  assert.ok(plain.includes(frame.plainCss) && !plain.includes(frame.githubCss));
  assert.ok(!preview.includes(frame.githubCss) && !preview.includes(frame.plainCss));
  assert.match(frame.plainCss, /:root\[data-smd-theme="dark"\] \.plain-body \{/, 'follows the theme');
  assert.doesNotMatch(frame.plainCss, /url\(/, 'nothing to load');
  assert.equal(needsRebuild({ lang: 'en', mermaid: false, style: 'github' }, { html: '', lang: 'en', mermaid: false, style: 'plain' }, false), true);
});

test('an empty document renders every pane', () => {
  const panes = renderPanes('');
  assert.match(panes.preview.html, /smd-doc/);
  for (const renderer of ['github', 'plain'] as const) {
    for (const mode of ['exported', 'plain'] as const) assert.match(panes.compare[renderer][mode].html, /markdown-body|plain-body/);
  }
  assert.equal(panes.preview.mermaid, false);
  assert.equal(typeof panes.agent.text, 'string');
  assert.equal(typeof panes.markdown, 'string');
});

function cspDirectives(csp: string): Map<string, string[]> {
  return new Map(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
}

/** The frame's assets and the CSP, built once (bundling the link handler takes a moment). */
let built: Promise<{ frame: FrameAssets; mermaid: string; hashes: string[]; csp: string }> | undefined;
const assets = () => (built ??= playgroundAssets());

/** The inline scripts of a frame document, as the browser would hash them. */
function inlineScripts(page: string): string[] {
  return [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

test('the preview sandbox never grants same-origin, top navigation, forms or modals', () => {
  const flags = PREVIEW_SANDBOX.split(' ');
  assert.ok(flags.includes('allow-scripts'));
  for (const flag of ['allow-same-origin', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-forms', 'allow-modals', 'allow-downloads']) {
    assert.ok(!flags.includes(flag), flag);
  }
});

test('the app CSP runs only the app files and the hashed frame scripts, and allows no remote content', async () => {
  const { csp, hashes } = await assets();
  const directives = cspDirectives(csp);
  assert.deepEqual(directives.get('default-src'), ["'none'"]);
  assert.deepEqual(directives.get('script-src'), ["'self'", ...hashes.map((h) => `'sha256-${h}'`)]);
  assert.equal(hashes.length, 3);
  assert.deepEqual(directives.get('base-uri'), ["'none'"]);
  assert.deepEqual(directives.get('form-action'), ["'none'"]);
  assert.ok(!directives.has('connect-src'), 'nothing may connect (default-src none)');
  for (const [name, values] of directives) {
    assert.ok(!values.includes("'unsafe-eval'"), name);
    assert.ok(name === 'style-src' || !values.includes("'unsafe-inline'"), name);
    assert.ok(!values.some((v) => v === '*' || /^(?:https?|wss?):/.test(v)), `${name} allows no remote hosts`);
  }
  assert.equal(appCsp([]), csp.replace(/ 'sha256-[^']+'/g, ''));
});

test('index.html gets the CSP and carries the preview sandbox, with no inline scripts of its own', async () => {
  const template = readFileSync(join(PLAYGROUND, 'index.html'), 'utf8');
  assert.ok(template.includes(CSP_PLACEHOLDER));
  const html = indexHtml((await assets()).csp);
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.equal(meta?.[1], (await assets()).csp);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'), 'the policy comes before any script');
  const frames = html.match(/<iframe\b[^>]*>/g) ?? [];
  assert.deepEqual(frames.map((f) => /id="([^"]+)"/.exec(f)?.[1]), ['preview', 'graph', 'compare-smd', 'compare-md']);
  for (const f of frames) assert.ok(f.includes(` sandbox="${PREVIEW_SANDBOX}"`), f);
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.ok(scripts.length > 0);
  for (const script of scripts) assert.match(script, /\ssrc="[^"]+"/, script);
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handlers');
});

test('every script the preview frame inlines is allowed by its hash; a document script is not', async () => {
  const { frame, mermaid, hashes } = await assets();
  const doc = '# Hi\n\n<script>parent.document.body.remove()</script>\n\n```mermaid\nflowchart LR\nA-->B\n```\n';
  const preview = renderPanes(doc).preview;
  const page = previewDocument(preview, 'auto', { ...frame, mermaid });
  const scripts = inlineScripts(page);
  assert.equal(scripts.length, 4, 'the document script, Mermaid, the runtime and the link handler');
  const allowed = scripts.filter((s) => hashes.includes(scriptHash(s)));
  assert.equal(allowed.length, 3);
  assert.ok(!hashes.includes(scriptHash('parent.document.body.remove()')));
  const markup = page.replaceAll(/<script>[\s\S]*?<\/script>/g, '');
  assert.ok(!/<(?:script|link)\b[^>]*\s(?:src|href)=/i.test(markup), 'the frame loads no script or stylesheet files');
});

test('Mermaid is inlined only for documents with diagrams, once it is loaded', async () => {
  const { frame, mermaid } = await assets();
  const plain = renderPanes('# Hi').preview;
  const withDiagram = renderPanes('```mermaid\nflowchart LR\nA-->B\n```\n').preview;
  assert.equal(inlineScripts(previewDocument(plain, 'auto', { ...frame, mermaid })).length, 2);
  assert.equal(inlineScripts(previewDocument(withDiagram, 'auto', frame)).length, 2, 'not loaded yet: diagram source shows');
  const page = previewDocument(withDiagram, 'dark', { ...frame, mermaid });
  assert.equal(inlineScripts(page).length, 3);
  assert.match(page, /data-smd-theme-pref="dark"/);
});

test('the frame is rebuilt only for a new language, a new stylesheet or newly available Mermaid', () => {
  const plain = { html: '', lang: 'en', mermaid: false };
  const diagram = { ...plain, mermaid: true };
  assert.equal(needsRebuild(undefined, plain, false), true);
  assert.equal(needsRebuild({ lang: 'en', mermaid: false }, plain, true), false);
  assert.equal(needsRebuild({ lang: 'en', mermaid: true }, plain, true), false, 'Mermaid stays once inlined');
  assert.equal(needsRebuild({ lang: 'en', mermaid: false }, diagram, false), false, 'still loading');
  assert.equal(needsRebuild({ lang: 'en', mermaid: false }, diagram, true), true);
  assert.equal(needsRebuild({ lang: 'en', mermaid: false }, { ...plain, lang: 'de' }, false), true);
  assert.equal(needsRebuild({ lang: 'en', mermaid: false }, { ...plain, style: 'github' }, false), true, 'a new stylesheet');
  assert.equal(needsRebuild({ lang: 'en', mermaid: false, style: 'github' }, { ...plain, style: 'github' }, false), false);
  assert.deepEqual(updateMessage(plain, 'light'), { type: 'update', html: '', themePref: 'light' });
});

test('the preview theme: a fixed app setting wins, else the document theme, else the system', () => {
  assert.equal(previewTheme('dark', { theme: 'light' }), 'dark');
  assert.equal(previewTheme('auto', { theme: 'light' }), 'light');
  assert.equal(previewTheme('auto', {}), 'auto');
});

test('links in the preview open in a new tab, scroll in place, or do nothing', () => {
  assert.equal(linkAction('https://example.com'), 'new-tab');
  assert.equal(linkAction('mailto:a@example.com'), 'new-tab');
  assert.equal(linkAction('#section'), 'anchor');
  for (const href of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'other.smd', '../x', '', null]) {
    assert.equal(linkAction(href), 'block', String(href));
  }
});

/** The page's own code: main.ts wires the DOM, previewFrame.ts drives every sandboxed preview frame. */
const pageSource = (file: 'main.ts' | 'previewFrame.ts') => readFileSync(join(PLAYGROUND, 'src', file), 'utf8');

test('the playground page never puts document text into its own markup', () => {
  for (const file of ['main.ts', 'previewFrame.ts'] as const) {
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
      assert.ok(!pageSource(file).includes(sink), `${file}: ${sink}`);
    }
  }
  assert.match(pageSource('previewFrame.ts'), /this\.frame\.setAttribute\('sandbox', PREVIEW_SANDBOX\)/);
  assert.doesNotMatch(pageSource('main.ts'), /srcdoc|postMessage/, 'only PreviewFrame touches the frames');
});

test('preview updates go over a private port, never as window messages that could follow the frame away', () => {
  const frameCode = pageSource('previewFrame.ts');
  const windowPosts = [...frameCode.matchAll(/contentWindow\?\.postMessage\(([^)]*)\)/g)].map((m) => m[1]);
  assert.equal(windowPosts.length, 1, 'one window message: the handshake');
  assert.match(windowPosts[0], /^\{ type: 'smd-port' \}, '\*', \[channel\.port2\]$/);
  assert.match(frameCode, /this\.previewPort\?\.postMessage\(updateMessage\(/);
  const { port1, port2 } = new MessageChannel();
  assert.equal(isPortHandshake({ type: 'smd-port' }, [port2], true), true);
  assert.equal(isPortHandshake({ type: 'smd-port' }, [port2], false), false, 'only from the playground page');
  assert.equal(isPortHandshake({ type: 'update' }, [port2], true), false);
  assert.equal(isPortHandshake({ type: 'smd-port' }, [], true), false);
  assert.equal(isPortHandshake(null, [port2], true), false);
  port1.close();
  port2.close();
});

test('the preview takes its update port only from the playground page\'s origin', async () => {
  const { frame } = await assets();
  const preview = renderPanes('# Hi\n').preview;
  assert.match(previewDocument(preview, 'auto', frame, 'http://localhost:8767'), /data-smd-parent-origin="http:\/\/localhost:8767"/);
  assert.match(previewDocument(preview, 'auto', frame), /data-smd-parent-origin="null"/, 'defaults to the file:// origin');
  assert.match(pageSource('previewFrame.ts'), /previewDocument\(preview, pref, assets, location\.origin\)/);
  const links = readFileSync(join(PLAYGROUND, 'src', 'previewLinks.ts'), 'utf8');
  assert.match(links, /!isParentOrigin\(event\.origin, PARENT_ORIGIN\) \|\| event\.source !== window\.parent/);
  assert.equal(isParentOrigin('http://localhost:8767', 'http://localhost:8767'), true);
  assert.equal(isParentOrigin('http://evil.example', 'http://localhost:8767'), false);
  assert.equal(isParentOrigin('null', 'http://localhost:8767'), false, 'a hosted page matches exactly');
  // Chromium: a file:// page's location.origin is "file://", but its messages arrive with the origin "null".
  assert.equal(isParentOrigin('null', 'file://'), true);
  assert.equal(isParentOrigin('null', 'null'), true);
  assert.equal(isParentOrigin('file://', 'null'), true);
  assert.equal(isParentOrigin('null', undefined), false);
});

test('Tab indents the caret or every selected line; Shift+Tab outdents', () => {
  assert.deepEqual(indent('ab', 1, 1), { text: 'a  b', start: 3, end: 3 });
  assert.deepEqual(indent('a\nb\nc', 0, 3), { text: '  a\n  b\nc', start: 2, end: 7 });
  assert.deepEqual(outdent('  a\n  b\nc', 2, 7), { text: 'a\nb\nc', start: 0, end: 3 });
  assert.deepEqual(outdent(' x', 1, 1), { text: 'x', start: 0, end: 0 });
  assert.deepEqual(outdent('\tx', 2, 2), { text: 'x', start: 1, end: 1 });
  assert.deepEqual(outdent('x', 0, 0), { text: 'x', start: 0, end: 0 });
});

test('editor offsets, line numbers and minimal replacements', () => {
  const text = 'one\ntwo\nthree';
  assert.equal(offsetOf(text, 1, 1), 5);
  assert.equal(offsetOf(text, 1, 99), 7, 'clamped to the line');
  assert.equal(offsetOf(text, 9, 0), text.length, 'clamped to the text');
  assert.equal(lineNumbers(text), '1\n2\n3');
  assert.equal(lineNumbers(''), '1');
  assert.deepEqual(changedRange('abcdef', 'abXYef'), { from: 2, to: 4, insert: 'XY' });
  assert.deepEqual(changedRange('aaa', 'aaaa'), { from: 3, to: 3, insert: 'a' });
  assert.deepEqual(changedRange('same', 'same'), { from: 4, to: 4, insert: '' });
});

test('storage is optional: missing or throwing storage is ignored', () => {
  const map = new Map<string, string>();
  const store: KeyValueStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
  assert.equal(writeStored('k', 'v', store), true);
  assert.equal(readStored('k', store), 'v');
  const broken: KeyValueStore = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceeded'); } };
  assert.equal(readStored('k', broken), undefined);
  assert.equal(writeStored('k', 'v', broken), false);
  assert.equal(readStored('k', undefined), undefined);
  assert.equal(themeSetting('dark'), 'dark');
  assert.equal(themeSetting('purple'), 'auto');
});

/** Node built-ins a browser bundle must not reach for. */
const NODE_ONLY = /\brequire\(\s*["'](?:node:)?(?:fs|path|os|child_process|crypto|url|util|stream|http|https|net|tls|zlib|worker_threads|module|process|buffer)["']\s*\)|["']node:[a-z_/]+["']/;

async function bundle(options: esbuild.BuildOptions): Promise<string> {
  const result = await esbuild.build({ ...options, write: false, minify: false, logLevel: 'silent' });
  return result.outputFiles.map((f) => f.text).join('\n');
}

test('the playground app bundles for the browser without Node built-ins', async () => {
  const { frame } = await assets();
  const code = await bundle(appBundleOptions('app.js', frame));
  assert.ok(code.includes('smd-doc'), 'the engine is in the bundle');
  assert.doesNotMatch(code, NODE_ONLY);
  assert.doesNotMatch(frame.links, NODE_ONLY);
});

test('the whole core library bundles for the browser without Node built-ins', async () => {
  const code = await bundle({
    entryPoints: [join(__dirname, '..', 'src', 'core', 'index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    outfile: 'core.js',
    loader: { '.md': 'text', '.smd': 'text' },
  });
  assert.doesNotMatch(code, NODE_ONLY);
  assert.doesNotMatch(code, /\bprocess\.(?:cwd|env|exit)\b/);
});

test('Graph tab: renders multi-scope SVG hierarchy, typed semantic edges, external files, weights, and escapes untrusted titles', () => {
  const sample = [
    '---',
    'smd: 2',
    'title: <script>alert(1)</script> Graph Spec',
    'related: [other-spec.smd]',
    '---',
    '',
    '## Architecture {#arch}',
    '',
    ':::requirement{#R1 priority=P0 status=accepted} Persist SQLite WAL',
    ':::',
    '',
    ':::requirement{#R2 priority=P1 status=accepted depends-on=R1} Traverse weighted edges',
    'See :ref[R1] and [other](design.smd#storage).',
    ':::',
    '',
    ':::acceptance{#AC1 verifies=R1,R2}',
    'Given WAL When queried Then < 25ms',
    ':::',
    '',
    '## Roadmap {#roadmap}',
    '',
    ':::milestone{#M1 status=in-progress} Phase 1',
    '- [ ] Ship graph :depends[R2] {#T1}',
    ':::',
  ].join('\n');

  const panes = renderPanes(sample, { today: TODAY });
  assert.ok(panes.graph.nodes >= 8, `expected >= 8 nodes, got ${panes.graph.nodes}`);
  assert.ok(panes.graph.edges >= 8, `expected >= 8 edges, got ${panes.graph.edges}`);
  assert.equal(panes.graph.mermaid, false, 'pure inline SVG requires no Mermaid bundle');
  assert.match(panes.graph.html, /^<section class="smd-gview"/);
  assert.match(panes.graph.html, /<svg class="smd-gview-svg"/);
  assert.doesNotMatch(panes.graph.html, /<script>/, 'untrusted front matter title is escaped');
  assert.match(panes.graph.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Graph Spec/);
  assert.match(panes.graph.html, /data-edge-type="PARENT_OF"/);
  assert.match(panes.graph.html, /data-edge-type="NEXT_SECTION"/);
  assert.match(panes.graph.html, /data-edge-type="depends-on"/);
  assert.match(panes.graph.html, /data-edge-type="verifies"/);
  assert.match(panes.graph.html, /data-node-category="external"/);

  // Adaptive edge weight overrides clamp cleanly to [0.05, 1.00]
  const r1Node = renderSemanticGraphView(sample, { today: TODAY }).model.nodes.find((n) => n.displayId === 'R1')!;
  const r2Node = renderSemanticGraphView(sample, { today: TODAY }).model.nodes.find((n) => n.displayId === 'R2')!;
  const weights = new Map<string, number>([[`${r2Node.key}\0${r1Node.key}\0depends-on`, 0.97]]);
  const weighted = renderSemanticGraphView(sample, { today: TODAY, edgeWeights: weights });
  assert.match(weighted.html, /depends-on \(0\.97\)/);
});

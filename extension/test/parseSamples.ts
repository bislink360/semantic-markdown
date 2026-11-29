// Shared by parse.test.ts and the incremental-parse tests: the repository's documents, the syntax samples the
// random-edit test edits, and the previous (HTML-based) way of reading anchor ids.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseSmd, renderSmd } from '../src/core';
import { anchorIds } from '../src/core/links';

export const repo = path.join(__dirname, '..', '..');

/** Every .smd file in the repository, outside node_modules. */
export function allDocuments(dir = repo, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) allDocuments(full, out);
    else if (entry.name.endsWith('.smd')) out.push(full);
  }
  return out;
}

/**
 * Folders of syntax samples (test fixtures, skill templates, the gallery, the playground and site starters). The
 * random-edit test edits these rather than every document: long prose such as research data and RFCs adds size but
 * little syntax, and each step renders the whole text twice.
 */
const SAMPLE_FOLDERS = ['extension/test', 'skills', 'docs/gallery', 'playground', 'site'];
/**
 * The random-edit test's time grows with the samples (about 90 s at 108 KB in November 2026; with every document,
 * 1.8 MB, it ran for most of an hour). Keep bulk documents out of SAMPLE_FOLDERS rather than raising this.
 */
const SAMPLE_LIMIT = 150_000;

function sampleDocuments(): string[] {
  return allDocuments().filter((f) => SAMPLE_FOLDERS.some((d) => path.relative(repo, f).split(path.sep).join('/').startsWith(`${d}/`)));
}

/** The previous implementation: ids read from the rendered HTML. */
export function anchorIdsFromHtml(text: string): Set<string> {
  const result = renderSmd(text);
  const ids = new Set(result.headings.map((h) => h.slug));
  const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const m of result.html.matchAll(/\s(?:id|name)="([^"]*)"/g)) ids.add(unescape(m[1]));
  return ids;
}

const SNIPPETS = [
  '', '', '## Setup', '# Setup', '### API {#api}', 'Setext', '---', ':::note', ':::', '::::tabs', ':::tab A',
  '```', '```js', '~~~', '$$', 'x^2', '$$', '<!-- note', '-->', '<pre>', '</pre>', '<div id="raw">', '</div>',
  '- item', '  continued', '    indented code', '> quote', '[ref]: other.smd', '## [Title][ref]', '## [Other][nope]',
  'A [span]{#s1} and <a name="n1"></a>', '| a | b |', '| - | - |', 'plain text', ':::card{#card} Card',
  'See[^n] and[^M].', '[^n]: Note [in]{#in-note} and[^m]', '    continued [more]{#in-more}', '[^m]: Other.', '## Heading[^n]',
];

/**
 * Applies 250 seeded random edits to the joined sample documents, each to the previous version (so parsing is
 * incremental from the second step on), and checks after every edit that the incremental parse and its anchor ids
 * match a full render. The steps are checked from `from` up to (not including) `to`: each seed's run is split
 * over test files (parseIncremental1-4.test.ts) so CI's shards can run the parts at the same time. A part that
 * starts later replays the earlier edits unchecked, then parses the previous step's text, so its first checked
 * edit is parsed incrementally from the same text as in an unsplit run.
 */
export const INCREMENTAL_STEPS = 250;
/** Where each seed's run is split: early steps cost more, so 100 of 250 gives parts of about equal time. */
export const INCREMENTAL_SPLIT = 100;
/** Four balanced slices per seed across parseIncremental1–8.test.ts so CI shards finish evenly. */
export const INCREMENTAL_SLICES: ReadonlyArray<readonly [number, number]> = [
  [0, 50],
  [50, 100],
  [100, 175],
  [175, INCREMENTAL_STEPS],
];

export function checkIncrementalEdits(start: number, from = 0, to = INCREMENTAL_STEPS): void {
  const samples = sampleDocuments();
  assert.ok(samples.length >= 10, `found ${samples.length} sample documents`);
  const base = samples.map((f) => fs.readFileSync(f, 'utf8')).join('\n\n');
  assert.ok(base.length < SAMPLE_LIMIT, `the sample documents are ${base.length} characters; move bulk documents out of ${SAMPLE_FOLDERS.join(', ')}`);
  let seed = start;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  let text = base;
  for (let step = 0; step < to; step++) {
    const lines = text.split('\n');
    const at = Math.floor(random() * lines.length);
    const op = random();
    if (op < 0.5) lines.splice(at, 0, pick(SNIPPETS));
    else if (op < 0.8) lines.splice(at, 1);
    else lines[at] = `${lines[at]} ${pick(['x', '[a]{#e' + step + '}', '`code`', '{#h' + step + '}'])}`;
    text = lines.join('\n');
    if (step < from) {
      if (step === from - 1) parseSmd(text);
      continue;
    }
    const label = `seed ${start}, step ${step}`;
    assert.deepEqual(parseSmd(text).headings, renderSmd(text).headings, label);
    assert.deepEqual([...anchorIds(text)].sort(), [...anchorIdsFromHtml(text)].sort(), label);
  }
}

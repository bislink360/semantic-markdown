// Runs the unit tests. Collects test/*.test.ts itself because npm on Windows uses cmd.exe,
// which does not expand globs, and Node < 21 does not expand them for --test either.
//
//   npm test                          every test file
//   npm test -- --shard=2/3           one of 3 shards of about equal running time (CI runs them as parallel jobs)
//   npm test -- --write-weights       time each file and rewrite scripts/test-weights.json, which --shard balances on
//
// Any other argument goes to `node --test`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const weightsFile = join(root, 'scripts', 'test-weights.json');
function collectTests(dir, prefix = '') {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === 'integration' || entry.name === 'browser' || entry.name === 'bench') continue;
      found.push(...collectTests(join(dir, entry.name), rel));
    } else if (entry.name.endsWith('.test.ts')) {
      found.push(rel);
    }
  }
  return found;
}
const names = collectTests(join(root, 'test')).sort((a, b) => a.localeCompare(b));

if (!names.length) {
  console.error('No test files found in test/.');
  process.exit(1);
}

const args = process.argv.slice(2);
const testArgs = (files, runnerArgs = []) => ['--import', 'tsx', '--test', ...runnerArgs, ...files.map((f) => join('test', f))];

if (args.includes('--write-weights')) {
  await writeWeights();
  process.exit(0);
}

let files = names;
const shardArg = args.find((a) => a.startsWith('--shard='));
if (shardArg) {
  const match = /^--shard=(\d+)\/(\d+)$/.exec(shardArg);
  const [index, total] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  if (!match || index < 1 || index > total) {
    console.error(`Bad ${shardArg}: use --shard=N/M with 1 <= N <= M.`);
    process.exit(1);
  }
  files = shards(names, total)[index - 1];
  console.log(`Shard ${index}/${total}: ${files.length} of ${names.length} test files.`);
}

const runnerArgs = args.filter((a) => a !== shardArg);
const result = spawnSync(process.execPath, testArgs(files, runnerArgs), { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);

/**
 * Splits the files into `total` groups of about equal running time: longest first, each to the group with the least
 * time so far. Times come from scripts/test-weights.json; a file not in it counts as the median. Deterministic, so
 * every job computes the same split.
 */
function shards(list, total) {
  const weights = existsSync(weightsFile) ? JSON.parse(readFileSync(weightsFile, 'utf8')).files ?? {} : {};
  const known = Object.values(weights).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = (f) => weights[f] ?? fallback;
  const groups = Array.from({ length: total }, () => ({ time: 0, files: [] }));
  const ordered = [...list].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  for (const f of ordered) {
    const lightest = groups.reduce((best, g) => (g.time < best.time ? g : best));
    lightest.time += weight(f);
    lightest.files.push(f);
  }
  return groups.map((g) => g.files.sort((a, b) => a.localeCompare(b)));
}

/** Times each test file on its own, 4 at a time like a CI runner's cores, and writes the times in milliseconds. */
async function writeWeights() {
  const times = {};
  const queue = [...names];
  let failed = 0;
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const start = Date.now();
      const code = await new Promise((done) => spawn(process.execPath, testArgs([f]), { cwd: root, stdio: 'ignore' }).on('close', done));
      times[f] = Date.now() - start;
      if (code !== 0) failed++;
      console.log(`${String(times[f]).padStart(7)} ms  ${f}${code !== 0 ? '  (failed)' : ''}`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const sorted = Object.fromEntries(Object.entries(times).sort(([a], [b]) => a.localeCompare(b)));
  const note = 'Per-file unit test times in ms, measured 4 at a time; `npm test -- --shard=N/M` balances on them. Regenerate with `npm test -- --write-weights` after adding or changing slow tests.';
  writeFileSync(weightsFile, `${JSON.stringify({ note, files: sorted }, null, 2)}\n`);
  console.log(`Wrote ${weightsFile}${failed ? ` (${failed} file(s) failed; their times may be short)` : ''}.`);
}

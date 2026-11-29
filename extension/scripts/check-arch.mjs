// Enforces core/ browser-safety (#C1) and tracks runtime import cycles (Tarjan SCC).
// Run: node scripts/check-arch.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');

// Ratchet baseline for runtime-value Strongly Connected Component file count in src/.
// Locked at 0 in Phase 3 (#ph3-1) after breaking the 31-file core/ cycle.
const MAX_RUNTIME_SCC_FILES = 0;

const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'crypto', 'dns', 'events', 'fs', 'http', 'https',
  'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'readline',
  'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'v8', 'vm', 'worker_threads', 'zlib',
]);

function walkTs(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const files = walkTs(srcDir);
const rel = (p) => relative(srcDir, p).replace(/\\/g, '/');
const fileSet = new Set(files.map(rel));

const runtimeGraph = new Map();
const violations = [];

for (const f of files) {
  const r = rel(f);
  const text = readFileSync(f, 'utf8');
  const runtimeImports = [];
  const re = /(import|export)\s+(type\s+)?(?:[\s\S]*?from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text))) {
    const isTypeOnly = Boolean(m[2]);
    const spec = m[3];
    if (spec.startsWith('.')) {
      const resolved = posix.normalize(posix.join(posix.dirname(r), spec));
      const target = fileSet.has(`${resolved}.ts`)
        ? `${resolved}.ts`
        : fileSet.has(`${resolved}/index.ts`)
          ? `${resolved}/index.ts`
          : resolved;
      if (r.startsWith('core/') && !target.startsWith('core/')) {
        violations.push(`core/ purity violation: ${r} imports outside core (${target})`);
      }
      if (!isTypeOnly) runtimeImports.push(target);
    } else if (r.startsWith('core/')) {
      if (spec.startsWith('node:') || NODE_BUILTINS.has(spec) || spec === 'vscode') {
        violations.push(`core/ purity violation: ${r} imports host module "${spec}"`);
      }
    }
  }
  runtimeGraph.set(r, [...new Set(runtimeImports)]);
}

function findSCCs(graph) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongconnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) || []) {
      if (!graph.has(w)) continue;
      if (!indices.has(w)) {
        strongconnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) sccs.push(comp.sort());
    }
  }

  for (const v of graph.keys()) {
    if (!indices.has(v)) strongconnect(v);
  }
  return sccs;
}

const sccs = findSCCs(runtimeGraph);
const cyclicFiles = sccs.reduce((sum, c) => sum + c.length, 0);

if (process.argv.includes('--verbose')) {
  for (const c of sccs) {
    const cset = new Set(c);
    console.log(`SCC (${c.length}):`);
    for (const f of c) {
      const inner = (runtimeGraph.get(f) || []).filter((d) => cset.has(d));
      console.log(`  ${f} -> ${inner.join(', ')}`);
    }
  }
}

if (cyclicFiles > MAX_RUNTIME_SCC_FILES) {
  violations.push(`Runtime import cycle regression: ${cyclicFiles} files in SCCs (limit: ${MAX_RUNTIME_SCC_FILES}).`);
  for (const c of sccs) violations.push(`  SCC (${c.length}): ${c.join(', ')}`);
}

if (violations.length) {
  console.error('[check-arch] FAILED:\n' + violations.map((v) => `  - ${v}`).join('\n'));
  process.exit(1);
}

console.log(`[check-arch] OK: ${files.length} files, 0 core/ purity violations, ${cyclicFiles}/${MAX_RUNTIME_SCC_FILES} files in runtime SCCs.`);

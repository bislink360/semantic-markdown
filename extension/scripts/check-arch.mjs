// Enforces core/ browser-safety (#C1), host-layer isolation (editor/, services/, webview/),
// core/ architectural layer DAG (L0 <- L1 <- ...), and 0 runtime import cycles (Tarjan SCC).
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

// Core architectural layers (D1): lower layers may never runtime-import higher layers.
// L0: pure vocabulary, grammar, utility and value-type leaves.
const CORE_L0 = new Set([
  'core/cdnPins.ts',
  'core/clock.ts',
  'core/codeSpans.ts',
  'core/idGrammar.ts',
  'core/idTarget.ts',
  'core/locales.ts',
  'core/paths.ts',
  'core/result.ts',
  'core/spec.ts',
  'core/specVersion.ts',
  'core/typography.ts',
  'core/util.ts',
]);

// L1: low-level lexical, frontmatter, fence, container, scanner, i18n, and schema modules.
const CORE_L1 = new Set([
  'core/attrs.ts',
  'core/cdnAssets.ts',
  'core/containers.ts',
  'core/fence.ts',
  'core/frontmatter.ts',
  'core/frontmatterSchema.ts',
  'core/i18n.ts',
  'core/scanBlocks.ts',
  'core/sections.ts',
  'core/taskId.ts',
  'core/validationContext.ts',
]);

function coreLayer(relPath) {
  if (CORE_L0.has(relPath)) return 0;
  if (CORE_L1.has(relPath)) return 1;
  return 2;
}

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
  const re = /^(?:import|export)\s+(type\s+)?([\s\S]*?from\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(text))) {
    const clause = (m[2] || '').trim();
    const allInlineTypes = /^\{[^}]*\}\s*from$/.test(clause)
      && clause.slice(1, clause.lastIndexOf('}')).split(',').map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith('type '));
    const isTypeOnly = Boolean(m[1]) || allInlineTypes;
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
      if (!isTypeOnly && r.startsWith('core/') && target.startsWith('core/')) {
        const fromLayer = coreLayer(r);
        const toLayer = coreLayer(target);
        if (fromLayer < toLayer) {
          violations.push(`core/ DAG layer violation: L${fromLayer} ${r} runtime-imports L${toLayer} ${target}`);
        }
      }
      if (!isTypeOnly && r.startsWith('webview/') && !target.startsWith('webview/')) {
        violations.push(`webview/ boundary violation: ${r} runtime-imports outside webview (${target})`);
      }
      if (!isTypeOnly) runtimeImports.push(target);
    } else {
      const isNode = spec.startsWith('node:') || NODE_BUILTINS.has(spec);
      const isVscode = spec === 'vscode';
      if (r.startsWith('core/') && (isNode || isVscode)) {
        violations.push(`core/ purity violation: ${r} imports host module "${spec}"`);
      }
      if (r.startsWith('editor/') && (isNode || isVscode)) {
        violations.push(`editor/ purity violation: ${r} imports host module "${spec}"`);
      }
      if (r.startsWith('services/') && isVscode) {
        violations.push(`services/ boundary violation: ${r} imports vscode`);
      }
      if (r.startsWith('webview/') && (isNode || isVscode)) {
        violations.push(`webview/ boundary violation: ${r} imports host module "${spec}"`);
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
      if (comp.length > 1) sccs.push(comp.sort((a, b) => a.localeCompare(b)));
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

console.log(`[check-arch] OK: ${files.length} files, 0 purity/layer violations, ${cyclicFiles}/${MAX_RUNTIME_SCC_FILES} files in runtime SCCs.`);

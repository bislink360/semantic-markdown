// Fast-path CLI entry: `--version` / `-v` exit before initializing highlight.js, KaTeX, markdown-it or skills.
declare const __SMD_PKG_VERSION__: string;
declare const __SMD_LATEST_SPEC__: string;

const arg = process.argv[2];
if (process.argv.length === 3 && (arg === '--version' || arg === '-v')) {
  const version = typeof __SMD_PKG_VERSION__ === 'string' ? __SMD_PKG_VERSION__ : '0.0.0-dev';
  const spec = typeof __SMD_LATEST_SPEC__ === 'string' ? __SMD_LATEST_SPEC__ : '2';
  process.stdout.write(`smd ${version} (Semantic Markdown spec v${spec})\n`);
} else {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./cli');
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
/** The CLI tests run the built bundle; a test run without a build skips them, as the other CLI tests do. */
const skip = !existsSync(CLI) && 'run npm run build first';

test('sv-04: smd migrate exits 1 and points to npx semantic-markdown@6 migrate --to 2', { skip }, () => {
  const res = spawnSync(process.execPath, [CLI, 'migrate', '--to', '2', 'doc.smd'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /npx semantic-markdown@6 migrate --to 2/);
});

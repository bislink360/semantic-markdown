import { test } from 'node:test';
import { checkIncrementalEdits } from './parseSamples';

// Seeded, so a failure is reproducible. The other seed is in parseIncremental2.test.ts.
test('incremental parsing matches a full parse through random edits (seed 20260928)', () => {
  checkIncrementalEdits(20260928);
});

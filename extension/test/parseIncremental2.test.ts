import { test } from 'node:test';
import { checkIncrementalEdits } from './parseSamples';

// Seed 102 once caught a `$$` inserted far below the math it closed. The other seed is in parseIncremental1.test.ts.
test('incremental parsing matches a full parse through random edits (seed 102)', () => {
  checkIncrementalEdits(102);
});

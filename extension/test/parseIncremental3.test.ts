import { test } from 'node:test';
import { checkIncrementalEdits, INCREMENTAL_SPLIT } from './parseSamples';

// Seed 102 once caught a `$$` inserted far below the math it closed. Each seed's steps are split over parseIncremental1-4.test.ts so CI's shards run them in parallel.
test('incremental parsing matches a full parse through random edits (seed 102, steps before the split)', () => {
  checkIncrementalEdits(102, 0, INCREMENTAL_SPLIT);
});

import { test } from 'node:test';
import { checkIncrementalEdits, INCREMENTAL_SPLIT } from './parseSamples';

// Seeded, so a failure is reproducible. Each seed's steps are split over parseIncremental1-4.test.ts so CI's shards run them in parallel.
test('incremental parsing matches a full parse through random edits (seed 20260928, steps before the split)', () => {
  checkIncrementalEdits(20260928, 0, INCREMENTAL_SPLIT);
});

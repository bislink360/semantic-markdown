import { test } from 'node:test';
import { checkIncrementalEdits, INCREMENTAL_SLICES } from './parseSamples';

// Seeded, so a failure is reproducible. Each seed's steps are split over parseIncremental1-8.test.ts so CI's shards run them in parallel.
test('incremental parsing matches a full parse through random edits (seed 20260928, slice 2/4)', () => {
  const [from, to] = INCREMENTAL_SLICES[1];
  checkIncrementalEdits(20260928, from, to);
});

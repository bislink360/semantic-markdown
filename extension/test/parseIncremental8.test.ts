import { test } from 'node:test';
import { checkIncrementalEdits, INCREMENTAL_SLICES } from './parseSamples';

// Seed 102 once caught a `$$` inserted far below the math it closed. Split over parseIncremental5-8.test.ts so CI's shards run in parallel.
test('incremental parsing matches a full parse through random edits (seed 102, slice 4/4)', () => {
  const [from, to] = INCREMENTAL_SLICES[3];
  checkIncrementalEdits(102, from, to);
});

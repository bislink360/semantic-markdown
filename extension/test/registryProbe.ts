import type { ContainerSpec } from '../src/core';

/**
 * Runs the checks of viewFidelityChecks.ts on a kind declared only here (R11, AC18), with no other change to the
 * view, the validator or the tests. Not a test file: viewFidelity.test.ts runs it in a process of its own, because the
 * registry is frozen when it loads and this kind must be in it before then.
 */
const PROBE: ContainerSpec = {
  description: 'A kind declared only by this probe.',
  title: true,
  attrs: ['title', 'status'],
  values: { status: ['new', 'old'] },
  defaults: { status: 'new' },
};

async function main(): Promise<void> {
  const freeze = Object.freeze;
  // The registry stays open in this process only, long enough to declare the probe kind.
  Object.freeze = (<T>(value: T): T => value) as typeof Object.freeze;
  const { CONTAINERS } = await import('../src/core/spec');
  Object.freeze = freeze;
  (CONTAINERS as Record<string, ContainerSpec>)['probe-kind'] = PROBE;
  const { KIND_CHECKS } = await import('./viewFidelityChecks');
  for (const check of KIND_CHECKS) check('probe-kind');
  console.log(`probe-kind: ${KIND_CHECKS.length} checks passed`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

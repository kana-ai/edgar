import { describe, expect, test } from 'bun:test';
import { recover, type Recovery, type RecoveryInput } from '../../src/machine/recover';
import {
  stepStatuses,
  type Delivery,
  type StepKind,
  type StepStatus,
} from '../../src/machine/step';

type Shape = 'local' | 'agent' | 'wait' | Delivery;

const shapes = {
  local: { kind: 'local', delivery: null },
  agent: { kind: 'agent', delivery: null },
  wait: { kind: 'wait', delivery: null },
  idempotent: { kind: 'remote', delivery: 'idempotent' },
  lookup: { kind: 'remote', delivery: 'lookup' },
} as const satisfies Record<Shape, { readonly kind: StepKind; readonly delivery: Delivery | null }>;

const expected = {
  pending: { local: 'run', agent: 'run', wait: 'run', idempotent: 'run', lookup: 'run' },
  running: {
    local: 'bug',
    agent: 'resume_agent',
    wait: 'bug',
    idempotent: 'rerun_same_key',
    lookup: 'lookup',
  },
  waiting: {
    local: 'keep_waiting',
    agent: 'keep_waiting',
    wait: 'keep_waiting',
    idempotent: 'keep_waiting',
    lookup: 'keep_waiting',
  },
  unknown: {
    local: 'lookup',
    agent: 'resume_agent',
    wait: 'lookup',
    idempotent: 'lookup',
    lookup: 'lookup',
  },
  succeeded: { local: 'done', agent: 'done', wait: 'done', idempotent: 'done', lookup: 'done' },
  failed: { local: 'done', agent: 'done', wait: 'done', idempotent: 'done', lookup: 'done' },
  cancelled: { local: 'done', agent: 'done', wait: 'done', idempotent: 'done', lookup: 'done' },
} as const satisfies Record<StepStatus, Record<Shape, Recovery | 'bug'>>;

const cases = stepStatuses.flatMap((status) =>
  Object.entries(shapes).map(([shape, facts]) => ({
    name: `${status} ${shape}`,
    step: { ...facts, status },
    want: expected[status][facts.delivery ?? facts.kind],
  })),
);

type Phase = 'intent' | 'call' | 'outcome' | 'unknown' | 'lookup';

const phases = {
  run: ['intent', 'call', 'outcome'],
  rerun_same_key: ['call', 'outcome'],
  lookup: ['unknown', 'lookup'],
  resume_agent: [],
  keep_waiting: [],
  done: [],
} as const satisfies Record<Recovery, readonly Phase[]>;

interface World {
  status: StepStatus;
  readonly delivery: Delivery;
  readonly keys: Set<string>;
  effects: number;
}

/**
 * A seeded random source (mulberry32), so a failing walk can be replayed.
 * @param seed The seed.
 * @returns Numbers from 0 up to 1.
 */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Applies one persisted phase of a remote step to the world: the row's status and the target's effects.
 * @param world The step row and the target.
 * @param phase The phase that completed.
 * @returns Nothing.
 */
function apply(world: World, phase: Phase): void {
  switch (phase) {
    case 'intent':
      world.status = 'running';
      return;
    case 'call':
      world.effects += world.delivery === 'idempotent' && world.keys.has('key') ? 0 : 1;
      world.keys.add('key');
      return;
    case 'outcome':
      world.status = 'succeeded';
      return;
    case 'unknown':
      world.status = 'unknown';
      return;
    case 'lookup':
      world.status = world.keys.has('key') ? 'succeeded' : 'pending';
      return;
    default:
      phase satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Runs one remote step from pending, crashing before random phases and resuming through the given recovery.
 * @param seed The walk's seed.
 * @param delivery How the target resolves a crash.
 * @param choose The recovery function under test.
 * @returns How many effects the target saw and the step's final status.
 */
function walk(
  seed: number,
  delivery: Delivery,
  choose: (step: RecoveryInput) => Recovery,
): { readonly seed: number; readonly effects: number; readonly status: StepStatus } {
  const random = seeded(seed);
  const world: World = { status: 'pending', delivery, keys: new Set(), effects: 0 };
  for (let pass = 0; pass < 100; pass += 1) {
    const recovery = choose({ kind: 'remote', status: world.status, delivery });
    const steps: readonly Phase[] = phases[recovery];
    const survived = steps.findIndex(() => random() < 0.3);
    const done = survived === -1 ? steps : steps.slice(0, survived);
    done.forEach((phase) => apply(world, phase));
  }
  return { seed, effects: world.effects, status: world.status };
}

const resumable = cases.flatMap((entry) =>
  entry.want === 'bug' ? [] : [{ ...entry, want: entry.want }],
);

const seeds = Array.from({ length: 300 }, (_unused, index) => index + 1);

/**
 * A planted bug: a running step is run again from its intent, skipping the lookup.
 * @param step The step.
 * @returns The wrong recovery for a running step, otherwise the real one.
 */
function rerunsBlindly(step: RecoveryInput): Recovery {
  return step.status === 'running' ? 'run' : recover(step);
}

describe('recover', () => {
  test.each(resumable)('resumes a $name step as expected', (entry) => {
    expect(recover(entry.step)).toBe(entry.want);
  });

  test.each(cases.filter((entry) => entry.want === 'bug'))(
    'throws for a $name step, which is a bug',
    (entry) => {
      expect(() => recover(entry.step)).toThrow();
    },
  );

  test.each(['idempotent', 'lookup'] as const)(
    'every seeded crash walk on a %s step lands the effect exactly once',
    (delivery) => {
      const wrong = seeds
        .map((seed) => walk(seed, delivery, recover))
        .filter((end) => end.effects !== 1 || end.status !== 'succeeded');
      expect(wrong).toEqual([]);
    },
  );

  test('the seeded crash walk catches a planted bug that skips the lookup', () => {
    const doubled = seeds
      .map((seed) => walk(seed, 'lookup', rerunsBlindly))
      .filter((end) => end.effects > 1);
    expect(doubled.length).toBeGreaterThan(0);
  });
});

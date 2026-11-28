import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { z } from 'zod';
import { adoptable, type RecordedStep } from '../../src/scheduler/adopt';
import {
  defineLocalStep,
  defineWaitStep,
  defineWorkflow,
  type Step,
  type Workflow,
} from '../../src/steps/define';

/**
 * A local step for a test definition.
 * @param name The step name.
 * @param stage The stage.
 * @param jumps The steps it may jump to.
 * @returns The step.
 */
function local(name: string, stage: number, jumps: readonly string[] = []): Step<unknown, unknown> {
  return defineLocalStep<unknown, unknown, string>({
    name,
    stage,
    kind: 'local',
    input: z.unknown(),
    output: z.unknown(),
    ...(jumps.length === 0 ? {} : { jumps }),
    run: async () => ok(null),
  });
}

/**
 * A signal wait step for a test definition.
 * @param name The step name.
 * @param signal The signal it waits for, its name when absent.
 * @returns The step.
 */
function wait(name: string, signal?: string): Step<unknown, unknown> {
  return defineWaitStep({
    name,
    stage: 1,
    kind: 'wait',
    on: 'signal',
    ...(signal === undefined ? {} : { signal }),
    input: z.unknown(),
    output: z.unknown(),
    timeoutSeconds: 3600,
  });
}

/**
 * A checked test definition.
 * @param steps Its steps.
 * @returns The workflow.
 */
function flow(steps: readonly Step<unknown, unknown>[]): Workflow {
  const defined = defineWorkflow({ name: 'test.adopt', steps });
  if (!defined.ok) throw new Error('the test workflow is invalid');
  return defined.value;
}

/**
 * A recorded step row.
 * @param name The step name.
 * @param fields The fields that differ from a succeeded local stage-0 row.
 * @returns The row.
 */
function row(name: string, fields: Partial<RecordedStep> = {}): RecordedStep {
  return { name, stage: 0, kind: 'local', status: 'succeeded', jumpTo: null, ...fields };
}

const current = flow([local('prepare', 0, ['prepare']), local('pace', 0), wait('merge', 'merged')]);
const idle = { waitingOn: null, waitSignal: null } as const;
const merging = row('merge', { stage: 1, kind: 'wait', status: 'waiting' });

describe('adoptable', () => {
  test('adopts a run with no step rows yet', () => {
    expect(adoptable(current, { steps: [], ...idle })).toBe(true);
  });

  test('adopts a run whose rows all name a step of the same kind and stage', () => {
    expect(adoptable(current, { steps: [row('prepare'), row('pace')], ...idle })).toBe(true);
  });

  test('refuses a run with a row for a step the definition dropped', () => {
    expect(adoptable(current, { steps: [row('prepare'), row('ci-next')], ...idle })).toBe(false);
  });

  test('refuses a run whose step changed kind', () => {
    expect(adoptable(current, { steps: [row('pace', { kind: 'remote' })], ...idle })).toBe(false);
  });

  test('refuses a run whose step moved to another stage', () => {
    expect(adoptable(current, { steps: [row('pace', { stage: 1 })], ...idle })).toBe(false);
  });

  test('refuses a run whose row jumps to a step the definition dropped', () => {
    expect(adoptable(current, { steps: [row('prepare', { jumpTo: 'triage' })], ...idle })).toBe(
      false,
    );
  });

  test('adopts a waiting run whose wait still waits on the same signal', () => {
    const run = { steps: [merging], waitingOn: 'signal', waitSignal: 'merged' } as const;
    expect(adoptable(current, run)).toBe(true);
  });

  test('refuses a waiting run whose wait now waits on another signal or kind of wait', () => {
    const renamed = { steps: [merging], waitingOn: 'signal', waitSignal: 'merge' } as const;
    const person = { steps: [merging], waitingOn: 'person', waitSignal: 'merged' } as const;
    expect([adoptable(current, renamed), adoptable(current, person)]).toEqual([false, false]);
  });
});

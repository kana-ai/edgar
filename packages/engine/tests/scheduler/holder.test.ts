import { describe, expect, test } from 'bun:test';
import { callKey, ok, stepId } from '@edgar/core';
import { z } from 'zod';
import { nextStep } from '../../src/scheduler/holder';
import { defineLocalStep, defineWorkflow, type Workflow } from '../../src/steps/define';

const step = (name: string, stage = 0) =>
  defineLocalStep({
    name,
    stage,
    kind: 'local',
    input: z.unknown(),
    output: z.unknown(),
    jumps: ['first', 'second', 'third'],
    run: async (_context, input) => ok(input),
  });

const defined = defineWorkflow({
  name: 'test.next',
  steps: [step('first'), step('second'), step('third')],
});
const workflow: Workflow = defined.ok
  ? defined.value
  : { name: 'broken', steps: [], triggers: [], revisable: true, fingerprint: '' };

const staged = defineWorkflow({
  name: 'test.staged',
  steps: [step('first'), step('second', 1), step('third', 1)],
});

/** What a stored row in these tests may set. */
interface Stored {
  readonly seq: number;
  readonly status?: 'pending' | 'succeeded' | 'cancelled';
  readonly input?: string;
  readonly iteration?: number;
  readonly output?: string;
  readonly jumpTo?: string;
}

/**
 * A stored step row.
 * @param name The step name.
 * @param stored Its seq, status, iteration, output and jump.
 * @returns The row.
 */
function row(name: string, stored: Stored) {
  return {
    id: stepId.parse(crypto.randomUUID()),
    name,
    seq: stored.seq,
    iteration: stored.iteration ?? 0,
    status: stored.status ?? 'succeeded',
    attempt: 0,
    callKey: callKey.parse('key'),
    input: stored.input ?? 'row input',
    output: stored.output ?? null,
    jumpTo: stored.jumpTo ?? null,
  };
}

describe('nextStep', () => {
  test('starts with the first step and the run input', () => {
    expect(nextStep(workflow, [], 'run input')).toMatchObject({
      seq: 0,
      iteration: 0,
      row: undefined,
      input: 'run input',
    });
  });

  test('feeds the output of a succeeded step to the next one, with its row when it has one', () => {
    const second = row('second', { seq: 1, status: 'pending' });
    const next = nextStep(
      workflow,
      [row('first', { seq: 0, output: 'first output' })],
      'run input',
    );
    expect(next).toMatchObject({ seq: 1, iteration: 0, row: undefined, input: 'first output' });
    expect(next?.definition.name).toBe('second');
    expect(nextStep(workflow, [row('first', { seq: 0 }), second], null)).toMatchObject({
      seq: 1,
      row: second,
    });
  });

  test('says the run is done when the last step succeeded without a jump', () => {
    const rows = [row('first', { seq: 0 }), row('second', { seq: 1 }), row('third', { seq: 2 })];
    expect(nextStep(workflow, rows, null)).toBeUndefined();
  });

  test('starts the next iteration at the target of a jump back, with the jumping output', () => {
    const rows = [
      row('first', { seq: 0 }),
      row('second', { seq: 1, output: 'again', jumpTo: 'first' }),
    ];
    const next = nextStep(workflow, rows, null);
    expect(next).toMatchObject({ seq: 2, iteration: 1, row: undefined, input: 'again' });
    expect(next?.definition.name).toBe('first');
  });

  test('starts the next iteration of a step that jumps to itself', () => {
    const rows = [row('first', { seq: 0, iteration: 3, jumpTo: 'first' })];
    expect(nextStep(workflow, rows, null)).toMatchObject({ seq: 1, iteration: 4 });
  });

  test('skips the steps between a jump forward and its target, in the same iteration', () => {
    const rows = [row('first', { seq: 4, iteration: 2, output: 'ahead', jumpTo: 'third' })];
    const next = nextStep(workflow, rows, null);
    expect(next).toMatchObject({ seq: 5, iteration: 2, row: undefined, input: 'ahead' });
    expect(next?.definition.name).toBe('third');
  });

  test('starts a returned run again at its target with the input the target had last', () => {
    const rows = [
      row('first', { seq: 0, input: 'first input', output: 'first output' }),
      row('second', { seq: 1, status: 'cancelled', jumpTo: 'first' }),
    ];
    const next = nextStep(workflow, rows, 'run input');
    expect(next).toMatchObject({ seq: 2, iteration: 1, row: undefined, input: 'first input' });
    expect(next?.definition.name).toBe('first');
  });

  test('starts a retry at the first step of its stage, with the run input', () => {
    const next = staged.ok ? nextStep(staged.value, [], 'stage input', 1) : undefined;
    expect(next).toMatchObject({ seq: 0, iteration: 0, input: 'stage input' });
    expect(next?.definition.name).toBe('second');
  });

  test('resumes an unfinished row in its own iteration', () => {
    const second = row('second', { seq: 3, iteration: 1, status: 'pending' });
    const rows = [row('second', { seq: 1, jumpTo: 'second' }), second];
    expect(nextStep(workflow, rows, null)).toMatchObject({ seq: 3, iteration: 1, row: second });
  });
});

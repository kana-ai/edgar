import { describe, expect, expectTypeOf, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { callKey, ok, runId } from '@edgar/core';
import { z } from 'zod';
import { defaultRetryPolicy } from '../../src/budget/budget';
import {
  checkTriggers,
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  defineWorkflow,
  deriveCallKey,
  workflowFingerprint,
  type LookupStep,
  type RemoteStep,
} from '../../src/steps/define';

const run = runId.parse('01890a5d-ac96-774b-bcce-b302099a8057');
const otherRun = runId.parse('01890a5d-ac96-774b-bcce-b302099a8058');

const prepare = defineLocalStep({
  name: 'prepare',
  stage: 0,
  kind: 'local',
  input: z.string(),
  output: z.number(),
  run: async (_context, input) => ok(input.length),
});

const comment = defineRemoteStep({
  name: 'comment',
  stage: 1,
  kind: 'remote',
  delivery: 'lookup',
  retry: defaultRetryPolicy,
  input: z.string(),
  output: z.string(),
  target: (input) => `issue/${input}`,
  call: async (_context, input) => ok(input),
  lookup: async () => ok('absent'),
});

const approve = defineWaitStep({
  name: 'approve',
  stage: 1,
  kind: 'wait',
  on: 'person',
  timeoutSeconds: 3600,
  input: z.unknown(),
  output: z.unknown(),
});

describe('deriveCallKey', () => {
  test('is stable for equal lineage and differs per run, step, iteration and target', () => {
    const comment = { name: 'comment', iteration: 0 };
    expect(deriveCallKey(run, comment, 'issue/1')).toBe(deriveCallKey(run, comment, 'issue/1'));
    const keys = [
      deriveCallKey(run, comment, 'issue/1'),
      deriveCallKey(run, comment, 'issue/2'),
      deriveCallKey(run, { name: 'label', iteration: 0 }, 'issue/1'),
      deriveCallKey(otherRun, comment, 'issue/1'),
      deriveCallKey(run, { name: 'comment', iteration: 1 }, 'issue/1'),
      deriveCallKey(run, { name: 'comment', iteration: 2 }, 'issue/1'),
    ];
    expect(new Set(keys).size).toBe(6);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  test('keeps the key of the first iteration as it was before loops', () => {
    const before = createHash('sha256').update(`edgar/1/${run}/comment/issue/1`).digest('hex');
    expect(deriveCallKey(run, { name: 'comment', iteration: 0 }, 'issue/1')).toBe(
      callKey.parse(before),
    );
  });
});

describe('workflowFingerprint', () => {
  test('changes when a step name or kind changes and stays for equal shapes', () => {
    const base = workflowFingerprint([prepare, comment]);
    expect(workflowFingerprint([prepare, comment])).toBe(base);
    expect(workflowFingerprint([prepare, { ...comment, name: 'reply' }])).not.toBe(base);
    expect(workflowFingerprint([prepare, { ...approve, name: 'comment' }])).not.toBe(base);
    expect(workflowFingerprint([{ ...prepare, jumps: ['comment'] }, comment])).not.toBe(base);
  });
});

describe('defineWorkflow', () => {
  test('returns the frozen workflow with its fingerprint', () => {
    expect(
      defineWorkflow({ name: 'proof.once-only', steps: [prepare, comment, approve] }),
    ).toMatchObject({
      ok: true,
      value: {
        name: 'proof.once-only',
        fingerprint: workflowFingerprint([prepare, comment, approve]),
      },
    });
  });

  test.each([
    ['error_workflow_name_invalid', { name: 'Proof Once', steps: [prepare] }],
    ['error_workflow_steps_empty', { name: 'proof', steps: [] }],
    [
      'error_workflow_step_name_invalid',
      { name: 'proof', steps: [{ ...prepare, name: 'Prepare' }] },
    ],
    ['error_workflow_step_duplicate', { name: 'proof', steps: [prepare, prepare] }],
    ['error_workflow_stage_invalid', { name: 'proof', steps: [comment, prepare] }],
    [
      'error_workflow_retry_invalid',
      {
        name: 'proof',
        steps: [{ ...comment, retry: { attempts: 0, baseSeconds: 1, capSeconds: 30 } }],
      },
    ],
    [
      'error_workflow_timeout_invalid',
      { name: 'proof', steps: [{ ...approve, timeoutSeconds: 0 }] },
    ],
    [
      'error_workflow_timeout_invalid',
      { name: 'proof', steps: [{ ...approve, on: 'signal', timeoutSeconds: null }] },
    ],
    [
      'error_workflow_timeout_invalid',
      { name: 'proof', steps: [{ ...approve, on: 'time', timeoutSeconds: null }] },
    ],
    [
      'error_workflow_jump_unknown',
      { name: 'proof', steps: [{ ...prepare, jumps: ['comment', 'nowhere'] }, comment] },
    ],
  ] as const)('refuses a definition with %s', (code, definition) => {
    expect(defineWorkflow(definition)).toMatchObject({
      ok: false,
      error: { code, kind: 'invalid' },
    });
  });

  test('accepts a person wait with no limit and jumps to steps it names', () => {
    expect(
      defineWorkflow({
        name: 'proof',
        steps: [
          { ...prepare, jumps: ['approve'] },
          { ...approve, timeoutSeconds: null },
        ],
      }),
    ).toMatchObject({ ok: true });
  });

  test('a remote step without delivery does not compile', () => {
    expectTypeOf<Omit<LookupStep<string, string>, 'delivery' | 'lookup'>>().not.toExtend<
      RemoteStep<string, string>
    >();
    expectTypeOf<Omit<LookupStep<string, string>, 'lookup'>>().not.toExtend<
      RemoteStep<string, string>
    >();
    expectTypeOf<LookupStep<string, string>>().toExtend<RemoteStep<string, string>>();
  });
});

describe('workflow triggers', () => {
  test('keeps the triggers outside the fingerprint, so a run pinned before them still matches', () => {
    const plain = defineWorkflow({ name: 'card.revise', steps: [prepare, comment] });
    const triggered = defineWorkflow({
      name: 'card.revise',
      steps: [prepare, comment],
      triggers: ['revise', 'revise'],
    });
    expect(triggered).toMatchObject({ ok: true, value: { triggers: ['revise'] } });
    expect(
      plain.ok && triggered.ok && plain.value.fingerprint === triggered.value.fingerprint,
    ).toBe(true);
    expect(plain).toMatchObject({ ok: true, value: { triggers: [] } });
  });

  test('refuses two workflows that start on the same trigger, and passes one each', () => {
    const revise = defineWorkflow({ name: 'card.revise', steps: [prepare], triggers: ['revise'] });
    const other = defineWorkflow({ name: 'team.revise', steps: [prepare], triggers: ['revise'] });
    const answer = defineWorkflow({ name: 'card.answer', steps: [prepare], triggers: ['answer'] });
    if (!revise.ok || !other.ok || !answer.ok) throw new Error('the test workflows did not define');
    expect(checkTriggers([revise.value, answer.value])).toEqual(ok(undefined));
    expect(checkTriggers([revise.value, answer.value, other.value])).toMatchObject({
      ok: false,
      error: { code: 'error_workflow_trigger_conflict' },
    });
  });
});
